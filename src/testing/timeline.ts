import type { TimelineRow } from '../../timeline-operation-api';
import { createInMemoryKeyedStoreV2 } from './in_memory_keyed_store';
import { makeTimelineEventKey, TimelineEventStore } from '../storage/timeline_event_store';
import { timelineTransition } from '../tools/timeline_transition';
import type { TimelineEvent } from '../lib/types';

export const NOW = Date.parse('2026-11-11T14:00:00.100Z');
export function harness() {
  const backend = createInMemoryKeyedStoreV2<TimelineRow>();
  const store = new TimelineEventStore(backend, 'p:');
  const write = (args: Record<string, unknown>, operation = 'turn1', now = NOW) =>
    timelineTransition({ action: '擦拭试音用的竹笛', baseRevision: 0, ...args }, store,
      { operation, now, assertCurrent: () => undefined });
  async function legacy(overrides: Record<string, unknown> = {}) {
    const row: TimelineEvent = {
      event_id: 'old', schema_version: '3.0', timestamp: new Date(NOW - 10_000).toISOString(),
      action: '旧书市', location: '河边', estimated_duration_minutes: 60, timezone: 'UTC',
      local_date: '2026-11-11', status: 'active', ...overrides,
    };
    const key = 'p:' + makeTimelineEventKey(row);
    await backend.register(key, row);
    await backend.register('p:id:' + row.event_id, key);
    return row;
  }
  return { backend, store, write, legacy };
}
