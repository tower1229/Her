/** A V3 row may contain additional, inferred or private fields. Never spread it into a result. */
export interface TimelineEvent {
  schema_version: '3.0' | '4.0';
  event_id: string;
  timestamp: string;
  timezone: string;
  local_date: string;
  estimated_duration_minutes: number;
  status: 'active' | 'completed' | 'truncated';
  ended_at?: string;
  action: string;
  location?: string;
  appearance?: string;
  city?: string;
  city_id?: string;
  location_props?: string[];
  mirror?: 'available' | 'unavailable';
  commit_revision?: number;
  origin_run?: string; // Scoped fingerprint, never part of a public observation.
  parent_event_tag?: string;
}

export interface Scene {
  event_id: string;
  timestamp: string;
  observed_at: string;
  timezone: string;
  activity: string;
  location?: string;
  appearance?: string;
  city?: string;
  city_id?: string;
  location_props?: string[];
  mirror?: 'available' | 'unavailable';
}
