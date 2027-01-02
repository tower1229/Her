import { harness, NOW } from '../testing/timeline';

it.each(['试穿一条旧围巾', '还给摊主', '去修一只怀表', 'Ranger les caractères en plomb',
  '错过早餐，正准备吃午饭', '关于旅行的书', '浸して染める', '🪻'])('accepts an open activity %s', async action => {
  const { store, write } = harness();
  const result = await write({ action, appearance: 'robe, manteau', location: '未命名的博物馆' });
  expect(result.ok).toBe(true);
  const current = await store.current(NOW);
  expect(current).toMatchObject({ action, location: '未命名的博物馆', appearance: 'robe, manteau' });
  expect(current).not.toHaveProperty('activity_mode');
  expect(current).not.toHaveProperty('mirror');
});

it.each([{ operation: 'try_on' }, { mode: 'interrupt' }, { directive: 'write' }, { action: '' }, { action: 3 },
  { baseRevision: -1 }, { personaPatch: {} }, { city_id: 'imaginary' }, { event_id: 'a' }, { internal_monologue: 'secret' },
  { location_props: [null] }, { estimated_duration_minutes: 0 }])('rejects invalid or retired inputs %#', async args => {
  const { write, store } = harness();
  expect(await write(args)).toMatchObject({ ok: false, code: 'invalid_snapshot' });
  expect(await store.readRevision()).toBe(0);
});

it('does not promote unverified facts from the previous event', async () => {
  const { write, legacy, store } = harness();
  await legacy({ appearance: 'coat', capture: { mirror: 'available' }, location_props: ['old'] });
  await write({ city_id: 'CN-310000', action: 'Decided to go elsewhere tomorrow' });
  const row = await store.current(NOW);
  expect(row).toMatchObject({ city_id: 'CN-310000', timezone: 'Asia/Shanghai' });
  for (const name of ['appearance','location','mirror','location_props','journey']) expect(row).not.toHaveProperty(name);
});
