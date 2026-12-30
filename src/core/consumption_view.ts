import {
  TimelineConsumptionScene,
  TimelineConsumptionSelfieReady,
  TimelineConsumptionView,
  TimelineEventV3,
} from '../lib/types';
import { ActivityMode } from '../lib/timeline_semantics';
import { formatTimestampInTimeZone } from '../lib/time-utils';
import { buildWorldRhythmSlot, type WorldRhythmSlot } from './world_rhythm';
import { projectEpisode } from './scene_city';

export const READ_ONLY_FAST_EMPTY_DEBOUNCE_MINUTES = 30;

export function defaultDurationForActivityMode(activityMode?: ActivityMode | string): number {
  switch (activityMode) {
    case 'sleep':
      return 420;
    case 'meal':
      return 45;
    case 'bath':
      return 30;
    case 'exercise':
      return 60;
    case 'work_or_study':
      return 120;
    case 'commute':
      return 40;
    case 'transition':
      return 15;
    case 'rest':
      return 30;
    default:
      return 60;
  }
}

export { inferTimeOfDay } from './world_rhythm';

function consistentWithLight(value: string | undefined, slot: WorldRhythmSlot) {
  if (!value?.trim()) return false;
  const phase = slot.daylight_phase;
  if (phase !== 'dusk' && /落日|夕阳|黄昏|日落|晚霞|sunset|golden[ -]hour|dusk/i.test(value)) return false;
  if (slot.time_of_day !== 'night' && /夜晚|夜色|夜景|\bnight\b/i.test(value)) return false;
  if (phase !== 'dark' && /天黑|天色已黑|dark outside/i.test(value)) return false;
  if ((slot.time_of_day !== 'morning' || phase !== 'dark') && /天还没亮|before dawn/i.test(value)) return false;
  return phase !== 'dark' || !/日光|阳光|晨光|自然光|白昼|午后|天亮|daylight|sunlight|sunny|natural.*?light|sunrise/i.test(value);
}

function deriveLightingHint(event: TimelineEventV3, slot: WorldRhythmSlot): string {
  if (consistentWithLight(event.lighting_hint, slot)) return event.lighting_hint!.trim();
  const loc = `${event.location} ${event.action}`.toLowerCase();
  const isOutdoor = event.capture?.view === 'outdoor' || (event.capture?.view !== 'interior' &&
    /park|公园|street|街边|步行街|river|[江湖海][畔岸边滩]|beach|outdoor|户外|散步|跑步/.test(loc));
  if (slot.daylight_phase === 'dark') {
    const early = slot.time_of_day === 'morning';
    if (isOutdoor) return early ? 'soft ambient street lighting before dawn' : 'soft ambient street lighting at night';
    if (/window|窗|阳台|balcony|cafe|咖啡/.test(loc)) {
      return early ? 'soft warm indoor lamp light with dark sky before dawn outside the window'
        : 'soft warm indoor lamp light with dark night outside the window';
    }
    return 'soft warm indoor lamp light';
  }
  if (/window|窗|阳台|balcony|cafe|咖啡/.test(loc)) {
    return slot.daylight_phase === 'dusk' ? 'warm sunset backlight through window' : 'soft natural window light';
  }
  if (isOutdoor) {
    if (slot.time_of_day === 'morning') return 'crisp morning daylight';
    if (slot.daylight_phase === 'daylight') return 'bright natural outdoor daylight';
    return 'warm golden-hour outdoor light';
  }
  if (slot.daylight_phase === 'dusk') return 'warm indoor evening light';
  return 'natural soft indoor daylight';
}

function deriveFramingHint(event: TimelineEventV3): string {
  if (event.framing_hint?.trim()) return event.framing_hint.trim();
  if (event.activity_mode === 'exercise' || event.activity_mode === 'shopping') {
    return 'casual candid mid-shot showing outfit and movement';
  }
  if (event.activity_mode === 'rest' || event.activity_mode === 'sleep') {
    return 'relaxed close-up to chest-up framing';
  }
  return 'natural candid framing with immediate surroundings visible';
}

function deriveLocationProps(event: TimelineEventV3): string[] {
  if (Array.isArray(event.location_props) && event.location_props.length > 0) {
    return event.location_props;
  }
  const combined = `${event.location} ${event.action}`.toLowerCase();
  const props: string[] = [];
  if (/书房|desk|study|笔记本|看书|工作/.test(combined)) props.push('desk', 'notebook');
  if (/咖啡|cafe|茶|tea|乌龙/.test(combined)) props.push('cup');
  if (/阳台|window|窗/.test(combined)) props.push('window frame');
  if (event.capture?.view !== 'interior' && /公园|street|散步|[海湖][边畔岸]/.test(combined)) props.push('trees', 'walkway');
  if (/健身|gym|跑步|打球/.test(combined)) props.push('sports gear');
  return props;
}

function deriveEnvironmentMood(event: TimelineEventV3, slot: WorldRhythmSlot): string {
  if (consistentWithLight(event.environment_mood, slot)) return event.environment_mood!.trim();
  const timeOfDay = slot.time_of_day;
  const parts: string[] = [];
  if (timeOfDay === 'morning') parts.push('morning calm');
  else if (timeOfDay === 'afternoon') parts.push('soft daytime focus');
  else if (timeOfDay === 'evening') parts.push('warm evening atmosphere');
  else parts.push('quiet night');

  if (slot?.holiday_key) parts.push('holiday rhythm');
  else if (slot && !slot.weekday) parts.push('weekend ease');
  else parts.push('weekday cadence');

  return parts.join(', ');
}

function deriveSocialContext(event: TimelineEventV3): string {
  if (event.social_context && event.social_context !== 'unknown') return event.social_context;
  const text = `${event.location} ${event.action}`.toLowerCase();
  if (/朋友|聚会|一起|陪/.test(text)) return 'with_friends';
  if (/咖啡|公园|街|商场|健身房|超市/.test(text)) return 'public';
  return 'alone';
}

function formatLocationWithCity(location: string, city?: string): string {
  if (!city?.trim()) return location;
  if (location.toLowerCase().includes(city.trim().toLowerCase())) return location;
  return `${city.trim()} · ${location}`;
}

export function buildConsumptionSceneFromEvent(
  source: TimelineEventV3,
  options?: { continuityRelation?: string; observeAtIso?: string },
): TimelineConsumptionScene {
  const { event, city } = projectEpisode(source);
  let observedLocal: string | undefined;
  if (options?.observeAtIso) {
    const obsMs = Date.parse(options.observeAtIso);
    const evtMs = Date.parse(event.timestamp);
    if (Number.isFinite(obsMs) && (!Number.isFinite(evtMs) || obsMs >= evtMs)) {
      observedLocal = formatTimestampInTimeZone(new Date(obsMs), event.timezone).now;
    }
  }
  const clockIso = observedLocal ?? event.timestamp;
  const slot = buildWorldRhythmSlot(clockIso, city?.country_code, event.timezone, city?.latitude);
  if (!slot) throw new Error('Invalid scene clock');
  const lightingHint = deriveLightingHint(event, slot);
  const framingHint = deriveFramingHint(event);
  const locationProps = deriveLocationProps(event);
  const environmentMood = deriveEnvironmentMood(event, slot);
  const socialContext = deriveSocialContext(event);
  const summary = `${event.location}，${event.action}（穿着：${event.appearance.replace(/[。.!！]+$/, '')}，情绪：${event.emotion_primary}）`;

  return {
    ...(event.place && city && event.place.city_id === city.id ? { place: event.place } : {}),
    ...(event.capture ? { capture: event.capture } : {}),
    location: event.location,
    activity: event.action,
    emotion_primary: event.emotion_primary,
    ...(event.emotion_secondary ? { emotion_secondary: event.emotion_secondary } : {}),
    appearance: event.appearance,
    time_of_day: slot.time_of_day,
    daylight_phase: slot.daylight_phase,
    summary,
    ...(city ? { city: city.city, city_id: city.id, city_selector: city.selector } : {}),
    season: slot.season,
    calendar_date: slot.calendar_date,
    local_timestamp: event.timestamp,
    ...(observedLocal ? { observed_timestamp: observedLocal } : {}),
    timezone: event.timezone,
    activity_mode: event.activity_mode,
    ...(options?.continuityRelation ? { continuity_relation: options.continuityRelation } : {}),
    environment_mood: environmentMood,
    social_context: socialContext,
    ...(typeof event.appearance_change_expected === 'boolean'
      ? { appearance_change_expected: event.appearance_change_expected }
      : {}),
    ...(event.appearance_change_reason ? { appearance_change_reason: event.appearance_change_reason } : {}),
    ...(locationProps.length > 0 ? { location_props: locationProps } : {}),
    lighting_hint: lightingHint,
    framing_hint: framingHint,
    estimated_duration_minutes: event.estimated_duration_minutes || defaultDurationForActivityMode(event.activity_mode),
    event_id: event.event_id,
    ...(event.parent_event_tag ? { parent_event_tag: event.parent_event_tag } : {}),
    ...(event.parent_event_phase ? { parent_event_phase: event.parent_event_phase } : {}),
    ...(typeof event.parent_event_progress === 'number' ? { parent_event_progress: event.parent_event_progress } : {}),
  };
}

export function buildSelfieReadyFromScene(scene: TimelineConsumptionScene): TimelineConsumptionSelfieReady {
  const location = formatLocationWithCity(scene.location, scene.city);
  const emotion = scene.emotion_secondary
    ? `${scene.emotion_primary}, ${scene.emotion_secondary}`
    : scene.emotion_primary;
  const summaryParts = [
    `${scene.activity} at ${location}`,
    `wearing ${scene.appearance}`,
    `feeling ${emotion}`,
    scene.lighting_hint ? `${scene.lighting_hint}` : '',
  ].filter(Boolean);

  return {
    location,
    activity: scene.activity,
    emotion,
    appearance: scene.appearance,
    time_of_day: scene.time_of_day,
    summary: summaryParts.join(', '),
  };
}

export function buildPresentConsumptionView(params: {
  preset: string;
  semanticTarget?: string;
  collectionScope?: string;
  resolutionMode: string;
  timeInterpretation?: string;
  sourceType: 'canon' | 'generated';
  event: TimelineEventV3;
  continuity?: { judged: boolean; is_continuing: boolean; reason?: string };
  continuityRelation?: string;
  observeAtIso?: string;
}): TimelineConsumptionView {
  const scene = buildConsumptionSceneFromEvent(params.event, {
    continuityRelation: params.continuityRelation,
    observeAtIso: params.observeAtIso,
  });
  const selfieReady = buildSelfieReadyFromScene(scene);

  return {
    schema_version: '1.0',
    document_type: 'timeline.consumption',
    query: {
      preset: params.preset,
      ...(params.semanticTarget ? { semantic_target: params.semanticTarget } : {}),
      ...(params.collectionScope ? { collection_scope: params.collectionScope } : {}),
      resolution_mode: params.resolutionMode,
      ...(params.timeInterpretation ? { time_interpretation: params.timeInterpretation } : {}),
    },
    fact: {
      status: 'present',
      source_type: params.sourceType,
      timestamp: params.event.timestamp,
      summary: scene.summary,
      confidence: params.event.confidence,
      ...(params.continuity ? { continuity: params.continuity } : {}),
    },
    scene,
    selfie_ready: selfieReady,
  };
}

export function buildEmptyConsumptionView(params: {
  preset: string;
  semanticTarget?: string;
  collectionScope?: string;
  resolutionMode?: string;
  timeInterpretation?: string;
  summary?: string;
}): TimelineConsumptionView {
  return {
    schema_version: '1.0',
    document_type: 'timeline.consumption',
    query: {
      preset: params.preset,
      ...(params.semanticTarget ? { semantic_target: params.semanticTarget } : {}),
      ...(params.collectionScope ? { collection_scope: params.collectionScope } : {}),
      resolution_mode: params.resolutionMode || 'empty_window',
      ...(params.timeInterpretation ? { time_interpretation: params.timeInterpretation } : {}),
    },
    fact: {
      status: 'empty',
      source_type: 'none',
      summary: params.summary || '当前没有命中可复用事实，这段经历记不太清了。',
    },
  };
}
