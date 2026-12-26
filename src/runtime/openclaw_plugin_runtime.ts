import * as path from 'path';
import type { AnyAgentTool, OpenClawPluginApi } from 'openclaw/plugin-sdk/core';
import { KeyedAsyncQueue } from 'openclaw/plugin-sdk/core';
import { TIMELINE_PLUGIN_ID, TIMELINE_PLUGIN_VERSION } from '../plugin_metadata';
import { TimelineEventV3 } from '../lib/types';
import { KeyedStoreV2Like, createInMemoryKeyedStoreV2 } from '../storage/keyed_store_adapter';
import { TIMELINE_EVENTS_NAMESPACE, TimelineEventStore } from '../storage/timeline_event_store';
import {
  ENGAGEMENT_STATE_NAMESPACE,
  EngagementStateStore,
  EngagementStateV3,
} from '../engagement/engagement_state';
import {
  handleTypedMessageReceived,
  handleTypedMessageSent,
  prepareProactiveHeartbeatContribution,
  TypedMessageReceivedEvent,
  TypedMessageSentEvent,
} from '../engagement/engagement_hooks';
import {
  PERSONA_CACHE_NAMESPACE,
  PersonaCacheRecord,
  createLegacyPersonaExtractor,
} from '../persona/extract_legacy_persona_contract';
import { loadTimelinePersonaContractFromWorkspace } from '../persona/load_persona_contract';
import { createLlmJsonClient, LlmCompleteRuntimeLike } from './llm_json_client';
import { runBackgroundExtraction } from './background_extractor';
import {
  buildDynamicTimelinePromptContext,
  buildSilentBackgroundNote,
  buildStaticTimelineSystemGuidance,
  shouldInjectDetailedTimelineContext,
} from '../core/prompt_context';
import { buildConversationStickinessFromMessages } from '../core/conversation_context';
import {
  timelineResolve,
  timelineResolveToolSpec,
  TimelineResolveInput,
} from '../tools/timeline_resolve';
import { formatTimestampInTimeZone } from '../lib/time-utils';
import {
  PERSONA_LIFECYCLE_TOOL_NAMES,
  handlePersonaLifecycleAfterToolCall,
} from './persona_lifecycle_hook';
import {
  timelineTransition,
  timelineTransitionToolSpec,
  TimelineTransitionInput,
} from '../tools/timeline_transition';

export interface TimelineV3RuntimeConfig {
  enableTrace: boolean;
  traceLogPath?: string;
  enablePromptTimelineContext: boolean;
  promptTimelineLookbackHours: number;
  promptTimelineMacroThresholdMinutes: number;
  enableAsyncExtraction: boolean;
  llmTimeoutMs: number;
}

function readBool(val: unknown, fallback: boolean): boolean {
  return typeof val === 'boolean' ? val : fallback;
}

function readInt(val: unknown, fallback: number): number {
  return Number.isInteger(val) && Number(val) > 0 ? Number(val) : fallback;
}

function readStr(val: unknown): string | undefined {
  return typeof val === 'string' && val.trim() ? val.trim() : undefined;
}

export function resolveRuntimeConfig(pluginConfig?: Record<string, unknown>): TimelineV3RuntimeConfig {
  return {
    enableTrace: readBool(pluginConfig?.enableTrace, true),
    traceLogPath: readStr(pluginConfig?.traceLogPath),
    enablePromptTimelineContext: readBool(pluginConfig?.enablePromptTimelineContext, true),
    promptTimelineLookbackHours: readInt(pluginConfig?.promptTimelineLookbackHours, 72),
    promptTimelineMacroThresholdMinutes: readInt(pluginConfig?.promptTimelineMacroThresholdMinutes, 120),
    enableAsyncExtraction: readBool(pluginConfig?.enableAsyncExtraction, true),
    llmTimeoutMs: readInt(pluginConfig?.llmTimeoutMs, 45_000),
  };
}

function openRetainedStore<T>(api: OpenClawPluginApi, namespace: string): KeyedStoreV2Like<T> {
  try {
    if (typeof api.runtime?.state?.openKeyedStoreV2 === 'function') {
      return api.runtime.state.openKeyedStoreV2<T>({
        namespace,
        retention: 'retained',
      }) as unknown as KeyedStoreV2Like<T>;
    }
  } catch (error) {
    api.logger?.warn?.(
      `openKeyedStoreV2 unavailable for ${namespace}; using in-memory fallback: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  return createInMemoryKeyedStoreV2<T>();
}

export function resolveWorkspaceDir(api: OpenClawPluginApi, ctx?: { workspaceDir?: string; sessionKey?: string }): string {
  if (ctx?.workspaceDir) return path.resolve(ctx.workspaceDir);
  const apiWorkspace = (api as unknown as { workspaceDir?: string }).workspaceDir;
  if (apiWorkspace) return path.resolve(apiWorkspace);
  const defaultWorkspace = (api.config as { agents?: { defaults?: { workspace?: string } } } | undefined)
    ?.agents?.defaults?.workspace;
  if (typeof defaultWorkspace === 'string' && defaultWorkspace.trim()) {
    return path.resolve(defaultWorkspace.trim());
  }
  const agentId = ctx?.sessionKey?.match(/^agent:([^:]+):/)?.[1] || 'main';
  try {
    if (typeof api.runtime?.agent?.resolveAgentWorkspaceDir === 'function' && api.config) {
      return path.resolve(api.runtime.agent.resolveAgentWorkspaceDir(api.config, agentId));
    }
  } catch {
    // Fallback to resolvePath below.
  }
  if (typeof api.resolvePath === 'function') return path.resolve(api.resolvePath('.'));
  return path.resolve(process.cwd());
}

function wrapToolPayload(payload: unknown) {
  return {
    content: [{ type: 'text' as const, text: JSON.stringify(payload, null, 2) }],
    details: payload,
  };
}

export function registerTimelineV3Plugin(api: OpenClawPluginApi): void {
  const runtimeCfg = resolveRuntimeConfig(api.pluginConfig);
  const eventStore = new TimelineEventStore(openRetainedStore<TimelineEventV3>(api, TIMELINE_EVENTS_NAMESPACE));
  const engagementStore = new EngagementStateStore(openRetainedStore<EngagementStateV3>(api, ENGAGEMENT_STATE_NAMESPACE));
  const personaCacheStore = openRetainedStore<PersonaCacheRecord>(api, PERSONA_CACHE_NAMESPACE);
  const llmClient = createLlmJsonClient(api.runtime?.llm as unknown as LlmCompleteRuntimeLike | undefined);
  const sessionQueue = new KeyedAsyncQueue();

  const currentTimeForWorkspace = async (workspaceDir?: string, agentId = 'main') => {
    let preferredTz: string | undefined;
    if (workspaceDir) {
      try {
        const loaded = await loadPersona(workspaceDir, agentId, false);
        preferredTz = loaded.contract.identity.home_timezone;
      } catch {
        // Fallback to host timezone.
      }
    }
    return formatTimestampInTimeZone(new Date(), preferredTz);
  };

  const loadPersona = async (workspaceDir: string, agentId = 'main', allowLegacyLlm = true) => {
    const loaded = await loadTimelinePersonaContractFromWorkspace(workspaceDir, {
      ...(allowLegacyLlm ? { extractLegacyPersonaContract: createLegacyPersonaExtractor(llmClient, agentId) } : {}),
      cacheStore: personaCacheStore,
      maxAttempts: 2,
    });
    return {
      contract: loaded.contract,
      should_constrain_generation: loaded.should_constrain_generation,
    };
  };

  // 1. Tool: timeline_resolve (stable Stella-Selfie & historical recall contract)
  api.registerTool((ctx) => ({
    label: timelineResolveToolSpec.name,
    name: timelineResolveToolSpec.name,
    description: timelineResolveToolSpec.description,
    parameters: timelineResolveToolSpec.inputSchema as AnyAgentTool['parameters'],
    outputSchema: timelineResolveToolSpec.outputSchema,
    execute: async (_callId: string, params: unknown) => {
      const workspaceDir = resolveWorkspaceDir(api, ctx);
      const agentId = ctx?.agentId || 'main';
      const result = await timelineResolve((params || {}) as TimelineResolveInput, {
        store: eventStore,
        currentTime: () => currentTimeForWorkspace(workspaceDir, agentId),
        personaContext: () => loadPersona(workspaceDir, agentId),
        llmClient,
        agentId,
        macroThresholdMinutes: runtimeCfg.promptTimelineMacroThresholdMinutes,
        lookbackHours: runtimeCfg.promptTimelineLookbackHours,
        traceLogPath: runtimeCfg.enableTrace ? runtimeCfg.traceLogPath : undefined,
        llmTimeoutMs: runtimeCfg.llmTimeoutMs,
      });
      return wrapToolPayload(result);
    },
  }));

  // 2. Tool: timeline_transition (zero-LLM structured path + single-shot LLM directive + Zhuang-Yan after_tool_call emission)
  api.registerTool((ctx) => ({
    label: timelineTransitionToolSpec.name,
    name: timelineTransitionToolSpec.name,
    description: timelineTransitionToolSpec.description,
    parameters: timelineTransitionToolSpec.inputSchema as AnyAgentTool['parameters'],
    outputSchema: timelineTransitionToolSpec.outputSchema,
    execute: async (_callId: string, params: unknown) => {
      const workspaceDir = resolveWorkspaceDir(api, ctx);
      const agentId = ctx?.agentId || 'main';
      const result = await timelineTransition((params || {}) as TimelineTransitionInput, {
        store: eventStore,
        currentTime: () => currentTimeForWorkspace(workspaceDir, agentId),
        personaContext: () => loadPersona(workspaceDir, agentId),
        workspaceDir,
        agentId,
        llmClient,
        traceLogPath: runtimeCfg.enableTrace ? runtimeCfg.traceLogPath : undefined,
        llmTimeoutMs: runtimeCfg.llmTimeoutMs,
      });
      return wrapToolPayload(result);
    },
  }));

  // 3. Non-exclusive memory prompt supplement (replaces invasive AGENTS.md/SOUL.md patching)
  if (typeof api.registerMemoryPromptSupplement === 'function') {
    api.registerMemoryPromptSupplement(() => [
      'Timeline v3: Recent 72h lived events and active scene anchors are injected automatically; use timeline_resolve for older history or selfie visual anchors, and timeline_transition for explicit state changes.',
    ]);
  }

  // 4. Non-exclusive memory corpus supplement (exposes structured timeline events to host corpus queries)
  if (typeof api.registerMemoryCorpusSupplement === 'function') {
    api.registerMemoryCorpusSupplement({
      async search({ query, maxResults = 5 }) {
        const hits = await eventStore.queryEvents({ keyword: query, limit: maxResults });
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
      async get({ lookup }) {
        const id = String(lookup || '').replace(/^timeline\//, '');
        const evt = await eventStore.getEventById(id);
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

  // 5. Session extension projection for active timeline state
  if (typeof api.session?.state?.registerSessionExtension === 'function') {
    api.session.state.registerSessionExtension({
      namespace: 'timeline_active',
      description: 'Active lived scene projection owned by stella-timeline-plugin v3.',
    });
  }

  // 6. Zero-LLM /timeline status command
  if (typeof api.registerCommand === 'function') {
    api.registerCommand({
      name: 'timeline',
      description: 'Inspect current Timeline v3 active state and recent event count without invoking an LLM.',
      handler: async () => {
        const workspaceDir = resolveWorkspaceDir(api, {});
        const { now } = await currentTimeForWorkspace(workspaceDir, 'main');
        const win = await eventStore.listRecentWindow(now, runtimeCfg.promptTimelineLookbackHours);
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

  // 7. Typed Hook: before_prompt_build (zero-LLM intent-tiered timeline injection; silent background on casual greetings)
  api.on('before_prompt_build', async (event, ctx) => {
    if (!runtimeCfg.enablePromptTimelineContext) return undefined;
    try {
      const workspaceDir = resolveWorkspaceDir(api, ctx);
      const agentId = ctx?.agentId || 'main';
      const personaLoaded = await loadPersona(workspaceDir, agentId, false);
      const { now, timezone } = formatTimestampInTimeZone(new Date(), personaLoaded.contract.identity.home_timezone);
      const recentWindow = await eventStore.listRecentWindow(
        now,
        runtimeCfg.promptTimelineLookbackHours,
        7,
        runtimeCfg.promptTimelineMacroThresholdMinutes,
      );
      const messages = event.messages || [];
      let userPrompt = typeof event.prompt === 'string' ? event.prompt.trim() : '';
      if (!userPrompt && Array.isArray(messages)) {
        for (let i = messages.length - 1; i >= 0; i -= 1) {
          const msg = messages[i] as { role?: unknown; content?: unknown; text?: unknown } | null;
          if (msg && msg.role === 'user') {
            if (typeof msg.content === 'string') userPrompt = msg.content.trim();
            else if (typeof msg.text === 'string') userPrompt = msg.text.trim();
            else if (Array.isArray(msg.content)) {
              userPrompt = msg.content
                .map((p) => (typeof p === 'string' ? p : (p && typeof p === 'object' && typeof (p as { text?: unknown }).text === 'string' ? (p as { text: string }).text : '')))
                .filter(Boolean)
                .join('\n')
                .trim();
            }
            if (userPrompt) break;
          }
        }
      }

      if (!shouldInjectDetailedTimelineContext(userPrompt)) {
        const silentNote = buildSilentBackgroundNote(recentWindow.activeInstant, recentWindow.activeMacro);
        return {
          prependSystemContext: silentNote
            ? `${buildStaticTimelineSystemGuidance()}\n${silentNote}`
            : buildStaticTimelineSystemGuidance(),
        };
      }

      const conversation = buildConversationStickinessFromMessages(messages, now, 10);
      return {
        prependSystemContext: buildStaticTimelineSystemGuidance(),
        prependContext: buildDynamicTimelinePromptContext({
          nowIso: now,
          timezone,
          activeInstant: recentWindow.activeInstant,
          activeMacro: recentWindow.activeMacro,
          recentEvents: recentWindow.recentEvents,
          persona: personaLoaded.contract,
          conversation,
        }),
      };
    } catch (error) {
      api.logger?.debug?.(
        `timeline before_prompt_build degraded: ${error instanceof Error ? error.message : String(error)}`,
      );
      return undefined;
    }
  }, { priority: 0 });

  // 8. Typed Hook: agent_end (awaited inside OpenClaw's async side-effect scope so openKeyedStoreV2 is not aborted)
  api.on('agent_end', async (event, ctx) => {
    if (!runtimeCfg.enableAsyncExtraction || !event?.success) return;
    const workspaceDir = resolveWorkspaceDir(api, ctx);
    const agentId = ctx?.agentId || 'main';
    const queueKey = ctx?.sessionKey || 'default';
    await sessionQueue
      .enqueue(queueKey, async () => {
        const res = await runBackgroundExtraction(
          { messages: event.messages || [], agentId, sessionKey: ctx?.sessionKey },
          {
            store: eventStore,
            llmClient,
            currentTime: () => currentTimeForWorkspace(workspaceDir, agentId),
            personaContext: () => loadPersona(workspaceDir, agentId, false),
            lookbackHours: runtimeCfg.promptTimelineLookbackHours,
            llmTimeoutMs: Math.min(runtimeCfg.llmTimeoutMs, 22_000),
          },
        );
        api.logger?.info?.(
          `timeline agent_end extract: extracted=${res.extracted} written=${res.written} reason=${res.reason}`,
        );
      })
      .catch((error) => {
        const parts: string[] = [];
        let cur: unknown = error;
        for (let depth = 0; cur && depth < 4; depth += 1) {
          if (cur instanceof Error) {
            const code = (cur as Error & { code?: unknown }).code;
            parts.push(`${code ? `[${String(code)}] ` : ''}${cur.message}`);
            cur = (cur as Error & { cause?: unknown }).cause;
          } else {
            parts.push(String(cur));
            break;
          }
        }
        api.logger?.warn?.(`timeline agent_end background extraction failed: ${parts.join(' <- ')}`);
      });
  });

  // 9. Typed Hook: heartbeat_prompt_contribution (Proactive Greeting v3, zero HEARTBEAT.md)
  api.on('heartbeat_prompt_contribution', async (event, ctx) => {
    const workspaceDir = resolveWorkspaceDir(api, ctx);
    const agentId = ctx?.agentId || event.agentId || 'main';
    return prepareProactiveHeartbeatContribution(
      {
        workspaceDir,
        sessionKey: ctx?.sessionKey || event.sessionKey,
        runId: ctx?.runId,
        channel: ctx?.channel,
        channelId: ctx?.channelId,
        accountId: ctx?.accountId,
        chatId: ctx?.chatId,
      },
      {
        workspaceDir,
        store: engagementStore,
        pluginConfig: api.pluginConfig,
        hostConfig: api.config,
        activeTimelineEvent: async () => {
          const { now } = await currentTimeForWorkspace(workspaceDir, agentId);
          const win = await eventStore.listRecentWindow(now, 24);
          return win.activeInstant || win.activeMacro;
        },
        personaContract: async () => (await loadPersona(workspaceDir, agentId, false)).contract,
      },
    );
  });

  // 10. Typed Hook: after_tool_call for Zhuang-Yan initialization/rebuild cold-start seeding (HER-6)
  api.on(
    'after_tool_call',
    async (event, ctx) => {
      try {
        const workspaceDir = resolveWorkspaceDir(api, ctx);
        const res = await handlePersonaLifecycleAfterToolCall({
          event,
          workspaceDir,
          eventStore,
        });
        if (res.handled) {
          api.logger?.info?.(
            `timeline persona lifecycle hook: reason=${res.reason} eventId=${res.eventId}`,
          );
        }
      } catch (error) {
        api.logger?.warn?.(
          `timeline persona lifecycle hook failed safely: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    },
    { matcher: [...PERSONA_LIFECYCLE_TOOL_NAMES] },
  );

  // 11. Typed Hook: message_received (replaces legacy registerHook)
  api.on('message_received', async (event, ctx) => {
    const workspaceDir = resolveWorkspaceDir(api, ctx as { workspaceDir?: string; sessionKey?: string });
    await handleTypedMessageReceived(event as unknown as TypedMessageReceivedEvent, ctx, {
      workspaceDir,
      store: engagementStore,
      pluginConfig: api.pluginConfig,
      hostConfig: api.config,
    });
  });

  // 12. Typed Hook: message_sent (proactive delivery confirmation)
  api.on('message_sent', async (event, ctx) => {
    const workspaceDir = resolveWorkspaceDir(api, {
      sessionKey: event.sessionKey || (ctx as { sessionKey?: string }).sessionKey,
    });
    await handleTypedMessageSent(event as unknown as TypedMessageSentEvent, ctx, {
      workspaceDir,
      store: engagementStore,
      pluginConfig: api.pluginConfig,
      hostConfig: api.config,
    });
  });
}
