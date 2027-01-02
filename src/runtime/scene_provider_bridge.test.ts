import { fakeHost } from '../testing/private_host';
import { PUBLISHED_SCENES, type PublishedSceneSource, type SceneInvocation } from './scene_provider_protocol';

// A diary reader knows only the discovery convention and the single method.
// No other plugin, timeline store or private lookup API is available here.
function reader(ref: string, scope: SceneInvocation) {
  const table = (globalThis as unknown as Record<symbol, Map<string, PublishedSceneSource>>)[PUBLISHED_SCENES]!;
  const id = ref.split('.')[0]!;
  const source = table.get(id)!;
  return { source, read: (ctx = scope) => source.resolvePublished(ref, ctx) };
}

let app: ReturnType<typeof fakeHost>;
beforeEach(async () => {
  jest.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-12-31T17:00:00Z'));
  app = fakeHost();
  expect((await app.write()).details.ok).toBe(true);
});
afterEach(() => { app.dispose(); jest.restoreAllMocks(); });

it('only resolves the published view and checks the entire requesting scope', async () => {
  const { details } = await app.resolve();
  const { source, read } = reader(String(details.scene_ref), app.scope);
  expect(Object.keys(source)).toEqual(['readTool', 'resolvePublished']);
  expect(source.readTool).toBe('timeline_resolve');
  const result = await read();
  expect(result.ok).toBe(true);
  if (!result.ok) throw new Error('missing scene');
  expect(details.consumption).toMatchObject({ scene: result.scene });
  result.scene.activity = 'forged';
  expect(await read()).not.toMatchObject({ scene: { activity: 'forged' } });
  for (const k of Object.keys(app.scope)) {
    expect(await read({ ...app.scope, [k]: 'someone-else' })).toMatchObject({ ok: false });
  }
  expect(await source.resolvePublished('fake', app.scope)).toMatchObject({ ok: false });
  await app.hook('agent_end', {}, { runId: 'other' });
  expect((await read()).ok).toBe(true);
  await app.hook('agent_end');
  expect((await read()).ok).toBe(false);
});

it('never substitutes the next current event, preserves a specific history observation', async () => {
  const { details } = await app.resolve();
  const current = reader(String(details.scene_ref), app.scope);
  const observed = await current.read();
  if (!observed.ok) throw new Error('missing scene');
  const old = await app.resolve({ kind: 'history', eventId: observed.scene.event_id, observedAt: observed.scene.observed_at });
  const past = reader(String(old.details.scene_ref), app.scope);
  jest.spyOn(Date, 'now').mockReturnValue(Date.now() + 50);
  expect((await app.write(1, '去吃午餐')).details.ok).toBe(true);
  expect(await current.read()).toEqual({ ok: false, code: 'changed' });
  expect(await past.read()).toEqual({ ...observed, kind: 'history' });
});

it('expires references on time, reload and shutdown', async () => {
  const a = reader(String((await app.resolve()).details.scene_ref), app.scope);
  jest.spyOn(Date, 'now').mockReturnValue(Date.now() + 180_001);
  expect((await a.read()).ok).toBe(false);
  const ref = String((await app.resolve()).details.scene_ref);
  const b = reader(ref, app.scope);
  app.dispose();
  const replacement = fakeHost();
  try {
    expect((await b.read()).ok).toBe(false);
    await replacement.write();
    const c = reader(String((await replacement.resolve()).details.scene_ref), replacement.scope);
    expect((await c.source.resolvePublished(ref, replacement.scope)).ok).toBe(false);
    await replacement.hook('gateway_stop');
    expect((await c.read()).ok).toBe(false);
  } finally { replacement.dispose(); }
});

it('invalidates a published observation when its host binding changes', async () => {
  const current = reader(String((await app.resolve()).details.scene_ref), app.scope);
  app.rebind('src');
  expect((await current.read()).ok).toBe(false);
});
