import { createInMemoryKeyedStoreV2 } from '../testing/in_memory_keyed_store';
import { createDefaultEngagementState, EngagementStateStore, type EngagementStateV3, makeEngagementStateKey } from './engagement_state';
import {
  handleTypedMessageReceived,
  handleTypedMessageSent,
  prepareProactiveHeartbeatContribution,
} from './engagement_hooks';

describe('engagement_hooks v3 — typed hooks & no HEARTBEAT.md (TC-11.3 ~ TC-11.6)', () => {
  it('treats message IDs as conversation-local and never lets a second contact clear a refusal', async () => {
    const workspaceDir = '/ws/two-contacts';
    const store = new EngagementStateStore(createInMemoryKeyedStoreV2<EngagementStateV3>());
    const deps = { store, workspaceDir };
    await handleTypedMessageReceived({ from: 'ann', content: '不要主动联系我', messageId: '1' }, {}, deps);
    await handleTypedMessageReceived({ from: 'bob', content: '可以主动联系我', messageId: '1' }, {}, deps);
    expect(await store.load(workspaceDir)).toMatchObject({ proactive_opt_out: true, contact_scope_status: 'conflict' });
  });

  it('preserves prior refusal and unanswered penalties when a late or unbound contact tries to resume', async () => {
    const workspaceDir = '/ws/contact-upgrade';
    const store = new EngagementStateStore(createInMemoryKeyedStoreV2<EngagementStateV3>());
    await store.update(workspaceDir, 'UTC', state => ({
      ...state, proactive_opt_out: true, unanswered_proactive_count: 2, last_proactive_checkin_at: '2026-12-25T12:00:00Z',
    }));
    const deps = {
      store, workspaceDir, hostConfig: { commands: { ownerAllowFrom: ['telegram:ann'] } },
      now: () => new Date('2026-12-25T14:00:00Z'),
    };
    const ctx = { sessionKey: 'agent:main:main', channelId: 'other', senderId: 'ann', conversationId: 'ann' };
    for (const content of ['今天不要主动联系我', '恢复问候']) {
      const state = await handleTypedMessageReceived({
        from: 'ann', timestamp: Date.parse('2026-12-25T11:00:00Z'), messageId: content, content,
      }, ctx, deps);
      expect(state.proactive_opt_out).toBe(true);
      expect(state.contact_pause).toBeUndefined();
      expect(state.unanswered_proactive_count).toBe(2);
    }
  });

  it('reserves only one concurrent heartbeat and skips disabled scene and persona reads', async () => {
    const workspaceDir = '/ws/race';
    const store = new EngagementStateStore(createInMemoryKeyedStoreV2<EngagementStateV3>());
    const load = jest.fn(async () => null);
    const deps = { store, workspaceDir, activeTimelineEvent: load, personaContract: load };
    expect(await prepareProactiveHeartbeatContribution({ workspaceDir }, deps)).toBeUndefined();
    expect(load).not.toHaveBeenCalled();
    const pluginConfig = { proactiveGreeting: { enabled: true, userTimezone: 'UTC' } };
    await handleTypedMessageReceived({ from: 'ann', content: 'hello', timestamp: Date.parse('2026-12-24T10:00:00Z') }, {}, deps);
    const results = await Promise.all(['one', 'two'].map(sessionKey =>
      prepareProactiveHeartbeatContribution({ workspaceDir, sessionKey }, {
        ...deps, pluginConfig, now: () => new Date('2026-12-25T10:00:00Z'),
      }),
    ));
    expect(results.filter(r => r?.prependContext?.includes('send is ALLOWED'))).toHaveLength(1);
    expect(results.filter(r => r?.prependContext?.includes('pending_send_inflight'))).toHaveLength(1);
  });

  it('handles opt-out, opt-in, single-user guard, pending correlation, and scene-enriched greeting', async () => {
    const store = new EngagementStateStore(createInMemoryKeyedStoreV2<EngagementStateV3>());
    const pluginConfig = { proactiveGreeting: { enabled: true, userTimezone: 'Asia/Shanghai' } };
    const ws = '/ws/proactive-v3';

    // 1. User inbound message + opt-out + opt-in
    await handleTypedMessageReceived(
      { from: 'user-a', content: '暂时别主动联系我', messageId: 'm1' },
      { channelId: 'telegram' },
      { workspaceDir: ws, store, pluginConfig, now: () => new Date('2026-12-25T01:00:00Z') },
    );
    expect((await store.load(ws)).proactive_opt_out).toBe(true);

    await handleTypedMessageReceived(
      { from: 'user-a', content: '现在可以主动联系我了', messageId: 'm2', timestamp: Date.parse('2026-12-25T01:05:00Z') },
      { channelId: 'telegram', conversationId: 'user-a', senderId: 'user-a', sessionKey: 'agent:main:main' },
      { workspaceDir: ws, store, pluginConfig, now: () => new Date('2026-12-25T01:05:00Z') },
    );
    expect((await store.load(ws)).proactive_opt_out).toBe(false);

    // 2. Heartbeat preflight 8 hours later -> allowed, injects active timeline scene cue
    const hb = await prepareProactiveHeartbeatContribution(
      { workspaceDir: ws, sessionKey: 'agent:main:hb-1', runId: 'run-1', channelId: 'telegram', chatId: 'user-a' },
      {
        workspaceDir: ws,
        store,
        pluginConfig,
        now: () => new Date('2026-12-25T09:30:00Z'), // 17:30 Asia/Shanghai
        activeTimelineEvent: async () => ({
          schema_version: '3.0',
          event_id: 'evt-tea',
          timestamp: '2026-12-25T17:10:00+08:00',
          local_date: '2026-12-25',
          timezone: 'Asia/Shanghai',
          location: '家中阳台',
          action: '泡乌龙茶',
          activity_mode: 'leisure',
          appearance: '家居服',
          emotion_primary: '惬意',
          estimated_duration_minutes: 45,
          status: 'active',
          source: 'async_agent_end',
          confidence: 0.9,
          fingerprint: 'fp-tea',
        }),
      },
    );
    expect(hb?.prependContext).toContain('send is ALLOWED');
    expect(hb?.prependContext).toContain('家中阳台');

    // 3. Correlated message_sent clears pending and increments unanswered_proactive_count
    await handleTypedMessageSent(
      { to: 'user-a', content: '傍晚在阳台泡茶，突然想起你了', success: true, messageId: 'out-1', sessionKey: 'agent:main:hb-1', runId: 'run-1' },
      { channelId: 'telegram', sessionKey: 'agent:main:hb-1' },
      { workspaceDir: ws, store, pluginConfig, now: () => new Date('2026-12-25T09:31:00Z') },
    );
    const afterSent = await store.load(ws);
    expect(afterSent.pending_proactive_send).toBe(false);
    expect(afterSent.unanswered_proactive_count).toBe(1);

    // 4. Multi-contact workspace triggers singleUserGuard conflict
    await handleTypedMessageReceived(
      { from: 'user-b', content: '你好', messageId: 'm3' },
      { channelId: 'telegram' },
      { workspaceDir: ws, store, pluginConfig, now: () => new Date('2026-12-25T10:00:00Z') },
    );
    expect((await store.load(ws)).contact_scope_status).toBe('conflict');
  });

  it.each([
    { schema_version: 'future' }, { state_revision: -1 }, { proactive_opt_out: null },
    { contact_scope_status: 'broken' }, { legacy_migration: 'invalid' },
    { unanswered_proactive_count: -1 }, { last_proactive_checkin_at: 'invalid' },
    { pending_proactive_send: null }, { pending_proactive_send: true }, { recent_inbound_dedupe_keys: ['ok', false] },
    { contact_pause: { kind: 'until', until_utc: 'bad' } },
  ])('declines on invalid persisted state %j and preserves it for recovery', async patch => {
    const backend = createInMemoryKeyedStoreV2<EngagementStateV3>();
    const workspaceDir = '/ws/damaged';
    const key = makeEngagementStateKey(workspaceDir);
    const damaged = {
      ...createDefaultEngagementState('Asia/Shanghai'), legacy_migration: 'fresh',
      last_user_message_at: '2026-12-20T01:00:00Z', ...patch,
    } as EngagementStateV3;
    await backend.register(key, damaged);
    const store = new EngagementStateStore(backend);
    const result = await prepareProactiveHeartbeatContribution({ workspaceDir }, {
      workspaceDir, store, now: () => new Date('2026-12-25T04:00:00Z'),
      pluginConfig: { proactiveGreeting: { enabled: true, userTimezone: 'Asia/Shanghai' } },
    });
    expect(result?.prependContext).toContain('NO_REPLY');
    expect(result?.prependContext).toContain('state_unavailable');
    expect(await backend.lookup(key)).toEqual(damaged);
    await expect(store.load(workspaceDir)).rejects.toThrow('Invalid engagement state');
  });

  it('requests a quiet result if durable state cannot be checked', async () => {
    const backend = createInMemoryKeyedStoreV2<EngagementStateV3>();
    backend.observe = jest.fn().mockRejectedValue(new Error('unavailable'));
    const workspaceDir = '/ws/offline';
    const onUnavailable = jest.fn();
    const result = await prepareProactiveHeartbeatContribution({ workspaceDir }, {
      workspaceDir, store: new EngagementStateStore(backend), onUnavailable,
      pluginConfig: { proactiveGreeting: { enabled: true } },
    });
    expect(result?.prependContext).toContain('state_unavailable');
    expect(result?.prependContext).toContain('NO_REPLY');
    expect(onUnavailable).toHaveBeenCalledTimes(1);
  });

  it('deduplicates repeated inbound messageId and auto-expires stale pending sends (TC-11.5)', async () => {
    const store = new EngagementStateStore(createInMemoryKeyedStoreV2<EngagementStateV3>());
    const pluginConfig = { proactiveGreeting: { enabled: true, pendingSendTimeoutMinutes: 20, userTimezone: 'Asia/Shanghai' } };
    const ws = '/ws/proactive-timeout';

    await handleTypedMessageReceived(
      { from: 'user-a', content: '嗨', messageId: 'dup-1' },
      { channelId: 'telegram' },
      { workspaceDir: ws, store, pluginConfig, now: () => new Date('2026-12-25T00:00:00Z') },
    );
    const rev1 = (await store.load(ws)).state_revision;
    await handleTypedMessageReceived(
      { from: 'user-a', content: '嗨', messageId: 'dup-1' },
      { channelId: 'telegram' },
      { workspaceDir: ws, store, pluginConfig, now: () => new Date('2026-12-25T00:01:00Z') },
    );
    expect((await store.load(ws)).last_user_message_at).toBe('2026-12-25T00:00:00.000Z');
    expect(rev1).toBeGreaterThan(0);

    // Trigger pending send at 08:00 UTC (16:00 Shanghai)
    await prepareProactiveHeartbeatContribution(
      { workspaceDir: ws, sessionKey: 'hb-stale', runId: 'run-stale', channelId: 'telegram', chatId: 'user-a' },
      { workspaceDir: ws, store, pluginConfig, now: () => new Date('2026-12-25T08:00:00Z') },
    );
    expect((await store.load(ws)).pending_proactive_send).toBe(true);

    // 25 minutes later without message_sent -> pending expires automatically on next heartbeat
    const nextHb = await prepareProactiveHeartbeatContribution(
      { workspaceDir: ws, sessionKey: 'hb-recover', runId: 'run-recover', channelId: 'telegram', chatId: 'user-a' },
      { workspaceDir: ws, store, pluginConfig, now: () => new Date('2026-12-25T08:25:00Z') },
    );
    expect(nextHb?.prependContext).toContain('send is ALLOWED');
    expect((await store.load(ws)).last_error?.code).toBe('pending_send_timeout');
  });

  it('leaves unrelated deliveries untouched and rechecks the active reservation before committing', async () => {
    const backend = createInMemoryKeyedStoreV2<EngagementStateV3>();
    const store = new EngagementStateStore(backend);
    const workspaceDir = '/ws/correlation';
    const deps = { store, workspaceDir, now: () => new Date('2026-12-25T10:01:00Z') };
    const before = await store.update(workspaceDir, 'UTC', state => ({
      ...state, pending_proactive_send: true, pending_proactive_send_started_at: '2026-12-25T10:00:00Z',
      pending_proactive_session_key: 'hb', pending_proactive_run_id: 'run',
      pending_proactive_channel_id: 'channel', pending_proactive_account_id: 'account',
      pending_proactive_target: 'ann',
    }));
    const ctx = { channelId: 'channel', accountId: 'account', sessionKey: 'hb' };
    const event = { to: 'ann', success: true, runId: 'run', sessionKey: 'hb' };
    for (const changed of [{ accountId: 'other' }, { channelId: 'other' }, { sessionKey: 'other' }]) {
      expect(await handleTypedMessageSent(event, { ...ctx, ...changed }, deps)).toBeNull();
    }
    expect(await handleTypedMessageSent({ ...event, to: 'bob' }, ctx, deps)).toBeNull();
    expect(await store.load(workspaceDir)).toEqual(before);
    await store.update(workspaceDir, 'UTC', state => ({ ...state, pending_proactive_run_id: 'newer' }));
    jest.spyOn(store, 'load').mockResolvedValueOnce(before);
    await handleTypedMessageSent(event, ctx, deps);
    expect(await store.load(workspaceDir)).toMatchObject({
      pending_proactive_run_id: 'newer', pending_proactive_send: true, unanswered_proactive_count: 0,
    });
  });

  it('handles denied heartbeat, mismatched message_sent correlation, and failed outbound delivery', async () => {
    const store = new EngagementStateStore(createInMemoryKeyedStoreV2<EngagementStateV3>());
    const pluginConfig = { proactiveGreeting: { enabled: true, userTimezone: 'Asia/Shanghai' } };
    const ws = '/ws/proactive-fail-paths';

    // Denied heartbeat (no prior user message) returns NO_REPLY and leaves pending false
    const denied = await prepareProactiveHeartbeatContribution(
      { workspaceDir: ws, sessionKey: 'hb-0', runId: 'run-0', channelId: 'telegram', chatId: 'user-a' },
      { workspaceDir: ws, store, pluginConfig, now: () => new Date('2026-12-25T07:00:00Z') },
    );
    expect(denied?.prependContext).toContain('NO_REPLY');
    expect((await store.load(ws)).pending_proactive_send).toBe(false);

    // Seed inbound user message and trigger allowed heartbeat
    await handleTypedMessageReceived(
      { from: 'user-a', content: 'hi', messageId: 'in-1' },
      { channelId: 'telegram' },
      { workspaceDir: ws, store, pluginConfig, now: () => new Date('2026-12-25T00:00:00Z') },
    );
    const allowed = await prepareProactiveHeartbeatContribution(
      { workspaceDir: ws, sessionKey: 'hb-1', runId: 'run-1', channelId: 'telegram', chatId: 'user-a' },
      { workspaceDir: ws, store, pluginConfig, now: () => new Date('2026-12-25T08:00:00Z') },
    );
    expect(allowed?.prependContext).toContain('send is ALLOWED');

    // Mismatched sessionKey / runId / channelId MUST NOT clear pending
    expect(
      await handleTypedMessageSent(
        { to: 'user-a', success: true, sessionKey: 'other-session', runId: 'run-1' },
        { channelId: 'telegram', sessionKey: 'other-session' },
        { workspaceDir: ws, store, pluginConfig, now: () => new Date('2026-12-25T08:01:00Z') },
      ),
    ).toBeNull();
    await handleTypedMessageSent(
      { to: 'user-a', success: true, sessionKey: 'hb-1', runId: 'wrong-run' },
      { channelId: 'telegram', sessionKey: 'hb-1' },
      { workspaceDir: ws, store, pluginConfig, now: () => new Date('2026-12-25T08:01:00Z') },
    );
    expect((await store.load(ws)).pending_proactive_send).toBe(true);

    // Correlated failure clears pending, records proactive_send_failed, and does NOT increment unanswered count
    await handleTypedMessageSent(
      { to: 'user-a', success: false, error: 'network timeout', sessionKey: 'hb-1', runId: 'run-1' },
      { channelId: 'telegram', sessionKey: 'hb-1' },
      { workspaceDir: ws, store, pluginConfig, now: () => new Date('2026-12-25T08:02:00Z') },
    );
    const afterFail = await store.load(ws);
    expect(afterFail).toMatchObject({
      pending_proactive_send: false, pending_proactive_send_started_at: null, pending_proactive_session_key: null,
      pending_proactive_run_id: null, pending_proactive_account_id: null, pending_proactive_channel_id: null,
      pending_proactive_target: null,
    });
    expect(afterFail.unanswered_proactive_count).toBe(0);
    expect(afterFail.last_error?.code).toBe('proactive_send_failed');
  });
});
