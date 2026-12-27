import assert from 'node:assert/strict';
import fs from 'node:fs';
import { mock } from 'node:test';
import path from 'node:path';
import { MAIN, MARK, PERSONA, TIMELINE, SCENE, initialize, openHost, readProducedFields } from './host.mjs';
import { chatSamples, greetingSamples } from './samples.mjs';
import { checkSelfie } from './selfie.mjs';

const hour = 3_600_000;
const noon = Date.parse('2026-12-26T14:00:00+08:00');
const cron = { agentId: 'main', sessionKey: 'agent:main:cron:fixture:run:r1' };
const target = { ...cron, channelId: 'telegram', chatId: 'owner', trigger: 'heartbeat' };
const profile = 'persona/PERSONA_PROFILE.md';
const read = file => fs.readFileSync(file, 'utf8');

function inbound(host, content, timestamp) {
  const info = { senderId: 'owner', messageId: crypto.randomUUID(), sessionKey: MAIN };
  return host.hook(TIMELINE, 'message_received', { ...info, from: 'owner', timestamp, content },
    { ...info, channelId: 'telegram', conversationId: 'owner' });
}

async function heartbeat(host, extra) {
  const response = await host.hook(TIMELINE, 'heartbeat_prompt_contribution', cron, { ...target, ...extra });
  const text = response?.prependContext ?? '';
  assert.doesNotMatch(text, /PRIVATE_(NOTE|OTHER|UNKNOWN)|PERSONA_INTERACTION_V1/);
  return text;
}

function receipt(host, success) {
  return host.hook(TIMELINE, 'message_sent', {
    ...cron, success, to: 'owner', messageId: crypto.randomUUID(), timestamp: Date.now(),
  }, { ...cron, channelId: 'telegram' });
}

async function greetingChecks(host, mode, partial) {
  const samples = [];
  const dual = mode === 'both';
  const path = host.file(profile);
  const saved = dual ? read(path) : undefined;
  assert.equal(fs.existsSync(path), dual);
  await inbound(host, '早安', noon - 12 * hour);
  assert.deepEqual(readProducedFields(partial), { closeness_preference: 'reserved' });
  for (const [kind, text] of [
    ['calm', '- Support reception mode:\n  - expressiveness: high\n  - emotional_intensity_tolerance: low\n'],
    ['space', partial],
    ['empty', null],
  ]) {
    if (text) host.user(text);
    else {
      fs.unlinkSync(host.file('USER.md'));
      if (dual) fs.unlinkSync(path);
    }
    const output = await heartbeat(host);
    assert.match(output, /send is ALLOWED/);
    assert.match(output, /工作室画桌前/);
    if (kind === 'calm') {
      assert.match(output, /plainly/);
      assert.match(output, /calm/);
    }
    if (kind === 'space') assert.match(output, /closeness: reserved/);
    else assert.match(output, /closeness: respectful/);
    samples.push(...greetingSamples(mode, kind, output));
    assert.match(await heartbeat(host), /pending_send_inflight/);
    await receipt(host, false);
  }
  if (dual) fs.writeFileSync(path, saved);
  return samples;
}

async function editChecks(host, user) {
  const original = read(host.file(profile));
  // The host projects an explicitly selected value for legacy readers.
  assert.match(original, /closeness_preference: proactive/);
  const memoryFile = host.file('MEMORY.md');
  fs.appendFileSync(memoryFile, '\n以前的偏好是主动再问一句。\n');
  const memory = read(memoryFile);
  const reserved = user.replace('closeness_preference: proactive',
    'closeness_preference: reserved\n  - extra: PRIVATE_UNKNOWN') + '\n- Notes: PRIVATE_NOTE\n';
  host.user(reserved);
  const start = await host.prompt('有点低落，没整理好怎么说。');
  assert.match(start[PERSONA], /give space/i);
  assert.ok(!start[TIMELINE].includes(MARK));
  assert.doesNotMatch(start[PERSONA], /one gentle, specific invitation/);
  const otherDir = host.ctx.config.agents.entries.other.workspace;
  fs.writeFileSync(path.join(otherDir, 'USER.md'), 'PRIVATE_OTHER');
  for (const extra of [
    { requesterDeviceId: 'unpaired' }, { sessionKey: 'agent:main:telegram:group:fixture' },
    { trigger: 'heartbeat' }, { workspaceDir: otherDir }, { channel: 'telegram' },
    { inputProvenance: { kind: 'inter_session' } }, { agentId: 'other', sessionKey: 'agent:other:main', workspaceDir: otherDir },
  ]) assert.ok(!(await host.prompt('你好', extra))[PERSONA].includes(MARK));
  await inbound(host, '早上好', noon - 6 * hour);
  assert.match(await heartbeat(host), /min_interval_not_reached/);
  for (const replacement of [
    '- Support reception mode:\n  - version: 2\n  - closeness_preference: proactive',
    '- Support reception mode:\n  - closeness_preference: reserved\n  - closeness_preference: proactive',
  ]) {
    host.user(replacement);
    const z = (await host.prompt('你好'))[PERSONA];
    assert.ok(!z.includes(MARK) && z.includes('authorization'));
    assert.match(await heartbeat(host), /min_interval_not_reached/);
  }
  host.user(user);
  assert.match(await heartbeat(host, { chatId: 'other' }), /NO_REPLY/);
  assert.match(await heartbeat(host), /closeness: proactive/);
  await receipt(host, false);
  host.user(reserved);
  assert.match(await heartbeat(host), /min_interval_not_reached/);
  assert.equal(read(host.file(profile)), original);
  assert.equal(read(memoryFile), memory);
  assert.equal(read(host.file('USER.md')), reserved);
  assert.equal(JSON.parse(await host.command('persona', 'status')).revision, 1);
  host.user(user);
}

async function relocationChecks(host, pauseRequest, failWrite = false) {
  const old = (await host.tool('timeline_resolve', { query: '现在', mode: 'read_only_fast' })).result;
  assert.equal(old.result.consumption.scene.city, '上海');
  mock.timers.tick(60_000);
  const patch = { type: 'relocation', city: '杭州' };
  const { raw, result } = await host.tool('timeline_transition', {
    ...SCENE, location: '画室窗边', action: '整理速写', mode: 'interrupt', personaPatch: patch,
  });
  assert.ok(result.transition.requires_persona_update);
  const deliver = toolName => host.hook(PERSONA, 'after_tool_call', { toolName, result: raw });
  await deliver('unknown');
  assert.equal(JSON.parse(await host.command('persona', 'status')).revision, 1);
  if (failWrite) {
    const rename = fs.renameSync;
    const fault = mock.method(fs, 'renameSync', (from, to) => {
      if (to === host.file(profile)) throw new Error('simulated disk full');
      return rename(from, to);
    });
    try {
      await deliver('timeline_transition');
      assert.equal(JSON.parse(await host.command('persona', 'doctor')).healthy, false);
      assert.ok(!(await host.prompt('你好'))[PERSONA].includes(MARK));
      assert.match(read(host.file(profile)), /home_city: 上海/);
    } finally {
      fault.mock.restore();
    }
    return;
  }
  await deliver('timeline_transition');
  assert.equal(JSON.parse(await host.command('persona', 'status')).revision, 2);
  assert.match(read(host.file(profile)), /home_city: 杭州/);
  assert.match(read(host.file('IDENTITY.md')), /City: 杭州/);
  const fresh = (await host.tool('timeline_resolve', { query: '现在', mode: 'read_only_fast' })).result;
  assert.equal(fresh.result.consumption.scene.city, '杭州');
  const past = await host.hook(TIMELINE, 'before_prompt_build', { prompt: '刚才在哪？', messages: [] }, host.ctx);
  assert.match(past.prependContext, /整理水彩颜料盘/);
  assert.equal(old.result.consumption.scene.city, '上海');
  const updated = await host.prompt('你现在在干嘛？');
  assert.match(updated[TIMELINE], /杭州/);
  assert.ok(updated[PERSONA].includes(MARK));
  await inbound(host, pauseRequest, noon - 6 * hour);
  await inbound(host, '帮我理清这个问题', noon - 5 * hour);
  assert.ok((await host.prompt('帮我理清这个问题'))[PERSONA].includes(MARK));
  assert.match(await heartbeat(host), /temporarily_paused/);
}

async function checkRestart(settings, reloaded) {
  assert.match(await heartbeat(reloaded), /temporarily_paused/);
  mock.timers.setTime(noon + 24 * hour);
  assert.match(await heartbeat(reloaded), /send is ALLOWED/);
  await receipt(reloaded, true);
  assert.match(await heartbeat(reloaded), /min_interval_not_reached/);
  const noPersona = await openHost(settings, PERSONA);
  const parts = await noPersona.prompt('你好');
  assert.equal(parts[PERSONA], '');
  assert.match(parts[TIMELINE], /TIMELINE_V3_GUIDANCE/);
  assert.match(await heartbeat(noPersona), /min_interval_not_reached/);
  const noGreeting = await openHost(settings, TIMELINE);
  assert.equal(await heartbeat(noGreeting), '');
  assert.ok((await noGreeting.prompt('你好'))[PERSONA].includes(MARK));
}

async function compatibility(settings, host, init) {
  const oldHer = settings.mode === 'oldHer';
  await inbound(host, '早上好', noon - 6 * hour);
  host.user(init.user.replace('closeness_preference: proactive', 'closeness_preference: reserved'));
  assert.match(await heartbeat(host), oldHer ? /send is ALLOWED/ : /min_interval_not_reached/);
  if (oldHer) await receipt(host, false);
  const before = read(host.file('USER.md'));
  const keep = oldHer ? PERSONA : TIMELINE;
  const single = await openHost({ ...settings, paths: { [keep]: settings.paths[keep] } });
  if (oldHer) assert.match((await single.prompt('有点低落'))[PERSONA], /give space/i);
  else {
    assert.match(await heartbeat(single), /min_interval_not_reached/);
    assert.equal((await single.tool('timeline_resolve', { query: '现在', mode: 'read_only_fast' })).result.ok, true);
  }
  assert.equal(read(host.file('USER.md')), before);
}

async function exercise(settings, host) {
  const { fixture, mode } = settings;
  const { draft, legacyDraft, partial, menus } = JSON.parse(read(fixture));
  if (mode === 'oldPersona') assert.ok(legacyDraft, 'Re-export the fixture for the pre-sampling persona');
  const sample = menus[mode === 'skip' ? 0 : mode === 'partial' ? 1 : 2];
  const init = mode === 'timeline' ? null : await initialize(host, sample.draft ?? draft, mode === 'oldPersona' ? legacyDraft : undefined,
    sample.answers, mode === 'selfie' ? 'US/WA/Seattle' : 'CN/上海');
  if (mode === 'skip' || mode === 'partial') {
    const fields = readProducedFields(init.user);
    assert.equal(Object.keys(fields).length, mode === 'skip' ? 0 : 1);
    const injected = (await host.prompt('有点低落'))[PERSONA];
    assert.equal(injected.includes(MARK), mode === 'partial');
    return { fields };
  }
  if (mode === 'persona') {
    const samples = await chatSamples(host, mode);
    host.user(init.user);
    return { samples };
  }
  if (init) {
    await host.hook(TIMELINE, 'after_tool_call', init.event);
    const timeline = JSON.parse(await host.command('timeline'));
    assert.equal(timeline.recent_count, 1);
    if (mode === 'oldHer' || mode === 'oldPersona') {
      await compatibility(settings, host, init);
      return { fallback: true };
    }
    await host.hook(TIMELINE, 'after_tool_call', { ...init.event, toolName: 'unknown' });
    await host.hook(TIMELINE, 'after_tool_call', init.event);
    assert.equal(JSON.parse(await host.command('timeline')).recent_count, 1);
  }
  if (mode === 'selfie') return checkSelfie(settings, host, init, iso => {
    if (iso) mock.timers.setTime(Date.parse(iso));
    else mock.timers.tick(60_000);
  });
  mock.timers.setTime(noon);
  await host.tool('timeline_transition', { ...SCENE, mode: init ? 'interrupt' : 'append' });
  const { result } = await host.tool('timeline_resolve', { query: '现在', mode: 'read_only_fast' });
  assert.equal(result.resolution_summary.llm_calls, 0);
  const scene = result.result.consumption.scene;
  assert.equal(scene.location, SCENE.location);
  if (!init) return { samples: await greetingChecks(host, mode, partial) };
  if (mode === 'writeFailure') {
    await relocationChecks(host, undefined, true);
    return { simulatedFailure: true };
  }
  const prompts = await host.prompt('有点低落，没整理好怎么说。');
  assert.equal(prompts[PERSONA].split(MARK).length, 2);
  assert.match(prompts[TIMELINE], /TIMELINE_V3_GUIDANCE/);
  assert.ok(!prompts[TIMELINE].includes(MARK));
  const samples = [];
  if (mode === 'both') {
    samples.push(...await chatSamples(host, mode), ...await greetingChecks(host, mode, partial));
  }
  await editChecks(host, init.user);
  await relocationChecks(host, mode === 'both' ? '今天别主动联系我。只回复“好的”。' : '今天别主动联系我，只回复好的。');
  return { samples, prompts, scene: [scene.location, scene.action] };
}

const settings = JSON.parse(read(process.argv[2]));
try {
  const host = await openHost(settings);
  mock.timers.enable({ apis: ['Date'], now: settings.mode === 'selfie' ? Date.parse('2026-12-27T08:21:00Z') : noon - 60_000 });
  if (process.argv.includes('--restart')) {
    await checkRestart(settings, host);
  } else {
    const result = await exercise(settings, host);
    fs.writeFileSync(path.join(settings.dir, 'result.json'), JSON.stringify({ ...result, registered: host.registered }));
  }
} finally {
  mock.timers.reset();
}
