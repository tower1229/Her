import { prepareTimelineEvent, type TimelineAnchor } from '../core/event_candidate';
import { sceneRhythm } from '../core/world_rhythm';
import { latestScene } from '../core/life_scene';
import { isCurrentStateQuery, isReadOnlyQuery } from '../core/observation_intent';
import type { TimelineEventV3 } from '../lib/types';
import { timestampMillis } from '../lib/timeline-time';
import type { PersonaContractV1 } from '../persona/persona_contract';
import { measureLlmCalls, type LlmJsonClient } from '../runtime/llm_json_client';
import { isEventActiveAt, type RecentWindowSnapshot, type TimelineEventStore } from '../storage/timeline_event_store';
import {
  collectCandidates, describeCandidate, RESOLVE_SYSTEM_PROMPT,
  rankHistory, searchHistoricalCandidates, type LlmResolveDecision,
} from './timeline_resolution_policy';
import { invalidResolution, resolutionOutput, type Resolution, type ResolutionOutputOptions, type TimelineResolveOutput } from './timeline_resolution_output';

export { extractQueryTokens } from './timeline_resolution_policy';
export type { TimelineResolveOutput } from './timeline_resolution_output';

const RESOLVE_MODES = ['allow_generate', 'read_only', 'read_only_fast'] as const;
export type TimelineResolveMode = typeof RESOLVE_MODES[number];

export interface TimelineResolveInput {
  query?: string;
  mode?: TimelineResolveMode;
  trace?: boolean;
}

export interface TimelineResolveDependencies {
  store: TimelineEventStore;
  currentTime: () => Promise<TimelineAnchor>;
  personaContext: (allowLegacyLlm?: boolean) => Promise<{ contract: PersonaContractV1; should_constrain_generation: boolean }>;
  llmClient?: LlmJsonClient;
  agentId?: string;
  macroThresholdMinutes?: number;
  lookbackHours?: number;
  traceLogPath?: string;
  llmTimeoutMs?: number;
  photoHistory?: boolean;
}

interface ModelContext {
  revision: number;
  query: string;
  mode: TimelineResolveMode;
  anchor: TimelineAnchor;
  persona: PersonaContractV1;
  constrain: boolean;
  previous?: TimelineEventV3;
  candidates: TimelineEventV3[];
}

async function requestDecision(llm: LlmJsonClient, deps: TimelineResolveDependencies, context: ModelContext) {
  const { query, mode, anchor, persona, constrain, candidates } = context;
  const nowMs = timestampMillis(anchor.now);
  const response = await llm.completeJson<LlmResolveDecision>({
    agentId: deps.agentId || 'main',
    systemPrompt: RESOLVE_SYSTEM_PROMPT,
    userPrompt: JSON.stringify({
      query, mode, anchor,
      world_rhythm: sceneRhythm(anchor, context.previous, persona.identity),
      persona: constrain ? persona : undefined,
      candidate_events: candidates.map(event => describeCandidate(event, nowMs)),
    }),
    purpose: 'timeline-v3-resolve',
    timeoutMs: deps.llmTimeoutMs,
  });
  return response.data;
}

async function applyDecision(
  decision: LlmResolveDecision, context: ModelContext, window: RecentWindowSnapshot,
  store: TimelineEventStore, writes: { attempted: boolean },
): Promise<Resolution> {
  const { mode, anchor, persona, candidates } = context;
  const empty = { mode: 'empty_window' } as const;
  const now = isCurrentStateQuery(context.query) || decision.request_type === 'now';
  const valid = (event: TimelineEventV3) => !now || isEventActiveAt(event, timestampMillis(anchor.now));
  if (decision.action === 'reuse_existing_fact') {
    const event = candidates.find(candidate => candidate.event_id === decision.selected_event_id);
    return event && valid(event) && context.revision === await store.readRevision() ? { mode: 'read_only_hit', event } : empty;
  }
  const draft = decision.generated_event;
  if (mode !== 'allow_generate' || decision.action !== 'generate_new_fact' || !draft) return empty;

  const parent = candidates.find(candidate => candidate.event_id === draft.parent_event_tag);
  if (draft.parent_event_tag !== undefined && (!parent || parent.event_id !== window.activeMacro?.event_id)) return empty;
  const guard = await prepareTimelineEvent({
    draft, store, anchor, persona, window, source: 'resolve_generated',
    timestamp: draft.timestamp, confidence: draft.confidence, internalMonologue: draft.internal_monologue,
    parent, phase: draft.parent_event_phase, progress: draft.parent_event_progress,
  });
  if (!guard.ok || !guard.event || !valid(guard.event)) return empty;

  writes.attempted = true;
  const result = await store.commitScene(
    guard.event, 'generated', anchor.now, 120, window.activeInstant?.event_id ?? null, { revision: context.revision },
  );
  if (result.written && result.event && valid(result.event)) return { mode: 'generated_new', event: result.event };
  return result.existing && valid(result.existing) ? { mode: 'already_present', event: result.existing } : empty;
}

function describeResolution(result: Resolution, decision: LlmResolveDecision): string {
  const reason = typeof decision.rationale_summary === 'string' ? decision.rationale_summary.trim() : '';
  if (result.mode === 'empty_window') {
    return (decision.action === 'return_empty' && reason) || '这段时间没有清晰记录，记不太清了。';
  }
  if (result.mode === 'already_present') return 'Reused the existing stored event.';
  return reason || (result.mode === 'generated_new' ? 'Generated new timeline event.' : 'Reused existing event.');
}

export async function timelineResolve(
  input: TimelineResolveInput,
  deps: TimelineResolveDependencies,
): Promise<TimelineResolveOutput> {
  const llm = measureLlmCalls(deps.llmClient);
  const options = {
    includeTrace: input?.trace === true, traceLogPath: deps.traceLogPath,
    get llmCalls() { return llm?.callCount ?? 0; },
    attempted: false,
  };
  const mode = input?.mode === undefined ? 'allow_generate' : input.mode;
  if (!RESOLVE_MODES.includes(mode) || (input?.query !== undefined && typeof input.query !== 'string') ||
      (input?.trace !== undefined && typeof input.trace !== 'boolean')) {
    return invalidResolution('Invalid timeline_resolve arguments', options);
  }
  const query = input?.query?.trim() ?? '';
  if (mode !== 'read_only_fast' && !query) return invalidResolution('timeline_resolve requires query', options);

  let anchor: TimelineAnchor | undefined;
  try {
    anchor = await deps.currentTime();
    const revision = await deps.store.readRevision();
    const window = await deps.store.listRecentWindow(anchor.now, deps.lookbackHours ?? 72, 7, deps.macroThresholdMinutes);
    if (mode === 'read_only' && deps.photoHistory) {
      const fitting = /试穿|试衣|试了|try(?:ing)? on|tried on/i.test(query);
      // For a specific garment a match on the verb alone is not evidence.
      const item = /^(?:试穿(?:过|了)?的?|(?:try(?:ing)?|tried) on )(.+)$/i.exec(query)?.[1];
      const details = item?.toLowerCase().split(/[色的\s]+/).filter(Boolean) ?? [];
      const [first, second] = await rankHistory(deps.store, query, 2, anchor.now, event =>
        (!fitting || Boolean(event.fitting)) && details.every(word => event.fitting?.item.toLowerCase().includes(word)) &&
          !window.activeEvents.some(active => active.event_id === event.event_id));
      if (first && first.score === second?.score) {
        return invalidResolution('找到不止一次相符的现场，请再指定一件衣服或具体地点。', options);
      }
      return resolutionOutput(first ? { mode: 'read_only_hit', event: first.event } : { mode: 'empty_window' }, {
        anchor, preset: 'past_point', note: 'Historical photo lookup.',
      }, options);
    }
    const current = isCurrentStateQuery(query);
    if (mode === 'read_only_fast' || (current && (window.activeInstant || mode === 'read_only' || !llm))) {
      const event = window.activeInstant ?? window.activeMacro;
      return resolutionOutput(event ? { mode: 'read_only_fast_hit', event } : { mode: 'empty_window' }, {
        anchor, preset: 'now', fast: true,
        note: event ? 'Active event reused with zero LLM calls.' : 'No active event; debounce 30m.',
      }, options);
    }

    const matches = await searchHistoricalCandidates(deps.store, query, 15, anchor.now);
    if (!llm) {
      const event = matches[0];
      if (!event) return degradedResolution(anchor, options);
      return resolutionOutput({ mode: 'read_only_hit', event }, {
        anchor, preset: 'past_range',
        note: 'Matched historical event via keyword search.',
      }, options);
    }

    // A history lookup may rank existing events, but must not ask a utility
    // model to reconstruct today's persona or populate a legacy profile cache.
    const readOnlyQuery = isReadOnlyQuery(query);
    const writable = mode === 'allow_generate' && !readOnlyQuery;
    const { contract: persona, should_constrain_generation } = await deps.personaContext(writable);
    const constrain = writable && should_constrain_generation;
    const candidates = await collectCandidates(deps.store, window.activeEvents, matches, anchor.now);
    const context: ModelContext = { query, mode: writable ? mode : 'read_only', anchor, persona, constrain, candidates,
      revision, previous: latestScene(window) };
    const decision = await requestDecision(llm, deps, context);
    const preset = decision.request_type === undefined ? (current ? 'now' : 'past_point') : decision.request_type;
    if (!['now', 'past_range', 'past_point'].includes(preset) || (current && preset !== 'now') ||
        (readOnlyQuery && preset === 'now')) {
      return degradedResolution(anchor, options);
    }
    const result = await applyDecision(decision, context, window, deps.store, options);
    return resolutionOutput(result, {
      anchor, decision, preset, note: describeResolution(result, decision),
    }, options);
  } catch {
    // Keep the public forgetfulness contract without returning provider or filesystem diagnostics.
    return degradedResolution(anchor ?? { now: new Date().toISOString(), timezone: 'UTC' }, options);
  }
}

function degradedResolution(anchor: TimelineAnchor, options: ResolutionOutputOptions) {
  return resolutionOutput({ mode: 'empty_window', degraded: true }, {
    anchor, preset: 'unknown', note: '这段记忆有点模糊，记不太清了。',
  }, options);
}

export const timelineResolveToolSpec = {
  name: 'timeline_resolve',
  description:
    'Retrieve or resolve lived timeline reality and return a stable result.consumption view (query, fact, scene, selfie_ready) for Stella-Selfie and historical recall beyond the 72h prompt window. Use read_only_fast for a zero-LLM lookup even when no scene is active.',
  inputSchema: {
    type: 'object',
    properties: {
      query: { type: 'string', description: 'Natural-language time or scene query (e.g. "现在", "昨晚八点你在做什么", "上个月去大理那次").' },
      mode: { type: 'string', enum: RESOLVE_MODES },
      trace: { type: 'boolean' },
    },
    // read_only_fast may omit query. All other modes validate it before doing any I/O.
    additionalProperties: false,
  },
  outputSchema: {
    type: 'object',
    properties: {
      ok: { type: 'boolean' },
      schema_version: { type: 'string' },
      trace_id: { type: 'string' },
      resolution_summary: { type: 'object' },
      result: { type: 'object' },
      notes: { type: 'array', items: { type: 'string' } },
    },
  },
};
