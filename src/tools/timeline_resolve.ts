import { continuity } from '../core/prompt_context';
import type { PersonaContractV1 } from '../persona/persona_contract';
import { observation, summary, visibleScene } from '../core/consumption_view';
import { timestampMillis } from '../lib/timeline-time';
import { parseTimestampParts } from '../lib/time-utils';
import type { Scene } from '../lib/types';
import { activeAt, observedAt, type TimelineEventStore } from '../storage/timeline_event_store';

export const timelineResolveToolSpec = {
  name: 'timeline_resolve',
  description: 'Read your fictional timeline and baseRevision, without creating or filling anything. Empty input gives calendar, current or last known past observation, and optional character tendencies. Use current + eventId to require the exact result of a successful action. History takes eventId with optional observedAt, a time point (at), a range (from/to), or query for text ranking. Use ISO timestamps including offset. If ambiguous choose a candidate by eventId. A scene_ref identifies only this published observation for this run.',
  inputSchema: {
    type: 'object', additionalProperties: false,
    properties: {
      kind: { type: 'string', enum: ['current', 'history'] },
      eventId: { type: 'string', maxLength: 256 },
      observedAt: { type: 'string' },
      at: { type: 'string' },
      from: { type: 'string' },
      to: { type: 'string' },
      query: { type: 'string', maxLength: 500 },
    },
  },
};

type Reader = Pick<TimelineEventStore, 'readRevision' | 'current' | 'byId' | 'events'>;

function parsedTime(value: unknown): number {
  return typeof value === 'string' && parseTimestampParts(value)?.offset ? timestampMillis(value) : NaN;
}

function parse(args: Record<string, unknown>, now: number) {
  const { kind, eventId, observedAt, at, from, to, query, mode } = args;
  if (Object.keys(args).some(key => key !== 'mode' && !Object.hasOwn(timelineResolveToolSpec.inputSchema.properties, key)) ||
      (mode !== undefined && mode !== 'read_only' && mode !== 'read_only_fast') ||
      (kind !== undefined && kind !== 'current' && kind !== 'history') ||
      (eventId !== undefined && (typeof eventId !== 'string' || !eventId.trim() || eventId.length > 256)) ||
      (query !== undefined && (typeof query !== 'string' || !query.trim() || query.length > 500)) ||
      (observedAt !== undefined && !eventId) ||
      (eventId && [at, from, to, query].some(v => v !== undefined)) ||
      (at !== undefined && [from, to].some(v => v !== undefined))) return;
  const requiresHistory = [observedAt, at, from, to, query].some(v => v !== undefined);
  const history = kind === 'history' || (kind === undefined && mode !== 'read_only_fast' && (eventId || requiresHistory));
  if ((!history && requiresHistory) || (history && mode === 'read_only_fast')) return;
  for (const value of [observedAt, at, from, to]) {
    if (value !== undefined && (!Number.isFinite(parsedTime(value)) || parsedTime(value) > now)) return;
  }
  const start = from === undefined ? undefined : parsedTime(from);
  const end = to === undefined ? now : parsedTime(to);
  if (start !== undefined && start > end) return;
  return {
    kind: history ? 'history' as const : 'current' as const, eventId, start, end,
    at: at === undefined ? undefined : parsedTime(at),
    observed: observedAt === undefined ? undefined : parsedTime(observedAt),
    query: query?.trim().toLowerCase(),
  };
}

type Selection = NonNullable<ReturnType<typeof parse>>;
type Match = { scene?: Scene; candidates?: Scene[]; changed?: boolean };

async function select(reader: Reader, spec: Selection, now: number): Promise<Match> {
  if (spec.eventId) {
    const event = await reader.byId(spec.eventId);
    if (!event || timestampMillis(event.timestamp, event.timezone) > now) return {};
    const time = spec.observed ?? timestampMillis(event.timestamp, event.timezone);
    if (!observedAt(event, time)) return { changed: true };
    return { scene: visibleScene(event, new Date(time).toISOString()) };
  }

  const ranked: Scene[] = [];
  const others: Scene[] = [];
  for await (const event of reader.events(spec.at ?? spec.end, spec.start)) {
    if (spec.at !== undefined && !activeAt(event, spec.at)) continue;
    const time = spec.at ?? timestampMillis(event.timestamp, event.timezone);
    const scene = visibleScene(event, new Date(time).toISOString());
    const searchText = [summary(scene), scene.city, ...(scene.location_props ?? [])].join(' ').toLowerCase();
    const target = !spec.query || searchText.includes(spec.query) ? ranked : others;
    if (target.length < 8) target.push(scene);
    if (ranked.length === 8) break;
  }
  const candidates = [...ranked, ...others].slice(0, 8);
  if (!candidates.length) return {};
  // Search text ranks observations but cannot prove that even a single match is what was meant.
  return candidates.length === 1 && !spec.query ? { scene: candidates[0] } : { candidates };
}

export async function timelineResolve(args: Record<string, unknown>, reader: Reader, now: number, persona?: PersonaContractV1) {
  const spec = parse(args, now);
  if (!spec) return { ok: false as const, code: 'invalid_query', message: 'Read-only query required. Record new snapshots separately with timeline_transition.' };
  if (spec.kind === 'current') {
    const view = await continuity(reader, now, persona);
    if (!view || (spec.eventId && view.current?.event_id !== spec.eventId)) return { ok: false as const, code: 'changed' };
    const { current } = view;
    return {
      ok: true as const, ...view, code: current ? 'present' : 'empty',
      consumption: current ? observation(current, 'current') :
        { query: { kind: spec.kind }, fact: { status: 'empty' as const } },
    };
  }
  const baseRevision = await reader.readRevision();
  const result = await select(reader, spec, now);
  if (result.changed || await reader.readRevision() !== baseRevision) return { ok: false as const, code: 'changed' };
  if (result.candidates) return { ok: true as const, baseRevision, code: 'select_event', candidates: result.candidates };
  if (!result.scene) return {
    ok: true as const, baseRevision, code: 'empty',
    consumption: { query: { kind: spec.kind }, fact: { status: 'empty' as const } },
  };
  return { ok: true as const, baseRevision, code: 'present', consumption: observation(result.scene, spec.kind) };
}
