import type { AnyAgentTool, OpenClawPluginApi } from 'openclaw/plugin-sdk/core';
import { timelineContext } from '../core/prompt_context';
import { timelineResolve, timelineResolveToolSpec } from '../tools/timeline_resolve';
import { timelineTransition, timelineTransitionToolSpec } from '../tools/timeline_transition';
import { createSceneProviderBridge } from './scene_provider_bridge';
import { privateInvocation, privateWebChat, supportedContext } from './scene_provider_protocol';
import { privateTurns } from './owner_turn';
import { TIMELINE_PLUGIN_ID } from '../plugin_metadata';
import { createTimelineRuntime } from './timeline_scope';

function reply(payload: unknown) {
  return { content: [{ type: 'text' as const, text: JSON.stringify(payload) }], details: payload };
}

// Only the WebChat display is bounded. The stored scene and timeline_resolve
// must keep the complete observation, including its human-readable summary.
function commandText(result: Awaited<ReturnType<typeof timelineResolve>> & { legacySnapshot?: string }) {
  const limit = 8_000;
  const full = JSON.stringify(result);
  if (full.length <= limit || !result.consumption || !('scene' in result.consumption)) return full;
  const { fact } = result.consumption;
  const compact = JSON.stringify({ ...result, current: undefined, consumption: { ...result.consumption, fact: { ...fact, summary: undefined } } });
  if (compact.length <= limit) return compact;
  return JSON.stringify({ ok: false, code: 'display_too_large', baseRevision: result.baseRevision,
    message: 'The current observation exceeds the WebChat display limit. It remains available through timeline_resolve.' });
}

function key(partition: string, sessionKey: string, sessionId: string, channel: string, sender: string, account = '') {
  return JSON.stringify([partition, sessionKey, sessionId, channel, sender, account]);
}


export function registerTimelinePlugin(api: OpenClawPluginApi) {
  const runtime = createTimelineRuntime(api);
  const publish = createSceneProviderBridge(api);
  const turns = privateTurns(api, runtime.config);
  const retired = ['proactiveGreeting', 'legacyEngagementRoot', 'enableAsyncExtraction',
    'lifeAgents', 'enablePromptTimelineContext', 'allowLegacyImport', 'allowPersonaInPrompt'];
  const obsolete = retired.filter(key => Object.hasOwn(runtime.config, key));
  if (obsolete.length) api.logger.warn('Timeline ignores retired settings: ' + obsolete.join(', '));

  for (const spec of [timelineResolveToolSpec, timelineTransitionToolSpec]) {
    api.registerTool({
      contextVersion: 2,
      create(ctx) {
        try {
          turns.observe(ctx);
          if (!supportedContext(ctx)) return null;
          if (ctx.agentId && ctx.workspaceDir) runtime.binding(ctx.agentId, ctx.workspaceDir);
        } catch { return null; }
        return {
          name: spec.name, label: spec.name, description: spec.description, catalogMode: 'direct-only',
          parameters: spec.inputSchema as AnyAgentTool['parameters'],
          async execute(callId: string, params: unknown, signal?: AbortSignal) {
            if (!params || typeof params !== 'object' || Array.isArray(params)) return reply({ ok: false, code: 'invalid_input' });
            const args = params as Record<string, unknown>;
            let invocation;
            try { invocation = privateInvocation(ctx, signal); }
            catch { return reply({ ok: false, code: 'private_owner_required' }); }
            const { agentId, sessionKey, sessionId, runId, workspace, sender, channel } = invocation;
            const assertCurrent = () => {
              const current = privateInvocation(ctx, signal);
              if (JSON.stringify(current) !== JSON.stringify(invocation)) throw new Error('Scope changed');
            };
            try {
              const writing = spec.name === 'timeline_transition';
              if (writing && !callId) return reply({ ok: false, code: 'missing_call' });
              const { store, persona, partition, check, checkBinding } = await runtime.scope(agentId, workspace, assertCurrent, writing);
              if (writing) {
                const binding = key(partition, sessionKey, sessionId, channel, sender, invocation.account);
                const result = await timelineTransition(args, store, {
                  now: Date.now(), operation: JSON.stringify([binding, runId, callId]),
                  run: JSON.stringify([binding, runId]), assertCurrent: check,
                });
                check();
                return reply(result);
              }
              const profile = Object.keys(args).length === 0 || args.kind === 'current' || args.mode === 'read_only_fast'
                ? await persona() : undefined;
              const result = await timelineResolve(args, store, Date.now(), profile?.should_constrain_generation ? profile.contract : undefined);
              check();
              const view = result.consumption;
              if (!view || !('scene' in view)) return reply(result);
              const scene_ref = publish(invocation, store, view.query.kind, view.scene, checkBinding);
              return reply({ ...result, ...(scene_ref && { scene_ref }) });
            } catch {
              return reply({ ok: false, code: 'unavailable',
                message: 'Timeline unavailable. Check existing facts before retrying a change.' });
            }
          },
        };
      },
    }, { name: spec.name });
  }

  api.registerCommand({
    name: 'timeline', acceptsArgs: true, requireAuth: true, requiredScopes: ['operator.write'],
    description: 'Inspect the private timeline or explicitly import legacy character material.',
    async handler(ctx) {
      const { agentId, sessionKey, sessionId, senderId, channel } = ctx;
      if (!ctx.isAuthorizedSender || ctx.senderIsOwner !== true || !ctx.assertOwnerCurrent || !agentId || !sessionKey || !sessionId ||
          ctx.messageThreadId != null || ctx.threadParentId != null ||
          !senderId || !privateWebChat(agentId, sessionKey, channel)) return { text: 'Private owner session required.' };
      const action = ctx.args?.trim();
      if (action && action !== 'import-legacy') return { text: 'Usage: /timeline [import-legacy]' };
      try {
        const { store, persona, importLegacy, check } = await runtime.scope(agentId, undefined, () => ctx.assertOwnerCurrent!(), !!action);
        if (action === 'import-legacy') {
          const data = await importLegacy();
          check();
          return { text: data?.trace.cache_status === 'written' || data?.trace.cache_status === 'hit'
            ? 'Legacy profile available.' : 'No snapshot updated. Check the legacy source, files and model.' };
        }
        const result = await timelineResolve({}, store, Date.now());
        const legacy = runtime.config.personaSource === 'legacy' ? await persona() : undefined;
        check();
        if (runtime.config.personaSource !== 'legacy') return { text: commandText(result) };
        const snapshot = legacy?.trace.cache_status === 'hit' ? 'available' : 'missing or invalid. Use /timeline import-legacy';
        return { text: commandText({ ...result, legacySnapshot: snapshot }) };
      } catch {
        return { text: 'Private timeline unavailable.' };
      }
    },
  });

  api.on('before_prompt_build', async (_, ctx) => {
    if (!ctx.agentId || !ctx.workspaceDir) return;
    const permitted = () => {
      const policy = api.config.plugins?.entries?.[TIMELINE_PLUGIN_ID]?.hooks;
      return policy?.allowPromptModification !== false && policy?.allowConversationAccess !== false && turns.check(ctx);
    };
    try {
      if (!permitted()) return;
      const access = await runtime.scope(ctx.agentId, ctx.workspaceDir, () => {
        if (!permitted()) throw new Error('Private context expired');
      });
      const profile = await access.persona();
      const context = await timelineContext(access.store, Date.now(), profile?.should_constrain_generation ? profile.contract : undefined);
      access.check();
      if (context) return { prependContext: context };
    } catch {
      api.logger.warn('Private timeline context unavailable. No background fallback.');
    }
    return;
  }, { requiresToolAuthority: true });
}
