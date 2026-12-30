import * as path from 'node:path';
import type { OpenClawPluginApi } from 'openclaw/plugin-sdk/core';
import type { TimelineRow } from '../../timeline-operation-api';
import { ENGAGEMENT_STATE_NAMESPACE, EngagementStateStore, type EngagementStateV3 } from '../engagement/engagement_state';
import { readBoolean, readNonBlankString, readPositiveInteger } from '../lib/config-values';
import { formatTimestampInTimeZone } from '../lib/time-utils';
import { createLegacyPersonaExtractor, PERSONA_CACHE_NAMESPACE, type PersonaCacheRecord } from '../persona/extract_legacy_persona_contract';
import { loadTimelinePersonaContractFromWorkspace } from '../persona/load_persona_contract';
import type { LoadedPersonaContract } from '../persona/persona_contract';
import { timelinePartitionId, type KeyedStoreV2Like } from '../storage/keyed_store_adapter';
import { TIMELINE_EVENTS_NAMESPACE, TimelineEventStore } from '../storage/timeline_event_store';
import { createLlmJsonClient } from './llm_json_client';
import { CurrentSceneObserver } from './current_scene';
import { ObservationTurns } from './observation_turn';

export interface TimelineV3RuntimeConfig {
  enableTrace: boolean;
  traceLogPath?: string;
  enablePromptTimelineContext: boolean;
  promptTimelineLookbackHours: number;
  promptTimelineMacroThresholdMinutes: number;
  enableAsyncExtraction: boolean;
  llmTimeoutMs: number;
}

export function resolveRuntimeConfig(pluginConfig?: Record<string, unknown>): TimelineV3RuntimeConfig {
  return {
    enableTrace: readBoolean(pluginConfig?.enableTrace, true),
    traceLogPath: readNonBlankString(pluginConfig?.traceLogPath),
    enablePromptTimelineContext: readBoolean(pluginConfig?.enablePromptTimelineContext, true),
    promptTimelineLookbackHours: readPositiveInteger(pluginConfig?.promptTimelineLookbackHours, 72),
    promptTimelineMacroThresholdMinutes: readPositiveInteger(pluginConfig?.promptTimelineMacroThresholdMinutes, 120),
    enableAsyncExtraction: readBoolean(pluginConfig?.enableAsyncExtraction, true),
    llmTimeoutMs: readPositiveInteger(pluginConfig?.llmTimeoutMs, 45_000),
  };
}

function openRetainedStore<T>(api: OpenClawPluginApi, namespace: string): KeyedStoreV2Like<T> {
  if (!api.runtime?.state?.openKeyedStoreV2) throw new Error('OpenClaw retained state unavailable');
  return api.runtime.state.openKeyedStoreV2<T>({ namespace, retention: 'retained' }) as KeyedStoreV2Like<T>;
}

interface ScopeContext {
  workspaceDir?: string;
  agentId?: string;
  sessionKey?: string;
  agentSessionKey?: string;
}

function resolveAgentId(api: OpenClawPluginApi, ...contexts: (ScopeContext | undefined)[]): string {
  const ids = new Set<string>();
  for (const context of contexts) {
    const explicit = readNonBlankString(context?.agentId);
    if (explicit) ids.add(explicit.toLowerCase());
    for (const key of [context?.sessionKey, context?.agentSessionKey]) {
      const agent = readNonBlankString(key)?.match(/^agent:([^:]+):/i)?.[1]?.trim();
      if (agent) ids.add(agent.toLowerCase());
    }
  }
  if (ids.size > 1) throw new Error('Conflicting Timeline agent context');
  const [agentId] = ids;
  if (agentId) return agentId;
  const agents = Object.keys(api.config?.agents?.entries ?? {});
  if (agents.length > 1) throw new Error('Missing Timeline agent context');
  return (agents[0] || 'main').toLowerCase();
}

function workspaceForAgent(api: OpenClawPluginApi, agentId: string, explicit?: string): string {
  if (explicit?.trim()) return path.resolve(explicit);
  if (api.runtime?.agent?.resolveAgentWorkspaceDir && api.config) {
    return path.resolve(api.runtime.agent.resolveAgentWorkspaceDir(api.config, agentId));
  }
  const workspace = api.config?.agents?.entries?.[agentId]?.workspace ?? api.config?.agents?.defaults?.workspace;
  if (workspace) return path.resolve(workspace);
  throw new Error('Cannot resolve Timeline workspace');
}

export function resolveWorkspaceDir(api: OpenClawPluginApi, context?: ScopeContext): string {
  return workspaceForAgent(api, resolveAgentId(api, context), context?.workspaceDir);
}

// Stores are shared for the plugin lifetime. The model counter, cached persona and
// clock are scoped to a single tool execution or hook, never a whole session.
export function createTimelineRuntime(api: OpenClawPluginApi) {
  const config = resolveRuntimeConfig(api.pluginConfig);
  const events = openRetainedStore<TimelineRow>(api, TIMELINE_EVENTS_NAMESPACE);
  const engagement = openRetainedStore<EngagementStateV3>(api, ENGAGEMENT_STATE_NAMESPACE);
  const cacheStore = openRetainedStore<PersonaCacheRecord>(api, PERSONA_CACHE_NAMESPACE);
  const root = api.pluginConfig?.legacyEngagementRoot;
  // Only an omitted migration source allows a fresh install with no consent file.
  const legacyRoot = root === undefined ? undefined : readNonBlankString(root) ?? '';

  function scope(context?: ScopeContext, event?: ScopeContext) {
    const agentId = resolveAgentId(api, context, event);
    const workspaceDir = workspaceForAgent(api, agentId, context?.workspaceDir);
    const partition = timelinePartitionId(agentId, workspaceDir) + ':';
    const store = new TimelineEventStore(events, partition, config.promptTimelineMacroThresholdMinutes);
    const llmClient = createLlmJsonClient(api.runtime?.llm);
    const loadPersona = (allowLegacyLlm: boolean) => loadTimelinePersonaContractFromWorkspace(workspaceDir, {
      cacheStore, cachePartition: partition,
      ...(allowLegacyLlm ? { extractLegacyPersonaContract: createLegacyPersonaExtractor(llmClient, agentId) } : {}),
    });
    let local: Promise<LoadedPersonaContract> | undefined;
    let extracted: Promise<LoadedPersonaContract> | undefined;
    async function personaContext(allowLegacyLlm = false) {
      const loaded = await (local ??= loadPersona(false));
      if (allowLegacyLlm && loaded.trace.cache_status === 'miss') {
        return extracted ??= loadPersona(true);
      }
      return loaded;
    }
    async function currentTime() {
      const loaded = await personaContext();
      return formatTimestampInTimeZone(new Date(), loaded.contract.identity.home_timezone);
    }
    const greetingDeps = () => ({
      workspaceDir,
      store: new EngagementStateStore(engagement, agentId, legacyRoot),
      pluginConfig: api.pluginConfig,
      hostConfig: api.config,
    });
    return {
      agentId, workspaceDir, partition, store, llmClient, personaContext, currentTime, greetingDeps,
      traceLogPath: config.enableTrace ? config.traceLogPath : undefined,
      llmTimeoutMs: config.llmTimeoutMs,
      lookbackHours: config.promptTimelineLookbackHours,
      macroThresholdMinutes: config.promptTimelineMacroThresholdMinutes,
    };
  }
  return { scope, config, observer: new CurrentSceneObserver(), turns: new ObservationTurns() };
}

export type TimelineRuntime = ReturnType<typeof createTimelineRuntime>;
