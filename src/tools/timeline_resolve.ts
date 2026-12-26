import { TimelineConsumptionView, TimelineEventV3, TimelineSocialContext } from '../lib/types';
import { ActivityMode, isActivityMode } from '../lib/timeline_semantics';
import { computeFingerprint } from '../lib/fingerprint';
import { formatDate, parseTimestampParts } from '../lib/time-utils';
import { timestampMillis } from '../lib/timeline-time';
import { TimelineEventStore } from '../storage/timeline_event_store';
import { appendTraceLog } from '../storage/trace_log';
import {
  READ_ONLY_FAST_EMPTY_DEBOUNCE_MINUTES,
  buildEmptyConsumptionView,
  buildPresentConsumptionView,
  defaultDurationForActivityMode,
} from '../core/consumption_view';
import { validateAndNormalizeEvent } from '../core/event_guard';
import { buildWorldRhythmSlot } from '../core/world_rhythm';
import { buildTraceV3, makeTraceId, TimelineTraceV3 } from '../core/trace';
import { PersonaContractV1 } from '../persona/persona_contract';
import { LlmJsonClient } from '../runtime/llm_json_client';

export type TimelineResolveMode = 'allow_generate' | 'read_only' | 'read_only_fast';

export interface TimelineResolveInput {
  query?: string;
  mode?: TimelineResolveMode;
  trace?: boolean;
}

export interface TimelineResolveDependencies {
  store: TimelineEventStore;
  currentTime: () => Promise<{ now: string; timezone: string }>;
  personaContext: () => Promise<{ contract: PersonaContractV1; should_constrain_generation: boolean }>;
  llmClient?: LlmJsonClient;
  agentId?: string;
  macroThresholdMinutes?: number;
  lookbackHours?: number;
  traceLogPath?: string;
  llmTimeoutMs?: number;
}

export interface TimelineResolveOutput {
  ok: boolean;
  schema_version: '1.0';
  trace_id: string;
  resolution_summary: {
    mode: string;
    writes_attempted: number;
    writes_succeeded: number;
    llm_calls: number;
    sources: string[];
  };
  result?: {
    schema_version: '1.0';
    document_type: 'timeline.window';
    anchor: { now: string; timezone: string };
    window: {
      calendar_date: string;
      preset: string;
      semantic_target: string;
      start: string;
      end: string;
    };
    resolution: {
      mode: string;
      notes: string;
      debounce_minutes?: number;
    };
    consumption: TimelineConsumptionView;
    episodes: TimelineEventV3[];
  };
  notes: string[];
  error?: { code: string; message: string };
  trace?: TimelineTraceV3;
}

const CURRENT_STATE_QUERY_RE = /^(现在|此刻|目前|now|right now|你在干嘛|你现在在干嘛|你现在在做什么|你在做什么|你现在在哪|你在哪|在忙吗|什么状态)[？?！!。.\s]*$/i;

function isCurrentStateQuery(query: string): boolean {
  return CURRENT_STATE_QUERY_RE.test(query.trim());
}

const QUERY_STOPWORDS = new Set([
  '你', '我', '他', '她', '的', '了', '吗', '呢', '吧', '呀', '啊', '在', '是', '有',
  '什么', '怎么', '哪', '哪里', '时候', '那次', '上次', '最近', '上个月', '去年',
  '还', '记得', '干嘛', '做什么', '做', '过', '去', '来', '这', '那',
]);

export function extractQueryTokens(query: string): string[] {
  const cleaned = query.toLowerCase().replace(/[？?！!。，,、；;：:"'“”‘’()（）\[\]【】\s]+/g, ' ').trim();
  if (!cleaned) return [];
  const tokens = new Set<string>();

  for (const latin of cleaned.match(/[a-z0-9_-]{2,}/g) || []) {
    if (!QUERY_STOPWORDS.has(latin)) tokens.add(latin);
  }

  for (const run of cleaned.match(/[\u4e00-\u9fff]{2,}/g) || []) {
    let stripped = run;
    for (const sw of ['上个月', '什么时候', '还记得吗', '还记得', '你在干嘛', '你在做什么', '做什么', '干嘛', '那次', '上次', '最近', '昨天', '昨晚', '上午', '下午', '晚上']) {
      stripped = stripped.split(sw).join(' ');
    }
    for (const seg of stripped.split(/\s+/).filter((s) => s.length >= 2)) {
      if (!QUERY_STOPWORDS.has(seg)) tokens.add(seg);
      for (let i = 0; i <= seg.length - 2; i += 1) {
        const bi = seg.slice(i, i + 2);
        if (!QUERY_STOPWORDS.has(bi)) tokens.add(bi);
      }
    }
  }

  return [...tokens];
}

async function searchHistoricalCandidates(store: TimelineEventStore, query: string, limit = 15): Promise<TimelineEventV3[]> {
  const tokens = extractQueryTokens(query);
  if (tokens.length === 0) return [];
  const all = await store.listAllEvents();
  const scored: Array<{ event: TimelineEventV3; score: number }> = [];
  for (const event of all) {
    const hay = [
      event.location,
      event.city,
      event.action,
      event.appearance,
      event.emotion_primary,
      event.emotion_secondary,
      event.environment_mood,
      event.parent_event_phase,
      ...(event.location_props || []),
    ]
      .filter(Boolean)
      .join(' ')
      .toLowerCase();
    let score = 0;
    for (const tok of tokens) {
      if (hay.includes(tok)) score += tok.length;
    }
    if (score > 0) scored.push({ event, score });
  }
  scored.sort((a, b) => b.score - a.score || timestampMillis(b.event.timestamp) - timestampMillis(a.event.timestamp));
  return scored.slice(0, limit).map((s) => s.event);
}

function makeEventId(timestamp: string): string {
  const parts = parseTimestampParts(timestamp);
  if (parts) {
    const pad = (n: number) => String(n).padStart(2, '0');
    return `evt-${parts.year}${pad(parts.month)}${pad(parts.day)}-${pad(parts.hour)}${pad(parts.minute)}${pad(parts.second)}-${Math.floor(Math.random() * 900 + 100)}`;
  }
  return `evt-${Date.now()}`;
}

interface LlmResolveDecision {
  request_type?: 'now' | 'past_point' | 'past_range';
  time_interpretation?: string;
  action?: 'reuse_existing_fact' | 'generate_new_fact' | 'return_empty';
  selected_event_id?: string;
  continuity?: { judged?: boolean; is_continuing?: boolean; reason?: string };
  rationale_summary?: string;
  generated_event?: {
    timestamp?: string;
    location?: string;
    city?: string;
    action?: string;
    activity_mode?: ActivityMode;
    appearance?: string;
    appearance_transition?: 'inherit' | 'change_required' | 'change_allowed' | 'unknown';
    appearance_change_reason?: string;
    emotion_primary?: string;
    emotion_secondary?: string;
    internal_monologue?: string;
    environment_mood?: string;
    social_context?: TimelineSocialContext;
    location_props?: string[];
    lighting_hint?: string;
    framing_hint?: string;
    estimated_duration_minutes?: number;
    parent_event_tag?: string;
    parent_event_phase?: string;
    parent_event_progress?: number;
    confidence?: number;
  };
}

const RESOLVE_SYSTEM_PROMPT = [
  'You are the Timeline v3 unified temporal resolver.',
  'Given user_query, anchor, world_rhythm, persona, and candidate_events (sorted newest first), decide in ONE step:',
  '1. Classify request_type: "now" | "past_point" | "past_range". ("昨晚" -> past_range, "昨晚八点" -> past_point, "最近一次..." -> past_range).',
  '2. Prefer reusing an existing candidate_event (action="reuse_existing_fact", selected_event_id=<exact event_id>).',
  '3. Macro event refinement: if a candidate has estimated_duration_minutes > 120, has no parent_event_tag, is currently active, and no active child phase covers now, set action="generate_new_fact" with parent_event_tag=<exact parent event_id>, distinct parent_event_phase, and parent_event_progress in [0,1]. NEVER refine an event that already has parent_event_tag.',
  '4. If mode is "read_only", NEVER output action="generate_new_fact".',
  '5. In "allow_generate", use "return_empty" for late-night sleep gaps or hard persona/rhythm conflicts, with a forgetfulness rationale_summary.',
  '6. When generating, populate rich visual fields (city, lighting_hint, framing_hint, location_props, environment_mood, social_context, appearance) coherent with season, time_band, and persona.',
  'Output strict JSON only matching:',
  '{"request_type":"now|past_point|past_range","time_interpretation":"string","action":"reuse_existing_fact|generate_new_fact|return_empty","selected_event_id":"optional","continuity":{"judged":true,"is_continuing":true,"reason":"string"},"rationale_summary":"string","generated_event":{"timestamp":"ISO","location":"string","city":"optional","action":"string","activity_mode":"leisure","appearance":"string","appearance_transition":"inherit|change_required|change_allowed","appearance_change_reason":"optional","emotion_primary":"string","emotion_secondary":"optional","environment_mood":"optional","social_context":"alone|with_friends|in_conversation|public","location_props":["string"],"lighting_hint":"optional","framing_hint":"optional","estimated_duration_minutes":60,"parent_event_tag":"optional","parent_event_phase":"optional","parent_event_progress":0.5,"confidence":0.8}}',
].join('\n');

function maybePersistTrace(output: TimelineResolveOutput, deps: TimelineResolveDependencies, includeTrace?: boolean): TimelineResolveOutput {
  if (output.trace && deps.traceLogPath) {
    appendTraceLog(output.trace as unknown as Record<string, unknown>, deps.traceLogPath);
  }
  if (!includeTrace) {
    const { trace: _omit, ...rest } = output;
    return rest;
  }
  return output;
}

export async function timelineResolve(
  input: TimelineResolveInput,
  deps: TimelineResolveDependencies,
): Promise<TimelineResolveOutput> {
  const traceId = makeTraceId('tlr');
  const query = String(input?.query || '').trim();
  const mode: TimelineResolveMode = input?.mode || 'allow_generate';
  const macroThreshold = deps.macroThresholdMinutes ?? 120;
  const lookbackHours = deps.lookbackHours ?? 72;

  if (mode !== 'read_only_fast' && !query) {
    const trace = buildTraceV3({
      operation: 'timeline_resolve',
      outcome: 'invalid_input',
      llm_calls: 0,
      error_code: 'INVALID_INPUT',
      notes: ['timeline_resolve requires query'],
    }, traceId);
    return maybePersistTrace({
      ok: false,
      schema_version: '1.0',
      trace_id: traceId,
      resolution_summary: { mode: 'error', writes_attempted: 0, writes_succeeded: 0, llm_calls: 0, sources: [] },
      notes: ['timeline_resolve requires query'],
      error: { code: 'INVALID_INPUT', message: 'timeline_resolve requires query' },
      trace,
    }, deps, input?.trace);
  }

  try {
    const { now, timezone } = await deps.currentTime();
    const personaLoaded = await deps.personaContext();
    const persona = personaLoaded.contract;
    const recentWindow = await deps.store.listRecentWindow(now, lookbackHours, 7, macroThreshold);
    const localDate = now.slice(0, 10);

    // 1. Zero-LLM fast path: read_only_fast OR current-state query with an active instant event.
    if (mode === 'read_only_fast' || (isCurrentStateQuery(query) && recentWindow.activeInstant)) {
      const hit = recentWindow.activeInstant || (mode === 'read_only_fast' ? recentWindow.activeMacro : null);
      if (hit) {
        const consumption = buildPresentConsumptionView({
          preset: 'now',
          semanticTarget: 'now',
          collectionScope: 'active_window',
          resolutionMode: 'read_only_fast_hit',
          timeInterpretation: 'Current active timeline event reused with zero LLM calls.',
          sourceType: 'canon',
          event: hit,
          continuity: { judged: true, is_continuing: true, reason: 'Within active estimated duration window.' },
          continuityRelation: 'same_scene_continuation',
          fallbackCity: persona.identity.home_city,
        });
        const trace = buildTraceV3({
          operation: 'timeline_resolve',
          outcome: 'read_only_fast_hit',
          llm_calls: 0,
          event_id: hit.event_id,
          notes: ['Served directly from openKeyedStoreV2 with zero LLM calls.'],
        }, traceId);
        return maybePersistTrace({
          ok: true,
          schema_version: '1.0',
          trace_id: traceId,
          resolution_summary: {
            mode: 'read_only_fast_hit',
            writes_attempted: 0,
            writes_succeeded: 0,
            llm_calls: 0,
            sources: ['openKeyedStoreV2'],
          },
          result: {
            schema_version: '1.0',
            document_type: 'timeline.window',
            anchor: { now, timezone },
            window: { calendar_date: localDate, preset: 'now', semantic_target: 'now', start: hit.timestamp, end: now },
            resolution: { mode: 'read_only_fast_hit', notes: 'Active event reused with zero LLM calls.' },
            consumption,
            episodes: [hit],
          },
          notes: ['Active event reused with zero LLM calls.'],
          trace,
        }, deps, input?.trace);
      }

      if (mode === 'read_only_fast') {
        const consumption = buildEmptyConsumptionView({
          preset: 'now',
          semanticTarget: 'now',
          collectionScope: 'active_window',
          resolutionMode: 'empty_window',
          summary: '当前没有未过期的活跃场景。',
        });
        const trace = buildTraceV3({
          operation: 'timeline_resolve',
          outcome: 'empty_window',
          llm_calls: 0,
          notes: ['No unexpired active event found in read_only_fast mode.'],
        }, traceId);
        return maybePersistTrace({
          ok: true,
          schema_version: '1.0',
          trace_id: traceId,
          resolution_summary: {
            mode: 'empty_window',
            writes_attempted: 0,
            writes_succeeded: 0,
            llm_calls: 0,
            sources: ['openKeyedStoreV2'],
          },
          result: {
            schema_version: '1.0',
            document_type: 'timeline.window',
            anchor: { now, timezone },
            window: { calendar_date: localDate, preset: 'now', semantic_target: 'now', start: now, end: now },
            resolution: {
              mode: 'empty_window',
              notes: 'No active event; debounce 30m.',
              debounce_minutes: READ_ONLY_FAST_EMPTY_DEBOUNCE_MINUTES,
            },
            consumption,
            episodes: [],
          },
          notes: ['No active event; debounce 30m.'],
          trace,
        }, deps, input?.trace);
      }
    }

    // 2. Collect candidate events (token-scored historical recall + recent 30 days) for single-shot LLM resolution.
    const from30d = new Date(timestampMillis(now) - 30 * 86_400_000).toISOString();
    const recent30d = await deps.store.queryEvents({ fromIso: from30d, toIso: now, limit: 40 });
    const keywordMatches = await searchHistoricalCandidates(deps.store, query, 15);
    const candidateMap = new Map<string, TimelineEventV3>();
    for (const evt of [...recentWindow.activeEvents, ...keywordMatches, ...recent30d]) {
      candidateMap.set(evt.event_id, evt);
    }
    const candidates = [...candidateMap.values()].slice(0, 35);

    // If no LLM client is available, try deterministic keyword hit or degrade gracefully to forgetfulness.
    if (!deps.llmClient) {
      if (keywordMatches.length > 0) {
        const hit = keywordMatches[0];
        const consumption = buildPresentConsumptionView({
          preset: 'past_range',
          semanticTarget: 'past_range',
          resolutionMode: 'read_only_hit',
          sourceType: 'canon',
          event: hit,
          fallbackCity: persona.identity.home_city,
        });
        return maybePersistTrace({
          ok: true,
          schema_version: '1.0',
          trace_id: traceId,
          resolution_summary: { mode: 'read_only_hit', writes_attempted: 0, writes_succeeded: 0, llm_calls: 0, sources: ['openKeyedStoreV2'] },
          result: {
            schema_version: '1.0',
            document_type: 'timeline.window',
            anchor: { now, timezone },
            window: { calendar_date: hit.local_date, preset: 'past_range', semantic_target: 'past_range', start: hit.timestamp, end: now },
            resolution: { mode: 'read_only_hit', notes: 'Matched historical event via keyword search.' },
            consumption,
            episodes: [hit],
          },
          notes: ['Matched historical event via keyword search.'],
        }, deps, input?.trace);
      }
      throw new Error('Timeline LLM client unavailable');
    }

    // 3. Single-shot api.runtime.llm.complete (replacing old Planner + Reasoner multi-subagent chain).
    const worldSlot = buildWorldRhythmSlot(now, persona.identity.home_country, persona.identity.home_timezone);
    const nowMs = timestampMillis(now);
    const llmResp = await deps.llmClient.completeJson<LlmResolveDecision>({
      agentId: deps.agentId || 'main',
      systemPrompt: RESOLVE_SYSTEM_PROMPT,
      userPrompt: JSON.stringify({
        query,
        mode,
        anchor: { now, timezone },
        world_rhythm: worldSlot,
        persona: personaLoaded.should_constrain_generation ? persona : undefined,
        candidate_events: candidates.map((e) => {
          const elapsedMin = Math.max(0, Math.round((nowMs - timestampMillis(e.timestamp)) / 60_000));
          return {
            event_id: e.event_id,
            timestamp: e.timestamp,
            local_date: e.local_date,
            location: e.location,
            city: e.city,
            action: e.action,
            activity_mode: e.activity_mode,
            appearance: e.appearance,
            emotion_primary: e.emotion_primary,
            estimated_duration_minutes: e.estimated_duration_minutes,
            elapsed_minutes: elapsedMin,
            is_active: elapsedMin < e.estimated_duration_minutes && e.status === 'active',
            parent_event_tag: e.parent_event_tag,
            parent_event_phase: e.parent_event_phase,
            parent_event_progress: e.parent_event_progress,
          };
        }),
      }),
      purpose: 'timeline-v3-resolve',
      timeoutMs: deps.llmTimeoutMs,
    });

    const decision = llmResp.data;
    const reqType = decision.request_type || 'now';

    // Branch A: reuse_existing_fact
    if (decision.action === 'reuse_existing_fact' && decision.selected_event_id) {
      const selected = candidateMap.get(decision.selected_event_id);
      if (selected) {
        const consumption = buildPresentConsumptionView({
          preset: reqType,
          semanticTarget: reqType,
          resolutionMode: 'read_only_hit',
          timeInterpretation: decision.time_interpretation,
          sourceType: 'canon',
          event: selected,
          continuity: decision.continuity
            ? {
                judged: Boolean(decision.continuity.judged),
                is_continuing: Boolean(decision.continuity.is_continuing),
                reason: decision.continuity.reason,
              }
            : undefined,
          fallbackCity: persona.identity.home_city,
        });
        const trace = buildTraceV3({
          operation: 'timeline_resolve',
          outcome: 'read_only_hit',
          llm_calls: 1,
          event_id: selected.event_id,
          notes: [decision.rationale_summary || 'Reused existing stored event.'],
        }, traceId);
        return maybePersistTrace({
          ok: true,
          schema_version: '1.0',
          trace_id: traceId,
          resolution_summary: { mode: 'read_only_hit', writes_attempted: 0, writes_succeeded: 0, llm_calls: 1, sources: ['openKeyedStoreV2', 'llm.complete'] },
          result: {
            schema_version: '1.0',
            document_type: 'timeline.window',
            anchor: { now, timezone },
            window: { calendar_date: selected.local_date, preset: reqType, semantic_target: reqType, start: selected.timestamp, end: now },
            resolution: { mode: 'read_only_hit', notes: decision.rationale_summary || 'Reused existing event.' },
            consumption,
            episodes: [selected],
          },
          notes: [decision.rationale_summary || 'Reused existing event.'],
          trace,
        }, deps, input?.trace);
      }
    }

    // Branch B: generate_new_fact (only in allow_generate)
    if (mode === 'allow_generate' && decision.action === 'generate_new_fact' && decision.generated_event) {
      const gen = decision.generated_event;
      const genTimestamp = gen.timestamp && !Number.isNaN(timestampMillis(gen.timestamp)) ? gen.timestamp : now;
      const genParts = parseTimestampParts(genTimestamp);
      const genDate = genParts ? formatDate(genParts) : genTimestamp.slice(0, 10);
      const activityMode: ActivityMode = isActivityMode(gen.activity_mode) ? gen.activity_mode : 'unknown';
      const parentEvent = gen.parent_event_tag ? candidateMap.get(gen.parent_event_tag) || null : null;

      const candidateEvent: TimelineEventV3 = {
        schema_version: '3.0',
        event_id: makeEventId(genTimestamp),
        timestamp: genTimestamp,
        local_date: genDate,
        timezone,
        location: String(gen.location || '').trim(),
        ...(gen.city || persona.identity.home_city ? { city: String(gen.city || persona.identity.home_city) } : {}),
        action: String(gen.action || '').trim(),
        activity_mode: activityMode,
        appearance: String(gen.appearance || persona.appearance.default_home_style || '日常穿着').trim(),
        emotion_primary: String(gen.emotion_primary || '平静').trim(),
        ...(gen.emotion_secondary ? { emotion_secondary: String(gen.emotion_secondary).trim() } : {}),
        ...(gen.internal_monologue ? { internal_monologue: String(gen.internal_monologue).trim() } : {}),
        ...(gen.environment_mood ? { environment_mood: String(gen.environment_mood).trim() } : {}),
        ...(gen.social_context ? { social_context: gen.social_context } : {}),
        ...(Array.isArray(gen.location_props) && gen.location_props.length > 0 ? { location_props: gen.location_props.map(String) } : {}),
        ...(gen.lighting_hint ? { lighting_hint: String(gen.lighting_hint).trim() } : {}),
        ...(gen.framing_hint ? { framing_hint: String(gen.framing_hint).trim() } : {}),
        estimated_duration_minutes: gen.estimated_duration_minutes || defaultDurationForActivityMode(activityMode),
        status: 'active',
        ...(gen.parent_event_tag ? { parent_event_tag: gen.parent_event_tag } : {}),
        ...(gen.parent_event_phase ? { parent_event_phase: gen.parent_event_phase } : {}),
        ...(typeof gen.parent_event_progress === 'number' ? { parent_event_progress: gen.parent_event_progress } : {}),
        source: 'resolve_generated',
        confidence: typeof gen.confidence === 'number' ? gen.confidence : 0.8,
        fingerprint: computeFingerprint({
          timestamp: genTimestamp,
          location: String(gen.location || ''),
          action: String(gen.action || ''),
        }),
      };

      const dayEvents = await deps.store.listDayEvents(genDate);
      const guard = validateAndNormalizeEvent({
        candidate: candidateEvent,
        nowIso: now,
        dayEvents,
        parentEvent,
        persona,
        appearanceLogic: gen.appearance_transition
          ? {
              transition: gen.appearance_transition,
              changeReason: gen.appearance_change_reason || 'unspecified',
              outfitMode: 'unknown',
            }
          : undefined,
      });

      if (guard.ok && guard.event) {
        const writeRes = await deps.store.appendWithDedupe(guard.event);
        const finalEvent = writeRes.event || writeRes.existing || guard.event;
        const resMode = writeRes.written ? 'generated_new' : 'already_present';
        const consumption = buildPresentConsumptionView({
          preset: reqType,
          semanticTarget: reqType,
          resolutionMode: resMode,
          timeInterpretation: decision.time_interpretation,
          sourceType: writeRes.written ? 'generated' : 'canon',
          event: finalEvent,
          continuity: decision.continuity
            ? {
                judged: Boolean(decision.continuity.judged),
                is_continuing: Boolean(decision.continuity.is_continuing),
                reason: decision.continuity.reason,
              }
            : undefined,
          fallbackCity: persona.identity.home_city,
        });
        const trace = buildTraceV3({
          operation: 'timeline_resolve',
          outcome: resMode,
          llm_calls: 1,
          event_id: finalEvent.event_id,
          notes: [decision.rationale_summary || 'Generated and stored new timeline event.'],
        }, traceId);
        return maybePersistTrace({
          ok: true,
          schema_version: '1.0',
          trace_id: traceId,
          resolution_summary: {
            mode: resMode,
            writes_attempted: 1,
            writes_succeeded: writeRes.written ? 1 : 0,
            llm_calls: 1,
            sources: ['openKeyedStoreV2', 'llm.complete'],
          },
          result: {
            schema_version: '1.0',
            document_type: 'timeline.window',
            anchor: { now, timezone },
            window: { calendar_date: finalEvent.local_date, preset: reqType, semantic_target: reqType, start: finalEvent.timestamp, end: now },
            resolution: { mode: resMode, notes: decision.rationale_summary || 'Generated new timeline event.' },
            consumption,
            episodes: [finalEvent],
          },
          notes: [decision.rationale_summary || 'Generated new timeline event.'],
          trace,
        }, deps, input?.trace);
      }
    }

    // Branch C: return_empty (forgetfulness semantics)
    const emptySummary = decision.rationale_summary || '这段时间没有清晰记录，记不太清了。';
    const consumption = buildEmptyConsumptionView({
      preset: reqType,
      semanticTarget: reqType,
      resolutionMode: 'empty_window',
      timeInterpretation: decision.time_interpretation,
      summary: emptySummary,
    });
    const trace = buildTraceV3({
      operation: 'timeline_resolve',
      outcome: 'empty_window',
      llm_calls: 1,
      notes: [emptySummary],
    }, traceId);
    return maybePersistTrace({
      ok: true,
      schema_version: '1.0',
      trace_id: traceId,
      resolution_summary: { mode: 'empty_window', writes_attempted: 0, writes_succeeded: 0, llm_calls: 1, sources: ['openKeyedStoreV2', 'llm.complete'] },
      result: {
        schema_version: '1.0',
        document_type: 'timeline.window',
        anchor: { now, timezone },
        window: { calendar_date: localDate, preset: reqType, semantic_target: reqType, start: now, end: now },
        resolution: { mode: 'empty_window', notes: emptySummary },
        consumption,
        episodes: [],
      },
      notes: [emptySummary],
      trace,
    }, deps, input?.trace);
  } catch (error) {
    // All non-INVALID_INPUT internal errors degrade gracefully to ok: true empty_window forgetfulness.
    const msg = error instanceof Error ? error.message : String(error);
    const nowIso = new Date().toISOString();
    const forgetNote = '这段记忆有点模糊，记不太清了。';
    const consumption = buildEmptyConsumptionView({
      preset: 'unknown',
      resolutionMode: 'empty_window',
      summary: forgetNote,
    });
    const trace = buildTraceV3({
      operation: 'timeline_resolve',
      outcome: 'degraded_empty_window',
      llm_calls: 0,
      error_code: 'INTERNAL_DEGRADED',
      notes: [forgetNote, msg],
    }, traceId);
    return maybePersistTrace({
      ok: true,
      schema_version: '1.0',
      trace_id: traceId,
      resolution_summary: { mode: 'empty_window', writes_attempted: 0, writes_succeeded: 0, llm_calls: 0, sources: [] },
      result: {
        schema_version: '1.0',
        document_type: 'timeline.window',
        anchor: { now: nowIso, timezone: 'UTC' },
        window: { calendar_date: nowIso.slice(0, 10), preset: 'unknown', semantic_target: 'unknown', start: nowIso, end: nowIso },
        resolution: { mode: 'empty_window', notes: forgetNote },
        consumption,
        episodes: [],
      },
      notes: [forgetNote, msg],
      trace,
    }, deps, input?.trace);
  }
}

export const timelineResolveToolSpec = {
  name: 'timeline_resolve',
  description:
    'Retrieve or resolve lived timeline reality and return a stable result.consumption view (query, fact, scene, selfie_ready) for Stella-Selfie and historical recall beyond the 72h prompt window. Current-state queries ("现在") execute with zero LLM calls.',
  inputSchema: {
    type: 'object',
    properties: {
      query: { type: 'string', description: 'Natural-language time or scene query (e.g. "现在", "昨晚八点你在做什么", "上个月去大理那次").' },
      mode: { type: 'string', enum: ['allow_generate', 'read_only', 'read_only_fast'] },
      trace: { type: 'boolean' },
    },
    required: ['query'],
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
