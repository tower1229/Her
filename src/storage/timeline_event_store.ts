import { TimelineEventV3 } from '../lib/types';
import type { TimelineRow } from '../../timeline-operation-api';
import { KeyedStoreV2Like } from './keyed_store_adapter';
import { timestampMillis } from '../lib/timeline-time';
import { unspecifiedAppearance } from '../lib/inherit-appearance';

export const TIMELINE_EVENTS_NAMESPACE = 'timeline-events-v3';
const PAGE_SIZE = 64;
const MAX_SEARCH_ROWS = 4096;
const MAX_CONFLICT_RETRIES = 16;
const MINUTE = 60_000;

export interface QueryEventsOptions {
  fromIso?: string;
  toIso?: string;
  keyword?: string;
  limit?: number;
}

export interface RecentWindowSnapshot {
  nowIso: string;
  activeInstant: TimelineEventV3 | null;
  activeMacro: TimelineEventV3 | null;
  recentEvents: TimelineEventV3[];
  activeEvents: TimelineEventV3[];
}

type SceneMode = 'interrupt' | 'append' | 'insert_micro_task' | 'initialize' | 'rebuild' | 'implicit' | 'generated' | 'observation';

export interface ScenePrecondition {
  revision: number;
  assertActive?: () => void;
}

interface CommitResult {
  written: boolean;
  reason?: string;
  existing?: TimelineEventV3;
  event?: TimelineEventV3;
  truncatedEventId?: string;
}

function parseInstantMs(value: string): number {
  const direct = Date.parse(value);
  return Number.isFinite(direct) ? direct : timestampMillis(value);
}

export function makeTimelineEventKey(event: Pick<TimelineEventV3, 'timestamp' | 'event_id'>): string {
  return 'evt:' + new Date(parseInstantMs(event.timestamp)).toISOString() + ':' + event.event_id;
}

export function isEventActiveAt(event: TimelineEventV3, nowMs: number): boolean {
  if (event.status !== 'active') return false;
  const elapsed = nowMs - parseInstantMs(event.timestamp);
  return elapsed >= 0 && elapsed < Math.max(1, event.estimated_duration_minutes) * MINUTE;
}

function isMacro(event: TimelineEventV3, threshold: number): boolean {
  return !event.parent_event_tag && event.estimated_duration_minutes > threshold;
}

// Two tools may commit in a single clock tick. Random UUID order must not
// resurrect a superseded journey or its clothing when the next turn is late.
function chronological(a: TimelineEventV3, b: TimelineEventV3) {
  return parseInstantMs(a.timestamp) - parseInstantMs(b.timestamp) ||
    Number(a.status === 'active') - Number(b.status === 'active') ||
    Number(Boolean(a.parent_event_tag)) - Number(Boolean(b.parent_event_tag));
}

function truncated(event: TimelineEventV3, endedAt: string): TimelineEventV3 {
  const elapsed = parseInstantMs(endedAt) - parseInstantMs(event.timestamp);
  if (!Number.isFinite(elapsed) || elapsed < 0) throw new Error('Invalid timeline interval');
  return {
    ...event,
    status: 'truncated',
    ended_at: endedAt,
    estimated_duration_minutes: Math.min(event.estimated_duration_minutes, Math.max(1, Math.round(elapsed / MINUTE))),
  };
}

export function searchableText(event: TimelineEventV3): string {
  return [
      event.location, event.city, event.place?.name, event.action, event.appearance, event.emotion_primary, event.emotion_secondary,
    event.environment_mood, event.parent_event_phase, ...(event.location_props || []),
  ].filter(Boolean).join(' ').toLowerCase();
}

export class TimelineEventStore {
  constructor(
    private readonly store: KeyedStoreV2Like<TimelineRow>,
    private readonly partition = 'test:',
    private readonly macroThreshold = 120,
  ) {}

  private async getEpochStartMs(): Promise<number | undefined> {
    const raw = await this.store.lookup(this.partition + 'epoch_start_iso');
    if (typeof raw !== 'string' || !raw) return undefined;
    const ms = parseInstantMs(raw);
    return Number.isFinite(ms) ? ms : undefined;
  }

  private async *scan(fromMs?: number, toMs?: number, maxRows = Infinity, respectEpoch = true): AsyncGenerator<TimelineEventV3> {
    const epochStartMs = respectEpoch ? await this.getEpochStartMs() : undefined;
    const effectiveFromMs = epochStartMs !== undefined
      ? (fromMs === undefined ? epochStartMs : Math.max(fromMs, epochStartMs))
      : fromMs;
    const prefix = this.partition + 'evt:';
    const start = effectiveFromMs === undefined ? prefix : prefix + new Date(effectiveFromMs).toISOString();
    let end = toMs === undefined ? prefix + '~' : prefix + new Date(toMs + 1).toISOString();
    if (!this.store.entriesInKeyRange) throw new Error('Timeline requires entriesInKeyRange');
    while (maxRows > 0 && end > start) {
      const limit = Math.min(PAGE_SIZE, maxRows);
      const rows = await this.store.entriesInKeyRange({
        keyStartInclusive: start, keyEndExclusive: end, order: 'desc', limit,
      });
      for (const row of rows) {
        if (row.key < start || row.key >= end || typeof row.value !== 'object') {
          throw new Error('Out-of-range timeline row');
        }
        end = row.key;
        yield row.value;
      }
      if (rows.length < limit) break;
      maxRows -= rows.length;
    }
  }

  // Only bounded historical recall scans a partition. Daily/active reads always
  // pass timestamp bounds. ID reads use the index written in the same transaction.
  historicalEvents(throughIso?: string): AsyncGenerator<TimelineEventV3> {
    return this.scan(undefined, throughIso ? parseInstantMs(throughIso) : undefined, MAX_SEARCH_ROWS);
  }

  async getEventById(eventId: string): Promise<TimelineEventV3 | null> {
    if (!eventId || eventId.length > 256) return null;
    const key = await this.store.lookup(this.partition + 'id:' + eventId);
    if (typeof key !== 'string' || !key.startsWith(this.partition + 'evt:')) return null;
    const event = await this.store.lookup(key);
    return typeof event === 'object' && event.event_id === eventId ? event : null;
  }

  // A camera reference is not a grant to read a previous persona's timeline.
  async atObservation(eventId: string, observedAt: string, now: string) {
    const time = parseInstantMs(observedAt);
    if (!Number.isFinite(time) || time > parseInstantMs(now)) return;
    const event = await this.getEventById(eventId);
    if (!event) return;
    const start = parseInstantMs(event.timestamp);
    const epoch = await this.getEpochStartMs();
    if ((epoch !== undefined && start < epoch) || time < start) return;
    const end = event.ended_at ? parseInstantMs(event.ended_at) : start + event.estimated_duration_minutes * MINUTE;
    return time < end ? event : undefined;
  }

  async queryEvents(options: QueryEventsOptions = {}): Promise<TimelineEventV3[]> {
    const limit = Math.min(MAX_SEARCH_ROWS, Math.max(1, options.limit ?? 20));
    const from = options.fromIso ? parseInstantMs(options.fromIso) : undefined;
    const to = options.toIso ? parseInstantMs(options.toIso) : undefined;
    const keyword = options.keyword?.trim().toLowerCase();
    const hits: TimelineEventV3[] = [];
    for await (const event of this.scan(from, to, MAX_SEARCH_ROWS)) {
      if (!keyword || searchableText(event).includes(keyword)) hits.push(event);
      if (hits.length >= limit) break;
    }
    return hits;
  }

  async listDayEvents(localDate: string, throughIso?: string): Promise<TimelineEventV3[]> {
    // Include both date-line extremes, then compare the persisted civil date.
    const midnight = Date.parse(localDate + 'T00:00:00Z');
    const upper = Math.min(midnight + 38 * 3_600_000, throughIso ? parseInstantMs(throughIso) : Infinity);
    const events: TimelineEventV3[] = [];
    for await (const event of this.scan(midnight - 14 * 3_600_000, upper)) {
      if (event.local_date === localDate) events.push(event);
    }
    return events.sort(chronological);
  }

  async listRecentWindow(
    nowIso: string, lookbackHours = 72, macroLookbackDays = 7, macroThresholdMinutes = this.macroThreshold,
  ): Promise<RecentWindowSnapshot> {
    const nowMs = parseInstantMs(nowIso);
    const recentCutoff = nowMs - lookbackHours * 3_600_000;
    const start = Math.min(recentCutoff, nowMs - macroLookbackDays * 86_400_000);
    const activeEvents: TimelineEventV3[] = [];
    const recentEvents: TimelineEventV3[] = [];
    for await (const event of this.scan(start, nowMs)) {
      if (recentEvents.length < 200 && parseInstantMs(event.timestamp) >= recentCutoff) recentEvents.push(event);
      if (isEventActiveAt(event, nowMs)) activeEvents.push(event);
    }
    return {
      nowIso, activeEvents, recentEvents: recentEvents.sort(chronological),
      activeMacro: activeEvents.find((e) => isMacro(e, macroThresholdMinutes)) ?? null,
      activeInstant: activeEvents.find((e) => !isMacro(e, macroThresholdMinutes)) ?? null,
    };
  }

  async readRevision(): Promise<number> {
    const revision = await this.store.lookup(this.partition + 'revision') ?? 0;
    if (typeof revision !== 'number' || !Number.isSafeInteger(revision)) throw new Error('Invalid timeline revision');
    return revision;
  }

  private async mutate<T>(
    plan: (revision: number) => Promise<{ changes: TimelineEventV3[]; result: T; epochStartIso?: string }>,
    assertActive?: () => void,
  ): Promise<T> {
    if (!this.store.createOperation) throw new Error('Timeline requires atomic state operations');
    const operation = this.store.createOperation([this.store], {
      moduleName: 'timeline-operation-api.js', exportName: 'executeTimelineCommit',
    });
    const partition = this.partition;
    for (let attempt = 0; attempt < MAX_CONFLICT_RETRIES; attempt++) {
      const revision = await this.readRevision();
      const { changes, result, epochStartIso } = await plan(revision);
      if (!changes.length) return result;
      assertActive?.();
      const receipt = await operation.execute({
        type: 'commit',
        input: {
          partition,
          revision,
          changes: changes.map(event => ({ key: partition + makeTimelineEventKey(event), event })),
          ...(epochStartIso ? { epochStartIso } : {}),
        },
      }, { writeStores: [0] });
      if (receipt.value) return result;
      // Only a confirmed revision conflict is retryable. Never replay unknown outcomes.
    }
    throw new Error('Timeline write contention persisted after retries');
  }

  async putEvent(event: TimelineEventV3): Promise<string> {
    return this.mutate(async () => ({ changes: [event], result: this.partition + makeTimelineEventKey(event) }));
  }

  // Enrich an old placeholder without creating a second activity or rewriting
  // an actual garment, fitting, past event or previous persona.
  async fillCurrentAppearance(eventId: string, appearance: string, now: string, guard: ScenePrecondition) {
    if (unspecifiedAppearance(appearance)) return false;
    return this.mutate<boolean>(async revision => {
      if (guard.revision !== revision) return { changes: [], result: false };
      const window = await this.listRecentWindow(now);
      const event = window.activeInstant ?? window.activeMacro;
      if (!event || event.event_id !== eventId || event.fitting || !unspecifiedAppearance(event.appearance)) {
        return { changes: [], result: false };
      }
      return { changes: [{ ...event, appearance }], result: true };
    }, guard.assertActive);
  }

  async truncateEvent(eventId: string, endedAtIso: string): Promise<{ truncated: boolean; event?: TimelineEventV3 }> {
    return this.mutate<{ truncated: boolean; event?: TimelineEventV3 }>(async () => {
      const existing = await this.getEventById(eventId);
      if (!existing || !isEventActiveAt(existing, parseInstantMs(endedAtIso))) {
        return { changes: [], result: { truncated: false } };
      }
      const event = truncated(existing, endedAtIso);
      return { changes: [event], result: { truncated: true, event } };
    });
  }

  private async findDuplicate(event: TimelineEventV3, minutes: number): Promise<TimelineEventV3 | undefined> {
    const start = parseInstantMs(event.timestamp);
    for await (const row of this.scan(start - minutes * MINUTE, start + MINUTE)) {
      if (row.appearance === event.appearance && row.city_id === event.city_id && row.place?.id === event.place?.id &&
          (row.fingerprint === event.fingerprint || (row.location === event.location && row.action === event.action))) {
        return row;
      }
    }
    return undefined;
  }

  async appendWithDedupe(event: TimelineEventV3, dedupeWindowMinutes = 120): Promise<CommitResult> {
    return this.commitScene(event, 'generated', event.timestamp, dedupeWindowMinutes);
  }

  async commitScene(
    event: TimelineEventV3,
    mode: SceneMode,
    nowIso: string,
    dedupeMinutes = 120,
    observedInstantId?: string | null,
    precondition?: ScenePrecondition,
  ): Promise<CommitResult> {
    const start = parseInstantMs(event.timestamp);
    const now = parseInstantMs(nowIso);
    const isDerived = mode === 'implicit' || mode === 'generated';
    return this.mutate<CommitResult>(async revision => {
      // Recheck on every CAS retry. A plan from an older life or journey must
      // never be re-applied against the state that replaced it.
      if (precondition && precondition.revision !== revision) {
        return { changes: [], result: { written: false, reason: 'newer_scene' } };
      }
      if (mode === 'observation' && (!precondition || !isEventActiveAt(event, now))) {
        return { changes: [], result: { written: false, reason: 'invalid_observation' } };
      }
      if (mode === 'initialize' || mode === 'rebuild') {
        const existing = await this.getEventById(event.event_id);
        if (existing) return { changes: [], result: { written: false, reason: 'duplicate_event_id', existing } };
      }
      if (isDerived) {
        const existing = await this.findDuplicate(event, dedupeMinutes);
        if (existing) return { changes: [], result: { written: false, reason: 'duplicate_recent_event', existing } };
      }

      // A reply or a planner may finish after a newer turn has already committed.
      // End the older insertion at its successor, never the other way around.
      const macro = isMacro(event, this.macroThreshold);
      let successor: TimelineEventV3 | undefined;
      const end = start + event.estimated_duration_minutes * MINUTE;
      for await (const later of this.scan(start + 1, Math.min(end - 1, start + 7 * 86_400_000))) {
        if (isMacro(later, this.macroThreshold) === macro) successor = later;
      }
      const inserted = successor ? truncated(event, successor.timestamp) : event;
      const changes = [inserted];
      const result: CommitResult = { written: true, event: inserted };
      const epochStartIso = mode === 'rebuild' ? new Date(start).toISOString() : undefined;
      if (!isEventActiveAt(inserted, now)) {
        if (mode === 'observation') return { changes: [], result: { written: false, reason: 'newer_scene' } };
        return { changes, result, epochStartIso };
      }

      const window = await this.listRecentWindow(nowIso);
      if (mode === 'observation' && (window.activeInstant || window.activeMacro?.event_id !== event.parent_event_tag)) {
        return { changes: [], result: { written: false, reason: 'newer_scene' } };
      }
      if (isDerived && observedInstantId !== undefined && window.activeInstant &&
          window.activeInstant.event_id !== observedInstantId &&
          parseInstantMs(window.activeInstant.timestamp) >= start) {
        return { changes: [], result: { written: false, existing: window.activeInstant, reason: 'newer_scene' } };
      }
      if (event.parent_event_tag && window.activeMacro?.event_id !== event.parent_event_tag) {
        throw new Error('Macro event no longer active');
      }
      for (const previous of window.activeEvents) {
        if (parseInstantMs(previous.timestamp) > start || previous.event_id === event.event_id) continue;
        const previousMacro = isMacro(previous, this.macroThreshold);
        const replaceMacro = macro || mode === 'rebuild' || (mode === 'interrupt' && !window.activeInstant);
        if (previousMacro && !replaceMacro) continue;
        changes.push(truncated(previous, event.timestamp));
        result.truncatedEventId ??= previous.event_id;
      }
      return { changes, result, epochStartIso };
    }, precondition?.assertActive);
  }
}
