import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import fs = require('node:fs');
import { fakeHost } from '../testing/private_host';

const opened: ReturnType<typeof fakeHost>[] = [];
function host(config?: Record<string, unknown>) {
  const instance = fakeHost(config);
  opened.push(instance);
  return instance;
}
afterEach(() => {
  for (const instance of opened.splice(0)) instance.dispose();
  jest.restoreAllMocks();
});

it('has exactly two tools and no message, extraction, memory, notification or scheduler hook', async () => {
  const app = host({ proactiveGreeting: { enabled: true }, enableAsyncExtraction: true });
  expect([...app.tools.keys()]).toEqual(['timeline_resolve', 'timeline_transition']);
  expect([...app.hooks.keys()].sort()).toEqual(['agent_end', 'before_prompt_build', 'gateway_stop']);
  expect(app.open).not.toHaveBeenCalled();
  expect(app.warn).toHaveBeenCalledTimes(1);
  await app.hook('agent_end', { messages: [{ content: 'NOTE_PRIVATE' }, { content: 'CAPTION_PRIVATE' }] });
  expect(app.open).not.toHaveBeenCalled();
  expect(app.model).not.toHaveBeenCalled();
});

it.each([
  { requesterSenderId: undefined }, { sessionId: undefined }, { runId: '' }, { agentId: '' }, { messageChannel: 'other' },
  { sessionKey: 'agent:demo:group:shared' }, { senderIsOwner: false }, { senderIsOwner: undefined },
  { memoryAudience: { kind: 'shared' } }, { memoryAudience: { kind: 'owner-private', agentId: 'other' } },
  { inputProvenance: { kind: 'internal' } }, { backgroundRun: {} }, { memoryFlush: {} }, { sandboxed: true },
  { assertInvocationCurrent: undefined }, { assertInvocationCurrent() { throw new Error('secret'); } },
  { inputProvenance: { kind: 'external_user', jobId: 'job' } },
  { inputProvenance: { kind: 'external_user', sourceSessionKey: 'agent:demo:other' } },
  { deliveryContext: { channel: 'other' } }, { deliveryContext: { threadId: 0 } },
  { deliveryContext: { to: 'somebody-else' } }, { deliveryContext: { accountId: 'other' } },
  { deliveryContext: { deliveryIntent: { id: 'out', kind: 'outbound_queue' } } },
])('rejects invalid context %j before opening the store', async overrides => {
  const app = host();
  for (const result of [await app.resolve({}, overrides), await app.write(0, 'x', overrides)]) {
    expect(result.details.code).toBe('private_owner_required');
    expect(JSON.stringify(result)).not.toContain('secret');
  }
  expect(app.open).not.toHaveBeenCalled();
});

it('keeps long WebChat timeline JSON readable without changing the stored observation or tool output', async () => {
  const app = host();
  const action = '"'.repeat(1500);
  const appearance = '\\'.repeat(700);
  const result = await app.invoke('timeline_transition', { baseRevision: 0, action, appearance }, 'long', {});
  expect(result.details.ok).toBe(true);
  const text = (await app.command()).text;
  expect(text.length).toBeLessThanOrEqual(8000);
  expect(JSON.parse(text)).toMatchObject({ code: 'present', baseRevision: 1,
    consumption: { fact: { status: 'present' }, scene: { activity: action, appearance } } });
  expect((await app.resolve()).details).toMatchObject({ consumption: {
    fact: { summary: action + ' · ' + appearance }, scene: { activity: action, appearance } } });
  expect(app.model).not.toHaveBeenCalled();
});

it('gives an explicit result when even a single escaped observation cannot fit in WebChat', async () => {
  const app = host();
  const action = 'A' + '\u0001'.repeat(1499);
  expect((await app.write(0, action)).details.ok).toBe(true);
  const text = (await app.command()).text;
  expect(text.length).toBeLessThanOrEqual(8000);
  expect(JSON.parse(text)).toMatchObject({ ok: false, code: 'display_too_large', baseRevision: 1 });
  expect((await app.resolve()).details).toMatchObject({ consumption: { scene: { activity: action } } });
  expect(app.model).not.toHaveBeenCalled();
});

it('supports direct autonomous writes without a life option on either a clean install or an upgrade', async () => {
  for (const config of [{}, { lifeAgents: [], enablePromptTimelineContext: false, allowPersonaInPrompt: false }]) {
    const app = host(config);
    expect((await app.resolve()).details).toMatchObject({ code: 'empty', baseRevision: 0, current: null });
    expect(await app.backend.entries()).toEqual([]);
    expect((await app.write()).details.committedRevision).toBe(1);
    expect((await app.command('allow-once')).text).toContain('Usage');
    expect((await app.command('revoke')).text).toContain('Usage');
    expect((await app.write(1, 'שמתי את המעיל בחזרה')).details.committedRevision).toBe(2);
    expect(JSON.stringify(await app.hook('before_prompt_build'))).toContain('שמתי את המעיל');
    expect(app.model).not.toHaveBeenCalled();
  }
});

it('reuses the original operation in one run across retries with a different call ID', async () => {
  const app = host();
  const first = await app.write(0, ' 取下木刻版 ');
  const retry = (overrides = {}) => app.write(0, '取下木刻版', overrides, 'new-id');
  expect(first.details.ok).toBe(true);
  expect((await retry()).details).toEqual({ ...first.details, replay: true });
  expect((await app.write(0, '改过的参数')).details.code).toBe('changed');
  for (const context of [{ runId: 'later' }, { sessionId: 'other' }, { agentAccountId: 'different' }]) {
    expect((await retry(context)).details.code).toBe('changed');
  }
  expect((await app.write(1, '上油墨')).details.committedRevision).toBe(2);
  expect((await retry()).details).toEqual({ ...first.details, replay: true });
  expect((await app.write(2, '取下木刻版', { runId: 'later' })).details.committedRevision).toBe(3);
});

it('concurrent snapshots may only replace the observed revision once', async () => {
  const app = host();
  const results = await Promise.all([app.write(0, 'A', {}, 'first'), app.write(0, 'B', {}, 'second')]);
  expect(results.filter(r => r.details.ok)).toHaveLength(1);
  expect(results.find(r => !r.details.ok)?.details.code).toBe('changed');
  expect((await app.resolve()).details.baseRevision).toBe(1);
});

it('does not expose a private tool to known ineligible callers or inject when read policy is denied', async () => {
  const app = host();
  const tool = app.tools.get('timeline_transition')!;
  expect(tool.create({})).not.toBeNull();
  for (const patch of [{ memoryAudience: {kind: 'shared'} }, { senderIsOwner: false }, { deliveryContext: { threadId: 0 } },
    { sessionKey: 'agent:demo:group:foo', memoryAudience: {kind:'owner-private', agentId:'demo'} },
    { backgroundRun: {} }, { messageChannel: 'telegram' }, { workspaceDir: tmpdir() }]) {
    expect(tool.create({ ...app.ctx, ...patch })).toBeNull();
  }
  const direct = { messageChannel: 'telegram', sessionKey: 'agent:demo:telegram:direct:self',
    memoryAudience: { kind: 'owner-private', agentId: 'demo' }, assertMemoryAudienceCurrent() {} };
  expect((await app.resolve({}, direct)).details.code).toBe('empty');
  expect((await app.resolve({}, { ...direct, requesterSenderId: 'someone' })).details.ok).toBe(false);
  expect(await app.hook('before_prompt_build', {}, { toolAuthority: { allows: () => false, assertActive() {} } })).toEqual([undefined]);
});

it('keeps an authenticated private read scoped from command through end of run', async () => {
  const app = host({ ownerDeviceId: 'device' });
  const text = '店员帮忙把广告牌扶好';
  expect((await app.write(0, text)).details.ok).toBe(true);
  const before = await app.backend.entries();
  for (const override of [{ requesterDeviceId: undefined }, { trigger: 'heartbeat' }, { jobId: 'x' },
    { channelContext: { chat: { type: 'group' } } }, { messageProvider: 'other' },
    { inputProvenance: { kind: 'external_user', originSessionId: 'other' } }, { chatId: 'elsewhere' },
    { senderId: 'self', channelContext: { sender: { id: 'other' } } },
    { sessionKey: 'agent:demo:other' }, { readOnly: true }, { turnTainted: true }, { hookInvocation: { cacheOnly: true } }]) {
    expect(await app.hook('before_prompt_build', {}, override)).toEqual([undefined]);
  }
  const data = JSON.stringify(await app.hook('before_prompt_build', { prompt: 'PRIVATE' }));
  expect(data).toContain(text);
  expect(data).not.toContain('PRIVATE');
  expect((await app.command()).text).toContain(text);
  expect((await app.command('', { senderIsOwner: undefined })).text).not.toContain(text);
  expect((await app.command('', { messageThreadId: 0 })).text).not.toContain(text);
  expect((await app.command('', { threadParentId: 'other' })).text).not.toContain(text);
  expect((await app.command('', { assertOwnerCurrent() { throw new Error('unavailable'); } })).text).not.toContain(text);
  const result = await app.resolve();
  expect(result.content[0]!.text).toEqual(JSON.stringify(result.details));
  expect(JSON.stringify(result)).not.toContain('workspace');
  await app.hook('agent_end', { messages: [{ content: 'PRIVATE' }] });
  expect(await app.backend.entries()).toEqual(before);
  expect(app.model).not.toHaveBeenCalled();
});

it('rechecks a stale invocation, abort and disposal while never treating a text event as a file upload', async () => {
  const app = host();
  expect((await app.resolve({}, {}, AbortSignal.abort())).details.ok).toBe(false);
  let active = true;
  const pending = app.write(0, 'old', { assertInvocationCurrent() { if (!active) throw Error(); } });
  active = false;
  expect((await pending).details.ok).toBe(false);
  expect((await app.resolve()).details.baseRevision).toBe(0);
  expect((await app.write(0, 'x', { assertInputCommitAllowed() { throw Error('file input'); } })).details.ok).toBe(true);
  app.dispose();
  const before = await app.backend.entries();
  expect((await app.write(1, 'y')).details.ok).toBe(false);
  expect(await app.backend.entries()).toEqual(before);
});

it('prevents reusing warmed profile material after a profile source change', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'her-owner-test-'));
  const config = {
    ownerDeviceId: 'device', personaSource: 'profile',
  };
  const app = fakeHost(config, dir);
  const prompt = async () => JSON.stringify(await app.hook('before_prompt_build'));
  try {
    mkdirSync(join(dir, 'persona'));
    writeFileSync(join(dir, 'persona', 'PERSONA_PROFILE.md'), [
      '## Meta', '- schema_version: 1.0', '## Identity', '- occupation_style: PROFILE_TOKEN <!-- COMMENT_TOKEN -->',
      '<!--', '- base_environment: HIDDEN_TOKEN', '-->',
      '## Soul', '- closeness_preference: proactive',
      '## Stable Memory', '- long_term_habits:', '  - LARGE_TOKEN' + '宽'.repeat(470),
      '## Daily Rhythm Tendencies', '- weekday_bias:', ...Array.from({ length: 6 }, (_, i) => '  - ' + i + '甲'.repeat(990)),
    ].join('\n'));
    for (const file of ['SOUL.md', 'USER.md', 'MEMORY.md', 'IDENTITY.md']) writeFileSync(join(dir, file), 'OTHER_TOKEN');
    const warm = await prompt();
    expect(warm).toContain('PROFILE_TOKEN');
    expect(warm).toContain('LARGE_TOKEN');
    expect(warm).toContain('tendenciesLimited');
    expect(warm).not.toMatch(/OTHER_TOKEN|COMMENT_TOKEN|HIDDEN_TOKEN|closeness_preference|proactive/);
    const inFlight = prompt();
    config.personaSource = 'none';
    expect(await inFlight).not.toContain('PROFILE_TOKEN');
    expect(await prompt()).not.toContain('PROFILE_TOKEN');
    expect(await prompt()).not.toContain('PROFILE_TOKEN');
    config.personaSource = 'legacy';
    expect(await prompt()).not.toContain('OTHER_TOKEN');
    expect(app.model).not.toHaveBeenCalled();
    expect(await app.backend.entries()).toEqual([]);
  } finally { app.dispose(); rmSync(dir, { recursive: true, force: true }); }
});

it('never opens legacy originals during normal reads, refreshes on explicit import only and retains good data on failure', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'her-import-test-'));
  const config = { personaSource: 'legacy', allowLegacyImport: false };
  const app = fakeHost(config, dir);
  const reads = jest.spyOn(fs, 'openSync');
  const legacyReads = () => reads.mock.calls.filter(([name]) => String(name).toLowerCase().endsWith('soul.md'));
  const prompt = async () => {
    await app.resolve();
    return JSON.stringify(await app.hook('before_prompt_build'));
  };
  const propose = (occupation: string) => app.model.mockResolvedValueOnce({
    text: JSON.stringify({ schema_version: '1.0', identity: { occupation_style: occupation } }),
  });
  try {
    writeFileSync(join(dir, 'SOUL.md'), 'SOUL_TOKEN');
    writeFileSync(join(dir, 'USER.md'), 'USER_TOKEN');
    expect(await prompt()).not.toContain('SOUL_TOKEN');
    expect(app.model).not.toHaveBeenCalled();
    expect((await app.command()).text).toContain('missing or invalid');
    expect(legacyReads()).toHaveLength(0);
    propose('SCULPTOR');
    expect((await app.command('import-legacy')).text).toBe('Legacy profile available.');
    expect(JSON.stringify(app.model.mock.calls)).toContain('SOUL_TOKEN');
    expect(JSON.stringify(app.model.mock.calls)).not.toContain('USER_TOKEN');
    expect(await prompt()).toContain('SCULPTOR');
    writeFileSync(join(dir, 'SOUL.md'), 'CHANGED');
    expect(await prompt()).toContain('SCULPTOR');
    expect(app.model).toHaveBeenCalledTimes(1);
    expect(legacyReads()).toHaveLength(1);
    app.model.mockRejectedValueOnce(new Error('outage'));
    expect((await app.command('import-legacy')).text).toContain('No snapshot updated');
    expect(await prompt()).toContain('SCULPTOR');
    propose('TEACHER');
    await app.command('import-legacy');
    expect(await prompt()).toContain('TEACHER');
    const other = join(dir, 'other');
    mkdirSync(other);
    const fresh = fakeHost(config, other, app.backend);
    try {
      expect(JSON.stringify(await fresh.resolve())).not.toContain('TEACHER');
      expect((await fresh.command()).text).toContain('missing or invalid');
      expect(fresh.model).not.toHaveBeenCalled();
    } finally { fresh.dispose(); }
    expect(app.model).toHaveBeenCalledTimes(3);
    expect(legacyReads()).toHaveLength(3);
    const key = (await app.backend.entries()).find(row => row.key.endsWith('legacy:current'))!.key;
    await app.backend.register(key, 'corrupt');
    expect(await prompt()).not.toContain('TEACHER');
    expect(legacyReads()).toHaveLength(3);
    app.model.mockImplementationOnce(async () => {
      config.personaSource = 'none';
      return { text: JSON.stringify({ schema_version: '1.0', identity: { occupation_style: 'DROPPED' } }) };
    });
    await app.command('import-legacy');
    expect(await app.backend.lookup(key)).toBe('corrupt');
  } finally { app.dispose(); rmSync(dir, { recursive: true, force: true }); }
});
