// Real OpenClaw >=2026.12.21 integration smoke & optional Mock-Provider Gateway E2E.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { randomUUID } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';

const scriptPath = fileURLToPath(import.meta.url);
const repoRoot = path.resolve(path.dirname(scriptPath), '..');
const pluginId = 'stella-timeline-plugin';
const pause = (ms) => new Promise((r) => setTimeout(r, ms));

function resolveNodeBin() {
  if (process.env.OPENCLAW_NODE_BIN) return process.env.OPENCLAW_NODE_BIN;
  if (/^24\./.test(process.versions.node)) return process.execPath;
  const nvmHome = process.env.NVM_HOME || path.join(os.homedir(), 'AppData/Local/nvm');
  const candidate = path.join(nvmHome, 'v24.22.3/node.exe');
  if (fs.existsSync(candidate)) return candidate;
  return process.execPath;
}

function readNpmPackFilename(stdout) {
  const text = String(stdout || '');
  const starts = [text.indexOf('['), text.indexOf('{')].filter((i) => i >= 0);
  assert.ok(starts.length > 0, `npm pack --json produced no JSON: ${text.slice(0, 400)}`);
  const parsed = JSON.parse(text.slice(Math.min(...starts)));
  const entries = Array.isArray(parsed) ? parsed : parsed?.filename ? [parsed] : Object.values(parsed ?? {});
  const filename = entries.find((e) => e && typeof e.filename === 'string')?.filename;
  assert.ok(filename, `npm pack --json missing filename: ${text.slice(0, 400)}`);
  return filename;
}

async function hostExport(dist, prefixes, name, options = {}) {
  const prefixList = Array.isArray(prefixes) ? prefixes : [prefixes];
  const files = fs.readdirSync(dist).filter((n) => prefixList.some((p) => n.startsWith(p)) && /\.(?:mjs|js)$/.test(n));
  for (const file of files) {
    const source = fs.readFileSync(path.join(dist, file), 'utf8');
    if (!source.includes(name)) continue;
    const alias = source.match(new RegExp(`\\b${name} as ([\\w$]+)`))?.[1]
      || source.match(new RegExp(`([\\w$]+) as ${name}\\b`))?.[1];
    const mod = await import(pathToFileURL(path.join(dist, file)).href);
    const resolved = mod[name] || (alias ? mod[alias] : undefined);
    if (typeof resolved === 'function') return resolved;
  }
  if (options.optional) return null;
  throw new Error(`Required host export missing: ${name}`);
}

async function startMockOpenAiServer() {
  const requests = [];
  const flatten = (c) => (typeof c === 'string' ? c : Array.isArray(c) ? c.map((p) => (typeof p === 'string' ? p : p?.text || '')).join('\n') : '');

  const server = http.createServer(async (req, res) => {
    if (req.method !== 'POST' || !req.url?.includes('/chat/completions')) {
      res.writeHead(404, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'not found' } }));
      return;
    }
    const chunks = [];
    for await (const ch of req) chunks.push(ch);
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    const messages = Array.isArray(body.messages) ? body.messages : [];
    const sys = messages.filter((m) => m.role === 'system' || m.role === 'developer').map((m) => flatten(m.content)).join('\n');
    const lastUser = [...messages].reverse().find((m) => m.role === 'user');
    const rawUserText = flatten(lastUser?.content);
    const cleanUserText = rawUserText.replace(/\[TIMELINE_V3_CONTEXT\][\s\S]*?\[\/TIMELINE_V3_CONTEXT\]/g, '').trim();
    const isExtractor = sys.includes('background Timeline v3 lived-fact extractor');

    let content = '现在在家中书房看书。';
    let toolCalls = null;
    if (isExtractor) {
      await pause(500); // Verify non-blocking agent_end
      content = rawUserText.includes('阳台')
        ? JSON.stringify({
            has_new_event: true,
            event: {
              location: '家中阳台',
              city: '上海',
              action: '泡了一壶乌龙茶，吹了会儿风',
              activity_mode: 'leisure',
              appearance: '浅色针织家居服',
              emotion_primary: '惬意',
              lighting_hint: '暖橙色落日逆光',
              location_props: ['茶壶'],
              estimated_duration_minutes: 45,
            },
          })
        : JSON.stringify({ has_new_event: false });
    } else if (messages[messages.length - 1]?.role === 'tool') {
      content = '好呀，我换件外套陪你去楼下公园散步。';
    } else if (cleanUserText.includes('陪我出去散步')) {
      content = '';
      toolCalls = [{
        id: `call_t_${Date.now()}`,
        type: 'function',
        function: {
          name: 'timeline_transition',
          arguments: JSON.stringify({
            location: '楼下公园',
            action: '陪用户散步',
            activityMode: 'exercise',
            appearance: '轻便外套和运动鞋',
            estimatedDurationMinutes: 30,
            mode: 'interrupt',
          }),
        },
      }];
    } else if (cleanUserText.includes('刚忙完去干嘛了')) {
      content = '刚去阳台泡了壶乌龙茶，吹了会儿风，整个人放松了不少。';
    }

    requests.push({
      kind: isExtractor ? 'extractor' : 'main',
      systemText: sys,
      rawUserText,
      responseFormat: body.response_format || null,
      toolCalls: toolCalls ? toolCalls.map((t) => t.function.name) : [],
      finishedAtMs: Date.now(),
    });

    const id = `cmpl-${requests.length}`;
    const created = Math.floor(Date.now() / 1000);
    const model = body.model || 'mock-main';
    if (body.stream) {
      res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8' });
      if (toolCalls) {
        res.write(`data: ${JSON.stringify({ id, object: 'chat.completion.chunk', created, model, choices: [{ index: 0, delta: { role: 'assistant', content: null, tool_calls: [{ index: 0, ...toolCalls[0] }] }, finish_reason: null }] })}\n\n`);
        res.write(`data: ${JSON.stringify({ id, object: 'chat.completion.chunk', created, model, choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] })}\n\n`);
      } else {
        res.write(`data: ${JSON.stringify({ id, object: 'chat.completion.chunk', created, model, choices: [{ index: 0, delta: { role: 'assistant', content }, finish_reason: null }] })}\n\n`);
        res.write(`data: ${JSON.stringify({ id, object: 'chat.completion.chunk', created, model, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })}\n\n`);
      }
      res.write('data: [DONE]\n\n');
      res.end();
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({
      id,
      object: 'chat.completion',
      created,
      model,
      choices: [{ index: 0, message: toolCalls ? { role: 'assistant', content: null, tool_calls: toolCalls } : { role: 'assistant', content }, finish_reason: toolCalls ? 'tool_calls' : 'stop' }],
    }));
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return { baseUrl: `http://127.0.0.1:${port}/v1`, requests, close: () => new Promise((r) => server.close(r)) };
}

async function runGatewayE2e(hostRoot, pluginRoot, nodeBin) {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'her-v3-e2e-'));
  const workspace = path.join(temp, 'workspace');
  const stateDir = path.join(temp, 'state');
  const configPath = path.join(temp, 'openclaw.json');
  const gatewayLogPath = path.join(temp, 'gateway.log');
  const token = randomUUID();
  let mockServer;
  let gateway;
  let rpcClient;
  let stderr = '';
  const rpcPending = new Map();

  try {
    fs.mkdirSync(path.join(workspace, 'persona'), { recursive: true });
    fs.mkdirSync(stateDir, { recursive: true });
    fs.writeFileSync(
      path.join(workspace, 'persona', 'PERSONA_PROFILE.md'),
      '# PERSONA_PROFILE\n\n## Meta\n- schema_version: 1.0\n- home_city: 上海\n- home_timezone: Asia/Shanghai\n\n## Soul\n- temperament: quiet\n- emotional_style: gentle\n\n## Daily Rhythm Tendencies\n- world_rhythm_constraints: {"exercise":{"start":"00:00","end":"23:59"}}\n',
      'utf8',
    );
    mockServer = await startMockOpenAiServer();
    const port = await new Promise((resolve) => {
      const s = net.createServer();
      s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); });
    });

    const config = {
      gateway: { mode: 'local', port, bind: 'loopback', auth: { mode: 'token', token } },
      models: {
        providers: {
          'mock-openai': {
            baseUrl: mockServer.baseUrl,
            apiKey: 'smoke-local-key',
            api: 'openai-completions',
            models: [{ id: 'mock-main', name: 'Mock Main', reasoning: false, input: ['text'], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 64000, maxTokens: 4096 }],
          },
        },
      },
      cron: { enabled: false },
      agents: { defaults: { workspace, model: { primary: 'mock-openai/mock-main', fallbacks: [] }, thinkingDefault: 'off', timeoutSeconds: 60 }, entries: { main: {} } },
      tools: { profile: 'coding', alsoAllow: [pluginId] },
      memory: { search: { provider: 'none' } },
      plugins: {
        allow: [pluginId, 'memory-core'],
        load: { paths: [pluginRoot] },
        entries: {
          [pluginId]: { enabled: true, hooks: { allowConversationAccess: true, allowPromptModification: true }, config: { enableAsyncExtraction: true } },
          'memory-core': { config: { dreaming: { enabled: false } } },
        },
      },
      logging: { level: 'debug', consoleLevel: 'warn', file: gatewayLogPath },
    };
    fs.writeFileSync(configPath, JSON.stringify(config, null, 2));

    const env = { ...process.env };
    const existingPath = env.Path || env.PATH || '';
    delete env.Path;
    delete env.PATH;
    env.PATH = `${path.dirname(nodeBin)}${path.delimiter}${existingPath}`;
    env.OPENCLAW_STATE_DIR = stateDir;
    env.OPENCLAW_CONFIG_PATH = configPath;
    env.OPENCLAW_HOME = temp;
    env.OPENCLAW_GATEWAY_TOKEN = token;
    gateway = spawn(nodeBin, [path.join(hostRoot, 'openclaw.mjs'), 'gateway', 'run', '--port', String(port), '--bind', 'loopback'], { cwd: workspace, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    gateway.stdout.on('data', (d) => { stderr += d; });
    gateway.stderr.on('data', (d) => { stderr += d; });

    let ready = false;
    for (let i = 0; i < 240; i += 1) {
      if (gateway.exitCode !== null) throw new Error(`Gateway exited (${gateway.exitCode}): ${stderr}`);
      try { const r = await fetch(`http://127.0.0.1:${port}/healthz`, { signal: AbortSignal.timeout(1000) }); if (r.ok) { ready = true; break; } } catch {}
      await pause(500);
    }
    assert.ok(ready, `Gateway startup timeout: ${stderr}`);

    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('RPC timeout')), 30000);
      rpcClient = spawn(nodeBin, [path.join(repoRoot, 'scripts/live-gateway-client.mjs')], {
        cwd: workspace,
        env: { ...env, OPENCLAW_PACKAGE_ROOT: hostRoot, HER_LIVE_GATEWAY_URL: `ws://127.0.0.1:${port}` },
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      readline.createInterface({ input: rpcClient.stdout }).on('line', (line) => {
        if (!line.startsWith('HER_RPC ')) return;
        const msg = JSON.parse(line.slice(8));
        if (msg.ready) { clearTimeout(timer); resolve(); }
        if (msg.connectionError) { clearTimeout(timer); reject(new Error(msg.connectionError)); }
        const p = rpcPending.get(msg.id);
        if (p) { rpcPending.delete(msg.id); msg.error ? p.reject(new Error(msg.error)) : p.resolve(msg.result); }
      });
    });

    const rpc = (method, params = {}) => new Promise((resolve, reject) => {
      const id = randomUUID();
      rpcPending.set(id, { resolve, reject });
      rpcClient.stdin.write(JSON.stringify({ id, method, params, timeout: 60000 }) + '\n');
    });

    const invokeTool = async (tool, args, sessionKey) => {
      for (let i = 0; i < 30; i += 1) {
        const resp = await fetch(`http://127.0.0.1:${port}/tools/invoke`, {
          method: 'POST',
          headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
          body: JSON.stringify({ tool, args, sessionKey }),
        });
        const body = await resp.json();
        if (body?.error?.type === 'unavailable' && i < 29) { await pause(500); continue; }
        assert.ok(resp.ok && body.ok, JSON.stringify(body));
        return body.result.details || JSON.parse(body.result.content[0].text);
      }
      throw new Error(`Tool ${tool} unavailable`);
    };

    const sessionKey = `agent:main:v3-smoke-${randomUUID()}`;
    const sendChat = async (message) => {
      const adm = await rpc('chat.send', { sessionKey, message, idempotencyKey: randomUUID() });
      if (adm.runId) assert.equal((await rpc('agent.wait', { runId: adm.runId, timeoutMs: 60000 })).status, 'ok');
    };

    // 1. Async extraction on agent_end + non-blocking + Stella-Selfie timeline_resolve("现在")
    await sendChat('刚忙完去干嘛了？');
    for (let i = 0; i < 20; i += 1) {
      if (mockServer.requests.some((r) => r.kind === 'extractor')) break;
      await pause(250);
    }
    await pause(500);
    const readTimelineLogs = () => {
      if (!fs.existsSync(gatewayLogPath)) return [];
      return fs.readFileSync(gatewayLogPath, 'utf8').split('\n').filter((l) => /timeline|her-route|extract|PLUGIN_STATE/i.test(l)).slice(-20);
    };
    const selfieAnchor = await invokeTool('timeline_resolve', { query: '现在' }, sessionKey);
    assert.equal(selfieAnchor.ok, true, JSON.stringify(selfieAnchor));
    assert.equal(
      selfieAnchor.resolution_summary.llm_calls,
      0,
      JSON.stringify({ selfieAnchor, timelineLogs: readTimelineLogs() }),
    );
    assert.ok(
      selfieAnchor.result?.consumption?.selfie_ready?.location?.includes('家中阳台'),
      JSON.stringify({ selfieAnchor, timelineLogs: readTimelineLogs() }),
    );
    assert.equal(selfieAnchor.result.consumption.scene.lighting_hint, '暖橙色落日逆光');

    // 2. Direct zero-tool answer via before_prompt_build using just-extracted balcony scene (TC-01.1)
    const reqBeforeDirect = mockServer.requests.length;
    await sendChat('你现在在干嘛？');
    await pause(700);
    const directMainReqs = mockServer.requests.slice(reqBeforeDirect).filter((r) => r.kind === 'main');
    assert.equal(directMainReqs.length, 1, 'Expected single main LLM call with zero tools');
    assert.deepEqual(directMainReqs[0].toolCalls, []);
    assert.ok(directMainReqs[0].systemText.includes('[TIMELINE_V3_GUIDANCE]'));
    assert.ok(directMainReqs[0].systemText.includes('Timeline v3:'));
    assert.ok(directMainReqs[0].rawUserText.includes('[TIMELINE_ACTIVE_SCENE]'));
    assert.ok(directMainReqs[0].rawUserText.includes('家中阳台'));

    // 3. Explicit zero-LLM transition via chat tool call (TC-08.1)
    await sendChat('陪我出去散步吧');
    await pause(900);
    const afterTransition = await invokeTool('timeline_resolve', { query: '现在' }, sessionKey);
    assert.ok(afterTransition.result.consumption.scene.location.includes('楼下公园'));

    // 4. Zero legacy files created in workspace (TC-12.4)
    assert.equal(fs.existsSync(path.join(workspace, 'HEARTBEAT.md')), false);
    assert.equal(fs.existsSync(path.join(workspace, 'memory')), false);

    const extractorReqs = mockServer.requests.filter((r) => r.kind === 'extractor');
    assert.ok(extractorReqs.length >= 1, 'Expected agent_end background extractor to call llm.complete');
    assert.deepEqual(extractorReqs[0].responseFormat, { type: 'json_object' });
    return { passed: true, extractorCalls: extractorReqs.length, totalRequests: mockServer.requests.length };
  } finally {
    try { rpcClient?.kill(); } catch {}
    try { gateway?.kill(); } catch {}
    try { await mockServer?.close(); } catch {}
    await pause(300);
    try { fs.rmSync(temp, { recursive: true, force: true }); } catch {}
  }
}

if (!process.argv.includes('--probe')) {
  const hostRoot = path.resolve(process.env.OPENCLAW_PACKAGE_ROOT || path.join(repoRoot, 'node_modules/openclaw'));
  const hostVersion = JSON.parse(fs.readFileSync(path.join(hostRoot, 'package.json'), 'utf8')).version;
  const pluginApiRange = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8')).openclaw?.compat?.pluginApi;
  const satisfies = createRequire(path.join(hostRoot, 'package.json'))('semver').satisfies;
  assert.ok(satisfies(hostVersion, pluginApiRange, { includePrerelease: true }), `Host ${hostVersion} does not satisfy ${pluginApiRange}`);

  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'her-v3-smoke-'));
  const nodeBin = resolveNodeBin();
  try {
    const pluginRoot = path.join(temp, 'plugin');
    const npmCli = [process.env.npm_execpath, path.join(path.dirname(process.execPath), 'node_modules/npm/bin/npm-cli.js')].find((p) => p && fs.existsSync(p));
    assert.ok(npmCli, 'npm CLI required');
    const packed = spawnSync(process.execPath, [npmCli, 'pack', '--ignore-scripts', '--json', '--pack-destination', temp], { cwd: repoRoot, encoding: 'utf8' });
    assert.equal(packed.status, 0, packed.stderr);
    const tarball = path.join(temp, readNpmPackFilename(packed.stdout));
    const extracted = spawnSync('tar', ['-xf', tarball, '-C', temp], { encoding: 'utf8' });
    assert.equal(extracted.status, 0, extracted.stderr);
    fs.renameSync(path.join(temp, 'package'), pluginRoot);

    const env = { ...process.env, OPENCLAW_STATE_DIR: path.join(temp, 'state'), OPENCLAW_CONFIG_PATH: path.join(temp, 'openclaw.json'), OPENCLAW_HOME: temp };
    const child = spawn(nodeBin, [scriptPath, '--probe', hostRoot, temp], { cwd: temp, env, stdio: 'inherit' });
    const status = await new Promise((resolve, reject) => {
      const t = setTimeout(() => child.kill(), 120000);
      child.once('error', (e) => { clearTimeout(t); reject(e); });
      child.once('exit', (c) => { clearTimeout(t); resolve(c); });
    });
    assert.equal(status, 0, 'Layer 1 host probe failed');

    if (process.argv.includes('--with-e2e')) {
      const e2e = await runGatewayE2e(hostRoot, pluginRoot, nodeBin);
      console.log('Gateway E2E passed:', JSON.stringify(e2e));
    }
  } finally {
    await pause(200);
    fs.rmSync(temp, { recursive: true, force: true });
  }
} else {
  const [hostRoot, temp] = process.argv.slice(-2);
  const hostVersion = JSON.parse(fs.readFileSync(path.join(hostRoot, 'package.json'), 'utf8')).version;
  const dist = path.join(hostRoot, 'dist');
  const workspaceDir = path.join(temp, 'workspace');
  fs.mkdirSync(workspaceDir, { recursive: true });
  const config = {
    agents: { defaults: { workspace: workspaceDir } },
    memory: { search: { provider: 'none' } },
    plugins: {
      allow: [pluginId, 'memory-core'],
      load: { paths: [path.join(temp, 'plugin')] },
      entries: { [pluginId]: { enabled: true, hooks: { allowPromptModification: true, allowConversationAccess: true }, config: {} } },
    },
    tools: { profile: 'coding', alsoAllow: [pluginId] },
  };
  fs.writeFileSync(process.env.OPENCLAW_CONFIG_PATH, JSON.stringify(config));

  const load = await hostExport(dist, 'loader-', 'loadOpenClawPlugins');
  const resolveTools = await hostExport(dist, ['tools-', 'plugin-tools-', 'resolve-'], 'resolvePluginTools');

  const registry = await load({ config, workspaceDir, cache: false });
  const plugin = registry.plugins.find((p) => p.id === pluginId);
  assert.equal(plugin?.status, 'loaded', JSON.stringify({ plugin, diagnostics: registry.diagnostics }));

  const tools = await resolveTools({ context: { config, workspaceDir, agentId: 'main', sessionKey: 'agent:main:main', sandboxed: false }, runtimeRegistry: registry, existingToolNames: new Set(), toolAllowlist: [pluginId] });
  const transitionTool = tools.find((t) => t.name === 'timeline_transition');
  const resolveTool = tools.find((t) => t.name === 'timeline_resolve');
  assert.ok(transitionTool && resolveTool, 'Missing timeline tools');

  const hooks = registry.typedHooks.filter((h) => h.pluginId === pluginId).map((h) => h.hookName);
  for (const h of ['before_prompt_build', 'agent_end', 'heartbeat_prompt_contribution', 'after_tool_call', 'message_received', 'message_sent']) {
    assert.ok(hooks.includes(h), `Missing typed hook ${h}: ${JSON.stringify(hooks)}`);
  }

  // Write via zero-LLM transition, reload plugin, verify openKeyedStoreV2 persistence & Stella-Selfie consumption
  const trRes = await transitionTool.execute('smoke-1', { location: '西湖茶室', action: '品龙井看书', activityMode: 'leisure', appearance: '浅色针织衫', lightingHint: '柔光窗景', estimatedDurationMinutes: 90 });
  assert.equal(JSON.parse(trRes.content[0].text).ok, true);

  const registry2 = await load({ config, workspaceDir, cache: false });
  const tools2 = await resolveTools({ context: { config, workspaceDir, agentId: 'main', sessionKey: 'agent:main:main', sandboxed: false }, runtimeRegistry: registry2, existingToolNames: new Set(), toolAllowlist: [pluginId] });
  const resolved = JSON.parse((await tools2.find((t) => t.name === 'timeline_resolve').execute('smoke-2', { query: '现在' })).content[0].text);
  assert.equal(resolved.ok, true);
  assert.equal(resolved.resolution_summary.llm_calls, 0);
  assert.ok(resolved.result.consumption.selfie_ready.location.includes('西湖茶室'));
  assert.equal(resolved.result.consumption.scene.lighting_hint, '柔光窗景');
  assert.equal(fs.existsSync(path.join(workspaceDir, 'memory')), false);
  assert.equal(fs.existsSync(path.join(workspaceDir, 'HEARTBEAT.md')), false);

  // Policy gate verification
  const blockedConfig = structuredClone(config);
  blockedConfig.plugins.entries[pluginId].hooks = { allowPromptModification: false, allowConversationAccess: false };
  const blocked = await load({ config: blockedConfig, workspaceDir, cache: false, activate: false });
  const blockedHooks = blocked.typedHooks.filter((h) => h.pluginId === pluginId).map((h) => h.hookName);
  assert.ok(!blockedHooks.includes('before_prompt_build') && !blockedHooks.includes('agent_end') && !blockedHooks.includes('heartbeat_prompt_contribution'));

  console.log(JSON.stringify({ host: hostVersion, node: process.versions.node, plugin: plugin.status, tools: tools.map((t) => t.name), hooks, persistenceAfterReload: 'passed', zeroLegacyFiles: 'passed', hookPolicyGates: 'passed' }));
  process.exit(0);
}
