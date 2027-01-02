import { harness, NOW } from '../testing/timeline';
import { TimelineEventStore } from './timeline_event_store';
import { timelineTransition } from '../tools/timeline_transition';

describe('conditional timeline snapshots', () => {
  it('orders simultaneous independent actions even with the same text, fences stale conditions, and replays by operation', async () => {
    const { store, write } = harness();
    const a = await write({});
    const b = await write({ baseRevision: 1 }, 'B');
    expect(a.ok && b.ok).toBe(true);
    if (!a.ok || !b.ok) throw new Error('Expected writes');
    expect(a.eventId).not.toBe(b.eventId);
    expect((await store.current(NOW))?.event_id).toBe(b.eventId);
    expect((await store.byId(a.eventId))?.status).toBe('truncated');
    expect(await write({}, 'turn1', NOW + 1000)).toEqual({ ...a, replay: true });
    expect(await write({ action: 'another', baseRevision: 2 })).toEqual({ ok: false, code: 'changed' });
    expect(await write({}, 'C')).toEqual({ ok: false, code: 'changed' });
    expect(await write({ baseRevision: 2 }, 'D', NOW - 1)).toEqual({ ok: false, code: 'clock_regressed' });
    expect(await store.readRevision()).toBe(2);
    expect(await store.current(NOW + 1_800_000)).toBeUndefined();
  });

  it('only one competing writer wins and the other partition stays empty', async () => {
    const { backend, store, write } = harness();
    const writes = await Promise.all(Array.from({ length: 8 }, (_, id) => write({}, 'id-' + id)));
    expect(writes.filter(x => x.ok)).toHaveLength(1);
    expect((await backend.entries()).map(x => x.key)).toHaveLength(3);
    expect(await store.readRevision()).toBe(1);
    expect(await new TimelineEventStore(backend,'q:').current(NOW)).toBeUndefined();
  });

  it('never replays an uncertain transaction or updates after a late cancellation', async () => {
    const { backend, store, write } = harness();
    await expect(timelineTransition({ baseRevision: 0, action: 'a' }, store,
      { operation: '1', now: NOW, assertCurrent() { throw new Error('cancelled'); } })).rejects.toThrow('cancelled');
    const fail = jest.fn().mockRejectedValue(new Error('disk'));
    backend.createOperation = () => ({ execute: fail });
    await expect(write({})).rejects.toThrow('disk');
    expect(fail).toHaveBeenCalledTimes(1);
    expect(await backend.entries()).toEqual([]);
  });

  it('retains old history boundaries across indexed and paged reads', async () => {
    const { backend, store, legacy } = harness();
    await legacy();
    await backend.register('p:epoch_start_iso', new Date(NOW).toISOString());
    expect(await store.byId('old')).toBeUndefined();
    expect(await store.current(NOW)).toBeUndefined();
    await backend.register('p:epoch_start_iso', 'not a date');
    await expect(store.current(NOW)).rejects.toThrow('boundary');
  });

  it('can scan more than one page without reading another agent or scanning the namespace', async () => {
    const { store, backend, legacy } = harness();
    backend.entries = jest.fn().mockRejectedValue('forbidden');
    for (let i = 0; i < 72; i++) await legacy({ event_id: String(i) });
    const ids = [];
    for await (const event of store.events(NOW)) ids.push(event.event_id);
    expect(new Set(ids).size).toBe(72);
    expect(backend.entries).not.toHaveBeenCalled();
  });
});
