// Test-only peer on either side of published-scenes.v1. No production plugin imports.
const fs = require('node:fs');
const crypto = require('node:crypto');
const registry = globalThis[Symbol.for('openclaw.ecosystem.published-scenes.v1')] ??= new Map();
const id = crypto.randomUUID();
const observation = {
  event_id: 'other-1', timestamp: '2026-12-01T15:26:00.000Z', observed_at: '2026-12-01T15:27:15.000Z',
  activity: '在窗边叠纸鹤', timezone: 'UTC',
};
const json = details => ({ details, content: [{ type: 'text', text: JSON.stringify(details) }] });

function scope(ctx) {
  ctx.assertInvocationCurrent();
  if (ctx.senderIsOwner !== true || ctx.messageChannel !== 'webchat' || !ctx.runId ||
      ctx.sessionKey !== 'agent:main:main' || !ctx.requesterSenderId) throw Error('Test scope unavailable');
  const real = fs.realpathSync.native(ctx.workspaceDir);
  return { agentId: ctx.agentId, sessionKey: ctx.sessionKey, sessionId: ctx.sessionId, runId: ctx.runId,
    workspace: process.platform === 'win32' ? real.toLowerCase() : real, sender: ctx.requesterSenderId,
    channel: ctx.messageChannel, account: ctx.agentAccountId ?? '' };
}

module.exports = {
  id: 'witness-test',
  register(api) {
    const views = new Map();
    const name = api.pluginConfig.reader ? 'diary_observation' : 'witness_view';
    if (!api.pluginConfig.reader) {
      registry.set(id, {
        readTool: name,
        async resolvePublished(ref, invocation) {
          const view = views.get(ref);
          if (!view || view.expires <= Date.now() || Object.keys(view.scope).some(k => view.scope[k] !== invocation[k])) {
            return { ok: false, code: 'expired' };
          }
          return { ok: true, kind: view.kind, scene: { ...observation } };
        },
      });
      api.lifecycle?.registerRuntimeLifecycle?.({ id: 'isolate-witness',
        dispose() { registry.delete(id); views.clear(); } });
    }
    const fields = api.pluginConfig.reader ? { ref: { type: 'string' } } :
      { original: { type: 'string' }, instant: { type: 'string' } };
    api.registerTool({ contextVersion: 2, create(ctx) {
      return {
        name, label: name, description: 'Read one public observation. Use original and instant to revisit an exact observation.',
        catalogMode: 'direct-only', parameters: { type: 'object', additionalProperties: false, properties: fields },
        async execute(_call, args) {
          const current = scope(ctx);
          if (api.pluginConfig.reader) {
            const source = registry.get(args.ref.split('.')[0]);
            const view = await source?.resolvePublished(args.ref, current);
            return json({ ok: !!view?.ok, activity: view?.scene?.activity });
          }
          const kind = Object.keys(args).length ? 'history' : 'current';
          if (kind === 'history' && (args.original !== observation.event_id || args.instant !== observation.observed_at)) {
            return json({ ok: false });
          }
          const scene_ref = id + '.' + crypto.randomUUID();
          views.set(scene_ref, { scope: current, expires: Date.now() + 90_000, kind });
          return json({ ok: true, kind, scene_ref, scene: observation });
        },
      };
    } }, { name });
  },
};
