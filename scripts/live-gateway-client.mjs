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
      const diagnostic = process.env.HER_SYNTHETIC_DIAGNOSTICS === '1' && state === 'error'
        ? String(payload.errorMessage ?? payload.error ?? 'No diagnostic').slice(0, 240) : undefined;
      if (payload.message || !chats.has(runId)) chats.set(runId, { runId, state, sessionKey, message: payload.message, diagnostic });
    }
  },
  onConnectError: () => process.send({ error: 'Gateway connection failed' }),
});
client.start();

// The parent sends one turn at a time. A terminal event may race the RPC response.
process.on('message', async ({ sessionKey, message, admissionMs, terminalMs, history }) => {
  try {
    if (history) {
      const result = await client.request('chat.history', { sessionKey, limit: 100 });
      process.send({ messages: result.messages });
      return;
    }
    const admission = await client.request('chat.send', {
      sessionKey, message, idempotencyKey: randomUUID(),
    }, { timeoutMs: admissionMs });
    const id = admission?.runId;
    if (!id) return process.send({ error: 'Missing chat admission ID' });
    const deadline = Date.now() + terminalMs;
    while (!chats.has(id) && Date.now() < deadline) await pause(100);
    // WebChat can emit an empty final before its managed-media final.
    // Let delivery finish before the next turn starts.
    const deliveryDeadline = Math.min(deadline, Date.now() + 10_000);
    while (!chats.get(id)?.message && Date.now() < deliveryDeadline) await pause(100);
    if (chats.has(id)) await pause(1400);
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
