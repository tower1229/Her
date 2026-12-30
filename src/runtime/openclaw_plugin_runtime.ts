import * as path from 'node:path';
import { prepareLifeWindow } from './life_window';
import { createSceneProviderBridge, normalizeWorkspaceScope } from './scene_provider_bridge';
import { observationIntent } from '../core/observation_intent';
import { formatTimestampInTimeZone } from '../lib/time-utils';
import { KeyedAsyncQueue, type AnyAgentTool, type OpenClawPluginApi } from 'openclaw/plugin-sdk/core';
import { isPrivateInbound } from '../engagement/contact_scope';
import { verifiedEpisode } from '../core/scene_city';
import { readInteractionPreferences } from '../engagement/interaction_preferences';
import { verifyHeartbeatRoute } from './heartbeat_route';
import { buildConversationStickinessFromMessages, extractMessageText, messageRole } from '../core/conversation_context';
import {
  classifyPersonaToolEffect,
  detectPersonaInterviewInMessages,
  isExplicitPersonaCancelPrompt,
  isPersonaInterviewActive,
  isPersonaInterviewRun,
} from '../core/persona_interview_guard';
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
  const bridge = createSceneProviderBridge(api, runtime);
  api.registerTool(ctx => {
    runtime.turns.requester(ctx);
    return {
      label: timelineResolveToolSpec.name,
      name: timelineResolveToolSpec.name,
      description: timelineResolveToolSpec.description,
      parameters: timelineResolveToolSpec.inputSchema as AnyAgentTool['parameters'],
      outputSchema: timelineResolveToolSpec.outputSchema,
      async execute(_callId: string, params: unknown) {
        const input = (params ?? {}) as TimelineResolveInput;
        const turn = runtime.turns.get(ctx.runId);
        const readOnly = turn?.observed || turn?.request?.photo || turn?.readOnly || turn?.pendingOperation;
        const query = readOnly && (!input.mode || input.mode === 'allow_generate') ? { ...input, mode: 'read_only' as const } : input;
        return wrapToolPayload(await timelineResolve(query, scope(ctx)));
      },
    };
  });

  api.registerTool(ctx => ({
    label: timelineTransitionToolSpec.name,
    catalogMode: 'direct-only',
    name: timelineTransitionToolSpec.name,
    description: timelineTransitionToolSpec.description,
    parameters: timelineTransitionToolSpec.inputSchema as AnyAgentTool['parameters'],
    outputSchema: timelineTransitionToolSpec.outputSchema,
    async execute(_callId: string, params: unknown) {
      bridge.beginTransition(ctx);
      const input = (params ?? {}) as TimelineTransitionInput;
      const commitOperation = input.operation && runtime.turns.beginOperation(ctx.runId);
      const result = await timelineTransition(input, {
        ...scope(ctx), requireOperation: Boolean(runtime.turns.get(ctx.runId)?.pendingOperation),
      });
      if (result.ok) commitOperation?.();
      bridge.recordTransition(ctx, result);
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

const MAX_TRACKED_INTERVIEW_SESSIONS = 256;
const INTERVIEW_SESSION_TTL_MS = 30 * 60_000;

function isSessionInterviewActive(sessions: Map<string, number>, sessionKey: string, nowMs: number): boolean {
  const updatedAt = sessions.get(sessionKey);
  if (updatedAt === undefined) return false;
  if (nowMs - updatedAt > INTERVIEW_SESSION_TTL_MS) {
    sessions.delete(sessionKey);
    return false;
  }
  return true;
}

function setBoundedInterviewSession(sessions: Map<string, number>, sessionKey: string, nowMs: number): void {
  sessions.delete(sessionKey);
  sessions.set(sessionKey, nowMs);
  if (sessions.size > MAX_TRACKED_INTERVIEW_SESSIONS) {
    const oldest = sessions.keys().next().value;
    if (oldest !== undefined) sessions.delete(oldest);
  }
}

function isPersonaPluginAllowed(api: OpenClawPluginApi): boolean {
  const pluginsCfg = api.config?.plugins;
  if (!pluginsCfg) return true;
  const entry = pluginsCfg.entries?.['persona-plugin'];
  if (entry?.enabled === false) return false;
  if (Array.isArray(pluginsCfg.allow) && pluginsCfg.allow.length > 0 && !pluginsCfg.allow.includes('persona-plugin')) {
    return false;
  }
  return true;
}

function skipExtraction(runs: Set<string>, runId?: string) {
  if (!runId) return;
  runs.add(runId);
  if (runs.size > 512) runs.delete(runs.values().next().value!);
}

function registerPromptContext(
  api: OpenClawPluginApi,
  { scope, config, turns, observer }: TimelineRuntime,
  activeInterviewSessions: Map<string, number>,
  skipExtractionRuns: Set<string>,
): void {
  api.on('before_prompt_build', async (event, ctx) => {
    const messages = event.messages ?? [];
    const request = event.currentUserMessage ?? event.prompt ?? '';
    const prompt = event.currentUserMessage?.trim() ?? (event.prompt?.trim() || extractMessageText(messages.findLast(msg => messageRole(msg) === 'user')));
    const sessionKey = ctx.sessionKey?.trim();
    const nowMs = Date.now();
    const transcriptSignal = detectPersonaInterviewInMessages(messages);
    const sessionActive = sessionKey ? isSessionInterviewActive(activeInterviewSessions, sessionKey, nowMs) : false;
    // Prompt text triggers single-turn suppression ONLY when persona-plugin is allowed,
    // and NEVER persists into activeInterviewSessions (only real tool effects persist).
    const personaEnabled = isPersonaPluginAllowed(api);
    const active = (personaEnabled && isPersonaInterviewRun(ctx.runId)) || isPersonaInterviewActive({
      prompt,
      messages,
      sessionActive,
      allowPromptTrigger: personaEnabled,
    });
    if (sessionKey) {
      if (isExplicitPersonaCancelPrompt(prompt) || transcriptSignal === false) {
        activeInterviewSessions.delete(sessionKey);
      } else if (transcriptSignal === true) {
        setBoundedInterviewSession(activeInterviewSessions, sessionKey, nowMs);
      }
    }
    if (active) {
      turns.suspend(ctx.runId);
      skipExtraction(skipExtractionRuns, ctx.runId);
      return;
    }
    try {
      const deps = scope(ctx);
      const intent = observationIntent(request);
      const workspace = normalizeWorkspaceScope(deps.workspaceDir);
      const bound = workspace === normalizeWorkspaceScope(resolveWorkspaceDir(api, { agentId: deps.agentId }));
      if (!bound) turns.end(ctx.runId);
      const turn = bound ? turns.authorize(ctx, workspace, intent.photoNow, event.currentUserMessageId) : undefined;
      if (turn) turn.readOnly = intent.readOnly || intent.picture;
      const requestBinding = turn?.request;
      if (intent.current || intent.picture || intent.readOnly) skipExtraction(skipExtractionRuns, ctx.runId);
      if (!config.enablePromptTimelineContext) return;
      const assertActive = () => {
        ctx.hookInvocation?.assertActive();
        ctx.assertMemoryAudienceCurrent?.();
        if (turn && (turns.get(ctx.runId)?.request !== requestBinding || turn.owner === false)) {
          throw new Error('Stale observation turn');
        }
      };
      const observe = turn && intent.current && !turn.observed && !turn.pendingOperation;
      if (observe) turn.observed = {};
      const current = observe ? await observer.observe(deps, { assertActive, signal: ctx.hookInvocation?.signal }) : undefined;
      const { contract } = current ?? await deps.personaContext();
      const anchor = current?.anchor ?? await deps.currentTime();
      const window = current?.window ?? await prepareLifeWindow(deps.store, anchor, contract, deps.lookbackHours,
        Boolean(turn && !intent.picture && !intent.readOnly && !turn.observed), assertActive);
      if (current && turn) {
        turn.observed = { at: anchor.now, eventId: (window.activeInstant ?? window.activeMacro)?.event_id };
      }
      const local = (window.activeInstant ?? window.activeMacro)?.timezone;
      const { now, timezone } = local ? formatTimestampInTimeZone(new Date(anchor.now), local) : anchor;
      const guidance = buildStaticTimelineSystemGuidance();
      if (!intent.current && !shouldInjectDetailedTimelineContext(prompt)) {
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
      return { prependSystemContext: 'Timeline unavailable. If this turn depends on it, acknowledge uncertainty briefly in character. Do not mention internal tools or timelines, invent details, or claim a new scene or arrival.' };
    }
  }, { priority: 0 });
}

// No transcript, provider response, file path or arbitrary exception text in host logs.
function extractionFailure(error: unknown): string {
  const message = error instanceof Error ? error.message : '';
  if (/timeout|timed out|abort/i.test(message)) return 'timeout';
  if (/401|403|unauthorized|forbidden|permission/i.test(message)) return 'access_denied';
  if (/429|rate limit/i.test(message)) return 'rate_limit';
  if (/empty text|econnreset|fetch failed|socket|network|epipe|econnrefused/i.test(message)) return 'transport_error';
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
      { workspaceDir, sessionKey: ctx.sessionKey, runId: ctx.runId, channel: ctx.channel, channelId: ctx.channelId,
        accountId: ctx.accountId, chatId: ctx.chatId, targetFingerprint },
      {
        ...greetingDeps(),
        readPreferences: () => readInteractionPreferences(workspaceDir),
        activeTimelineEvent: async () => {
          const { now } = await currentTime();
          const win = await store.listRecentWindow(now, 72);
          return win.activeInstant ? verifiedEpisode(win.activeInstant) : null;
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

function registerToolEffects(
  api: OpenClawPluginApi,
  { scope }: TimelineRuntime,
  skipExtractionRuns: Set<string>,
  activeInterviewSessions: Map<string, number>,
): void {
  api.on(
    'after_tool_call',
    async (event, ctx) => {
      // Code mode may omit nested tool calls from agent_end messages.
      // Keep only bounded run IDs, never a session-wide suspension.
      if (!SKIP_EXTRACTION_TOOLS.includes(event.toolName)) return;
      const runId = event.runId || ctx.runId;
      skipExtraction(skipExtractionRuns, runId);
      const sessionKey = ctx.sessionKey?.trim();
      if (sessionKey) {
        const effect = classifyPersonaToolEffect(event.toolName, event.result);
        if (effect === 'active') {
          setBoundedInterviewSession(activeInterviewSessions, sessionKey, Date.now());
        } else if (effect === 'inactive') {
          activeInterviewSessions.delete(sessionKey);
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
  const activeInterviewSessions = new Map<string, number>();
  registerTools(api, runtime);
  registerMemory(api, runtime);
  registerStatusCommand(api, runtime);
  const skipExtractionRuns = new Set<string>();
  registerPromptContext(api, runtime, activeInterviewSessions, skipExtractionRuns);
  registerExtraction(api, runtime, skipExtractionRuns);
  registerGreetings(api, runtime);
  registerToolEffects(api, runtime, skipExtractionRuns, activeInterviewSessions);
}
