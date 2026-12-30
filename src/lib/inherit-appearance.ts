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

interface Situation {
  scene: TimelineEventV3;
  season?: 'winter' | 'summer' | 'spring' | 'autumn';
  stated?: boolean;
}

const homeWear = /家居|居家|睡衣|睡裙|浴袍|拖鞋|loungewear|p[ay]jamas?|bathrobe|slippers/i;
const exerciseWear = /运动|速干|瑜伽|健身|球衣|跑步|训练|sportswear|tracksuit|workout|running|athletic/i;
const outer = /大衣|风衣|外套|羽绒|夹克|棉服|coat|jacket|parka/i;
export const unspecifiedAppearance = (value?: string) => !value?.trim() || /^(?:日常穿着|unknown)$/i.test(value.trim());

// A profile can name alternatives. Make the choice once, before committing
// an event, so subsequent views don't pick different clothes.
export function chooseStyle(style: string, season?: Situation['season']) {
  return style.replace(/([^，、,。和配搭+]+?)(?:或者?|\s+or\s+|\/)([^，、,。和配搭+]+)/gi, (_, a: string, b: string) => {
    const winter = /针织|羊毛|毛衣|长袖|外套|衬衫|sweater|coat/i;
    const summer = /短袖|棉T恤|背心|薄款|shorts|t-shirt/i;
    const prefer = season === 'winter' ? winter : season === 'summer' ? summer : undefined;
    return prefer && prefer.test(b) && !prefer.test(a) ? b : a;
  });
}

function sceneChange(current: string, situation: Situation | undefined) {
  if (!situation) return;
  const { scene } = situation;
  const { activity_mode: mode, action, location } = scene;
  if (scene.fitting) return;
  const lightStretch = /家中|家里|客厅|卧室|at home|living room/i.test(location) && /拉伸|伸展|stretch/i.test(action);
  if (mode === 'exercise' && !lightStretch && (!exerciseWear.test(current) || homeWear.test(current) ||
      (scene.capture?.view === 'interior' && outer.test(current)))) return 'exercise';
  const outing = mode === 'shopping' || mode === 'commute' || mode === 'errands' || scene.capture?.view === 'outdoor';
  if (outing && mode !== 'exercise' && (unspecifiedAppearance(current) || homeWear.test(current) ||
      (mode === 'shopping' && exerciseWear.test(current)))) {
    return mode === 'shopping' ? 'shopping' : 'formal_outing';
  }
  if (mode === 'sleep' && !homeWear.test(current)) return 'sleep';
  return undefined;
}

function usualStyle(reason: string | undefined, mode: string, profile: PersonaContractV1['appearance'] | undefined, season?: Situation['season']) {
  if (reason === 'sleep' || mode === 'sleepwear') return '舒适棉质睡衣';
  if (reason === 'exercise' || mode === 'sportswear') return profile?.default_exercise_style || '速干上衣和运动裤';
  if (reason === 'formal_outing' || reason === 'shopping' || mode === 'casual_outing') {
    return profile?.default_outing_style || (season === 'summer' ? '棉质T恤和休闲长裤' : '针织衫和牛仔裤');
  }
  return profile?.default_home_style || '日常穿着';
}

export function resolveAppearance(
  dayEvents: readonly Pick<TimelineEventV3, 'timestamp' | 'appearance'>[],
  candidateAppearance: string,
  appearanceLogic?: AppearanceLogic,
  personaAppearance?: PersonaContractV1['appearance'],
  candidateAction?: string,
  situation?: Situation,
): AppearanceResolution {
  const latest = dayEvents.findLast(event => !unspecifiedAppearance(event.appearance));
  const transition = appearanceLogic?.transition ?? 'unknown';
  const outfitMode = appearanceLogic?.outfitMode ?? 'unknown';
  const reason = appearanceLogic?.changeReason;
  const signal = [reason, candidateAction].filter(Boolean).join(' ');
  const required = transition === 'change_required';
  const triggered = (reason && APPEARANCE_CHANGE_TRIGGERS.has(reason)) || matchesAnyPhrase(signal, personaAppearance?.change_triggers);
  const keep = matchesAnyPhrase(signal, personaAppearance?.non_triggers);
  const need = sceneChange(latest?.appearance ?? '', situation);
  const change = required || need || (triggered && !keep);
  const inherit = latest && !change;
  const driver = need ?? reason;
  const fallback = usualStyle(driver, outfitMode, personaAppearance, situation?.season);
  const candidate = unspecifiedAppearance(candidateAppearance) || (!situation?.stated && sceneChange(candidateAppearance, situation))
    ? fallback : candidateAppearance;
  let appearance = inherit ? latest.appearance : candidate;
  let changeReason = change && !inherit ? driver || 'explicit_transition' : undefined;

  // Stated clothes and fittings take precedence over a seasonal estimate.
  if (situation && !situation.stated && !situation.scene.fitting) {
    const { scene, season } = situation;
    const exposed = scene.capture?.view === 'outdoor' || scene.journey?.phase === 'transit';
    if (!inherit) appearance = chooseStyle(appearance, season);
    if (exposed && season === 'winter' && !outer.test(appearance)) {
      const coat = outfitMode === 'sportswear' ? '保暖运动外套' : '保暖外套';
      appearance = coat + '，内搭' + appearance;
      changeReason = need || 'weather_adjustment';
    } else if (season === 'summer' && /羽绒服|羊羔毛大衣|棉服|down jacket|winter coat/i.test(appearance) && !inherit) {
      appearance = appearance.includes('，内搭') ? appearance.split('，内搭').slice(1).join('，内搭')
        : usualStyle(driver, outfitMode, undefined, season);
      changeReason = 'weather_adjustment';
    }
  }
  return {
    appearance, overridden: !inherit || appearance !== latest?.appearance,
    changeExpected: Boolean(changeReason), ...(changeReason && { changeReason }),
    reason: changeReason || (inherit ? 'same-day continuity' : 'first known outfit of the day'),
    sourceEventTimestamp: latest?.timestamp,
    transition: changeReason ? 'change_required' : inherit ? 'inherit' : transition,
    outfitMode,
  };
}
