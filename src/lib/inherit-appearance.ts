import { TimelineEventV3 } from './types';
import { AppearanceLogic } from './timeline_semantics';
import { PersonaContractV1 } from '../persona/persona_contract';

const APPEARANCE_CHANGE_TRIGGERS = new Set([
  'exercise',
  'bath',
  'sleep',
  'formal_outing',
  'shopping',
  'weather_adjustment',
]);

export interface AppearanceResolution {
  appearance: string;
  overridden: boolean;
  changeExpected: boolean;
  changeReason?: string;
  reason: string;
  sourceEventTimestamp?: string;
  transition: string;
  outfitMode: string;
}

function matchesAnyPhrase(haystack: string, phrases?: readonly string[]): boolean {
  if (!haystack || !phrases?.length) return false;
  const lower = haystack.toLowerCase();
  return phrases.some((p) => {
    const clean = p.trim().toLowerCase();
    return clean.length >= 2 && (lower.includes(clean) || clean.includes(lower));
  });
}

export function resolveAppearance(
  dayEvents: readonly Pick<TimelineEventV3, 'timestamp' | 'appearance'>[],
  candidateAppearance: string,
  appearanceLogic?: AppearanceLogic,
  personaAppearance?: PersonaContractV1['appearance'],
  candidateAction?: string,
): AppearanceResolution {
  const latestKnown = [...dayEvents]
    .reverse()
    .find((event) => Boolean(event.appearance && event.appearance !== 'unknown'));
  const latestAppearance = latestKnown?.appearance;
  const transition = appearanceLogic?.transition || 'unknown';
  const outfitMode = appearanceLogic?.outfitMode || 'unknown';
  const changeReason = appearanceLogic?.changeReason || undefined;
  const signalText = `${changeReason || ''} ${candidateAction || ''}`.trim();

  // Persona non-triggers prevent unnecessary outfit drift (e.g. "下楼拿快递不换装").
  if (
    latestAppearance
    && transition !== 'change_required'
    && matchesAnyPhrase(signalText, personaAppearance?.non_triggers)
  ) {
    return {
      appearance: latestAppearance,
      overridden: false,
      changeExpected: false,
      reason: 'inherited because action/reason matched persona appearance non_triggers',
      sourceEventTimestamp: latestKnown?.timestamp,
      transition: 'inherit',
      outfitMode,
    };
  }

  const triggeredByDriver =
    Boolean(changeReason && APPEARANCE_CHANGE_TRIGGERS.has(changeReason))
    || matchesAnyPhrase(signalText, personaAppearance?.change_triggers);

  // Select a default only after the change signal and the scene are known.
  const sports = changeReason === 'exercise' || outfitMode === 'sportswear';
  const outing = changeReason === 'formal_outing' || changeReason === 'shopping' || outfitMode === 'casual_outing';
  const fallback = sports ? personaAppearance?.default_exercise_style
    : outing ? personaAppearance?.default_outing_style : personaAppearance?.default_home_style;
  const resolvedCandidate = !candidateAppearance || candidateAppearance === '日常穿着' || candidateAppearance === 'unknown'
    ? fallback || '日常穿着' : candidateAppearance;

  if (transition === 'change_required' || triggeredByDriver) {
    return {
      appearance: resolvedCandidate,
      overridden: true,
      changeExpected: true,
      changeReason: changeReason || 'explicit_transition',
      reason: latestAppearance
        ? 'explicit appearance change driven by scene transition'
        : 'explicit appearance change with no prior same-day appearance',
      sourceEventTimestamp: latestKnown?.timestamp,
      transition: transition === 'unknown' ? 'change_required' : transition,
      outfitMode,
    };
  }

  if (latestAppearance) {
    return {
      appearance: latestAppearance,
      overridden: false,
      changeExpected: false,
      reason: transition === 'change_allowed'
        ? 'kept latest known same-day appearance because no forced outfit change was required'
        : 'inherited from latest known same-day appearance',
      sourceEventTimestamp: latestKnown?.timestamp,
      transition: transition === 'unknown' ? 'inherit' : transition,
      outfitMode,
    };
  }

  return {
    appearance: resolvedCandidate,
    overridden: true,
    changeExpected: false,
    reason: 'no prior same-day appearance found; kept candidate appearance',
    transition,
    outfitMode,
  };
}
