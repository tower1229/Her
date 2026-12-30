import { buildEmptyConsumptionView, buildPresentConsumptionView, READ_ONLY_FAST_EMPTY_DEBOUNCE_MINUTES } from '../core/consumption_view';
import type { TimelineAnchor } from '../core/event_candidate';
import { verifiedEpisode } from '../core/scene_city';
import { buildTraceV3, makeTraceId, type TimelineTraceV3 } from '../core/trace';
import type { TimelineConsumptionView, TimelineEventV3 } from '../lib/types';
import { appendTraceLog } from '../storage/trace_log';
import type { LlmResolveDecision } from './timeline_resolution_policy';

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
    anchor: TimelineAnchor;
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

export type Resolution =
  | { mode: 'read_only_fast_hit' | 'read_only_hit' | 'generated_new' | 'already_present'; event: TimelineEventV3 }
  | { mode: 'empty_window'; event?: never; degraded?: boolean };

export interface ResolutionDetails {
  anchor: TimelineAnchor;
  preset: string;
  note: string;
  fast?: boolean;
  decision?: LlmResolveDecision;
}

export interface ResolutionOutputOptions {
  includeTrace?: boolean;
  traceLogPath?: string;
  llmCalls: number;
  attempted: boolean;
}

function consumptionFor(result: Resolution, details: ResolutionDetails): TimelineConsumptionView {
  const { preset, fast, decision, note } = details;
  const interpretation = decision?.time_interpretation;
  const query = {
    preset, semanticTarget: preset, resolutionMode: result.mode,
    collectionScope: fast ? 'active_window' : undefined,
    timeInterpretation: typeof interpretation === 'string' ? interpretation : undefined,
  };
  if (!result.event) {
    return buildEmptyConsumptionView({ ...query, summary: fast ? '当前没有未过期的活跃场景。' : note });
  }
  const continuity = decision?.continuity;
  const judged = continuity && {
    judged: continuity.judged === true,
    is_continuing: continuity.is_continuing === true,
    reason: typeof continuity.reason === 'string' ? continuity.reason : undefined,
  };
  return buildPresentConsumptionView({
    ...query, event: result.event,
    sourceType: result.mode === 'generated_new' ? 'generated' : 'canon',
    ...(preset === 'now' ? { observeAtIso: details.anchor.now } : {}),
    ...(fast ? {
      timeInterpretation: 'Current active timeline event reused with zero LLM calls.',
      continuity: { judged: true, is_continuing: true, reason: 'Within active estimated duration window.' },
      continuityRelation: 'same_scene_continuation',
    } : { continuity: judged }),
  });
}

function attachTrace(
  output: TimelineResolveOutput, options: ResolutionOutputOptions, outcome: string, code?: string, eventId?: string,
): TimelineResolveOutput {
  if (!options.includeTrace && !options.traceLogPath) return output;
  const trace = buildTraceV3({
    operation: 'timeline_resolve', outcome, llm_calls: options.llmCalls, notes: output.notes,
    ...(code ? { error_code: code } : {}),
    ...(eventId ? { event_id: eventId } : {}),
  }, output.trace_id);
  appendTraceLog(trace, options.traceLogPath);
  return options.includeTrace ? { ...output, trace } : output;
}

export function invalidResolution(message: string, options: ResolutionOutputOptions): TimelineResolveOutput {
  return attachTrace({
    ok: false, schema_version: '1.0', trace_id: makeTraceId('tlr'),
    resolution_summary: { mode: 'error', writes_attempted: 0, writes_succeeded: 0, llm_calls: 0, sources: [] },
    notes: [message], error: { code: 'INVALID_INPUT', message },
  }, options, 'invalid_input', 'INVALID_INPUT');
}

export function resolutionOutput(
  resolution: Resolution, details: ResolutionDetails, options: ResolutionOutputOptions,
): TimelineResolveOutput {
  const { anchor, note, preset, fast } = details;
  const { mode, event } = resolution;
  const degraded = mode === 'empty_window' && resolution.degraded;
  const sources = degraded ? [] : ['openKeyedStoreV2'];
  if (!degraded && options.llmCalls > 0) sources.push('llm.complete');
  const output: TimelineResolveOutput = {
    ok: true, schema_version: '1.0', trace_id: makeTraceId('tlr'),
    resolution_summary: {
      mode, writes_attempted: Number(options.attempted), writes_succeeded: Number(mode === 'generated_new'),
      llm_calls: options.llmCalls, sources,
    },
    result: {
      schema_version: '1.0', document_type: 'timeline.window', anchor,
      window: {
        calendar_date: !fast && event ? event.local_date : anchor.now.slice(0, 10),
        preset, semantic_target: preset, start: event?.timestamp ?? anchor.now, end: anchor.now,
      },
      resolution: {
        mode, notes: note,
        ...(fast && !event ? { debounce_minutes: READ_ONLY_FAST_EMPTY_DEBOUNCE_MINUTES } : {}),
      },
      consumption: consumptionFor(resolution, details),
      episodes: event ? [verifiedEpisode(event)] : [],
    },
    notes: [note],
  };
  return attachTrace(output, options, degraded ? 'degraded_empty_window' : mode,
    degraded ? 'INTERNAL_DEGRADED' : undefined, event?.event_id);
}
