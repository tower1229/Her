import assert from 'node:assert/strict';
import { fork, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { installArchives } from './plugin-package.mjs';
import { startMockOpenAiServer } from './mock-openai.mjs';

// Allow a full host turn after admission, plus time to receive its terminal event.
const turnTimeoutSeconds = 180;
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

function prepareGateway({ temp, nodeBin, port, hostRoot, archives, mockServer, configure }) {
  const workspace = path.join(temp, 'workspace');
  const stateDir = path.join(temp, 'state');
  const configPath = path.join(temp, 'openclaw.json');
  const gatewayLogPath = path.join(temp, 'gateway.log');
  const token = randomUUID();
  fs.mkdirSync(workspace, { recursive: true });
  fs.mkdirSync(stateDir, { recursive: true });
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
    update: { checkOnStart: false },
    cron: { enabled: false },
    agents: { defaults: { workspace, model: { primary: 'mock-openai/mock-main', fallbacks: [] }, thinkingDefault: 'off', timeoutSeconds: turnTimeoutSeconds }, entries: { main: {} } },
    tools: { profile: 'coding' },
    memory: { search: { provider: 'none' } },
    plugins: {
      allow: ['memory-core'],
      load: { paths: [] },
      entries: {
        'memory-core': { config: { dreaming: { enabled: false } } },
      },
    },
    logging: { level: 'debug', consoleLevel: 'warn', file: gatewayLogPath },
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
  env.OPENCLAW_SKIP_STARTUP_MODEL_PREWARM = '1';
  const entries = installArchives(hostRoot, nodeBin, env, archives);
  config.plugins.allow.push(...Object.keys(entries));
  Object.assign(config.plugins.entries, entries);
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
  const deadline = Date.now() + 180_000;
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

async function waitForRegistry(file, signal) {
  const deadline = Date.now() + 60_000;
  let settled;
  while (Date.now() < deadline) {
    signal.throwIfAborted();
    const logs = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
    const completed = /startup\.maintenance\.plugin-registry [0-9]/.test(logs);
    if (completed) {
      const last = Math.max(logs.lastIndexOf('plugins.reload'), logs.lastIndexOf('gateway/reload'));
      if (!settled || settled.last !== last) settled = { last, since: Date.now() };
      if (Date.now() - settled.since > 8000) return;
    }
    await pause(500, undefined, { signal });
  }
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
  assert.equal(receipt.state, 'final', receipt.diagnostic);
  assert.equal(receipt.sessionKey, sessionKey);
  assert.ok(receipt.runId);
  return receipt.message;
}

async function checkConversation({ sendChat, mockServer, workspace }) {
  const key = 'agent:main:main';
  const run = async (message, ...steps) => {
    const start = mockServer.requests.length;
    mockServer.actions.push(...steps);
    await sendChat(key, message);
    const calls = mockServer.requests.slice(start).filter(r => r.kind === 'main');
    assert.deepEqual(calls.flatMap(c => c.toolCalls), steps.map(x => x.name));
    assert.equal(calls.length, steps.length + 1);
    for (const step of steps) assert.ok(calls[0].available.includes(step.name), 'Missing ' + step.name);
    return calls.at(-1).responses.at(-1);
  };
  const read = { name: 'timeline_resolve', args: {} };
  const status = await sendChat(key, '/timeline');
  assert.match(JSON.stringify(status), /empty/);
  await run('An ordinary conversation without a tool.');
  const context = () => mockServer.requests.filter(r => r.kind === 'main').at(-1)?.lastUser ?? '';
  assert.ok(context().includes('Private fictional life context') && context().includes('"baseRevision":0'),
    'First private prompt lacked an empty timeline');
  assert.match(await run('Read only.', read), /"code":"empty"/);
  const action = '試穿手染的圍巾，又把它還給攤主。';
  const result = await run('Record an observation.', { name: 'timeline_transition', args: { baseRevision: 0, action } }, read);
  assert.ok(result.includes(action), 'Expected the exact action in the observed scene');
  assert.match(result, /"scene_ref":/);
  assert.doesNotMatch(result, /selfie_ready|framing_hint|inner_monologue/);
  const later = await run('Recall after another turn.', read);
  assert.match(later, /"baseRevision":1/);
  assert.ok(later.includes(action));
  assert.ok(context().includes('"baseRevision":1') && context().includes(action), 'Missing updated private prompt');
  assert.equal(fs.existsSync(path.join(workspace, 'HEARTBEAT.md')), false);
  assert.equal(fs.existsSync(path.join(workspace, 'memory')), false);
  const extra = mockServer.requests.filter(r => r.kind === 'auxiliary').length;
  assert.equal(extra, 0);
  return { passed: true, revision: 1, auxiliaryRequests: extra, totalRequests: mockServer.requests.length };
}

export async function runGatewayE2e(hostRoot, archives, nodeBin, options = {}) {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'her-v5-e2e-'));
  const lifetime = new AbortController();
  let mockServer, gateway, client, failure;
  try {
    mockServer = await startMockOpenAiServer(options.auxiliary);
    const port = await localPort();
    const { workspace, env, token } = prepareGateway({ temp, nodeBin, port, hostRoot, archives, mockServer, configure: options.configure });
    const args = [path.join(hostRoot, 'openclaw.mjs'), 'gateway', 'run', '--port', String(port), '--bind', 'loopback'];
    const windows = process.platform === 'win32';
    if (windows) args.unshift('--import', new URL('./gateway-shutdown.mjs', import.meta.url).href);
    gateway = watch(spawn(nodeBin, args, {
      cwd: workspace, env, windowsHide: true, stdio: windows ? ['ignore', 'ignore', 'ignore', 'ipc'] : 'ignore',
    }), 'Gateway', lifetime);
    await waitForGateway(port, lifetime.signal);
    // /healthz can precede the host's startup plugin registry refresh. A retired
    // command binding must never lead the harness to repeat an accepted action.
    await waitForRegistry(path.join(temp, 'gateway.log'), lifetime.signal);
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
      stateDir: env.OPENCLAW_STATE_DIR });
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
