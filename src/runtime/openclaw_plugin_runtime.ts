import { KeyedAsyncQueue, type AnyAgentTool, type OpenClawPluginApi } from 'openclaw/plugin-sdk/core';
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
import { runBackgroundExtraction } from './background_extractor';
import { PERSONA_LIFECYCLE_TOOL_NAMES, handlePersonaLifecycleAfterToolCall } from './persona_lifecycle_hook';
import { createTimelineRuntime, type TimelineRuntime } from './timeline_scope';

export { resolveRuntimeConfig, resolveWorkspaceDir, type TimelineV3RuntimeConfig } from './timeline_scope';

function wrapToolPayload(payload: unknown) {
  return {
    content: [{ type: 'text' as const, text: JSON.stringify(payload, null, 2) }],
    details: payload,
  };
}

function registerTools(api: OpenClawPluginApi, { scope }: TimelineRuntime): void {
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
    name: timelineTransitionToolSpec.name,
    description: timelineTransitionToolSpec.description,
    parameters: timelineTransitionToolSpec.inputSchema as AnyAgentTool['parameters'],
    outputSchema: timelineTransitionToolSpec.outputSchema,
    async execute(_callId: string, params: unknown) {
      return wrapToolPayload(await timelineTransition((params ?? {}) as TimelineTransitionInput, scope(ctx)));
    },
  }));
}

function registerMemory(api: OpenClawPluginApi, { scope, config }: TimelineRuntime): void {
  if (typeof api.registerMemoryPromptSupplement === 'function') {
    api.registerMemoryPromptSupplement(() => [
      `Timeline v3: Recent ${config.promptTimelineLookbackHours}h lived events and active scene anchors are injected automatically; use timeline_resolve for older history or selfie visual anchors, and timeline_transition for explicit state changes.`,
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
      const { now, timezone } = await currentTime();
      const window = await store.listRecentWindow(now, lookbackHours);
      const messages = event.messages ?? [];
      const prompt = event.prompt?.trim() || extractMessageText(messages.findLast(msg => messageRole(msg) === 'user'));
      const guidance = buildStaticTimelineSystemGuidance();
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
      api.logger?.debug?.('Timeline prompt context unavailable.');
      return undefined;
    }
  }, { priority: 0 });
}

function registerExtraction(api: OpenClawPluginApi, { scope, config }: TimelineRuntime): void {
  const queue = new KeyedAsyncQueue();
  api.on('agent_end', async (event, ctx) => {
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
    } catch {
      api.logger?.warn?.('Timeline background extraction failed.');
    }
  });
}

function registerGreetings(api: OpenClawPluginApi, { scope }: TimelineRuntime): void {
  api.on('heartbeat_prompt_contribution', async (event, ctx) => {
    const greeting = api.pluginConfig?.proactiveGreeting as { enabled?: boolean; agentId?: string } | undefined;
    if (greeting?.enabled !== true) return;
    const selected = greeting.agentId?.trim().toLowerCase();
    if (!selected && Object.keys(api.config?.agents?.entries ?? {}).length > 1) {
      api.logger?.warn?.('Select proactiveGreeting.agentId before using greetings in a multi-agent installation.');
      return;
    }
    let invocation: ReturnType<typeof scope>;
    try {
      invocation = scope(ctx, event);
    } catch {
      api.logger?.warn?.('Timeline greeting skipped because the agent or workspace could not be verified.');
      return declineGreeting('scope_unavailable');
    }
    const { workspaceDir, agentId, store, currentTime, personaContext, greetingDeps } = invocation;
    if (selected && selected !== agentId) return;
    return prepareProactiveHeartbeatContribution(
      {
        workspaceDir, sessionKey: ctx.sessionKey || event.sessionKey, runId: ctx.runId,
        channel: ctx.channel, channelId: ctx.channelId, accountId: ctx.accountId, chatId: ctx.chatId,
      },
      {
        ...greetingDeps(),
        onUnavailable: () => api.logger?.warn?.('Timeline greeting skipped because state could not be verified.'),
        activeTimelineEvent: async () => {
          const { now } = await currentTime();
          const window = await store.listRecentWindow(now, 24);
          return window.activeInstant ?? window.activeMacro;
        },
        personaContract: async () => (await personaContext()).contract,
      },
    );
  });

  api.on('message_received', async (event, ctx) => {
    await handleTypedMessageReceived(event, ctx, scope(ctx, event).greetingDeps());
  });

  api.on('message_sent', async (event, ctx) => {
    await handleTypedMessageSent(event, ctx, scope(ctx, event).greetingDeps());
  });
}

function registerPersonaLifecycle(api: OpenClawPluginApi, { scope }: TimelineRuntime): void {
  api.on(
    'after_tool_call',
    async (event, ctx) => {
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
    { matcher: [...PERSONA_LIFECYCLE_TOOL_NAMES] },
  );
}

export function registerTimelineV3Plugin(api: OpenClawPluginApi): void {
  const runtime = createTimelineRuntime(api);
  registerTools(api, runtime);
  registerMemory(api, runtime);
  registerStatusCommand(api, runtime);
  registerPromptContext(api, runtime);
  registerExtraction(api, runtime);
  registerGreetings(api, runtime);
  registerPersonaLifecycle(api, runtime);
}
