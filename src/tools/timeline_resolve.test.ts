import { timelineResolve } from './timeline_resolve';
import { harness, NOW } from '../testing/timeline';

it('retrieves an exact historical observation without switching current, and rejects stale current', async () => {
  const { store, write, backend } = harness();
  const read = (args: Record<string, unknown>) => timelineResolve(args, store, NOW + 200);
  expect(await read({})).toMatchObject({ code: 'empty', baseRevision: 0 });
  const first = await write({ action: 'A' });
  if (!first.ok) throw new Error('Failed write');
  await write({ action: 'B', baseRevision: 1 }, 'b', NOW + 100);
  const baseline = await backend.entries();
  expect(await read({ mode: 'read_only_fast' })).toMatchObject({ consumption: { scene: { activity:'B' } } });
  expect(await read({ kind: 'current', eventId: first.eventId })).toEqual({ ok:false, code:'changed' });
  expect(await read({ at: new Date(NOW+50).toISOString() })).toMatchObject({ consumption: { scene: { activity:'A' } } });
  expect(await read({ eventId: first.eventId, observedAt: new Date(NOW+120).toISOString() })).toMatchObject({ code:'changed' });
  expect(await read({ query: 'A' })).toMatchObject({ code: 'select_event', candidates: [{ activity: 'A' }, { activity: 'B' }] });
  expect(await read({ kind: 'current' })).toMatchObject({ consumption: { scene: { activity:'B' } } });
  expect(await backend.entries()).toEqual(baseline);
});

it.each([{ mode:'allow_generate' }, { kind:'current', query:'now' }, { at:'tomorrow' }, { at:'2026-02-30T13:00:00Z' },
  { at:'2026-11-11T14:00:00' }, { photoHistory:true }, { eventId:'x', query:'y' }])('invalid read is never a write %#', async args => {
  const { store, backend } = harness();
  expect(await timelineResolve(args, store, NOW)).toMatchObject({ ok:false, code:'invalid_query' });
  expect(await backend.entries()).toEqual([]);
});

it('excludes private and unreliable legacy details even from ranking and ambiguous results', async () => {
  const { store, legacy } = harness();
  await legacy({ internal_monologue:'PRIVATE', lighting_hint:'PRIVATE', capture:{ mirror:'available' }, location_props:['PRIVATE'] });
  for (const args of [{}, {query:'PRIVATE'}, {eventId:'old'}]) {
    const result = JSON.stringify(await timelineResolve(args, store, NOW));
    expect(result).toContain('旧书市');
    expect(result).not.toMatch(/PRIVATE|mirror|selfie_ready|framing_hint/);
  }
});

it('preserves exact historical identity at the same millisecond and never extends it', async () => {
  const { store, write } = harness();
  const first = await write({});
  if (!first.ok) throw new Error('write failed');
  await write({ baseRevision: 1, action: 'B' }, 'next');
  const read = (time: number) => timelineResolve({
    kind: 'history', eventId: first.eventId, observedAt: new Date(time).toISOString(),
  }, store, NOW + 10);
  expect(await read(NOW)).toMatchObject({ code: 'present' });
  expect(await read(NOW + 1)).toMatchObject({ code: 'changed' });
});

it('rejects corrupt indexes and nested private content in a legacy display field', async () => {
  const { store, legacy, backend } = harness();
  await legacy({ appearance: { monologue: 'private' } });
  await expect(timelineResolve({}, store, NOW)).rejects.toThrow('Invalid timeline row');
  await backend.register('p:id:old', 'another:evt:foo');
  await expect(timelineResolve({ eventId: 'old' }, store, NOW)).rejects.toThrow('Invalid event index');
});
