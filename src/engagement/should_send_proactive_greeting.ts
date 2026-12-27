import { parseClockToMinutes } from '../lib/time-utils';
import type { TimelineEventV3 } from '../lib/types';
import type { PersonaContractV1, PersonaClosenessPreference } from '../persona/persona_contract';
import { effectiveCloseness } from './interaction_preferences';
import { isPaused } from './contact_pause';
import type {
  EngagementDecisionSummary,
  EngagementStateV3,
  ResolvedActiveHours,
  ResolvedProactiveGreetingConfig,
} from './engagement_state';

export type IdleCheckinReasonCode =
  | 'allowed'
  | 'disabled'
  | 'missing_last_user_message'
  | 'quiet_hours'
  | 'min_interval_not_reached'
  | 'migration_blocked'
  | 'opted_out'
  | 'temporarily_paused'
  | 'penalty_threshold_not_reached'
  | 'pending_send_inflight'
  | 'multi_contact_workspace'
  | 'timeline_busy_or_sleeping';

export interface IdleCheckinDecision {
  ok: boolean;
  reason_code: IdleCheckinReasonCode;
  idle_hours: number;
  local_time: string;
  rule_snapshot: Record<string, unknown>;
}

const DO_NOT_DISTURB_ACTIVITY_MODES = new Set(['sleep', 'bath']);

function hoursSince(earlierIso: string | null, now: Date): number | null {
  if (!earlierIso) return null;
  const earlier = new Date(earlierIso);
  if (!Number.isFinite(now.getTime()) || !Number.isFinite(earlier.getTime())) return null;
  return (now.getTime() - earlier.getTime()) / 3_600_000;
}

function resolveTimeZone(
  state: EngagementStateV3,
  config: ResolvedProactiveGreetingConfig,
  persona?: PersonaContractV1 | null,
): string {
  const personaTz = persona?.identity.home_timezone?.trim();
  const preferred = config.activeHours.timezone;
  if (!preferred || preferred === 'user') {
    return personaTz || state.user_timezone || config.userTimezone || Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  }
  if (preferred === 'local') {
    return personaTz || Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  }
  return preferred;
}

function isWithinSleepWindow(
  localMinutes: number | null,
  persona?: PersonaContractV1 | null,
): boolean {
  if (localMinutes === null) return false;
  const sleep = persona?.world_rhythm_constraints?.sleep;
  if (!sleep) return false;
  const ranges = 'ranges' in sleep ? sleep.ranges : [sleep];
  return ranges.some((range) => isWithinActiveHours(localMinutes, { start: range.start, end: range.end }));
}

const CLOSENESS_MULTIPLIERS = {
  proactive: { idleMultiplier: 0.75, intervalMultiplier: 0.85 },
  reserved: { idleMultiplier: 1.5, intervalMultiplier: 1.5 },
  respectful: { idleMultiplier: 1, intervalMultiplier: 1 },
} satisfies Record<PersonaClosenessPreference, { idleMultiplier: number; intervalMultiplier: number }>;

function resolveLocalClock(now: Date, timeZone: string): { label: string; minutes: number | null } {
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(now);
    const hour = Number(parts.find((part) => part.type === 'hour')?.value ?? 'NaN');
    const minute = Number(parts.find((part) => part.type === 'minute')?.value ?? 'NaN');
    if (!Number.isFinite(hour) || !Number.isFinite(minute)) {
      return { label: 'unknown', minutes: null };
    }
    return {
      label: `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`,
      minutes: hour * 60 + minute,
    };
  } catch {
    // An unknown timezone cannot establish the recipient's allowed hours.
    return { label: 'unknown', minutes: null };
  }
}

function isWithinActiveHours(localMinutes: number | null, activeHours: ResolvedActiveHours): boolean {
  if (localMinutes === null) return false;
  const start = parseClockToMinutes(activeHours.start);
  const end = parseClockToMinutes(activeHours.end);
  if (start === null || end === null || start === 1440 || start === end) return false;
  if (end > start) return localMinutes >= start && localMinutes < end;
  return localMinutes >= start || localMinutes < end;
}

function buildDecision(
  ok: boolean,
  reasonCode: IdleCheckinReasonCode,
  idleHours: number,
  localTime: string,
  snapshot: Record<string, unknown>,
): IdleCheckinDecision {
  return {
    ok,
    reason_code: reasonCode,
    idle_hours: Number(idleHours.toFixed(2)),
    local_time: localTime,
    rule_snapshot: snapshot,
  };
}

export function shouldSendProactiveGreeting(
  state: EngagementStateV3,
  now: Date,
  config: ResolvedProactiveGreetingConfig,
  activeTimelineEvent?: TimelineEventV3 | null,
  persona?: PersonaContractV1 | null,
  closeness: PersonaClosenessPreference = effectiveCloseness(undefined, persona?.soul.closeness_preference),
): IdleCheckinDecision {
  const timeZone = resolveTimeZone(state, config, persona);
  const localClock = resolveLocalClock(now, timeZone);
  const idleHours = hoursSince(state.last_user_message_at, now) ?? 0;
  const hoursSinceCheckin = hoursSince(state.last_proactive_checkin_at, now);
  const penaltyActive = state.unanswered_proactive_count >= config.unansweredPenaltyThreshold;
  const { idleMultiplier, intervalMultiplier } = CLOSENESS_MULTIPLIERS[closeness];
  const baseIdleHours = penaltyActive ? config.unansweredPenaltyIdleHours : config.idleThresholdHours;
  const requiredIdleHours = Number(Math.max(4, baseIdleHours * idleMultiplier).toFixed(2));
  const requiredMinIntervalHours = Number((config.minHoursBetweenCheckins * intervalMultiplier).toFixed(2));

  const snapshot = {
    enabled: config.enabled,
    timeZone,
    localTime: localClock.label,
    activeHours: config.activeHours,
    idleHours: Number(idleHours.toFixed(2)),
    requiredIdleHours,
    requiredMinIntervalHours,
    closenessPreference: closeness,
    unansweredCount: state.unanswered_proactive_count,
    hoursSinceCheckin: hoursSinceCheckin === null ? null : Number(hoursSinceCheckin.toFixed(2)),
    activeActivityMode: activeTimelineEvent?.activity_mode || null,
  };

  if (!config.enabled) {
    return buildDecision(false, 'disabled', idleHours, localClock.label, snapshot);
  }
  if (state.legacy_migration === 'blocked') {
    return buildDecision(false, 'migration_blocked', idleHours, localClock.label, snapshot);
  }
  if (state.proactive_opt_out) {
    return buildDecision(false, 'opted_out', idleHours, localClock.label, snapshot);
  }
  if (isPaused(state.contact_pause, now)) {
    return buildDecision(false, 'temporarily_paused', idleHours, localClock.label, snapshot);
  }
  if (state.contact_scope_status === 'conflict') {
    return buildDecision(false, 'multi_contact_workspace', idleHours, localClock.label, snapshot);
  }
  if (state.pending_proactive_send) {
    return buildDecision(false, 'pending_send_inflight', idleHours, localClock.label, snapshot);
  }
  if (!state.last_user_message_at) {
    return buildDecision(false, 'missing_last_user_message', idleHours, localClock.label, snapshot);
  }
  if (isWithinSleepWindow(localClock.minutes, persona)) {
    return buildDecision(false, 'quiet_hours', idleHours, localClock.label, snapshot);
  }
  if (!isWithinActiveHours(localClock.minutes, config.activeHours)) {
    return buildDecision(false, 'quiet_hours', idleHours, localClock.label, snapshot);
  }
  if (activeTimelineEvent && DO_NOT_DISTURB_ACTIVITY_MODES.has(activeTimelineEvent.activity_mode)) {
    return buildDecision(false, 'timeline_busy_or_sleeping', idleHours, localClock.label, snapshot);
  }
  if (hoursSinceCheckin !== null && hoursSinceCheckin < requiredMinIntervalHours) {
    return buildDecision(false, 'min_interval_not_reached', idleHours, localClock.label, snapshot);
  }
  if (idleHours < requiredIdleHours) {
    return buildDecision(
      false,
      penaltyActive ? 'penalty_threshold_not_reached' : 'min_interval_not_reached',
      idleHours,
      localClock.label,
      snapshot,
    );
  }

  return buildDecision(true, 'allowed', idleHours, localClock.label, snapshot);
}

export function toDecisionSummary(decision: IdleCheckinDecision, now: Date): EngagementDecisionSummary {
  return {
    ts: now.toISOString(),
    ok: decision.ok,
    reason_code: decision.reason_code,
    idle_hours: decision.idle_hours,
    local_time: decision.local_time,
    rule_snapshot: decision.rule_snapshot,
  };
}
