import { createInMemoryKeyedStoreV2 } from '../testing/in_memory_keyed_store';
import {
  createDefaultEngagementState,
  makeEngagementStateKey,
  EngagementStateStore,
  EngagementStateV3,
  resolveProactiveGreetingConfig,
} from './engagement_state';

describe('EngagementStateStore v3 with openKeyedStoreV2 CAS (TC-11.5)', () => {
  it('increments state_revision atomically and retries safely under concurrent updates', async () => {
    const rawStore = createInMemoryKeyedStoreV2<EngagementStateV3>();
    const store = new EngagementStateStore(rawStore);

    const updates = Array.from({ length: 5 }, (_, i) =>
      store.update('/ws/test', 'Asia/Shanghai', (cur) => ({
        ...cur,
        unanswered_proactive_count: cur.unanswered_proactive_count + 1,
        last_inbound_dedupe_key: `k-${i}`,
      })),
    );
    await Promise.all(updates);

    const finalState = await store.load('/ws/test', 'Asia/Shanghai');
    expect(finalState.unanswered_proactive_count).toBe(5);
    expect(finalState.state_revision).toBe(5);
  });

  it.each([
    null, false, [], {}, { kind: 'other' }, { kind: 'until' },
    { kind: 'until', until_utc: '2026-02-30T00:00:00Z' },
    { kind: 'until', until_utc: '2026-12-24T00:00:00' },
    { kind: 'until', until_utc: '2026-12-24T00:00:00+08:00' },
    { kind: 'until_confirmed', until_utc: '2026-12-24T00:00:00Z' },
  ])('rejects malformed contact_pause %j without modifying durable state', async pause => {
    const raw = createInMemoryKeyedStoreV2<EngagementStateV3>();
    const key = makeEngagementStateKey('/ws/invalid');
    const original = { ...createDefaultEngagementState(), contact_pause: pause } as EngagementStateV3;
    await raw.register(key, original);
    await expect(new EngagementStateStore(raw).load('/ws/invalid')).rejects.toThrow('Invalid engagement state');
    expect(await raw.lookup(key)).toEqual(original);
  });

  it('loads a pre-pause v3 record and retains a valid cutoff across restarts and unrelated writes', async () => {
    const raw = createInMemoryKeyedStoreV2<EngagementStateV3>();
    const key = makeEngagementStateKey('/ws/upgrade');
    await raw.register(key, { ...createDefaultEngagementState('UTC'), legacy_migration: 'fresh', proactive_opt_out: true });
    const store = new EngagementStateStore(raw);
    expect(await store.load('/ws/upgrade')).not.toHaveProperty('contact_pause');
    const pause = { kind: 'until' as const, until_utc: '2026-12-27T00:00:00Z' };
    await store.update('/ws/upgrade', 'UTC', state => ({ ...state, contact_pause: pause }));
    await store.update('/ws/upgrade', 'UTC', state => ({ ...state, idle_threshold_hours: 8 }));
    expect(await new EngagementStateStore(raw).load('/ws/upgrade')).toMatchObject({
      contact_pause: pause, proactive_opt_out: true, idle_threshold_hours: 8, schema_version: '3.0',
    });
  });

  it('distinguishes the configured recipient zone from the local fallback', () => {
    const host = { agents: { defaults: { userTimezone: 'America/New_York' } } };
    expect(resolveProactiveGreetingConfig().confirmedUserTimezone).toBeUndefined();
    expect(resolveProactiveGreetingConfig({}, host).confirmedUserTimezone).toBe('America/New_York');
    for (const zone of ['Invalid/Zone', '+08:00', 'local', 'user']) {
      expect(resolveProactiveGreetingConfig({ proactiveGreeting: { userTimezone: zone } }, host).confirmedUserTimezone)
        .toBeUndefined();
    }
    expect(resolveProactiveGreetingConfig({ proactiveGreeting: { userTimezone: 'UTC' } }, host).confirmedUserTimezone)
      .toBe('UTC');
  });

  it('defaults proactiveGreeting.enabled to false and active hours to 09:00-21:30', () => {
    const cfg = resolveProactiveGreetingConfig({}, {});
    expect(cfg.enabled).toBe(false);
    expect(cfg.idleThresholdHours).toBe(7);
    expect(cfg.minHoursBetweenCheckins).toBe(24);
    expect(cfg.activeHours.start).toBe('09:00');
    expect(cfg.activeHours.end).toBe('21:30');
  });
});
