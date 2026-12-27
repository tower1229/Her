// Test-only persistent client. All state and credentials come from the
// isolated child environment; only the public SDK export is imported.
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { setTimeout as pause } from 'node:timers/promises';

const require = createRequire(path.join(process.env.OPENCLAW_PACKAGE_ROOT, 'package.json'));
const { GatewayClient } = await import(pathToFileURL(require.resolve('openclaw/plugin-sdk/gateway-runtime')).href);
const chats = new Map();
const [deviceIdentity] = process.argv.includes('--paired') ? await once(process, 'message') : [];
const client = new GatewayClient({
  deviceIdentity,
  url: process.env.HER_LIVE_GATEWAY_URL,
  token: process.env.OPENCLAW_GATEWAY_TOKEN,
  clientName: 'cli', mode: 'cli', role: 'operator',
  scopes: ['operator.admin'],
  onHelloOk: () => process.send({ ready: true }),
  onEvent: ({ event, payload }) => {
    if (event === 'chat' && ['final', 'aborted', 'error'].includes(payload?.state)) {
      const { runId, state, sessionKey } = payload;
      chats.set(runId, { runId, state, sessionKey });
    }
  },
  onConnectError: () => process.send({ error: 'Gateway connection failed' }),
});
client.start();

// The parent sends one turn at a time. A terminal event may race the RPC response.
process.on('message', async ({ sessionKey, message, admissionMs, terminalMs }) => {
  try {
    const admission = await client.request('chat.send', {
      sessionKey, message, idempotencyKey: randomUUID(),
    }, { timeoutMs: admissionMs });
    const id = admission?.runId;
    if (!id) return process.send({ error: 'Missing chat admission ID' });
    const deadline = Date.now() + terminalMs;
    while (!chats.has(id) && Date.now() < deadline) await pause(100);
    process.send(chats.get(id) ?? { error: 'No terminal event for admitted chat' });
    chats.delete(id);
  } catch {
    process.send({ error: 'Gateway chat.send failed' });
  }
});
process.on('disconnect', async () => {
  await client.stopAndWait({ timeoutMs: 3000 });
  process.exit();
});
