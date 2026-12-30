import { pendingJourney } from './life_scene';
import { eventCity } from './scene_city';
import { TimelineEventV3 } from '../lib/types';
import { isActivityMode, AppearanceLogic } from '../lib/timeline_semantics';
import { resolveAppearance } from '../lib/inherit-appearance';
import { sceneRhythm, validateGeneratedWorldRhythm } from './world_rhythm';
import { PersonaContractV1 } from '../persona/persona_contract';
import { timestampMillis } from '../lib/timeline-time';

export interface EventGuardInput {
  candidate: TimelineEventV3;
  nowIso: string;
  dayEvents: readonly TimelineEventV3[];
  parentEvent?: TimelineEventV3 | null;
  persona?: PersonaContractV1;
  appearanceLogic?: AppearanceLogic;
  statedAppearance?: boolean;
  allowFuture?: boolean;
  previous?: TimelineEventV3;
  relocation?: boolean;
}

export interface EventGuardResult {
  ok: boolean;
  event?: TimelineEventV3;
  issues: string[];
  diversityWarning?: string;
}

const INDOOR_ACTIVITY_MODES = new Set(['work_or_study', 'domestic', 'rest', 'leisure']);

export function checkSceneDiversityHint(dayEvents: readonly TimelineEventV3[]): string | undefined {
  const nonSleepWork = dayEvents.filter(
    (e) => e.activity_mode !== 'sleep' && e.activity_mode !== 'work_or_study',
  );
  const recent3 = nonSleepWork.slice(-3);
  const repeatedMode = recent3[0]?.activity_mode;
  if (recent3.length === 3 && recent3.every(e => e.activity_mode === repeatedMode)) {
    return `Same activity_mode (${repeatedMode}) repeated 3 consecutive times today; prefer an outdoor, social, exercise, or varied activity.`;
  }
  if (dayEvents.length >= 3 && dayEvents.slice(-3).every((e) => INDOOR_ACTIVITY_MODES.has(e.activity_mode))) {
    return 'Last 3 events today were all indoor; consider outdoor, social, exercise, or shopping activities when plausible.';
  }
  return undefined;
}

export function validateAndNormalizeEvent(input: EventGuardInput): EventGuardResult {
  const issues: string[] = [];
  const { candidate, nowIso, dayEvents, parentEvent, persona, appearanceLogic, allowFuture = false } = input;

  if (typeof candidate.location !== 'string' || !candidate.location.trim()) issues.push('missing_location');
  if (typeof candidate.action !== 'string' || !candidate.action.trim()) issues.push('missing_action');
  if (!isActivityMode(candidate.activity_mode)) issues.push('invalid_activity_mode');

  const eventMs = timestampMillis(candidate.timestamp);
  const nowMs = timestampMillis(nowIso);
  if (!Number.isFinite(eventMs)) issues.push('invalid_timestamp');
  if (!Number.isFinite(nowMs)) issues.push('invalid_anchor');
  if (!allowFuture && eventMs > nowMs) issues.push('future_event_not_allowed');
  const duration = candidate.estimated_duration_minutes;
  if (!Number.isSafeInteger(duration) || duration <= 0 ||
      !Number.isFinite(new Date(eventMs + duration * 60_000).getTime())) {
    issues.push('invalid_duration');
  }
  if (issues.length) return { ok: false, issues };

  const previous = input.previous;
  const previousCity = eventCity(previous);
  const nextCity = eventCity(candidate);
  if (previous && !candidate.journey && !input.relocation && eventMs >= timestampMillis(previous.timestamp)) {
    if (pendingJourney(previous)) issues.push('journey_in_progress');
    else if (previousCity && nextCity && previousCity.id !== nextCity.id) issues.push('confirmed_itinerary_required');
  }

  // Anti-recursion guard: never refine an event that is itself a refined child phase.
  if (candidate.parent_event_tag && parentEvent?.parent_event_tag) {
    issues.push('macro_recursion_blocked');
  }

  // World rhythm validation (respecting custom persona world_rhythm_constraints).
  const rhythm = validateGeneratedWorldRhythm(
    {
      timestamp: candidate.timestamp,
      action: candidate.action,
      location: candidate.location,
      internalMonologue: candidate.internal_monologue,
      activityMode: candidate.activity_mode,
    },
    persona?.world_rhythm_constraints,
  );
  if (!rhythm.ok) {
    issues.push(...rhythm.issues);
  }

  // Persona scene-anchor & constraint guard for non-explicit generated/extracted events.
  if (persona && candidate.source !== 'explicit_transition') {
    const locLower = candidate.location.toLowerCase();
    const actLower = candidate.action.toLowerCase();
    const matchRule = (target: string, rules?: readonly string[]) =>
      (rules || []).find((r) => {
        const clean = r.trim().toLowerCase();
        return clean.length >= 2 && target.includes(clean);
      });
    const badLoc = matchRule(locLower, persona.scene.implausible_or_rare_locations);
    if (badLoc) issues.push(`persona_implausible_location:${badLoc}`);
    const badAct = matchRule(actLower, persona.scene.implausible_or_rare_activities);
    if (badAct) issues.push(`persona_implausible_activity:${badAct}`);
    const avoided = matchRule(`${locLower} ${actLower}`, persona.constraints.avoid);
    if (avoided) issues.push(`persona_constraint_avoided:${avoided}`);
  }

  if (issues.length > 0) {
    return { ok: false, issues };
  }

  // Same-day appearance continuity enforcement (with persona Appearance Tendencies).
  const appearanceRes = resolveAppearance(
    dayEvents,
    candidate.appearance || '日常穿着',
    appearanceLogic,
    persona?.appearance,
    candidate.action,
    { scene: candidate, stated: input.statedAppearance,
      season: sceneRhythm({ now: candidate.timestamp, timezone: candidate.timezone }, candidate)?.season },
  );
  const normalized: TimelineEventV3 = {
    ...candidate,
    appearance: appearanceRes.appearance,
    appearance_change_expected: appearanceRes.changeExpected,
    ...(appearanceRes.changeReason ? { appearance_change_reason: appearanceRes.changeReason } : {}),
  };

  return {
    ok: true,
    event: normalized,
    issues: [],
    diversityWarning: checkSceneDiversityHint(dayEvents),
  };
}
