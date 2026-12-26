import { createInMemoryKeyedStoreV2 } from './keyed_store_adapter';
import { TimelineEventStore } from './timeline_event_store';
import { TimelineEventV3 } from '../lib/types';

function makeEvent(overrides: Partial<TimelineEventV3> = {}): TimelineEventV3 {
  return {
    schema_version: '3.0',
    event_id: overrides.event_id || `evt-${Math.random().toString(36).slice(2, 8)}`,
    timestamp: overrides.timestamp || '2026-12-25T10:00:00+08:00',
    local_date: overrides.local_date || '2026-12-25',
    timezone: 'Asia/Shanghai',
    location: overrides.location || '家中书房',
    action: overrides.action || '看小说',
    activity_mode: overrides.activity_mode || 'leisure',
    appearance: overrides.appearance || '浅色家居服',
    emotion_primary: overrides.emotion_primary || '平静',
    estimated_duration_minutes: overrides.estimated_duration_minutes ?? 90,
    status: overrides.status || 'active',
    source: overrides.source || 'explicit_transition',
    confidence: 0.9,
    fingerprint: overrides.fingerprint || 'fp-default',
    ...overrides,
  };
}

describe('TimelineEventStore on openKeyedStoreV2 (TC-04 & TC-05.4)', () => {
  it('supports lexical range queries, keyword search, and future-event defense', async () => {
    const store = new TimelineEventStore(createInMemoryKeyedStoreV2<TimelineEventV3>());
    await store.putEvent(makeEvent({ event_id: 'evt-old', timestamp: '2026-12-01T15:00:00+08:00', local_date: '2026-12-01', location: '大理古城', action: '洱海边骑车', fingerprint: 'fp-dali' }));
    await store.putEvent(makeEvent({ event_id: 'evt-now', timestamp: '2026-12-25T10:00:00+08:00', local_date: '2026-12-25', location: '家中书房', action: '看小说', fingerprint: 'fp-now' }));
    await store.putEvent(makeEvent({ event_id: 'evt-future', timestamp: '2026-12-25T18:00:00+08:00', local_date: '2026-12-25', location: '未来餐厅', action: '吃晚饭', fingerprint: 'fp-future' }));

    const win = await store.listRecentWindow('2026-12-25T10:30:00+08:00', 72, 7, 120);
    expect(win.activeInstant?.event_id).toBe('evt-now');
    expect(win.activeEvents.some((e) => e.event_id === 'evt-future')).toBe(false);

    const daliHits = await store.queryEvents({ keyword: '大理' });
    expect(daliHits).toHaveLength(1);
    expect(daliHits[0].event_id).toBe('evt-old');
  });

  it('looks back 7 days for still-active cross-day macro events (TC-05.4)', async () => {
    const store = new TimelineEventStore(createInMemoryKeyedStoreV2<TimelineEventV3>());
    await store.putEvent(makeEvent({
      event_id: 'evt-trip',
      timestamp: '2026-12-22T09:00:00+08:00',
      local_date: '2026-12-22',
      location: '云南大理',
      action: '五天旅行',
      estimated_duration_minutes: 5 * 24 * 60,
      fingerprint: 'fp-trip',
    }));

    const win = await store.listRecentWindow('2026-12-25T14:00:00+08:00', 72, 7, 120);
    expect(win.activeMacro?.event_id).toBe('evt-trip');
    expect(win.activeInstant).toBeNull();
  });

  it('truncates prior events accurately and deduplicates recent repeats', async () => {
    const store = new TimelineEventStore(createInMemoryKeyedStoreV2<TimelineEventV3>());
    const ev = makeEvent({ event_id: 'evt-1', timestamp: '2026-12-25T10:00:00+08:00', estimated_duration_minutes: 120, fingerprint: 'fp-1' });
    expect((await store.appendWithDedupe(ev)).written).toBe(true);
    expect((await store.appendWithDedupe({ ...ev, event_id: 'evt-2' })).written).toBe(false);

    const trunc = await store.truncateEvent('evt-1', '2026-12-25T10:25:30+08:00');
    expect(trunc.truncated).toBe(true);
    expect(trunc.event?.status).toBe('truncated');
    expect(trunc.event?.estimated_duration_minutes).toBe(26);
  });
});
