import { createInMemoryKeyedStoreV2 } from '../testing/in_memory_keyed_store';
import { emptyPersonaContract } from '../persona/persona_contract';
import { parseInteractionPreferences } from './interaction_preferences';
import { configuredOwnerFingerprint } from './contact_scope';
import { EngagementStateStore, type EngagementStateV3 } from './engagement_state';
import { handleTypedMessageReceived, handleTypedMessageSent, prepareProactiveHeartbeatContribution } from './engagement_hooks';

describe('OpenClaw greetings • Interaction Preferences 1.0.0', () => {
  const workspaceDir = '/ws/ip-v1';
  const greeting = { enabled: true, userTimezone: 'Asia/Shanghai' };
  const owner = { from: 'ann', senderId: 'ann' };
  const ctx = { channelId: 'test', conversationId: 'ann', senderId: 'ann', sessionKey: 'agent:main:main' };
  const heartbeat = { workspaceDir, chatId: 'ann', channelId: 'test', runId: 'job', sessionKey: 'agent:main:cron:job:run:1' };
  const at = (iso: string) => () => new Date(iso);
  const start = '2026-12-25T00:00:00Z'; // 08:00 Asia/Shanghai
  const later = '2026-12-25T06:00:00Z';
  const nextDay = '2026-12-26T06:00:00Z';

  function scenario(config: Record<string, unknown> = greeting) {
    const backend = createInMemoryKeyedStoreV2<EngagementStateV3>();
    const store = new EngagementStateStore(backend);
    const deps = { workspaceDir, store, pluginConfig: { proactiveGreeting: config } };
    const receive = (content: string, sent = start, messageId = content, received = sent) =>
      handleTypedMessageReceived({ ...owner, content, timestamp: Date.parse(sent), messageId }, ctx, { ...deps, now: at(received) });
    return { backend, store, deps, receive };
  }

  async function evaluate(lines: string[], now = nextDay, first = 'hello') {
    const { store, deps, receive } = scenario();
    await receive(first);
    const readPreferences = jest.fn(() => parseInteractionPreferences(
      ['- Support reception mode:', ...lines.map(entry => '  - ' + entry), '  - unknown: CANARY', '- Notes: PRIVATE'].join('\n'),
    ));
    const result = await prepareProactiveHeartbeatContribution(heartbeat, { ...deps, now: at(now), readPreferences });
    expect(readPreferences).toHaveBeenCalledTimes(first === 'hello' ? 1 : 0);
    const state = await store.load(workspaceDir);
    expect(JSON.stringify([result, state])).not.toMatch(/CANARY|PRIVATE/);
    return { prompt: result?.prependContext, decision: state.last_decision, pending: state.pending_proactive_send };
  }

  const levels = ['low', 'medium', 'high'] as const;
  const distances = ['reserved', 'respectful', 'proactive'] as const;
  const combinations = distances.flatMap(distance =>
    levels.flatMap(expression => levels.map(intensity => ({ distance, expression, intensity }))),
  );
  it.each(combinations)('J03 $distance, $expression, $intensity without a persona', async ({ distance, expression, intensity }) => {
    const result = await evaluate([
      'closeness_preference: ' + distance, 'expressiveness: ' + expression, 'emotional_intensity_tolerance: ' + intensity,
    ]);
    const [idle, interval] = { proactive: [5.25, 20.4], respectful: [7, 24], reserved: [10.5, 36] }[distance];
    expect(result.decision).toMatchObject({
      ok: true, rule_snapshot: { requiredIdleHours: idle, requiredMinIntervalHours: interval, closenessPreference: distance },
    });
    expect(result.pending).toBe(true);
    expect(result.prompt?.match(/closeness: \w+/g)).toEqual(['closeness: ' + distance]);
    expect(result.prompt).toContain({ low: 'understated wording', medium: 'Express care naturally', high: 'plainly and directly' }[expression]);
    expect(result.prompt).toContain({ low: 'Stay calm', medium: 'moderate at most', high: 'welcome but optional' }[intensity]);
    expect(result.prompt).toContain('exactly ONE short');
    expect(result.prompt).toContain('at most two short sentences');
    expect(result.prompt).toContain('Never invent the recipient');
    if (expression === 'high') expect(result.prompt).toContain('as a wish for them');
    expect(result.prompt).toContain('do not send follow-up');
  });

  it('J03 ignores pacing and first need entirely, even when supplied alone', async () => {
    for (const field of ['pacing: fast', 'pacing: slow', 'first_need_when_distressed: clarity_first', 'first_need_when_distressed: emotion_first']) {
      expect(await evaluate([field])).toEqual(await evaluate([]));
    }
  });

  it.each(distances)('J07/J10 six idle hours with %s, with and without a pause', async distance => {
    const input = ['closeness_preference: ' + distance];
    const plain = await evaluate(input, later);
    expect(plain.pending).toBe(distance === 'proactive');
    expect(plain.decision?.ok).toBe(distance === 'proactive');
    const paused = await evaluate(input, later, '今天别来找我');
    expect(paused.pending).toBe(false);
    expect(paused.decision?.reason_code).toBe('temporarily_paused');
    expect(paused.prompt).toContain('NO_REPLY');
    expect(paused.prompt).not.toMatch(/ALLOWED|closeness:/);
  });

  it('J06 resolves opposing PROFILE once and never reads USER twice during CAS contention', async () => {
    const { backend, deps, receive, store } = scenario();
    await receive('hello');
    const compare = backend.compareAndApply!;
    backend.compareAndApply = jest.fn(compare).mockResolvedValueOnce({
      status: 'conflict', current: { value: undefined, comparison: 'retry' },
    });
    const profile = emptyPersonaContract();
    profile.soul.emotional_style = 'warm';
    profile.soul.closeness_preference = 'proactive';
    const readPreferences = jest.fn(() => parseInteractionPreferences('- Support reception mode:\n  - closeness_preference: reserved'));
    const result = await prepareProactiveHeartbeatContribution(heartbeat, {
      ...deps, readPreferences, now: at(nextDay), personaContract: async () => profile,
    });
    expect(readPreferences).toHaveBeenCalledTimes(1);
    expect(backend.compareAndApply).toHaveBeenCalledTimes(2);
    expect(result?.prependContext?.match(/closeness: \w+/g)).toEqual(['closeness: reserved']);
    expect(result?.prependContext).toContain('warm');
    expect((await store.load(workspaceDir)).last_decision?.rule_snapshot).toMatchObject({
      requiredIdleHours: 10.5, requiredMinIntervalHours: 36,
    });
  });

  it('J09 revalidates a concurrent contact change and never reserves a send', async () => {
    const { deps, receive, store } = scenario();
    await receive('hello');
    const result = await prepareProactiveHeartbeatContribution(heartbeat, {
      ...deps, now: at(nextDay), readPreferences: () => parseInteractionPreferences(''),
      activeTimelineEvent: async () => {
        await handleTypedMessageReceived({ from: 'bob', content: 'hi' }, {}, { ...deps, now: at(nextDay) });
        return null;
      },
    });
    expect(result?.prependContext).toContain('NO_REPLY');
    expect((await store.load(workspaceDir)).pending_proactive_send).toBe(false);
  });

  it.each([
    '今天不要主动联系我。', '今天别主动联系我。只回复“好的”。', '今天别来找我，请只回"收到"',
    '今天别主动联系我，只回复好的。', '今天别来找我，请只需回 收到', '今天不要主动联系我。只回 OK！',
    '今天不要主动联系我，只回复“恢复问候”。',
  ])
  ('J10 %s allows replies, survives restart and only restores eligibility the next local day', async text => {
    const { backend, deps, receive } = scenario();
    const paused = await receive(text);
    expect(paused.proactive_opt_out).toBe(false);
    expect(paused.contact_pause).toEqual({ kind: 'until', until_utc: '2026-12-25T16:00:00.000Z' });
    const help = await receive('帮我理清接下来做什么', later);
    expect(help.contact_pause).toEqual(paused.contact_pause);
    const restarted = new EngagementStateStore(backend);
    const check = (now: string) => prepareProactiveHeartbeatContribution(heartbeat, {
      ...deps, store: restarted, now: at(now),
    });
    expect((await check('2026-12-25T15:59:59Z'))?.prependContext).toContain('temporarily_paused');
    expect((await check('2026-12-25T16:00:00Z'))?.prependContext).toContain('quiet_hours');
    expect((await restarted.load(workspaceDir)).pending_proactive_send).toBe(false);
    expect((await check(nextDay))?.prependContext).toContain('ALLOWED');
  });

  it.each([
    ['2026-03-08T05:00:00Z', '2026-03-09T04:00:00.000Z'],
    ['2026-11-01T04:00:00Z', '2026-11-02T05:00:00.000Z'],
  ])('J10 respects New York daylight saving on %s', async (sent, until) => {
    const { receive } = scenario({ enabled: true, userTimezone: 'America/New_York' });
    const state = await receive("Please don't message me today!", sent);
    expect(state.contact_pause).toEqual({ kind: 'until', until_utc: until });
    expect(state.proactive_opt_out).toBe(false);
  });

  it('J10 never infers the recipient timezone from a host fallback or persona', async () => {
    const { deps, receive, store } = scenario({ enabled: true });
    const paused = await receive('今天别来找我');
    expect(paused.contact_pause).toEqual({ kind: 'until_confirmed' });
    expect(paused.last_error?.code).toBe('contact_timezone_unconfirmed');
    const profile = emptyPersonaContract();
    profile.identity.home_timezone = 'Asia/Shanghai';
    const check = await prepareProactiveHeartbeatContribution(heartbeat, {
      ...deps, now: at(nextDay), personaContract: async () => profile,
    });
    expect(check?.prependContext).toContain('temporarily_paused');
    await receive('可以主动联系我吗？', nextDay);
    expect((await store.load(workspaceDir)).contact_pause).toEqual(paused.contact_pause);
    expect((await receive('现在可以主动联系我了', '2026-12-26T06:01:00Z')).contact_pause).toBeUndefined();
  });

  it.each(['从今天开始不要主动联系我', '今天起别主动联系我', "From today on, don't message me"])
  ('J10 preserves ongoing opt-outs beginning today in %s', async text => {
    const { receive } = scenario();
    const after = await receive(text);
    expect(after.proactive_opt_out).toBe(true);
    expect(after.contact_pause).toBeUndefined();
  });

  it('J10 keeps permanent and temporary refusals independent', async () => {
    const { deps, receive } = scenario();
    await receive('不要主动联系我');
    const both = await receive('今天不要主动联系我', later);
    expect(both.proactive_opt_out).toBe(true);
    expect(both.contact_pause?.kind).toBe('until');
    const check = await prepareProactiveHeartbeatContribution(heartbeat, { ...deps, now: at(nextDay) });
    expect(check?.prependContext).toContain('opted_out');
  });

  it.each([
    '“今天不要主动联系我”。只回复“好的”。', '今天别来找我。只是举例。', '今天别来找我？只回“好的”',
    '她说今天别主动联系我，只回复好的。', '今天别来找我，只回复好的可以吗？',
    '今天别来找我，只回复好的只是一个例子。', '今天别来找我，只回复他。', '今天别主动联系我，只回复恢复问候。',
    '“今天不要主动联系我”', '她说今天别来找我', '今天不要主动联系我吗？', '不是今天不要主动联系我',
    "Don't message me today on Telegram", 'He said “don’t contact me today”', "I didn't say don't message me today", '今天[引用]不要主动联系我',
  ])('J10 does not turn %s into a temporary or permanent refusal', async text => {
    const { receive } = scenario();
    const after = await receive(text);
    expect(after.contact_pause).toBeUndefined();
    expect(after.proactive_opt_out).toBe(false);
  });

  it('J10 rejects incomplete, quoted, forwarded, stale, replayed and out-of-order consent changes', async () => {
    const { deps, receive, store } = scenario();
    const sent = Date.parse(start);
    const message = { ...owner, content: '今天不要主动联系我', timestamp: sent, messageId: 'test' };
    for (const [i, extra] of [
      { replyToIsQuote: true }, { metadata: { replyToBody: 'quoted' } }, { metadata: { isForwarded: true } },
      { timestamp: undefined }, { timestamp: NaN }, { timestamp: sent + 1 },
    ].entries()) {
      const updated = await handleTypedMessageReceived({ ...message, ...extra, messageId: String(i) }, ctx, {
        ...deps, now: at(start),
      });
      expect(updated.contact_pause).toBeUndefined();
      expect(updated.proactive_opt_out).toBe(false);
    }
    expect((await receive(message.content, start, 'stale', nextDay)).contact_pause).toBeUndefined();
    await receive('hi', later);
    expect((await receive(message.content, start, 'delayed', later)).contact_pause).toBeUndefined();
    const active = await receive(message.content, later, 'pause');
    expect(active.contact_pause?.kind).toBe('until');
    await receive('恢复问候', nextDay, 'pause');
    await receive('恢复问候', start, 'earlier', later);
    await handleTypedMessageReceived({ from: 'bob', content: '恢复问候', messageId: 'bob', timestamp: Date.parse(nextDay) }, {
      ...ctx, senderId: 'bob', conversationId: 'bob',
    }, { ...deps, now: at(nextDay) });
    expect((await store.load(workspaceDir)).contact_pause).toEqual(active.contact_pause);
  });

  it.each([{ channelId: 'other' }, { accountId: 'other' }])('J09/J10 does not allow same-ID contact on %j to resume', async override => {
    const { deps, receive } = scenario({ ...greeting, singleUserGuard: false });
    const before = await receive('今天别来找我');
    const changed = await handleTypedMessageReceived({
      ...owner, content: '恢复问候', messageId: 'resume', timestamp: Date.parse(later),
    }, { ...ctx, ...override }, { ...deps, now: at(later) });
    expect(changed.contact_scope_status).toBe('conflict');
    expect(changed.contact_pause).toEqual(before.contact_pause);
    const readPreferences = jest.fn(() => parseInteractionPreferences(''));
    const result = await prepareProactiveHeartbeatContribution(heartbeat, { ...deps, now: at(nextDay), readPreferences });
    expect(result?.prependContext).toContain('multi_contact_workspace');
    expect(readPreferences).not.toHaveBeenCalled();
  });

  it('J09 a first private inbound cannot unlock a job whose owner has a different route', async () => {
    const { deps, receive } = scenario();
    await receive('hello');
    const readPreferences = jest.fn(() => parseInteractionPreferences(''));
    const check = (route: string) => prepareProactiveHeartbeatContribution({
      workspaceDir, sessionKey: heartbeat.sessionKey, targetFingerprint: configuredOwnerFingerprint([route]),
    }, { ...deps, now: at(nextDay), readPreferences });
    for (const owner of ['test:bob', 'other:ann', 'account:test:other:ann']) {
      expect((await check(owner))?.prependContext).toContain('NO_REPLY');
    }
    expect(readPreferences).not.toHaveBeenCalled();
    expect((await check('test:ann'))?.prependContext).toContain('ALLOWED');
    const receipt = { to: 'ann', sessionKey: heartbeat.sessionKey, messageId: 'receipt', success: true };
    const current = { ...deps, now: at(nextDay) };
    expect(await handleTypedMessageSent(receipt, { channelId: 'other' }, current)).toBeNull();
    expect(await handleTypedMessageSent(receipt, { channelId: 'test', accountId: 'other' }, current)).toBeNull();
    expect(await handleTypedMessageSent(receipt, { channelId: 'test' }, current)).toMatchObject({
      pending_proactive_send: false, unanswered_proactive_count: 1,
    });
  });

  it('J10 suppresses new reservations and preserves an already in-flight receipt exactly once', async () => {
    const { deps, receive } = scenario();
    await receive('hello');
    const first = await prepareProactiveHeartbeatContribution(heartbeat, { ...deps, now: at(nextDay) });
    expect(first?.prependContext).toContain('ALLOWED');
    const paused = await receive('Do not contact me today.', '2026-12-26T06:01:00Z');
    const current = { ...deps, now: at('2026-12-26T06:02:00Z') };
    const results = await Promise.all([1, 2].map(() => prepareProactiveHeartbeatContribution(heartbeat, current)));
    expect(results.every(item => item?.prependContext?.includes('temporarily_paused'))).toBe(true);
    expect((await deps.store.load(workspaceDir)).last_proactive_decision_token).toBe(paused.last_proactive_decision_token);
    const receipt = { to: 'ann', sessionKey: heartbeat.sessionKey, messageId: 'receipt', success: true, runId: 'job' };
    expect(await handleTypedMessageSent(receipt, { channelId: 'test', runId: 'other' }, current)).toBeNull();
    const context = { channelId: 'test', runId: 'job' };
    await Promise.all([1, 2].map(() => handleTypedMessageSent({ ...receipt, runId: undefined }, context, current)));
    expect(await deps.store.load(workspaceDir)).toMatchObject({
      pending_proactive_send: false, unanswered_proactive_count: 1, contact_pause: paused.contact_pause,
    });
  });
});
