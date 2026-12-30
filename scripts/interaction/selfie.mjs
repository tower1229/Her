// Opt-in acceptance against three installed artifacts. Never use a live
// provider, a personal workspace, or the caller's communication channels.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { MARK, PERSONA, TIMELINE } from './host.mjs';

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=', 'base64');
const profile = 'persona/PERSONA_PROFILE.md';

async function imageFixture(settings, workspace) {
  const host = createRequire(path.join(settings.hostRoot, 'package.json'));
  const entry = host.resolve('openclaw/plugin-sdk/image-generation-runtime');
  const { generateImage } = await import(pathToFileURL(entry).href);
  const calls = [];
  const provider = {
    id: 'google', label: 'Local acceptance fixture', defaultModel: 'gemini-3-pro-image', models: ['gemini-3-pro-image'],
    isConfigured: () => true,
    capabilities: { generate: { maxCount: 1 }, edit: { enabled: true, maxCount: 1, maxInputImages: 5 } },
    async generateImage(request) {
      assert.equal(request.count, 1);
      assert.deepEqual(request.inputImages[0].buffer, png);
      assert.doesNotMatch(request.prompt, /PERSONA|TIMELINE|PRIVATE|USER\.md|GN-|CN-\d|event_id|[配]文/);
      calls.push(request.prompt);
      return { images: [{ buffer: png, mimeType: 'image/png' }], model: request.model };
    },
  };
  const agent = { id: 'main', workspace, agentDir: path.join(settings.dir, 'image-auth') };
  const runtime = {
    agent: { resolveAgentWorkspaceDir: () => workspace, resolveAgentDir: () => agent.agentDir },
    imageGeneration: {
      listProviders: () => [provider],
      generate: params => generateImage(params, {
        getProvider: id => id === provider.id ? provider : undefined, listProviders: () => [provider],
      }),
    },
  };
  return { agent, calls, api: { config: {}, runtime }, state: { agents: [agent], skills: {}, providers: [provider] } };
}

export async function checkSelfie(settings, host, init, advance) {
  const bundle = settings.selfie;
  const load = createRequire(path.join(bundle, 'package.json'));
  const read = file => fs.readFileSync(host.file(file), 'utf8');
  const cityData = dir => fs.readFileSync(path.join(dir, 'assets', 'cities.json'), 'utf8').replaceAll('\r\n', '\n');
  for (const dir of Object.values(settings.paths)) assert.ok(cityData(dir) === cityData(bundle), 'City catalog divergence');
  const { photoScene } = load('./dist/scripts/photo-scene.js');
  const { photoPrompt } = load('./dist/scripts/photo-city.js');
  const { readPersonaVisualStyle } = load('./dist/scripts/persona-style.js');
  const { generateForPlugin } = load('./dist/scripts/plugin.js');
  const { registerStellaSelfiePlugin } = load('./dist/scripts/native.js');
  const workspace = host.ctx.workspaceDir;
  const style = () => readPersonaVisualStyle(workspace);
  const { calls, api } = await imageFixture(settings, workspace);
  api.config = { agents: { defaults: { mediaModels: { image: { primary: 'google/gemini-3-pro-image' } } } } };
  const owner = { memoryAudience: { kind: 'owner-private', agentId: 'main' }, assertMemoryAudienceCurrent() {} };
  let camera;
  api.runtime.channel = { media: { saveMediaBuffer: async buffer => {
    assert.deepEqual(buffer, png);
    return { path: host.file('synthetic-outbound.png') };
  } } };
  registerStellaSelfiePlugin({ ...api, registerTool: factory => { camera = factory; } }, { listAgentIds: () => ['main'] });
  const snapshot = async () => ({
    count: JSON.parse(await host.command('timeline')).recent_count,
    identity: read('IDENTITY.md'), profile: read(profile), user: read('USER.md'), memory: read('MEMORY.md'),
  });
  async function resolve(expectedEventId) {
    const plan = photoScene({ intent: 'current', expectedEventId });
    assert.deepEqual(plan.lookup, { query: '现在', mode: 'read_only_fast' });
    const { result } = await host.tool('timeline_resolve', plan.lookup);
    assert.equal(result.resolution_summary.writes_attempted, 0);
    assert.equal(result.resolution_summary.writes_succeeded, 0);
    assert.equal(result.resolution_summary.llm_calls, 0);
    const photo = photoScene({ intent: 'current', resolved: result, expectedEventId });
    assert.equal(photo.status, 'ready');
    return { photo, result };
  }
  async function change(fields, expectedOk = true) {
    advance();
    const { result, raw } = await host.tool('timeline_transition', {
      location: '窗边', action: '读书', mode: 'interrupt', ...fields,
    }, expectedOk);
    if (!expectedOk) return;
    if (result.transition.persona_effect) {
      await host.hook(PERSONA, 'after_tool_call', { toolName: 'timeline_transition', result: raw });
    }
    return resolve(result.transition.event_id);
  }
  const base = { schemaVersion: 1, agentId: 'main' };
  const plugin = request => generateForPlugin(api, { listAgentIds: () => ['main'] }, { ...base, ...request });
  const initial = await resolve();
  assert.equal(initial.photo.geography.city, 'US/WA/Seattle');
  assert.equal(initial.photo.geography.id, style().home_city_id);
  assert.equal(style().home_city_selector, initial.photo.geography.city);
  assert.equal(initial.photo.visual.appearance, style().default_home_style);
  assert.ok(style().base_environment);
  assert.equal(read('USER.md').replaceAll('\r\n', '\n'), init.user);
  // The user supplies an avatar separately. Simulate that step in this fixture only.
  fs.mkdirSync(host.file('assets'), { recursive: true });
  fs.writeFileSync(host.file('assets/portrait.png'), png, { flag: 'wx' });
  fs.appendFileSync(host.file('IDENTITY.md'), '\n- Avatar: assets/portrait.png\n');
  const before = await snapshot();
  await change({ city: '虚构城' }, false);
  await change({ personaPatch: { type: 'relocation', city: 'US/Hastings' } }, false);
  await change({ city: '上海', personaPatch: { type: 'relocation', city: '京都' } }, false);
  const bad = await plugin({ prompt: 'Portrait', geography: { source: 'explicit', city: 'London' } });
  assert.equal(bad.error.code, 'CITY_UNVERIFIED');
  assert.equal(calls.length, 0);
  assert.deepEqual(await snapshot(), before);

  advance('2026-12-27T08:25:00Z');
  const { result: scheduled } = await host.tool('timeline_transition', {
    operation: 'travel', city: '京都', departAt: '2026-12-27T08:30:00Z',
  });
  assert.equal(scheduled.transition.journey.phase, 'scheduled');
  assert.equal((await resolve()).photo.geography.city, 'US/WA/Seattle');
  for (const at of ['2026-12-27T08:30:01Z', '2026-12-27T23:29:59Z']) {
    advance(at);
    await host.prompt('已经到京都了吗', owner);
    const { photo } = await resolve();
    assert.equal(photo.geography, undefined);
    assert.doesNotMatch(JSON.stringify(photo.visual), /京都|Kyoto/);
  }
  advance('2026-12-28T00:00:00Z');
  const runId = 'arrival', toolCallId = 'arriving-photo';
  const ctx = { ...host.ctx, ...owner, runId, senderIsOwner: true, messageChannel: 'webchat' };
  const photoTool = camera(ctx);
  await host.prompt('拍一张现在的自拍', ctx);
  assert.equal((await host.tool('timeline_resolve', { mode: 'read_only_fast' })).result.result.consumption.scene, undefined);
  await host.hook(TIMELINE, 'before_tool_call', { toolName: 'stella_selfie', params: {}, runId, toolCallId }, ctx);
  const delivery = await photoTool.execute(toolCallId, {});
  assert.equal(delivery.details.ok, true, JSON.stringify(delivery.details));
  const { photo: arrived } = await resolve();
  assert.equal(delivery.details.eventId, arrived.eventId);
  assert.equal(calls.length, 1);
  const arrivalPrompt = calls[0];
  assert.match(arrivalPrompt, /Kyoto/);
  assert.equal(arrived.geography.city, 'JP/22/Kyoto');
  assert.match(arrived.visual.localTime, /09:00:00\+09:00/);

  const trip = await change({ location: '球馆窗边', action: '准备热身', activityMode: 'exercise',
    appearanceChangeReason: 'exercise', city: '京都', lightingHint: '午后侧光', locationProps: ['水杯'],
    estimatedDurationMinutes: 240 });
  assert.equal(trip.photo.geography.city, 'JP/22/Kyoto');
  assert.equal(trip.photo.visual.appearance, style().default_exercise_style);
  assert.match(trip.photo.visual.localTime, /\+09:00$/);
  const pause = await change({ mode: 'insert_micro_task', location: '球馆窗边', action: '喝水',
    lightingHint: '午后侧光', locationProps: ['水杯'], estimatedDurationMinutes: 10 });
  assert.equal(pause.photo.visual.phase, 'micro_task');
  assert.equal(pause.photo.geography.id, trip.photo.geography.id);
  assert.equal(pause.photo.visual.appearance, trip.photo.visual.appearance);
  const prompts = await host.prompt('自拍，拍近一点。');
  assert.ok(prompts[PERSONA].includes(MARK));
  const active = prompts[TIMELINE].match(/\[TIMELINE_ACTIVE_SCENE\].*?\[\/TIMELINE_ACTIVE_SCENE\]/)?.[0];
  const shot = photoScene({ intent: 'current', active, previousEventId: pause.photo.eventId });
  assert.equal(shot.sameEvent, true);
  assert.equal(shot.visual.progress, pause.photo.visual.progress);
  assert.deepEqual(shot.geography, pause.photo.geography);
  const beforePhoto = await snapshot();
  // Stand in for the Agent's final crop, using only the selected visible facts.
  const prompt = 'A chest-up front-camera portrait by ' + shot.visual.location + ', ' +
    shot.visual.lighting + ', ' + shot.visual.props[0] + '.';
  const caption = '配文只留在当前对话。';
  const request = { ...base, prompt, geography: shot.geography };
  assert.equal(photoPrompt(prompt, shot.geography), prompt + '\nCity setting: Kyoto, JP.');
  assert.ok(!JSON.stringify(request).includes(caption));
  const generated = await plugin(request);
  assert.equal(generated.ok, true, JSON.stringify(generated.error));
  assert.deepEqual(generated.image.buffer, png);
  assert.deepEqual(calls, [arrivalPrompt, prompt + '\nCity setting: Kyoto, JP.']);
  assert.deepEqual(await snapshot(), beforePhoto);
  assert.equal(style().home_city, 'Seattle');

  const moved = await change({ personaPatch: { type: 'relocation', city: 'US/NE/Hastings' } });
  assert.equal(moved.photo.geography.id, style().home_city_id);
  assert.equal(style().home_city_selector, 'US/NE/Hastings');
  assert.equal(style().base_environment, undefined);
  assert.match(read('IDENTITY.md'), /Home Timezone: America\/Chicago/);
  assert.match(read('IDENTITY.md'), /Avatar: assets\/portrait\.png/);
  assert.equal(photoScene({ intent: 'current', active, expectedEventId: moved.photo.eventId }).status, 'lookup');
  const old = photoScene({ intent: 'history', resolved: trip.result, expectedEventId: trip.photo.eventId,
    previousEventId: moved.photo.eventId });
  assert.equal(old.sameEvent, false);
  assert.deepEqual(old.geography, trip.photo.geography);
  const unknown = await change({ location: '途中休息区', action: '喝水' });
  assert.equal(unknown.photo.geography.city, 'US/NE/Hastings');
  await change({ personaPatch: { type: 'living_environment_change', base_environment: '带天窗的工作间' } });
  assert.equal(style().base_environment, '带天窗的工作间');
  const upgraded = await change({ personaPatch: { type: 'appearance_style_shift', default_outing_style: '浅灰色外套' } });
  assert.equal(style().default_outing_style, '浅灰色外套');
  assert.equal(upgraded.photo.geography.city, 'US/NE/Hastings');
  const outing = await change({ appearanceChangeReason: 'formal_outing', city: 'US/NE/Hastings' });
  assert.equal(outing.photo.visual.appearance, style().default_outing_style);
  assert.equal((await plugin({ prompt: 'Portrait', geography: { source: 'timeline', city: '虚构城' } })).ok, true);
  assert.deepEqual(calls, [arrivalPrompt, prompt + '\nCity setting: Kyoto, JP.', 'Portrait']);
  assert.equal(read('USER.md'), before.user);
  assert.equal(read('MEMORY.md'), before.memory);
  return { selfie: { verifiedHome: true, travel: true, macro: true, relocation: true,
    profileRefresh: true, readOnly: true, observeArrival: true, simulatedImageCalls: calls.length } };
}
