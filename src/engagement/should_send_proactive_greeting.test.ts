import { emptyPersonaContract } from '../persona/persona_contract';
import { createDefaultEngagementState, ResolvedProactiveGreetingConfig } from './engagement_state';
import { shouldSendProactiveGreeting } from './should_send_proactive_greeting';
import { TimelineEventV3 } from '../lib/types';

function makeConfig(overrides: Partial<ResolvedProactiveGreetingConfig> = {}): ResolvedProactiveGreetingConfig {
  return {
    enabled: true,
    idleThresholdHours: 7,
    minHoursBetweenCheckins: 24,
    unansweredPenaltyThreshold: 2,
    unansweredPenaltyIdleHours: 72,
    pendingSendTimeoutMinutes: 20,
    singleUserGuard: true,
    userTimezone: 'Asia/Shanghai',
    activeHours: { start: '09:00', end: '21:30', timezone: 'Asia/Shanghai' },
    ...overrides,
  };
}

describe('shouldSendProactiveGreeting v3 (TC-11.1 ~ TC-11.4)', () => {
  const daytime = new Date('2026-12-25T07:00:00Z'); // 15:00 Asia/Shanghai
  const night = new Date('2026-12-25T15:00:00Z');   // 23:00 Asia/Shanghai

  it.each([
    { start: 'invalid', end: '21:30', timezone: 'Asia/Shanghai' },
    { start: '09:00', end: '27:00', timezone: 'Asia/Shanghai' },
    { start: '00:00', end: '24:00', timezone: 'Invalid/City' },
    { start: '24:00', end: '21:30', timezone: 'Asia/Shanghai' },
  ])('keeps quiet if the local window cannot be verified %j', activeHours => {
    const state = { ...createDefaultEngagementState('UTC'), last_user_message_at: '2026-12-23T01:00:00Z' };
    const decision = shouldSendProactiveGreeting(state, daytime, makeConfig({ activeHours }));
    expect(decision).toMatchObject({ ok: false, reason_code: 'quiet_hours' });
  });

  it.each([
    ['reserved', 10.5, 36, 108],
    ['respectful', 7, 24, 72],
    ['proactive', 5.25, 20.4, 54],
  ] as const)('J07 compares unrounded seconds at all %s thresholds, overriding legacy once', (closeness, idle, interval, penalty) => {
    const legacy = emptyPersonaContract();
    legacy.soul.closeness_preference = closeness === 'reserved' ? 'proactive' : 'reserved';
    const earlier = (hours: number, seconds = 0) => new Date(daytime.getTime() - hours * 3_600_000 - seconds * 1000).toISOString();
    for (const offset of [-1, 0, 1]) {
      for (const gate of ['idle', 'interval', 'penalty', 'floor']) {
        const requiredIdleHours = gate === 'penalty' ? penalty : gate === 'floor' ? 4 : idle;
        const decision = shouldSendProactiveGreeting({
          ...createDefaultEngagementState('Asia/Shanghai'),
          unanswered_proactive_count: gate === 'penalty' ? 2 : 0,
          last_user_message_at: gate === 'interval' ? earlier(150) : earlier(requiredIdleHours, offset),
          last_proactive_checkin_at: gate === 'interval' ? earlier(interval, offset) : null,
        }, daytime, makeConfig(gate === 'floor' ? { idleThresholdHours: 2 } : {}), null, legacy, closeness);
        expect(decision.ok).toBe(offset >= 0);
        expect(decision.rule_snapshot).toMatchObject({
          requiredIdleHours, requiredMinIntervalHours: interval, closenessPreference: closeness,
        });
        if (offset < 0) {
          expect(decision.reason_code).toBe(gate === 'penalty' ? 'penalty_threshold_not_reached' : 'min_interval_not_reached');
        }
      }
    }
  });

  it('J07 includes the start, excludes the end and respects sleep with a proactive preference', () => {
    const state = { ...createDefaultEngagementState('UTC'), last_user_message_at: '2026-12-23T01:00:00Z' };
    const config = makeConfig();
    const persona = emptyPersonaContract();
    persona.world_rhythm_constraints = { sleep: { start: '12:00', end: '14:00' } };
    const check = (time: string) => shouldSendProactiveGreeting(
      state, new Date('2026-12-25T' + time + '+08:00'), config, null, persona, 'proactive',
    ).reason_code;
    expect(check('08:59:59')).toBe('quiet_hours');
    expect(check('09:00:00')).toBe('allowed');
    expect(check('12:00:00')).toBe('quiet_hours');
    expect(check('14:00:00')).toBe('allowed');
    expect(check('21:29:59')).toBe('allowed');
    expect(check('21:30:00')).toBe('quiet_hours');
  });

  it('J10 honors the UTC cutoff, preserves opt-out and never treats an indefinite pause as expired', () => {
    const state = {
      ...createDefaultEngagementState('UTC'), last_user_message_at: '2026-12-23T01:00:00Z',
      contact_pause: { kind: 'until' as const, until_utc: daytime.toISOString() },
    };
    const before = new Date(daytime.getTime() - 1);
    expect(shouldSendProactiveGreeting(state, before, makeConfig()).reason_code).toBe('temporarily_paused');
    expect(shouldSendProactiveGreeting(state, daytime, makeConfig()).ok).toBe(true);
    expect(shouldSendProactiveGreeting({ ...state, proactive_opt_out: true }, daytime, makeConfig()).reason_code).toBe('opted_out');
    expect(shouldSendProactiveGreeting({ ...state, contact_pause: { kind: 'until_confirmed' } }, daytime, makeConfig()).reason_code)
      .toBe('temporarily_paused');
  });

  it('supports overnight windows and treats their end as exclusive', () => {
    const state = { ...createDefaultEngagementState('UTC'), last_user_message_at: '2026-12-23T01:00:00Z' };
    const config = makeConfig({ activeHours: { start: '22:00', end: '07:00', timezone: 'UTC' } });
    expect(shouldSendProactiveGreeting(state, new Date('2026-12-24T22:00:00Z'), config).ok).toBe(true);
    expect(shouldSendProactiveGreeting(state, new Date('2026-12-25T00:00:00Z'), config).ok).toBe(true);
    expect(shouldSendProactiveGreeting(state, daytime, config).reason_code).toBe('quiet_hours');
  });

  it('enforces disabled, quiet_hours, idle threshold, 24h throttle, and 72h unanswered penalty', () => {
    const base = {
      ...createDefaultEngagementState('Asia/Shanghai'),
      last_user_message_at: '2026-12-24T22:00:00Z', // 9h idle at daytime
    };

    expect(shouldSendProactiveGreeting(base, daytime, makeConfig({ enabled: false })).reason_code).toBe('disabled');
    expect(shouldSendProactiveGreeting(base, night, makeConfig()).reason_code).toBe('quiet_hours');
    expect(shouldSendProactiveGreeting(base, daytime, makeConfig()).ok).toBe(true);

    const throttled = { ...base, last_proactive_checkin_at: '2026-12-25T00:00:00Z' };
    expect(shouldSendProactiveGreeting(throttled, daytime, makeConfig()).reason_code).toBe('min_interval_not_reached');

    const penalized = { ...base, unanswered_proactive_count: 2 };
    expect(shouldSendProactiveGreeting(penalized, daytime, makeConfig()).reason_code).toBe('penalty_threshold_not_reached');

    const longIdlePenalized = { ...penalized, last_user_message_at: '2026-12-21T00:00:00Z' };
    expect(shouldSendProactiveGreeting(longIdlePenalized, daytime, makeConfig()).ok).toBe(true);
  });

  it('defers proactive greeting when active timeline event is sleep or bath (TC-11.4)', () => {
    const base = {
      ...createDefaultEngagementState('Asia/Shanghai'),
      last_user_message_at: '2026-12-24T22:00:00Z',
    };
    const sleepingEvent: TimelineEventV3 = {
      schema_version: '3.0',
      event_id: 'evt-sleep',
      timestamp: '2026-12-25T14:30:00+08:00',
      local_date: '2026-12-25',
      timezone: 'Asia/Shanghai',
      location: '卧室',
      action: '午睡',
      activity_mode: 'sleep',
      appearance: '睡衣',
      emotion_primary: '困倦',
      estimated_duration_minutes: 60,
      status: 'active',
      source: 'explicit_transition',
      confidence: 0.9,
      fingerprint: 'fp-sleep',
    };

    const res = shouldSendProactiveGreeting(base, daytime, makeConfig(), sleepingEvent);
    expect(res.ok).toBe(false);
    expect(res.reason_code).toBe('timeline_busy_or_sleeping');
  });

  it('respects persona sleep window and closeness_preference scaling (HER-2)', () => {
    const nightOwl = emptyPersonaContract();
    nightOwl.identity.home_timezone = 'Asia/Shanghai';
    nightOwl.world_rhythm_constraints = { sleep: { start: '02:00', end: '10:30' } };
    nightOwl.soul.closeness_preference = 'reserved';

    const state = {
      ...createDefaultEngagementState('Asia/Shanghai'),
      last_user_message_at: '2026-12-25T00:00:00+08:00',
    };
    // 09:30 is within default activeHours (09:00-21:30), but inside night-owl's sleep window -> blocked!
    const at930 = new Date('2026-12-25T09:30:00+08:00');
    const blockedBySleep = shouldSendProactiveGreeting(state, at930, makeConfig(), null, nightOwl);
    expect(blockedBySleep.ok).toBe(false);
    expect(blockedBySleep.reason_code).toBe('quiet_hours');

    // Reserved persona scales idleThresholdHours (7h * 1.5 = 10.5h): at 9h idle it is still blocked, at 11h allowed
    const state9h = {
      ...createDefaultEngagementState('Asia/Shanghai'),
      last_user_message_at: '2026-12-25T05:00:00+08:00',
    };
    const at1400 = new Date('2026-12-25T14:00:00+08:00');
    const reservedTooSoon = shouldSendProactiveGreeting(state9h, at1400, makeConfig(), null, nightOwl);
    expect(reservedTooSoon.ok).toBe(false);
    expect(reservedTooSoon.reason_code).toBe('min_interval_not_reached');

    // Proactive persona scales idleThresholdHours (7h * 0.75 = 5.25h): at 6h idle it is allowed
    const proactive = emptyPersonaContract();
    proactive.identity.home_timezone = 'Asia/Shanghai';
    proactive.soul.closeness_preference = 'proactive';
    const state6h = {
      ...createDefaultEngagementState('Asia/Shanghai'),
      last_user_message_at: '2026-12-25T08:00:00+08:00',
    };
    const proactiveAllowed = shouldSendProactiveGreeting(state6h, at1400, makeConfig(), null, proactive);
    expect(proactiveAllowed.ok).toBe(true);
    expect(proactiveAllowed.reason_code).toBe('allowed');
  });
});
