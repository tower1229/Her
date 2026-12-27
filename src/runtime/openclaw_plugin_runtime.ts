import * as path from 'node:path';
import { prepareLifeWindow } from './life_window';
import { createPhotoBinding, photoGuidance } from './selfie';
import { formatTimestampInTimeZone } from '../lib/time-utils';
import { KeyedAsyncQueue, type AnyAgentTool, type OpenClawPluginApi } from 'openclaw/plugin-sdk/core';
import { isPrivateInbound } from '../engagement/contact_scope';
import { verifiedEpisode } from '../core/scene_city';
import { readInteractionPreferences } from '../engagement/interaction_preferences';
import { verifyHeartbeatRoute } from './heartbeat_route';
import { buildConversationStickinessFromMessages, extractMessageText, messageRole } from '../core/conversation_context';
import {
  buildDynamicTimelinePromptContext,
  buildSilentBackgroundNote,
  buildStaticTimelineSystemGuidance,
  shouldInjectDetailedTimelineContext,
} from '../core/prompt_context';
import {
  declineGreeting,
  handleTypedMessageReceived,
  handleTypedMessageSent,
  prepareProactiveHeartbeatContribution,
} from '../engagement/engagement_hooks';
import { TIMELINE_PLUGIN_ID, TIMELINE_PLUGIN_VERSION } from '../plugin_metadata';
import { timelineResolve, timelineResolveToolSpec, type TimelineResolveInput } from '../tools/timeline_resolve';
import { timelineTransition, timelineTransitionToolSpec, type TimelineTransitionInput } from '../tools/timeline_transition';
import { PERSONA_TURN_TOOLS, SKIP_EXTRACTION_TOOLS, runBackgroundExtraction } from './background_extractor';
import { handlePersonaLifecycleAfterToolCall } from './persona_lifecycle_hook';
import { createTimelineRuntime, resolveWorkspaceDir, type TimelineRuntime } from './timeline_scope';

export { resolveRuntimeConfig, resolveWorkspaceDir, type TimelineV3RuntimeConfig } from './timeline_scope';

function wrapToolPayload(payload: unknown) {
  return {
    content: [{ type: 'text' as const, text: JSON.stringify(payload, null, 2) }],
    details: payload,
  };
}

function registerTools(api: OpenClawPluginApi, runtime: TimelineRuntime): void {
  const { scope } = runtime;
  const photos = createPhotoBinding(api, runtime);
  api.registerTool(ctx => ({
    label: timelineResolveToolSpec.name,
    name: timelineResolveToolSpec.name,
    description: timelineResolveToolSpec.description,
    parameters: timelineResolveToolSpec.inputSchema as AnyAgentTool['parameters'],
    outputSchema: timelineResolveToolSpec.outputSchema,
    async execute(_callId: string, params: unknown) {
      return wrapToolPayload(await timelineResolve((params ?? {}) as TimelineResolveInput, scope(ctx)));
    },
  }));

  api.registerTool(ctx => ({
    label: timelineTransitionToolSpec.name,
    catalogMode: 'direct-only',
    name: timelineTransitionToolSpec.name,
    description: timelineTransitionToolSpec.description,
    parameters: timelineTransitionToolSpec.inputSchema as AnyAgentTool['parameters'],
    outputSchema: timelineTransitionToolSpec.outputSchema,
    async execute(_callId: string, params: unknown) {
      const result = await timelineTransition((params ?? {}) as TimelineTransitionInput, scope(ctx));
      photos?.record(ctx, result);
      return wrapToolPayload(result);
    },
  }));
}

function registerMemory(api: OpenClawPluginApi, { scope, config }: TimelineRuntime): void {
  if (typeof api.registerMemoryPromptSupplement === 'function') {
    api.registerMemoryPromptSupplement(() => [
      `Timeline v3: Recent ${config.promptTimelineLookbackHours}h lived events and active scene anchors are injected automatically; use timeline_resolve for older history, and timeline_transition for explicit state changes.`,
    ]);
  }

  if (typeof api.registerMemoryCorpusSupplement === 'function') {
    api.registerMemoryCorpusSupplement({
      async search(params) {
        const { query, maxResults = 5 } = params;
        const { store } = scope(params);
        const hits = await store.queryEvents({ keyword: query, limit: maxResults });
        return hits.map((evt) => ({
          corpus: TIMELINE_PLUGIN_ID,
          path: `timeline/${evt.event_id}`,
          id: evt.event_id,
          title: `${evt.timestamp} @ ${evt.location}`,
          kind: 'timeline_episode',
          score: 0.9,
          snippet: `[${evt.timestamp}] @ ${evt.location}: ${evt.action} (${evt.appearance})`,
          updatedAt: evt.timestamp,
        }));
      },
      async get(params) {
        const { lookup } = params;
        const { store } = scope(params);
        const id = String(lookup || '').replace(/^timeline\//, '');
        const evt = await store.getEventById(id);
        if (!evt) return null;
        const content = JSON.stringify(evt, null, 2);
        return {
          corpus: TIMELINE_PLUGIN_ID,
          path: `timeline/${evt.event_id}`,
          id: evt.event_id,
          title: `${evt.timestamp} @ ${evt.location}`,
          kind: 'timeline_episode',
          content,
          fromLine: 1,
          lineCount: content.split('\n').length,
          updatedAt: evt.timestamp,
        };
      },
    });
  }

  if (typeof api.session?.state?.registerSessionExtension === 'function') {
    api.session.state.registerSessionExtension({
      namespace: 'timeline_active',
      description: 'Active lived scene projection owned by stella-timeline-plugin v3.',
    });
  }
}

function registerStatusCommand(api: OpenClawPluginApi, { scope }: TimelineRuntime): void {
  if (typeof api.registerCommand === 'function') {
    api.registerCommand({
      name: 'timeline',
      description: 'Inspect current Timeline v3 active state and recent event count without invoking an LLM.',
      handler: async (ctx) => {
        const { store, currentTime, lookbackHours } = scope(ctx);
        const { now } = await currentTime();
        const win = await store.listRecentWindow(now, lookbackHours);
        return {
          text: JSON.stringify({
            plugin: TIMELINE_PLUGIN_ID,
            version: TIMELINE_PLUGIN_VERSION,
            now,
            active_instant: win.activeInstant
              ? { event_id: win.activeInstant.event_id, location: win.activeInstant.location, action: win.activeInstant.action, appearance: win.activeInstant.appearance }
              : null,
            active_macro: win.activeMacro
              ? { event_id: win.activeMacro.event_id, location: win.activeMacro.location, action: win.activeMacro.action }
              : null,
            recent_count: win.recentEvents.length,
          }, null, 2),
        };
      },
    });
  }
}

function registerPromptContext(api: OpenClawPluginApi, { scope, config }: TimelineRuntime): void {
  api.on('before_prompt_build', async (event, ctx) => {
    if (!config.enablePromptTimelineContext) return;
    try {
      const { store, personaContext, currentTime, lookbackHours } = scope(ctx);
      const { contract } = await personaContext();
      const anchor = await currentTime();
      const window = await prepareLifeWindow(store, anchor, contract, lookbackHours,
        !ctx.hookInvocation?.cacheOnly && ctx.trigger === 'user');
      const local = (window.activeInstant ?? window.activeMacro)?.timezone;
      const { now, timezone } = local ? formatTimestampInTimeZone(new Date(anchor.now), local) : anchor;
      const messages = event.messages ?? [];
      const prompt = event.prompt?.trim() || extractMessageText(messages.findLast(msg => messageRole(msg) === 'user'));
      const guidance = buildStaticTimelineSystemGuidance() + photoGuidance(api);
      if (!shouldInjectDetailedTimelineContext(prompt)) {
        const note = buildSilentBackgroundNote(window.activeInstant, window.activeMacro);
        return { prependSystemContext: note ? guidance + '\n' + note : guidance };
      }
      return {
        prependSystemContext: guidance,
        prependContext: buildDynamicTimelinePromptContext({
          nowIso: now, timezone,
          activeInstant: window.activeInstant,
          activeMacro: window.activeMacro,
          recentEvents: window.recentEvents,
          persona: contract,
          conversation: buildConversationStickinessFromMessages(messages, now, 10),
        }),
      };
    } catch {
      api.logger?.warn?.('Timeline prompt context unavailable.');
      return { prependSystemContext: 'Timeline unavailable. If this turn depends on it, report the failure instead of claiming a new scene or arrival.' };
    }
  }, { priority: 0 });
}

// No transcript, provider response, file path or arbitrary exception text in host logs.
function extractionFailure(error: unknown): string {
  const message = error instanceof Error ? error.message : '';
  if (/timeout|timed out|abort/i.test(message)) return 'timeout';
  if (/401|403|unauthorized|forbidden|permission/i.test(message)) return 'access_denied';
  if (/429|rate limit/i.test(message)) return 'rate_limit';
  if (/json/i.test(message)) return 'invalid_json';
  if (/llm\.complete/i.test(message)) return 'model_unavailable';
  if (/agent context|workspace/i.test(message)) return 'invalid_scope';
  if (/store|sqlite|retained/i.test(message)) return 'storage';
  return 'unknown';
}

function registerExtraction(api: OpenClawPluginApi, { scope, config }: TimelineRuntime, skipExtractionRuns: Set<string>): void {
  const queue = new KeyedAsyncQueue();
  api.on('agent_end', async (event, ctx) => {
    const runId = event.runId || ctx.runId;
    if (runId && skipExtractionRuns.delete(runId)) return;
    if (!config.enableAsyncExtraction || !event?.success) return;
    try {
      const invocation = scope(ctx);
      const queueKey = invocation.partition + (ctx.sessionKey || 'default');
      // OpenClaw closes the side-effect scope on return, so await queued state operations.
      await queue.enqueue(queueKey, async () => {
        const result = await runBackgroundExtraction({
          messages: event.messages ?? [], agentId: invocation.agentId, sessionKey: ctx.sessionKey,
        }, invocation);
        const reason = result.reason.split(':', 1)[0];
        api.logger?.info?.(`timeline agent_end extract: extracted=${result.extracted} written=${result.written} reason=${reason}`);
      });
    } catch (error) {
      api.logger?.warn?.('Timeline background extraction failed: ' + extractionFailure(error));
    }
  });
}

function registerGreetings(api: OpenClawPluginApi, { scope }: TimelineRuntime): void {
  const bound = ({ workspaceDir, agentId }: ReturnType<typeof scope>) => {
    const configured = Object.keys(api.config?.agents?.entries ?? {});
    return (configured.length ? configured.includes(agentId) : agentId === 'main') &&
      !path.relative(resolveWorkspaceDir(api, { agentId }), workspaceDir);
  };
  api.on('heartbeat_prompt_contribution', async (event, ctx) => {
    const greeting = api.pluginConfig?.proactiveGreeting as { enabled?: boolean; agentId?: string } | undefined;
    if (greeting?.enabled !== true) return;
    const selected = greeting.agentId?.trim().toLowerCase();
    if (!selected && Object.keys(api.config?.agents?.entries ?? {}).length > 1) {
      api.logger?.warn?.('Select proactiveGreeting.agentId before using greetings in a multi-agent installation.');
      return;
    }
    let invocation: ReturnType<typeof scope>;
    let targetFingerprint: string | undefined;
    try {
      invocation = scope(ctx, event);
      const { workspaceDir, agentId } = invocation;
      if (selected && selected !== agentId) return;
      if (!bound(invocation)) return declineGreeting('scope_unavailable');
      targetFingerprint = await verifyHeartbeatRoute(agentId, workspaceDir, event, ctx, api.config.commands?.ownerAllowFrom);
      if (!targetFingerprint) return declineGreeting('scope_unavailable');
      ctx.hookInvocation?.assertActive();
    } catch {
      api.logger?.warn?.('Timeline greeting skipped because the agent or workspace could not be verified.');
      return declineGreeting('scope_unavailable');
    }
    const { workspaceDir, store, currentTime, personaContext, greetingDeps } = invocation;
    return prepareProactiveHeartbeatContribution(
      {
        workspaceDir, targetFingerprint, sessionKey: ctx.sessionKey || event.sessionKey, runId: ctx.runId,
        channel: ctx.channel, channelId: ctx.channelId, accountId: ctx.accountId, chatId: ctx.chatId,
      },
      {
        ...greetingDeps(),
        readPreferences: () => {
          ctx.hookInvocation?.assertActive();
          if (ctx.memoryAudience) ctx.assertMemoryAudienceCurrent?.();
          return readInteractionPreferences(workspaceDir);
        },
        onUnavailable: () => api.logger?.warn?.('Timeline greeting skipped because state or preferences could not be verified.'),
        activeTimelineEvent: async () => {
          const { now } = await currentTime();
          const window = await store.listRecentWindow(now, 24);
          const active = window.activeInstant ?? window.activeMacro;
          return active && verifiedEpisode(active);
        },
        personaContract: async () => {
          const { contract, trace } = await personaContext();
          if (trace.source_kind === 'persona_profile') return contract;
          return { ...contract, soul: { ...contract.soul, closeness_preference: undefined } };
        },
      },
    );
  });

  api.on('message_received', async (event, ctx) => {
    const invocation = scope(ctx, event);
    if (!bound(invocation) || !isPrivateInbound(event, ctx)) return;
    const result = await handleTypedMessageReceived(event, ctx, invocation.greetingDeps());
    if (result.contact_pause?.kind === 'until_confirmed' && result.last_error?.code === 'contact_timezone_unconfirmed' &&
        result.last_user_message_at === result.last_error.ts) {
      api.logger?.warn?.('Timeline contact is paused pending explicit confirmation. Check the recipient timezone.');
    }
  });

  api.on('message_sent', async (event, ctx) => {
    const invocation = scope(ctx, event);
    if (bound(invocation)) await handleTypedMessageSent(event, ctx, invocation.greetingDeps());
  });
}

function registerToolEffects(api: OpenClawPluginApi, { scope }: TimelineRuntime, skipExtractionRuns: Set<string>): void {
  api.on(
    'after_tool_call',
    async (event, ctx) => {
      // Code mode may omit nested tool calls from agent_end messages.
      // Keep only bounded run IDs, never a session-wide suspension.
      if (!SKIP_EXTRACTION_TOOLS.includes(event.toolName)) return;
      const runId = event.runId || ctx.runId;
      if (runId) {
        skipExtractionRuns.add(runId);
        if (skipExtractionRuns.size > 512) {
          const oldest = skipExtractionRuns.values().next().value;
          if (oldest) skipExtractionRuns.delete(oldest);
        }
      }
      if (!PERSONA_TURN_TOOLS.some(name => name === event.toolName) || event.toolName === 'persona_interview_advance') return;
      try {
        const { workspaceDir, agentId, store } = scope(ctx);
        const res = await handlePersonaLifecycleAfterToolCall({
          event,
          agentId,
          workspaceDir,
          eventStore: store,
        });
        if (res.handled) {
          api.logger?.info?.(
            `timeline persona lifecycle hook: reason=${res.reason} eventId=${res.eventId}`,
          );
        }
      } catch {
        api.logger?.warn?.('Timeline persona lifecycle hook failed.');
      }
    },
    { matcher: SKIP_EXTRACTION_TOOLS },
  );
}

export function registerTimelineV3Plugin(api: OpenClawPluginApi): void {
  const runtime = createTimelineRuntime(api);
  registerTools(api, runtime);
  registerMemory(api, runtime);
  registerStatusCommand(api, runtime);
  registerPromptContext(api, runtime);
  const skipExtractionRuns = new Set<string>();
  registerExtraction(api, runtime, skipExtractionRuns);
  registerGreetings(api, runtime);
  registerToolEffects(api, runtime, skipExtractionRuns);
}
