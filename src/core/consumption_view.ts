import { resolveCity } from '../geography';
import type { Scene, TimelineEvent } from '../lib/types';

// This is the only projection of a persisted row into an observation. In particular,
// V3 inferred props and capture flags are not observations of the environment.
export function visibleScene(event: TimelineEvent, observedAt: string): Scene {
  const city = event.city && resolveCity({ city: event.city, id: event.city_id, timezone: event.timezone });
  const currentFormat = event.schema_version === '4.0';
  return {
    event_id: event.event_id,
    timestamp: event.timestamp,
    observed_at: observedAt,
    timezone: event.timezone,
    activity: event.action,
    ...(event.location && { location: event.location }),
    ...(event.appearance && { appearance: event.appearance }),
    ...(city && { city: city.city, city_id: city.id }),
    ...(currentFormat && event.location_props?.length && { location_props: [...event.location_props] }),
    ...(currentFormat && event.mirror && { mirror: event.mirror }),
  };
}

export function summary(scene: Scene) {
  return [scene.location, scene.activity, scene.appearance].filter(Boolean).join(' · ');
}

export function observation(scene: Scene, kind: 'current' | 'history') {
  return {
    query: { kind, observedAt: scene.observed_at },
    fact: { status: 'present' as const, timestamp: scene.timestamp, summary: summary(scene) },
    scene,
  };
}
