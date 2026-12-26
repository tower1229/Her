import { TimelineEventV3 } from '../lib/types';
import { KeyedStoreV2Like } from './keyed_store_adapter';
import { timestampMillis } from '../lib/timeline-time';

export const TIMELINE_EVENTS_NAMESPACE = 'timeline-events-v3';
const KEY_PREFIX = 'evt:';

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

function parseInstantMs(value: string): number {
  const direct = Date.parse(value);
  if (Number.isFinite(direct)) return direct;
  return timestampMillis(value);
}

export function makeTimelineEventKey(event: Pick<TimelineEventV3, 'timestamp' | 'event_id'>): string {
  const ms = parseInstantMs(event.timestamp);
  const isoUtc = Number.isFinite(ms) ? new Date(ms).toISOString() : new Date(0).toISOString();
  return `${KEY_PREFIX}${isoUtc}:${event.event_id}`;
}

export function isEventActiveAt(event: TimelineEventV3, nowMs: number): boolean {
  if (event.status === 'truncated' || event.status === 'completed') return false;
  const startMs = parseInstantMs(event.timestamp);
  if (Number.isNaN(startMs)) return false;
  const elapsedMin = (nowMs - startMs) / 60_000;
  // Never treat future events as currently active.
  if (elapsedMin < 0) return false;
  const duration = Math.max(1, Number(event.estimated_duration_minutes) || 60);
  return elapsedMin < duration;
}

export class TimelineEventStore {
  constructor(private readonly store: KeyedStoreV2Like<TimelineEventV3>) {}

  async putEvent(event: TimelineEventV3): Promise<string> {
    const key = makeTimelineEventKey(event);
    await this.store.register(key, event);
    return key;
  }

  async listAllEvents(): Promise<TimelineEventV3[]> {
    const rows = await this.store.entries();
    return rows
      .filter((row) => row.key.startsWith(KEY_PREFIX))
      .map((row) => row.value)
      .sort((a, b) => parseInstantMs(a.timestamp) - parseInstantMs(b.timestamp));
  }

  async getEventById(eventId: string): Promise<TimelineEventV3 | null> {
    const all = await this.listAllEvents();
    return all.find((e) => e.event_id === eventId) || null;
  }

  async queryEvents(options: QueryEventsOptions = {}): Promise<TimelineEventV3[]> {
    const limit = Math.max(1, options.limit ?? 20);
    const fromMs = options.fromIso ? parseInstantMs(options.fromIso) : Number.NEGATIVE_INFINITY;
    const toMs = options.toIso ? parseInstantMs(options.toIso) : Number.POSITIVE_INFINITY;
    const kw = options.keyword?.trim().toLowerCase() || '';

    let events: TimelineEventV3[];
    if (
      typeof this.store.entriesInKeyRange === 'function'
      && Number.isFinite(fromMs)
      && Number.isFinite(toMs)
      && toMs >= fromMs
    ) {
      try {
        const rows = await this.store.entriesInKeyRange({
          keyStartInclusive: `${KEY_PREFIX}${new Date(fromMs).toISOString()}`,
          keyEndExclusive: `${KEY_PREFIX}${new Date(toMs + 1000).toISOString()}`,
          limit: Math.max(limit * 5, 200),
          order: 'desc',
        });
        events = rows.map((row) => row.value);
      } catch {
        events = (await this.listAllEvents()).reverse().filter((event) => {
          const t = parseInstantMs(event.timestamp);
          return t >= fromMs && t <= toMs;
        });
      }
    } else {
      events = (await this.listAllEvents()).reverse().filter((event) => {
        const t = parseInstantMs(event.timestamp);
        return t >= fromMs && t <= toMs;
      });
    }

    if (kw) {
      events = events.filter((event) => {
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
        return hay.includes(kw);
      });
    }

    return events.slice(0, limit);
  }

  async listDayEvents(localDate: string): Promise<TimelineEventV3[]> {
    const all = await this.listAllEvents();
    return all.filter((event) => event.local_date === localDate);
  }

  async listRecentWindow(
    nowIso: string,
    lookbackHours = 72,
    macroLookbackDays = 7,
    macroThresholdMinutes = 120,
  ): Promise<RecentWindowSnapshot> {
    const nowMs = parseInstantMs(nowIso);
    const effectiveLookbackMs = Math.max(lookbackHours * 3_600_000, macroLookbackDays * 86_400_000);
    const fromIso = new Date(nowMs - effectiveLookbackMs).toISOString();
    const toIso = new Date(nowMs).toISOString();

    const windowEventsDesc = await this.queryEvents({ fromIso, toIso, limit: 200 });
    const windowEventsAsc = [...windowEventsDesc].reverse();

    const recentCutoffMs = nowMs - lookbackHours * 3_600_000;
    const recentEvents = windowEventsAsc.filter((e) => {
      const t = parseInstantMs(e.timestamp);
      return t >= recentCutoffMs && t <= nowMs;
    });

    const activeEvents = windowEventsDesc.filter((e) => isEventActiveAt(e, nowMs));

    const activeMacro = activeEvents.find(
      (e) => !e.parent_event_tag && e.estimated_duration_minutes > macroThresholdMinutes,
    ) || null;

    const activeInstant = activeEvents.find(
      (e) => Boolean(e.parent_event_tag) || e.estimated_duration_minutes <= macroThresholdMinutes,
    ) || null;

    return {
      nowIso,
      activeInstant,
      activeMacro,
      recentEvents,
      activeEvents,
    };
  }

  async truncateEvent(eventId: string, endedAtIso: string): Promise<{ truncated: boolean; event?: TimelineEventV3 }> {
    const existing = await this.getEventById(eventId);
    if (!existing) return { truncated: false };
    const startMs = parseInstantMs(existing.timestamp);
    const endMs = parseInstantMs(endedAtIso);
    if (Number.isNaN(startMs) || Number.isNaN(endMs)) {
      return { truncated: false };
    }
    const elapsedMinutes = Math.max(1, Math.round((endMs - startMs) / 60_000));
    const updated: TimelineEventV3 = {
      ...existing,
      estimated_duration_minutes: Math.min(existing.estimated_duration_minutes, elapsedMinutes),
      status: 'truncated',
      ended_at: endedAtIso,
    };
    await this.putEvent(updated);
    return { truncated: true, event: updated };
  }

  async appendWithDedupe(
    event: TimelineEventV3,
    dedupeWindowMinutes = 120,
  ): Promise<{ written: boolean; reason?: string; existing?: TimelineEventV3; event?: TimelineEventV3 }> {
    const eventMs = parseInstantMs(event.timestamp);
    const fromIso = new Date(eventMs - dedupeWindowMinutes * 60_000).toISOString();
    const toIso = new Date(eventMs + 60_000).toISOString();
    const nearby = await this.queryEvents({ fromIso, toIso, limit: 50 });

    const duplicate = nearby.find(
      (existing) =>
        existing.fingerprint === event.fingerprint
        || (existing.location === event.location && existing.action === event.action),
    );
    if (duplicate) {
      return { written: false, reason: 'duplicate_recent_event', existing: duplicate };
    }
    await this.putEvent(event);
    return { written: true, event };
  }

  async clear(): Promise<void> {
    await this.store.clear();
  }
}
