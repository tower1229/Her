import assert from 'node:assert/strict';
import { fork, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { startMockOpenAiServer } from './mock-openai.mjs';

// Allow a full host turn after admission, plus time to receive its terminal event.
const turnTimeoutSeconds = 60;
const admissionMs = 60_000;
const terminalMs = turnTimeoutSeconds * 1000 + 10_000;

async function localPort() {
  const server = net.createServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address();
  await new Promise(resolve => server.close(resolve));
  return port;
}

function prepareGateway({ temp, nodeBin, port, pluginRoot, pluginId, mockServer, configure }) {
  const workspace = path.join(temp, 'workspace');
  const stateDir = path.join(temp, 'state');
  const configPath = path.join(temp, 'openclaw.json');
  const gatewayLogPath = path.join(temp, 'gateway.log');
  const token = randomUUID();
  fs.mkdirSync(path.join(workspace, 'persona'), { recursive: true });
  fs.mkdirSync(stateDir, { recursive: true });
  fs.writeFileSync(
    path.join(workspace, 'persona', 'PERSONA_PROFILE.md'),
    '# PERSONA_PROFILE\n\n## Meta\n- schema_version: 1.0\n- home_city: 上海\n- home_timezone: Asia/Shanghai\n\n## Soul\n- temperament: quiet\n- emotional_style: gentle\n\n## Daily Rhythm Tendencies\n- world_rhythm_constraints: {"exercise":{"start":"00:00","end":"23:59"}}\n',
    'utf8',
  );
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
    agents: { defaults: { workspace, model: { primary: 'mock-openai/mock-main', fallbacks: [] }, thinkingDefault: 'off', timeoutSeconds: turnTimeoutSeconds }, entries: { main: {} } },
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
    logging: { level: 'warn', consoleLevel: 'warn', file: gatewayLogPath },
  };
  const env = { ...process.env };
  const existingPath = env.Path || env.PATH || '';
  delete env.Path;
  delete env.PATH;
  env.PATH = `${path.dirname(nodeBin)}${path.delimiter}${existingPath}`;
  env.OPENCLAW_STATE_DIR = stateDir;
  env.OPENCLAW_CONFIG_PATH = configPath;
  env.OPENCLAW_HOME = temp;
  env.OPENCLAW_GATEWAY_TOKEN = token;
  configure?.(config, env);
  fs.writeFileSync(configPath, JSON.stringify(config, null, 2));
  return { workspace, env, token };
}

async function stopChild(child, name) {
  if (!child?.pid || child.exitCode !== null || child.signalCode !== null) return;
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => child.kill('SIGKILL'), 15_000);
    const deadline = setTimeout(() => reject(new Error(name + ' did not exit')), 20_000);
    // These children have no piped stdio. IPC shutdown and process exit are independent.
    child.once('exit', () => { clearTimeout(timer); clearTimeout(deadline); resolve(); });
    if (child.connected) child.disconnect();
    else child.kill();
  });
}

// Capture only operational status. Gateway output may include private paths or credentials.
async function waitForGateway(port, signal) {
  const deadline = Date.now() + 120_000;
  let status = 'not reachable';
  while (Date.now() < deadline) {
    signal.throwIfAborted();
    try {
      const response = await fetch(`http://127.0.0.1:${port}/healthz`, {
        signal: AbortSignal.any([signal, AbortSignal.timeout(1000)]),
      });
      await response.body?.cancel();
      if (response.ok) return;
      status = 'HTTP ' + response.status;
    } catch (error) {
      signal.throwIfAborted();
      status = error.cause?.code ?? error.name;
    }
    await pause(500);
  }
  throw new Error('Gateway startup timed out: ' + status);
}

function watch(child, name, lifetime) {
  child.once('error', error => lifetime.abort(error));
  child.once('exit', (code, signal) => lifetime.abort(new Error(name + ' exited: ' + (code ?? signal))));
  return child;
}

async function receive(client, lifetime, timeout) {
  const signal = AbortSignal.any([lifetime, AbortSignal.timeout(timeout)]);
  const [response] = await once(client, 'message', { signal }).catch(error => {
    throw signal.reason ?? error;
  });
  if (response.error) throw new Error(response.error);
  return response;
}

async function invokeTool(port, token, tool, args, sessionKey) {
  for (let i = 0; i < 30; i += 1) {
    const resp = await fetch(`http://127.0.0.1:${port}/tools/invoke`, {
      method: 'POST', signal: AbortSignal.timeout(15_000),
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ tool, args, sessionKey }),
    });
    const body = await resp.json();
    if (body?.error?.type === 'unavailable' && i < 29) { await pause(500); continue; }
    assert.ok(resp.ok && body.ok, JSON.stringify(body));
    return body.result.details || JSON.parse(body.result.content[0].text);
  }
  throw new Error(`Tool ${tool} unavailable`);
}

async function send(client, signal, sessionKey, message) {
  signal.throwIfAborted();
  client.send({ sessionKey, message, admissionMs, terminalMs });
  const receipt = await receive(client, signal, admissionMs + terminalMs + 5_000);
  assert.equal(receipt.state, 'final');
  assert.equal(receipt.sessionKey, sessionKey);
  assert.ok(receipt.runId);
  return receipt.message;
}

async function checkConversation({ sendChat: chat, port, token, mockServer, workspace, clock }) {
  const sessionKey = 'agent:main:v3-smoke-' + randomUUID();
  const sendChat = message => chat(sessionKey, message);
  const resolve = args => invokeTool(port, token, 'timeline_resolve', args, sessionKey);

  // 1. Async extraction on agent_end + non-blocking + Stella-Selfie timeline_resolve("现在")
  await sendChat('刚忙完去干嘛了？');
  let selfieAnchor;
  for (let i = 0; i < 40; i += 1) {
    selfieAnchor = await resolve({ query: '现在', mode: 'read_only_fast' });
    if (selfieAnchor.result?.consumption?.selfie_ready?.location?.includes('家中阳台')) break;
    await pause(250);
  }
  assert.equal(selfieAnchor.ok, true, JSON.stringify(selfieAnchor));
  assert.equal(
    selfieAnchor.resolution_summary.llm_calls,
    0,
    JSON.stringify(selfieAnchor),
  );
  assert.ok(
    selfieAnchor.result?.consumption?.selfie_ready?.location?.includes('家中阳台'),
    JSON.stringify(selfieAnchor),
  );
  assert.equal(selfieAnchor.result.consumption.scene.lighting_hint, '暖橙色落日逆光');
  assert.equal(selfieAnchor.result.consumption.scene.daylight_phase, 'dusk');
  fs.writeFileSync(clock, '2026-12-30T18:05:00+08:00');
  const night = (await resolve({ mode: 'read_only_fast' })).result.consumption.scene;
  assert.equal(night.event_id, selfieAnchor.result.consumption.scene.event_id);
  assert.equal(night.daylight_phase, 'dark');
  assert.match(night.lighting_hint, /dark night outside/);

  // 2. Direct zero-tool answer via before_prompt_build using just-extracted balcony scene (TC-01.1)
  const reqBeforeDirect = mockServer.requests.length;
  await sendChat('你现在在干嘛？');
  const directMainReqs = mockServer.requests.slice(reqBeforeDirect).filter((r) => r.kind === 'main');
  assert.equal(directMainReqs.length, 1, 'Expected single main LLM call with zero tools');
  assert.deepEqual(directMainReqs[0].toolCalls, []);
  assert.ok(directMainReqs[0].systemText.includes('[TIMELINE_V3_GUIDANCE]'));
  assert.ok(directMainReqs[0].systemText.includes('Timeline v3:'));
  assert.ok(directMainReqs[0].rawUserText.includes('[TIMELINE_ACTIVE_SCENE]'));
  assert.ok(directMainReqs[0].rawUserText.includes('家中阳台'));
  assert.ok(directMainReqs[0].rawUserText.includes('lighting=' + night.lighting_hint));

  // 3. Explicit zero-LLM transition via chat tool call (TC-08.1)
  await sendChat('陪我出去散步吧');
  const afterTransition = await resolve({ query: '现在' });
  assert.ok(afterTransition.result.consumption.scene.location.includes('楼下公园'));

  // 4. Zero legacy files created in workspace (TC-12.4)
  assert.equal(fs.existsSync(path.join(workspace, 'HEARTBEAT.md')), false);
  assert.equal(fs.existsSync(path.join(workspace, 'memory')), false);

  const extractorReqs = mockServer.requests.filter((r) => r.kind === 'extractor');
  assert.ok(extractorReqs.length >= 1, 'Expected agent_end background extractor to call llm.complete');
  assert.deepEqual(extractorReqs[0].responseFormat, { type: 'json_object' });
  return { passed: true, extractorCalls: extractorReqs.length, totalRequests: mockServer.requests.length };
}

export async function runGatewayE2e(hostRoot, pluginRoot, nodeBin, pluginId, options = {}) {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'her-v3-e2e-'));
  const lifetime = new AbortController();
  let mockServer, gateway, client, failure;
  try {
    mockServer = await startMockOpenAiServer();
    const port = await localPort();
    const { workspace, env, token } = prepareGateway({ temp, nodeBin, port, pluginRoot, pluginId, mockServer, configure: options.configure });
    const args = [path.join(hostRoot, 'openclaw.mjs'), 'gateway', 'run', '--port', String(port), '--bind', 'loopback'];
    const windows = process.platform === 'win32';
    if (!options.verify) {
      env.HER_TEST_CLOCK = path.join(temp, 'clock');
      fs.writeFileSync(env.HER_TEST_CLOCK, '2026-12-30T17:45:00+08:00');
    }
    if (options.clock || !options.verify) args.unshift('--import', new URL('./interaction/test-clock.mjs', import.meta.url).href);
    if (windows) args.unshift('--import', new URL('./gateway-shutdown.mjs', import.meta.url).href);
    gateway = watch(spawn(nodeBin, args, {
      cwd: workspace, env, windowsHide: true, stdio: windows ? ['ignore', 'ignore', 'ignore', 'ipc'] : 'ignore',
    }), 'Gateway', lifetime);
    await waitForGateway(port, lifetime.signal);
    client = watch(fork(new URL('./live-gateway-client.mjs', import.meta.url), options.deviceIdentity ? ['--paired'] : [], {
      execPath: nodeBin, cwd: workspace, windowsHide: true, stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
      env: { ...env, OPENCLAW_PACKAGE_ROOT: hostRoot, HER_LIVE_GATEWAY_URL: 'ws://127.0.0.1:' + port },
    }), 'Chat client', lifetime);
    if (options.deviceIdentity) client.send(options.deviceIdentity);
    assert.equal((await receive(client, lifetime.signal, 30_000)).ready, true);
    const sendChat = async (key, message) => {
      const before = mockServer.requests.length;
      try {
        return await send(client, lifetime.signal, key, message);
      } catch (cause) {
        const requests = mockServer.requests.length - before;
        throw new Error('Gateway turn failed after ' + requests + ' local model requests', { cause });
      }
    };
    const history = async sessionKey => {
      client.send({ sessionKey, history: true });
      return (await receive(client, lifetime.signal, 30_000)).messages;
    };
    const invoke = (session, tool, args) => invokeTool(port, token, tool, args, session);
    return await (options.verify ?? checkConversation)({ sendChat, history, invoke, port, token, mockServer, workspace,
      clock: env.HER_TEST_CLOCK });
  } catch (error) {
    failure = error;
    throw error;
  } finally {
    const closed = await Promise.allSettled([stopChild(client, 'Chat client'), stopChild(gateway, 'Gateway'), mockServer?.close()]);
    const errors = closed.filter(result => result.status === 'rejected').map(result => result.reason);
    if (errors.length) {
      if (failure) errors.unshift(failure);
      throw new AggregateError(errors, 'Gateway probe cleanup failed');
    }
    fs.rmSync(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}
