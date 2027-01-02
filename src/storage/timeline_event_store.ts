import type { TimelineEvent } from '../lib/types';
import type { TimelineRow } from '../../timeline-operation-api';
import type { KeyedStoreV2Like } from './keyed_store_adapter';
import { timestampMillis } from '../lib/timeline-time';

// Preserve the existing partition, indexes and any historical read boundary.
export const TIMELINE_EVENTS_NAMESPACE = 'timeline-events-v3';
const PAGE_SIZE = 64;
const MAX_SEARCH_ROWS = 4096;
const MINUTE = 60_000;
export const MAX_DURATION_MINUTES = 7 * 24 * 60;

function instant(event: TimelineEvent) {
  return timestampMillis(event.timestamp, event.timezone);
}

export function makeTimelineEventKey(event: TimelineEvent): string {
  const order = event.schema_version === '4.0' ? String(event.commit_revision).padStart(16, '0') + ':' : '';
  return 'evt:' + new Date(instant(event)).toISOString() + ':' + order + event.event_id;
}

export function activeAt(event: TimelineEvent, time: number): boolean {
  const start = instant(event);
  const end = event.ended_at ? timestampMillis(event.ended_at, event.timezone)
    : start + event.estimated_duration_minutes * MINUTE;
  return start <= time && time < end;
}

// A second commit can replace a snapshot in the same millisecond. Its exact
// historical identity remains observable even with an empty active interval.
export function observedAt(event: TimelineEvent, time: number): boolean {
  return instant(event) === time || activeAt(event, time);
}

export type CommitResult =
  | { ok: true; event: TimelineEvent; replay: boolean }
  | { ok: false; code: 'changed' | 'clock_regressed' };

export class TimelineEventStore {
  constructor(
    private readonly store: KeyedStoreV2Like<TimelineRow>,
    private readonly partition: string,
  ) {}

  async readRevision(): Promise<number> {
    const revision = await this.store.lookup(this.partition + 'revision') ?? 0;
    if (!Number.isSafeInteger(revision) || typeof revision !== 'number' || revision < 0) {
      throw new Error('Invalid timeline revision');
    }
    return revision;
  }

  private async epoch(): Promise<number> {
    const raw = await this.store.lookup(this.partition + 'epoch_start_iso');
    if (raw === undefined) return -Infinity;
    const ms = typeof raw === 'string' ? timestampMillis(raw) : NaN;
    if (!Number.isFinite(ms)) throw new Error('Invalid timeline boundary');
    return ms;
  }

  async *events(through: number, from = -Infinity, maxRows = MAX_SEARCH_ROWS): AsyncGenerator<TimelineEvent> {
    const startMs = Math.max(from, await this.epoch());
    const prefix = this.partition + 'evt:';
    const start = Number.isFinite(startMs) ? prefix + new Date(startMs).toISOString() : prefix;
    let end = prefix + new Date(through + 1).toISOString();
    if (!this.store.entriesInKeyRange) throw new Error('Timeline requires entriesInKeyRange');
    while (maxRows > 0 && end > start) {
      const limit = Math.min(PAGE_SIZE, maxRows);
      const rows = await this.store.entriesInKeyRange({
        keyStartInclusive: start, keyEndExclusive: end, order: 'desc', limit,
      });
      for (const row of rows) {
        const event = row.value;
        if (row.key < start || row.key >= end || !event || typeof event !== 'object' ||
            !isSupported(event) || this.partition + makeTimelineEventKey(event) !== row.key) {
          throw new Error('Invalid timeline row');
        }
        end = row.key;
        yield event;
      }
      if (rows.length < limit) break;
      maxRows -= rows.length;
    }
  }

  async byId(eventId: string): Promise<TimelineEvent | undefined> {
    const key = await this.store.lookup(this.partition + 'id:' + eventId);
    if (key === undefined) return;
    if (typeof key !== 'string' || !key.startsWith(this.partition + 'evt:')) throw new Error('Invalid event index');
    const event = await this.store.lookup(key);
    if (!event || typeof event !== 'object' || !isSupported(event) ||
        event.event_id !== eventId || this.partition + makeTimelineEventKey(event) !== key) throw new Error('Invalid indexed event');
    if (instant(event) >= await this.epoch()) return event;
    return;
  }

  // New snapshots replace all active predecessors. Only legacy rows can overlap.
  async current(now: number): Promise<TimelineEvent | undefined> {
    const active = await this.active(now);
    return active.find(event => event.parent_event_tag) ?? active[0];
  }

  private async active(now: number): Promise<TimelineEvent[]> {
    const rows: TimelineEvent[] = [];
    for await (const event of this.events(now, now - MAX_DURATION_MINUTES * MINUTE)) {
      if (event.status === 'active' && activeAt(event, now)) rows.push(event);
      if (event.schema_version === '4.0') break;
    }
    return rows;
  }

  private async committed(event: TimelineEvent): Promise<CommitResult> {
    const byCall = await this.byId(event.event_id);
    if (byCall) return replay(byCall, event);
    if (event.origin_run) {
      const id = await this.store.lookup(this.partition + 'rev:' + event.commit_revision);
      const previous = typeof id === 'string' ? await this.byId(id) : undefined;
      if (previous?.origin_run === event.origin_run) return replay(previous, event);
    }
    return { ok: false, code: 'changed' };
  }

  async commit(
    event: TimelineEvent, revision: number, assertCurrent: () => void,
  ): Promise<CommitResult> {
    const existing = await this.byId(event.event_id);
    if (existing) return replay(existing, event);
    if (revision !== await this.readRevision()) return this.committed(event);
    const now = instant(event);
    if (now < await this.epoch()) return { ok: false, code: 'clock_regressed' };
    for await (const latest of this.events(Date.UTC(9999, 0, 1), now + 1, 1)) {
      if (latest.schema_version === '4.0') return { ok: false, code: 'clock_regressed' };
    }
    const prior = await this.active(now);
    const changes = [...prior.map(row => ({
      ...row, status: 'truncated' as const, ended_at: event.timestamp,
    })), event].map(row => ({ key: this.partition + makeTimelineEventKey(row), event: row }));
    if (!this.store.createOperation) throw new Error('Timeline requires atomic state operations');
    const operation = this.store.createOperation([this.store], {
      moduleName: 'timeline-operation-api.js', exportName: 'executeTimelineCommit',
    });
    assertCurrent();
    try {
      const receipt = await operation.execute({
        type: 'commit', input: { partition: this.partition, revision, changes },
      }, { writeStores: [0] });
      if (receipt.value) return { ok: true, event, replay: false };
    } catch (error) {
      // A lost response need not turn into another write.
      assertCurrent();
      const saved = await this.committed(event);
      if (saved.ok) return saved;
      throw error;
    }
    return this.committed(event);
  }
}

function replay(previous: TimelineEvent, request: TimelineEvent): CommitResult {
  const fields: (keyof TimelineEvent)[] = [
    'commit_revision', 'action', 'location', 'city_id', 'appearance', 'location_props', 'mirror', 'estimated_duration_minutes',
  ];
  if (fields.some(field => JSON.stringify(previous[field]) !== JSON.stringify(request[field]))) {
    return { ok: false, code: 'changed' };
  }
  return { ok: true, event: previous, replay: true };
}

function isSupported(event: TimelineEvent) {
  if (event.schema_version !== '3.0' && event.schema_version !== '4.0') return false;
  if (event.schema_version === '4.0' && (
    !Number.isSafeInteger(event.commit_revision) ||
    (event.mirror !== undefined && !['available', 'unavailable'].includes(event.mirror)) ||
    (event.location_props !== undefined && (!Array.isArray(event.location_props) ||
      event.location_props.length > 12 || event.location_props.some(v => typeof v !== 'string' || v.length > 120)))
  )) return false;
  return [event.event_id, event.timestamp, event.timezone, event.action].every(v => typeof v === 'string' && v.length > 0) &&
    [event.location, event.appearance, event.city, event.city_id].every(v => v === undefined || typeof v === 'string') &&
    ['active', 'completed', 'truncated'].includes(event.status) &&
    (!event.ended_at || Number.isFinite(timestampMillis(event.ended_at, event.timezone))) &&
    Number.isFinite(event.estimated_duration_minutes) && event.estimated_duration_minutes > 0;
}
