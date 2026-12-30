import { getHoliday } from '../lib/holidays';
import { resolveCountryCodeFromPersona, resolveHemisphereFromPersona } from '../lib/country';
import { formatDate, formatTimestampInTimeZone, parseClockToMinutes, parseTimestampParts, type TimestampParts, dayOfWeek } from '../lib/time-utils';
import { resolveHome } from '../geography';
import type { TimelineEventV3 } from '../lib/types';
import { eventCity } from './scene_city';
import type { ActivityMode } from '../lib/timeline_semantics';
import type { PersonaContractV1 } from '../persona/persona_contract';

export interface WorldRhythmDraftInput {
  timestamp?: string;
  action?: string;
  location?: string;
  internalMonologue?: string;
  activityMode?: ActivityMode;
}

export type WorldTimeBand =
  | 'late_night'
  | 'early_morning'
  | 'morning_work'
  | 'midday'
  | 'afternoon'
  | 'dinner_window'
  | 'evening'
  | 'late_evening';

export type WorldRhythmMode =
  | 'sleep'
  | 'wake_up'
  | 'breakfast'
  | 'lunch'
  | 'dinner'
  | 'work_or_study'
  | 'commute'
  | 'exercise'
  | 'social'
  | 'leisure'
  | 'rest'
  | 'domestic'
  | 'errands'
  | 'nightlife';

export interface WorldRhythmSlot {
  timestamp_hint: string;
  calendar_date: string;
  season: 'spring' | 'summer' | 'autumn' | 'winter';
  time_of_day: 'morning' | 'afternoon' | 'evening' | 'night';
  daylight_phase: 'daylight' | 'dusk' | 'dark';
  weekday: boolean;
  holiday_key: string | null;
  day_kind: 'workday' | 'weekend' | 'holiday';
  time_band: WorldTimeBand;
  encouraged_modes: WorldRhythmMode[];
  discouraged_modes: WorldRhythmMode[];
  notes: string[];
}

export interface WorldRhythmValidationResult {
  ok: boolean;
  matched_modes: WorldRhythmMode[];
  issues: string[];
}

function inferTimeBand(hour: number): WorldTimeBand {
  if (hour <= 4) return 'late_night';
  if (hour <= 8) return 'early_morning';
  if (hour <= 11) return 'morning_work';
  if (hour <= 13) return 'midday';
  if (hour <= 16) return 'afternoon';
  if (hour <= 19) return 'dinner_window';
  if (hour <= 22) return 'evening';
  return 'late_evening';
}

function inferSeason(month: number, hemisphere: 'northern' | 'southern'): 'spring' | 'summer' | 'autumn' | 'winter' {
  const northern: 'spring' | 'summer' | 'autumn' | 'winter' = month === 12 || month <= 2
    ? 'winter'
    : month <= 5
      ? 'spring'
      : month <= 8
        ? 'summer'
        : 'autumn';
  if (hemisphere === 'southern') {
    const flip: Record<typeof northern, typeof northern> = {
      winter: 'summer',
      summer: 'winter',
      spring: 'autumn',
      autumn: 'spring',
    };
    return flip[northern];
  }
  return northern;
}

function buildSeasonNotes(season: 'spring' | 'summer' | 'autumn' | 'winter'): string[] {
  switch (season) {
    case 'spring':
      return [
        'Season context: spring. Layered but lighter outfits are usually more plausible than heavy winter clothing.',
      ];
    case 'summer':
      return [
        'Season context: summer. Breathable, lighter clothing is usually more plausible than thick layered outfits.',
      ];
    case 'autumn':
      return [
        'Season context: autumn. Light outer layers and moderate warmth are usually plausible.',
      ];
    case 'winter':
      return [
        'Season context: winter. Warmer layers and cold-weather clothing are usually more plausible than summerwear.',
      ];
    default:
      return [];
  }
}

const BAND_GUIDANCE: Record<WorldTimeBand, {
  encouraged: WorldRhythmMode[]; discouraged: WorldRhythmMode[]; note: string;
}> = {
  late_night: {
    encouraged: ['sleep', 'rest', 'leisure'], discouraged: ['breakfast', 'lunch', 'dinner', 'errands', 'work_or_study'],
    note: 'Deep-night slots usually favor sleep, winding down, or very quiet activities.',
  },
  early_morning: {
    encouraged: ['wake_up', 'breakfast', 'commute', 'exercise', 'domestic'], discouraged: ['nightlife'],
    note: 'Early morning usually fits waking up, breakfast, commuting, or light exercise.',
  },
  morning_work: {
    encouraged: ['work_or_study', 'commute', 'errands'], discouraged: ['sleep', 'nightlife'],
    note: 'Late morning often fits work, study, focused errands, or commuting.',
  },
  midday: {
    encouraged: ['lunch', 'work_or_study', 'social', 'errands'], discouraged: ['sleep', 'nightlife'],
    note: 'Midday usually fits lunch, a work break, errands, or a short social moment.',
  },
  afternoon: {
    encouraged: ['work_or_study', 'errands', 'exercise', 'domestic'], discouraged: ['sleep'],
    note: 'Afternoon often fits work, study, chores, errands, or exercise.',
  },
  dinner_window: {
    encouraged: ['dinner', 'social', 'exercise', 'domestic', 'commute'], discouraged: ['sleep'],
    note: 'Early evening usually fits dinner, going out, exercise, or returning home.',
  },
  evening: {
    encouraged: ['social', 'leisure', 'domestic', 'rest'], discouraged: ['breakfast'],
    note: 'Evening often fits leisure, social time, domestic tasks, or gentle decompression.',
  },
  late_evening: {
    encouraged: ['rest', 'sleep', 'leisure'], discouraged: ['breakfast', 'errands'],
    note: 'Late evening usually fits winding down, resting, or going to sleep.',
  },
};

function describeBand(timeBand: WorldTimeBand, weekday: boolean, holidayKey: string | null) {
  const band = BAND_GUIDANCE[timeBand];
  const notes = [band.note];
  const encouraged = new Set(band.encouraged);
  const addEncouraged = (...modes: WorldRhythmMode[]) => modes.forEach(mode => encouraged.add(mode));

  if (holidayKey) {
    addEncouraged('social', 'leisure', 'domestic');
    notes.push(`Public holiday context: ${holidayKey}. Social, family, celebration, travel, or relaxed home activities are more plausible.`);
  } else if (!weekday) {
    addEncouraged('social', 'leisure', 'domestic', 'exercise');
    notes.push('Weekend context: leisure, outings, exercise, social time, or slower domestic routines are especially plausible.');
  } else if (timeBand === 'morning_work' || timeBand === 'afternoon') {
    addEncouraged('work_or_study');
    notes.push('Workday daylight context: work, study, or purposeful errands are especially plausible.');
  }

  return {
    encouraged_modes: [...encouraged],
    discouraged_modes: [...band.discouraged],
    notes,
  };
}

function classifyDateKind(
  parts: TimestampParts,
  homeCountry?: string,
): { weekday: boolean; holiday_key: string | null; day_kind: 'workday' | 'weekend' | 'holiday' } {
  const calendarDate = formatDate(parts);
  const holidayKey = getHoliday(calendarDate, resolveCountryCodeFromPersona(homeCountry, parts.offset));
  const weekday = ![0, 6].includes(dayOfWeek(parts));
  return {
    weekday,
    holiday_key: holidayKey,
    day_kind: holidayKey ? 'holiday' : weekday ? 'workday' : 'weekend',
  };
}

// A local, seasonal estimate for continuity, not a weather or sunrise report.
// A character can be up in the morning before there is light outside.
function timeAndLight(hour: number, season?: WorldRhythmSlot['season']): Pick<WorldRhythmSlot, 'time_of_day' | 'daylight_phase'> {
  const lightFrom = season === 'winter' ? 7 : season === 'summer' ? 5 : 6;
  const darkFrom = season === 'winter' ? 18 : season === 'summer' ? 20 : 19;
  const duskFrom = season === 'summer' ? 18 : 17;
  return {
    time_of_day: hour < 5 || hour >= darkFrom ? 'night' : hour < 12 ? 'morning' : hour < 17 ? 'afternoon' : 'evening',
    daylight_phase: hour < lightFrom || hour >= darkFrom ? 'dark' : hour >= duskFrom ? 'dusk' : 'daylight',
  };
}

export function inferTimeOfDay(timestamp: string, season?: WorldRhythmSlot['season']) {
  return timeAndLight(parseTimestampParts(timestamp)?.hour ?? 12, season).time_of_day;
}

export function sceneRhythm(
  anchor: { now: string; timezone: string },
  event?: TimelineEventV3 | null,
  identity?: PersonaContractV1['identity'],
) {
  const city = event ? eventCity(event) : identity && resolveHome(identity);
  const zone = city?.timezone ?? event?.timezone ?? anchor.timezone;
  const local = formatTimestampInTimeZone(new Date(anchor.now), zone);
  return buildWorldRhythmSlot(local.now, city?.country_code ?? (!event ? identity?.home_country : undefined), zone, city?.latitude);
}

export function buildWorldRhythmSlot(
  timestamp: string,
  homeCountry?: string,
  homeTimezone?: string,
  latitude?: number,
): WorldRhythmSlot | null {
  const parts = parseTimestampParts(timestamp);
  if (!parts) return null;
  const calendarDate = formatDate(parts);
  const hemisphere = latitude === undefined ? resolveHemisphereFromPersona(homeCountry, homeTimezone, parts.offset)
    : latitude < 0 ? 'southern' : 'northern';
  const season = inferSeason(parts.month, hemisphere);
  const dateKind = classifyDateKind(parts, homeCountry);
  const timeBand = inferTimeBand(parts.hour);
  const bandDescription = describeBand(timeBand, dateKind.weekday, dateKind.holiday_key);
  const seasonNotes = buildSeasonNotes(season);

  return {
    timestamp_hint: timestamp,
    calendar_date: calendarDate,
    season,
    ...timeAndLight(parts.hour, season),
    weekday: dateKind.weekday,
    holiday_key: dateKind.holiday_key,
    day_kind: dateKind.day_kind,
    time_band: timeBand,
    encouraged_modes: bandDescription.encouraged_modes,
    discouraged_modes: bandDescription.discouraged_modes,
    notes: [...bandDescription.notes, ...seasonNotes],
  };
}

function matched(text: string, patterns: RegExp[]): boolean {
  return patterns.some((pattern) => pattern.test(text));
}

export function classifyWorldRhythmModes(input: { action?: string; location?: string; internalMonologue?: string }): WorldRhythmMode[] {
  const text = [input.action || '', input.location || '', input.internalMonologue || ''].join(' ').toLowerCase();
  const modes = new Set<WorldRhythmMode>();

  if (matched(text, [/\b(sleep|sleeping|asleep|bed|nap|napping|woke|wake up)\b/, /睡|睡觉|午睡|醒来|起床|床上/])) {
    if (matched(text, [/\b(wake|woke|wake up)\b/, /醒来|起床/])) {
      modes.add('wake_up');
    } else {
      modes.add('sleep');
    }
  }
  if (matched(text, [/\b(breakfast|morning meal)\b/, /早餐|早饭/])) modes.add('breakfast');
  if (matched(text, [/\b(lunch|midday meal)\b/, /午饭|午餐/])) modes.add('lunch');
  if (matched(text, [/\b(dinner|bbq|supper)\b/, /晚饭|晚餐|烧烤/])) modes.add('dinner');
  if (matched(text, [/\b(work|working|study|studying|notes|desk|meeting|organizing)\b/, /工作|学习|整理|书房|会议|记录|待办/])) modes.add('work_or_study');
  if (matched(text, [/\b(commute|subway|bus|train|drive)\b/, /通勤|地铁|公交|开车|路上/])) modes.add('commute');
  if (matched(text, [/\b(exercise|gym|run|running|basketball|walk)\b/, /运动|健身|跑步|打球|散步/])) modes.add('exercise');
  if (matched(text, [/\b(friend|friends|party|date|chatting|hang out)\b/, /朋友|聚会|约会|聊天|一起/])) modes.add('social');
  if (matched(text, [/\b(movie|show|watching|reading|book|game|cafe)\b/, /看剧|电影|看书|书店|咖啡馆|发呆|放松/])) modes.add('leisure');
  if (matched(text, [/\b(rest|resting|relax|relaxing|quiet|settle)\b/, /休息|放松|安静|缓下来|歇一会/])) modes.add('rest');
  if (matched(text, [/\b(cooking|laundry|cleaning|home)\b/, /做饭|收拾|家务|在家/])) modes.add('domestic');
  if (matched(text, [/\b(errand|shopping|bank|grocery)\b/, /买东西|采购|办事|超市/])) modes.add('errands');
  if (matched(text, [/\b(bar|club|drinks|late-night)\b/, /酒吧|夜店|喝酒|夜生活/])) modes.add('nightlife');

  return [...modes];
}

// A declared activity takes precedence over incidental words in the location.
// For meals and unclassified scenes the text distinguishes breakfast, lunch and dinner.
const ACTIVITY_RHYTHM_MODES: Record<ActivityMode, WorldRhythmMode[]> = {
  sleep: ['sleep'],
  bath: ['rest', 'domestic'],
  meal: [],
  work_or_study: ['work_or_study'],
  commute: ['commute'],
  exercise: ['exercise'],
  social: ['social'],
  shopping: ['errands', 'social'],
  leisure: ['leisure'],
  domestic: ['domestic'],
  errands: ['errands'],
  transition: ['commute'],
  rest: ['rest'],
  unknown: [],
};

export type WorldRhythmConstraints = PersonaContractV1['world_rhythm_constraints'];

type RhythmWindow = NonNullable<WorldRhythmConstraints>[string];

const RHYTHM_RULES: ReadonlyArray<{ mode: WorldRhythmMode; label: string; window: RhythmWindow }> = [
  { mode: 'breakfast', label: 'Breakfast-like', window: { start: '05:00', end: '10:30' } },
  { mode: 'lunch', label: 'Lunch-like', window: { start: '11:00', end: '15:00' } },
  { mode: 'dinner', label: 'Dinner-like', window: { start: '16:00', end: '22:30' } },
  { mode: 'sleep', label: 'Sleeping', window: { start: '21:00', end: '09:00' } },
  { mode: 'work_or_study', label: 'Work or study', window: { start: '05:00', end: '03:00' } },
  { mode: 'exercise', label: 'Exercise', window: { start: '05:30', end: '23:30' } },
  { mode: 'errands', label: 'Errands or shopping', window: { start: '06:00', end: '23:30' } },
  { mode: 'nightlife', label: 'Nightlife', window: { start: '18:00', end: '06:00' } },
];

function isWithinRhythmWindow(current: number, constraint: RhythmWindow): boolean {
  if (!constraint || typeof constraint !== 'object') return false;
  const ranges = 'ranges' in constraint ? constraint.ranges : [constraint];
  return Array.isArray(ranges) && ranges.some(range => {
    const start = parseClockToMinutes(range?.start);
    const end = parseClockToMinutes(range?.end);
    if (start === null || end === null) return false;
    return start <= end ? current >= start && current <= end : current >= start || current <= end;
  });
}

// Only a missing scene is suppressed during sleep. Never erase a recorded night shift.
export function isSleepGap(timestamp: string, constraints?: WorldRhythmConstraints): boolean {
  const parts = parseTimestampParts(timestamp);
  if (!parts) return true;
  const minutes = parts.hour * 60 + parts.minute;
  if (constraints?.sleep) return isWithinRhythmWindow(minutes, constraints.sleep);
  return parts.hour < 5 && !(constraints?.work_or_study && isWithinRhythmWindow(minutes, constraints.work_or_study));
}

export function validateGeneratedWorldRhythm(
  draft: WorldRhythmDraftInput, customConstraints?: WorldRhythmConstraints,
): WorldRhythmValidationResult {
  const parts = draft.timestamp && parseTimestampParts(draft.timestamp);
  if (!parts) return { ok: true, matched_modes: [], issues: [] };

  const semanticModes = draft.activityMode ? ACTIVITY_RHYTHM_MODES[draft.activityMode] : undefined;
  const matchedModes = semanticModes?.length ? [...semanticModes] : classifyWorldRhythmModes(draft);
  const current = parts.hour * 60 + parts.minute;
  const issues: string[] = [];
  for (const { mode, label, window } of RHYTHM_RULES) {
    if (!matchedModes.includes(mode)) continue;
    const constraint = customConstraints?.[mode] ?? window;
    if (!isWithinRhythmWindow(current, constraint)) {
      issues.push(`${label} activity falls outside the plausible window (${JSON.stringify(constraint)}).`);
    }
  }
  return { ok: issues.length === 0, matched_modes: matchedModes, issues };
}
