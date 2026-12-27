import { repeatsCity, resolveCity } from '../geography';
import type { TimelineEventV3 } from '../lib/types';

// Recheck retained events, including those recorded before IDs were available.
// The present-day home is never evidence of the city of a different event.
export function eventCity(event?: TimelineEventV3 | null) {
  if (!event?.city) return;
  return resolveCity({ city: event.city, id: event.city_id, timezone: event.timezone });
}

// Removing only the structured field would leave a rejected name in older
// descriptions. Withhold affected cues without editing the stored event.
export function cityRedactions(scene: Partial<TimelineEventV3>) {
  const { city } = scene;
  if (typeof city !== 'string') return;
  const repeats = (s: unknown) => typeof s === 'string' && repeatsCity(s, city);
  const changes: Partial<TimelineEventV3> = {};
  for (const field of ['location', 'action', 'appearance', 'appearance_change_reason', 'emotion_primary',
    'emotion_secondary', 'internal_monologue', 'environment_mood', 'lighting_hint', 'framing_hint',
    'parent_event_phase'] as const) {
    if (repeats(scene[field])) changes[field] = '';
  }
  const props = scene.location_props;
  if (Array.isArray(props) && props.some(repeats)) changes.location_props = props.filter(p => !repeats(p));
  return Object.keys(changes).length ? changes : undefined;
}

export function projectEpisode(event: TimelineEventV3) {
  const city = eventCity(event);
  if (city) return { city, event: { ...event, city: city.city, city_id: city.id } };
  if (event.city === undefined && event.city_id === undefined) return { event, city };
  const { city: _name, city_id: _id, ...scene } = event;
  return { city, event: { ...scene, ...cityRedactions(event) } };
}

export function verifiedEpisode(event: TimelineEventV3): TimelineEventV3 {
  return projectEpisode(event).event;
}
