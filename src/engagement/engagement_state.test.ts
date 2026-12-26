import { createInMemoryKeyedStoreV2 } from '../testing/in_memory_keyed_store';
import {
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

  it('defaults proactiveGreeting.enabled to false and active hours to 09:00-21:30', () => {
    const cfg = resolveProactiveGreetingConfig({}, {});
    expect(cfg.enabled).toBe(false);
    expect(cfg.idleThresholdHours).toBe(7);
    expect(cfg.minHoursBetweenCheckins).toBe(24);
    expect(cfg.activeHours.start).toBe('09:00');
    expect(cfg.activeHours.end).toBe('21:30');
  });
});
