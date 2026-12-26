import { createInMemoryKeyedStoreV2 } from '../storage/keyed_store_adapter';
import { EngagementStateStore, EngagementStateV3 } from './engagement_state';
import {
  handleTypedMessageReceived,
  handleTypedMessageSent,
  prepareProactiveHeartbeatContribution,
} from './engagement_hooks';

describe('engagement_hooks v3 — typed hooks & no HEARTBEAT.md (TC-11.3 ~ TC-11.6)', () => {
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
      { from: 'user-a', content: '现在可以主动联系我了', messageId: 'm2' },
      { channelId: 'telegram' },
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

  it('handles denied heartbeat, mismatched message_sent correlation, and failed outbound delivery', async () => {
    const store = new EngagementStateStore(createInMemoryKeyedStoreV2<EngagementStateV3>());
    const pluginConfig = { proactiveGreeting: { enabled: true, userTimezone: 'Asia/Shanghai' } };
    const ws = '/ws/proactive-fail-paths';

    // Denied heartbeat (no prior user message) returns HEARTBEAT_OK and leaves pending false
    const denied = await prepareProactiveHeartbeatContribution(
      { workspaceDir: ws, sessionKey: 'hb-0', runId: 'run-0', channelId: 'telegram', chatId: 'user-a' },
      { workspaceDir: ws, store, pluginConfig, now: () => new Date('2026-12-25T07:00:00Z') },
    );
    expect(denied?.prependContext).toContain('HEARTBEAT_OK');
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
    expect(afterFail.pending_proactive_send).toBe(false);
    expect(afterFail.unanswered_proactive_count).toBe(0);
    expect(afterFail.last_error?.code).toBe('proactive_send_failed');
  });
});
