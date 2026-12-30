import type { TimelineRow } from '../../timeline-operation-api';
import { createInMemoryKeyedStoreV2 } from '../testing/in_memory_keyed_store';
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
  it('can reference an earlier observation only within its interval and the current persona', async () => {
    const store = new TimelineEventStore(createInMemoryKeyedStoreV2());
    const first = makeEvent({ event_id: 'first' });
    const later = makeEvent({ event_id: 'later', timestamp: '2026-12-25T10:12:00+08:00' });
    await store.commitScene(first, 'initialize', first.timestamp);
    await store.commitScene(later, 'interrupt', later.timestamp);
    const observed = '2026-12-25T10:11:00+08:00';
    expect((await store.atObservation('first', observed, later.timestamp))?.event_id).toBe('first');
    expect(await store.atObservation('first', later.timestamp, later.timestamp)).toBeUndefined();
    expect(await store.atObservation('later', observed, later.timestamp)).toBeUndefined();
    expect(await store.atObservation('later', '2026-12-25T10:14:00+08:00', later.timestamp)).toBeUndefined();
    const rebuilt = makeEvent({ timestamp: '2026-12-25T10:15:00+08:00' });
    await store.commitScene(rebuilt, 'rebuild', rebuilt.timestamp);
    expect(await store.atObservation('first', observed, rebuilt.timestamp)).toBeUndefined();
  });
  it('commits only one duplicate across independent clients racing on the same partition', async () => {
    const backend = createInMemoryKeyedStoreV2<TimelineEventV3>();
    const writes = await Promise.all(Array.from({ length: 8 }, (_, index) =>
      new TimelineEventStore(backend).appendWithDedupe(makeEvent({ event_id: 'race-' + index })),
    ));
    expect(writes.filter((result) => result.written)).toHaveLength(1);
    const winner = writes.find(result => result.written);
    if (!winner?.event) throw new Error('Missing winning event');
    for (const result of writes.filter((item) => !item.written)) {
      expect(result.existing?.event_id).toBe(winner.event.event_id);
    }
  });

  it('rolls back the new row, index and revision when truncation fails, without replay', async () => {
    const backend = createInMemoryKeyedStoreV2<TimelineRow>();
    const store = new TimelineEventStore(backend, 'a:');
    await store.putEvent(makeEvent({ event_id: 'before' }));
    const prior = await backend.lookup('a:id:before');
    // Corrupt only the old index: the worker will fail on its second change.
    await backend.register('a:id:before', 'a:evt:unexpected');
    const before = await backend.entries();
    const createOperation = backend.createOperation!.bind(backend);
    const execute = jest.fn(createOperation([backend], {
      moduleName: 'timeline-operation-api.js', exportName: 'executeTimelineCommit',
    }).execute);
    backend.createOperation = () => ({ execute });
    const event = makeEvent({ event_id: 'after', timestamp: '2026-12-25T10:30:00+08:00' });
    await expect(store.commitScene(event, 'interrupt', event.timestamp)).rejects.toThrow('ID collision');
    expect(execute).toHaveBeenCalledTimes(1);
    expect(await backend.entries()).toEqual(before);
    expect(await store.getEventById('after')).toBeNull();
    await backend.register('a:id:before', prior!);
    expect((await store.getEventById('before'))?.status).toBe('active');
  });

  it('stops an overlapping backfill at the earliest newer scene even across timezone offsets', async () => {
    const store = new TimelineEventStore(createInMemoryKeyedStoreV2<TimelineRow>());
    const now = '2026-12-25T10:30:00+08:00';
    const earlier = makeEvent({ event_id: 'past', location: '旧居', fingerprint: 'old' });
    const first = makeEvent({ event_id: 'current', timestamp: '2026-12-25T02:15:00Z' });
    await store.putEvent(first);
    const result = await store.commitScene(earlier, 'implicit', now);
    expect(result.event).toMatchObject({ status: 'truncated', ended_at: first.timestamp, estimated_duration_minutes: 15 });
    expect((await store.listRecentWindow(now)).activeEvents.map(e => e.event_id)).toEqual(['current']);
  });

  it('pages through dense history with inclusive time bounds and no entries() fallback', async () => {
    const backend = createInMemoryKeyedStoreV2<TimelineEventV3>();
    const store = new TimelineEventStore(backend);
    const anchor = '2026-12-25T10:00:00+08:00';
    await store.putEvent(makeEvent({ event_id: 'macro', timestamp: anchor, location: 'oldest', estimated_duration_minutes: 1440 }));
    for (let i = 1; i <= 260; i++) {
      await store.putEvent(makeEvent({
        event_id: String(i),
        timestamp: new Date(Date.parse(anchor) + i * 1000).toISOString(),
        status: 'completed',
      }));
    }
    const fullScan = jest.spyOn(backend, 'entries').mockRejectedValue(new Error('PLUGIN_STATE_LIMIT_EXCEEDED'));
    const ranges = jest.spyOn(backend, 'entriesInKeyRange');
    expect((await store.listDayEvents('2026-12-25'))).toHaveLength(261);
    expect((await store.listRecentWindow('2026-12-25T11:00:00+08:00')).activeMacro?.event_id).toBe('macro');
    expect((await store.queryEvents({ keyword: 'oldest', limit: 1 }))[0]?.event_id).toBe('macro');
    expect(await store.queryEvents({ fromIso: anchor, toIso: anchor })).toHaveLength(1);
    expect(ranges.mock.calls.every(([range]) => range.limit <= 128)).toBe(true);
    ranges.mockClear();
    expect((await store.getEventById('macro'))?.location).toBe('oldest');
    expect(ranges).not.toHaveBeenCalled();
    expect((await store.truncateEvent('macro', '2026-12-25T09:00:00+08:00')).truncated).toBe(false);
    expect((await store.truncateEvent('macro', '2026-12-25T11:00:00+08:00')).truncated).toBe(true);
    expect(fullScan).not.toHaveBeenCalled();
    ranges.mockRejectedValueOnce(new Error('read unavailable'));
    await expect(store.listRecentWindow(anchor)).rejects.toThrow('read unavailable');
    expect(fullScan).not.toHaveBeenCalled();
  });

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
    expect(daliHits[0]?.event_id).toBe('evt-old');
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

  it('keeps epoch_start_iso monotonic so an older out-of-order rebuild cannot roll it backwards', async () => {
    const backend = createInMemoryKeyedStoreV2<TimelineRow>();
    const store = new TimelineEventStore(backend, 'mono:');
    const newer = makeEvent({
      event_id: 'evt-rebuild-new',
      timestamp: '2026-12-29T20:30:00+08:00',
      local_date: '2026-12-29',
      location: '新阁楼',
      fingerprint: 'fp-new',
    });
    const older = makeEvent({
      event_id: 'evt-rebuild-old',
      timestamp: '2026-12-28T10:00:00+08:00',
      local_date: '2026-12-28',
      location: '旧居',
      fingerprint: 'fp-old',
    });

    await store.commitScene(newer, 'rebuild', newer.timestamp);
    const epochAfterNewer = await backend.lookup('mono:epoch_start_iso');
    expect(epochAfterNewer).toBe('2026-12-29T12:30:00.000Z');

    await store.commitScene(older, 'rebuild', newer.timestamp);
    expect(await backend.lookup('mono:epoch_start_iso')).toBe('2026-12-29T12:30:00.000Z');
    const win = await store.listRecentWindow('2026-12-29T20:40:00+08:00', 72);
    expect(win.recentEvents.map((e) => e.event_id)).toEqual(['evt-rebuild-new']);
  });
});
