import { ActivityMode } from './timeline_semantics';

export type TimelineEventStatus = 'active' | 'completed' | 'truncated';
export type TimelineEventSource = 'explicit_transition' | 'async_agent_end' | 'resolve_generated';
export const SOCIAL_CONTEXTS = ['alone', 'with_friends', 'in_conversation', 'public', 'unknown'] as const;
export type TimelineSocialContext = typeof SOCIAL_CONTEXTS[number];

export interface PublicPlace {
  id: string;
  name: string;
  city_id: string;
  category: 'shopping_mall';
}

export interface CaptureConditions {
  mirror: 'available' | 'unavailable' | 'unknown';
  view: 'interior' | 'outdoor' | 'unknown';
}

export interface Journey {
  origin: string;
  destination: string;
  purpose: 'shopping' | 'home' | 'travel';
  transport: 'local' | 'air_rail';
  depart_at: string;
  arrive_at: string;
  place_id?: string;
  phase: 'scheduled' | 'transit' | 'arrived' | 'cancelled';
}

export interface SceneFacts {
  place?: PublicPlace;
  capture?: CaptureConditions;
  fitting?: { item: string; original: string };
  purchase?: { item: string; price_yuan?: number };
  journey?: Journey;
}

export interface TimelineEventV3 extends SceneFacts {
  schema_version: '3.0';
  event_id: string;
  timestamp: string;
  local_date: string;
  timezone: string;
  location: string;
  city?: string;
  city_id?: string;
  action: string;
  activity_mode: ActivityMode;
  appearance: string;
  appearance_change_expected?: boolean;
  appearance_change_reason?: string;
  emotion_primary: string;
  emotion_secondary?: string;
  internal_monologue?: string;
  environment_mood?: string;
  social_context?: TimelineSocialContext;
  location_props?: string[];
  lighting_hint?: string;
  framing_hint?: string;
  estimated_duration_minutes: number;
  status: TimelineEventStatus;
  ended_at?: string;
  parent_event_tag?: string;
  parent_event_phase?: string;
  parent_event_progress?: number;
  source: TimelineEventSource;
  confidence: number;
  fingerprint: string;
}

export interface TimelineConsumptionFact {
  status: 'present' | 'empty';
  source_type: 'canon' | 'generated' | 'none';
  timestamp?: string;
  summary?: string;
  confidence?: number;
  continuity?: {
    judged: boolean;
    is_continuing: boolean;
    reason?: string;
  };
}

export interface TimelineConsumptionScene extends Pick<SceneFacts, 'place' | 'capture'> {
  location: string;
  activity: string;
  emotion_primary: string;
  emotion_secondary?: string;
  appearance: string;
  time_of_day: string;
  summary: string;
  city?: string;
  city_id?: string;
  city_selector?: string;
  season?: 'spring' | 'summer' | 'autumn' | 'winter';
  daylight_phase?: 'daylight' | 'dusk' | 'dark';
  calendar_date?: string;
  local_timestamp?: string;
  observed_timestamp?: string;
  timezone?: string;
  activity_mode?: string;
  continuity_relation?: string;
  environment_mood?: string;
  social_context?: string;
  appearance_change_expected?: boolean;
  appearance_change_reason?: string;
  location_props?: string[];
  lighting_hint?: string;
  framing_hint?: string;
  estimated_duration_minutes?: number;
  event_id?: string;
  parent_event_tag?: string;
  parent_event_phase?: string;
  parent_event_progress?: number;
}

export interface TimelineConsumptionSelfieReady {
  location: string;
  activity: string;
  emotion: string;
  appearance: string;
  time_of_day: string;
  summary: string;
}

export interface TimelineConsumptionView {
  schema_version: '1.0';
  document_type: 'timeline.consumption';
  query: {
    preset: string;
    semantic_target?: string;
    collection_scope?: string;
    resolution_mode: string;
    time_interpretation?: string;
  };
  fact: TimelineConsumptionFact;
  scene?: TimelineConsumptionScene;
  selfie_ready?: TimelineConsumptionSelfieReady;
}
