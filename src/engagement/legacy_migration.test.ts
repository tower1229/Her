import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { createInMemoryKeyedStoreV2 } from '../testing/in_memory_keyed_store';
import { EngagementStateStore, EngagementStateV3 } from './engagement_state';
import { handleTypedMessageReceived, prepareProactiveHeartbeatContribution } from './engagement_hooks';

const original = {
  schema_version: '1.0', state_revision: 17, proactive_opt_out: true,
  primary_contact_fingerprint: createHash('sha256').update('contact|user-a').digest('hex'),
  contact_scope_status: 'single', unanswered_proactive_count: 3,
  last_user_message_at: '2026-12-20T01:00:00Z', last_proactive_checkin_at: '2026-12-21T03:00:00Z',
  pending_proactive_send: false,
};

describe('v2 engagement consent migration', () => {
  let workspaceDir: string;
  let legacy: string;
  const pluginConfig = { proactiveGreeting: { enabled: true, userTimezone: 'UTC' } };
  const now = () => new Date('2026-12-25T15:00:00Z');
  beforeEach(() => {
    workspaceDir = fs.mkdtempSync(path.join(os.tmpdir(), 'her-migration-'));
    fs.mkdirSync(path.join(workspaceDir, 'memory'));
    legacy = path.join(workspaceDir, 'memory', 'engagement_state.json');
  });
  afterEach(() => fs.rmSync(workspaceDir, { recursive: true, force: true }));

  it('imports once, keeps throttles, recognizes the v2 contact hash and requires real opt-in', async () => {
    fs.writeFileSync(legacy, JSON.stringify(original));
    const backend = createInMemoryKeyedStoreV2<EngagementStateV3>();
    const store = new EngagementStateStore(backend);
    const deps = { store, workspaceDir, pluginConfig };
    const initial = await store.load(workspaceDir);
    expect(initial).toMatchObject({
      proactive_opt_out: true, unanswered_proactive_count: 3,
      last_proactive_checkin_at: original.last_proactive_checkin_at,
    });
    const inbound = (content: string, messageId: string) => handleTypedMessageReceived({
      from: 'user-a', content, messageId, timestamp: Date.parse('2026-12-23T01:00:00Z') + Number.parseInt(messageId, 10),
    }, { channelId: 'test', conversationId: 'user-a', senderId: 'user-a', sessionKey: 'agent:main:main' }, deps);
    await Promise.all([inbound('hello', '1'), inbound('hi', '2')]);
    expect((await store.load(workspaceDir)).contact_scope_status).toBe('single');
    const denied = await prepareProactiveHeartbeatContribution({ workspaceDir }, { ...deps, now });
    expect(denied?.prependContext).toContain('opted_out');
    await inbound('不可以主动联系我', '3');
    expect((await store.load(workspaceDir)).proactive_opt_out).toBe(true);
    await inbound('我不希望你恢复问候', '3a');
    await inbound('可以主动联系我吗？', '3b');
    await inbound('I did not opt in', '3c');
    expect((await store.load(workspaceDir)).proactive_opt_out).toBe(true);
    await inbound('可以主动联系我了', '4');
    expect((await new EngagementStateStore(backend).load(workspaceDir)).proactive_opt_out).toBe(false);
    expect(JSON.parse(fs.readFileSync(legacy, 'utf8'))).toEqual(original);
  });

  it('imports custom roots after initial setup, carries pending cooldown and isolates agent preferences', async () => {
    const backend = createInMemoryKeyedStoreV2<EngagementStateV3>();
    expect((await new EngagementStateStore(backend, 'alice').load(workspaceDir)).legacy_migration).toBe('fresh');
    const store = new EngagementStateStore(backend, 'alice', 'private');
    expect((await store.load(workspaceDir)).legacy_migration).toBe('blocked');
    fs.mkdirSync(path.join(workspaceDir, 'private'));
    const pathV2 = path.join(workspaceDir, 'private', 'engagement_state.json');
    const started = '2026-12-22T00:00:00Z';
    fs.writeFileSync(pathV2, JSON.stringify({
      ...original, pending_proactive_send: true, pending_proactive_send_started_at: started,
    }));
    expect(await store.load(workspaceDir)).toMatchObject({
      legacy_migration: 'imported', proactive_opt_out: true, last_proactive_checkin_at: started, pending_proactive_send: false,
    });
    const bob = new EngagementStateStore(backend, 'bob', 'private');
    await handleTypedMessageReceived({
      from: 'user-a', content: '恢复问候', timestamp: now().getTime(), messageId: 'resume',
    }, { channelId: 'test', senderId: 'user-a', conversationId: 'user-a', sessionKey: 'agent:bob:main' },
    { workspaceDir, store: bob, now, pluginConfig });
    expect((await bob.load(workspaceDir)).proactive_opt_out).toBe(false);
    expect((await store.load(workspaceDir)).proactive_opt_out).toBe(true);
  });

  it('blocks an escaped root, a backup-only workspace, and preserved restrictions from a partial file', async () => {
    const backend = createInMemoryKeyedStoreV2<EngagementStateV3>();
    const escaped = new EngagementStateStore(backend, 'other', '../outside');
    expect((await escaped.load(workspaceDir)).legacy_migration).toBe('blocked');
    const store = new EngagementStateStore(backend);
    fs.writeFileSync(legacy + '.bak', JSON.stringify(original));
    expect((await store.load(workspaceDir)).legacy_migration).toBe('blocked');
    fs.writeFileSync(legacy, JSON.stringify({ proactive_opt_out: true, contact_scope_status: 'conflict' }));
    expect((await store.load(workspaceDir)).legacy_migration).toBe('blocked');
    fs.writeFileSync(legacy, JSON.stringify({ ...original, proactive_opt_out: false }));
    expect(await store.load(workspaceDir)).toMatchObject({
      legacy_migration: 'imported', proactive_opt_out: true, contact_scope_status: 'conflict',
    });
  });

  it('keeps multi-contact conflict after an ordinary inbound', async () => {
    fs.writeFileSync(legacy, JSON.stringify({ ...original, proactive_opt_out: false, contact_scope_status: 'conflict' }));
    const store = new EngagementStateStore(createInMemoryKeyedStoreV2<EngagementStateV3>());
    const deps = { store, workspaceDir, pluginConfig };
    await handleTypedMessageReceived({ from: 'user-a', content: 'hi', timestamp: Date.parse('2026-12-20T00:00:00Z') }, {}, deps);
    const decision = await prepareProactiveHeartbeatContribution({ workspaceDir }, { ...deps, now });
    expect(decision?.prependContext).toContain('multi_contact_workspace');
  });

  it.each(['{', '{}', JSON.stringify({ ...original, proactive_opt_out: 'false' })])(
    'blocks on uncertain input %s until repaired and retains a new opt-out',
    async (raw) => {
      fs.writeFileSync(legacy, raw);
      const store = new EngagementStateStore(createInMemoryKeyedStoreV2<EngagementStateV3>());
      const deps = { store, workspaceDir, pluginConfig };
      await handleTypedMessageReceived({ from: 'user-a', content: 'hi', timestamp: Date.parse('2026-12-20T00:00:00Z') }, {}, deps);
      const decision = await prepareProactiveHeartbeatContribution({ workspaceDir }, { ...deps, now });
      expect(decision?.prependContext).toContain('migration_blocked');
      await handleTypedMessageReceived({ from: 'user-a', content: '别主动联系我' }, {}, deps);
      fs.writeFileSync(legacy, JSON.stringify({ ...original, proactive_opt_out: false }));
      expect((await store.load(workspaceDir)).proactive_opt_out).toBe(true);
    },
  );
});
