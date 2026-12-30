import { randomUUID } from 'node:crypto';
import { resolveCity } from '../geography';
import { cityRedactions, eventCity, verifiedEpisode } from './scene_city';
import { computeFingerprint } from '../lib/fingerprint';
import { formatTimestampInTimeZone } from '../lib/time-utils';
import { timestampMillis } from '../lib/timeline-time';
import { isActivityMode, type AppearanceTransition } from '../lib/timeline_semantics';
import { SOCIAL_CONTEXTS, type TimelineEventSource, type TimelineEventV3 } from '../lib/types';
import type { PersonaContractV1 } from '../persona/persona_contract';
import { captureAt, latestScene, verifiedPlace } from './life_scene';
import type { SceneFacts } from '../lib/types';
import type { RecentWindowSnapshot, TimelineEventStore } from '../storage/timeline_event_store';
import { defaultDurationForActivityMode } from './consumption_view';
import { validateAndNormalizeEvent, type EventGuardResult } from './event_guard';

export type SceneDraft = Partial<Pick<TimelineEventV3,
  'location' | 'city' | 'action' | 'activity_mode' | 'appearance' | 'appearance_change_reason' |
  'emotion_primary' | 'emotion_secondary' | 'environment_mood' | 'social_context' | 'location_props' |
  'lighting_hint' | 'framing_hint' | 'estimated_duration_minutes'
>> & { appearance_transition?: AppearanceTransition; place_name?: string };

export interface TimelineAnchor {
  now: string;
  timezone: string;
}

interface EventInput {
  draft: SceneDraft;
  source: TimelineEventSource;
  anchor: TimelineAnchor;
  persona: PersonaContractV1;
  store: Pick<TimelineEventStore, 'listDayEvents'>;
  window?: RecentWindowSnapshot;
  facts?: SceneFacts;
  statedAppearance?: boolean;
  relocation?: boolean;
  timestamp?: string;
  confidence?: number;
  internalMonologue?: string;
  parent?: TimelineEventV3 | null;
  phase?: string;
  progress?: number;
}

const defaults = {
  explicit_transition: { prefix: 'trans-', confidence: 0.95 },
  async_agent_end: { prefix: 'evt-ext-', confidence: 0.85 },
  resolve_generated: { prefix: 'evt-', confidence: 0.8 },
} satisfies Record<TimelineEventSource, { prefix: string; confidence: number }>;

const optionalText = ['emotion_secondary', 'environment_mood', 'lighting_hint', 'framing_hint'] as const;

export function isStringList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(item => typeof item === 'string');
}

function unitInterval(value: unknown): boolean {
  return typeof value === 'number' && value >= 0 && value <= 1;
}

function invalidField({ draft, confidence, progress, phase, internalMonologue }: EventInput): string | undefined {
  for (const key of ['city', 'appearance', 'appearance_change_reason', 'emotion_primary', ...optionalText] as const) {
    if (draft[key] !== undefined && typeof draft[key] !== 'string') return 'invalid_' + key;
  }
  if (draft.activity_mode !== undefined && !isActivityMode(draft.activity_mode)) return 'invalid_activity_mode';
  if (draft.social_context !== undefined && !SOCIAL_CONTEXTS.includes(draft.social_context)) return 'invalid_social_context';
  if (draft.location_props !== undefined && !isStringList(draft.location_props)) return 'invalid_location_props';
  if (draft.appearance_transition !== undefined &&
      !['inherit', 'change_required', 'change_allowed', 'unknown'].includes(draft.appearance_transition)) {
    return 'invalid_appearance_transition';
  }
  if (confidence !== undefined && !unitInterval(confidence)) return 'invalid_confidence';
  if (progress !== undefined && !unitInterval(progress)) return 'invalid_parent_event_progress';
  if (phase !== undefined && typeof phase !== 'string') return 'invalid_parent_event_phase';
  if (internalMonologue !== undefined && typeof internalMonologue !== 'string') return 'invalid_internal_monologue';
  return undefined;
}

// Interpret wall-clock input in the anchor zone, then preserve the instant
// while computing the destination's date and rhythm.
function eventTimestamp(value: string | undefined, anchor: TimelineAnchor, timezone: string): string | undefined {
  const timestamp = value === undefined ? anchor.now : value;
  if (typeof timestamp !== 'string') return;
  const ms = timestampMillis(timestamp, anchor.timezone);
  if (!Number.isFinite(ms)) return;
  const local = formatTimestampInTimeZone(new Date(ms), timezone);
  return local.timezone === timezone ? local.now : undefined;
}

export async function prepareTimelineEvent(input: EventInput): Promise<EventGuardResult> {
  const { draft, source, anchor, persona, parent } = input;
  if (typeof draft?.location !== 'string' || !draft.location.trim() ||
      typeof draft.action !== 'string' || !draft.action.trim()) {
    return { ok: false, issues: ['missing_required_fields'] };
  }
  const issue = invalidField(input);
  if (issue) return { ok: false, issues: [issue] };
  const previous = input.window && latestScene(input.window);
  const sameMoment = !input.timestamp && !input.facts?.journey;
  const city = draft.city === undefined ? eventCity(parent ?? (sameMoment ? previous : undefined)) : resolveCity({ city: draft.city });
  if (draft.city !== undefined && !city && (source === 'explicit_transition' || cityRedactions(draft))) {
    return { ok: false, issues: ['unverified_or_ambiguous_city'] };
  }
  const timezone = city?.timezone ?? anchor.timezone;
  const timestamp = eventTimestamp(input.timestamp, anchor, timezone);
  if (!timestamp) return { ok: false, issues: ['invalid_timestamp'] };
  const placeName = typeof draft.place_name === 'string' ? draft.place_name.trim() : '';
  const place = placeName && verifiedPlace(placeName, city);
  if (placeName && !place && source === 'explicit_transition') return { ok: false, issues: ['confirm_place_and_city'] };
  const location = placeName && !place ? '商场女装店内' : draft.location.trim();
  const action = placeName && !place ? '逛店' : draft.action.trim();
  const activity = draft.activity_mode ?? (
    /跑步|跑步机|健身训练|举铁|打球|做瑜伽|\b(?:running|jogging|workout|weightlifting)\b/i.test(action) ? 'exercise'
      : /逛街|逛店|逛商场|逛服装店|试衣服|\bshopping\b/i.test(action) ? 'shopping' : 'unknown'
  );
  const extra: Partial<Pick<TimelineEventV3, typeof optionalText[number]>> = {};
  for (const key of optionalText) {
    const text = draft[key]?.trim();
    if (text) extra[key] = text;
  }
  const candidate: TimelineEventV3 = {
    schema_version: '3.0',
    event_id: defaults[source].prefix + randomUUID(),
    timestamp,
    local_date: timestamp.slice(0, 10),
    timezone,
    location, action,
    capture: captureAt(location),
    ...(place && { place }),
    ...input.facts,
    ...(city ? { city: city.city, city_id: city.id } : {}),
    activity_mode: activity,
    appearance: draft.appearance?.trim() || '日常穿着',
    emotion_primary: draft.emotion_primary?.trim() || '平静',
    ...extra,
    ...(input.internalMonologue ? { internal_monologue: input.internalMonologue.trim() } : {}),
    ...(draft.social_context ? { social_context: draft.social_context } : {}),
    ...(draft.location_props?.length && !(placeName && !place) ? { location_props: draft.location_props.map(prop => prop.trim()) } : {}),
    estimated_duration_minutes: draft.estimated_duration_minutes === undefined
      ? defaultDurationForActivityMode(activity) : draft.estimated_duration_minutes,
    status: 'active',
    ...(parent ? { parent_event_tag: parent.event_id } : {}),
    ...(parent && input.phase ? { parent_event_phase: input.phase } : {}),
    ...(parent && input.progress !== undefined ? { parent_event_progress: input.progress } : {}),
    source,
    confidence: input.confidence ?? defaults[source].confidence,
    fingerprint: computeFingerprint({ timestamp, location, action }),
  };
  return validateAndNormalizeEvent({
    candidate, previous, relocation: input.relocation, nowIso: anchor.now, persona, parentEvent: parent,
    statedAppearance: input.statedAppearance,
    dayEvents: (await input.store.listDayEvents(candidate.local_date, timestamp)).map(verifiedEpisode),
    appearanceLogic: {
      transition: draft.appearance_transition ?? 'unknown',
      changeReason: draft.appearance_change_reason || '',
      outfitMode: activity === 'exercise' ? 'sportswear' : activity === 'sleep' ? 'sleepwear'
        : ['commute', 'shopping', 'errands'].includes(activity) ? 'casual_outing' : 'unknown',
    },
  });
}
