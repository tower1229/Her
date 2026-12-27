import { timestampMillis } from '../lib/timeline-time';

export const ENGAGEMENT_SCHEMA_VERSION = '3.0';

export interface EngagementDecisionSummary {
  ts: string;
  ok: boolean;
  reason_code: string;
  idle_hours: number;
  local_time: string;
  rule_snapshot: Record<string, unknown>;
}

export interface EngagementErrorSummary {
  ts: string;
  code: string;
  message: string;
}

export type ContactPause = { kind: 'until'; until_utc: string } | { kind: 'until_confirmed' };

export interface EngagementStateV3 {
  schema_version: typeof ENGAGEMENT_SCHEMA_VERSION;
  state_revision: number;
  legacy_migration?: 'fresh' | 'blocked' | 'imported';
  legacy_contact_fingerprint?: string;
  user_timezone: string;
  last_user_message_at: string | null;
  last_proactive_checkin_at: string | null;
  last_outbound_reason: string | null;
  last_successful_proactive_message_id: string | null;
  last_inbound_dedupe_key: string | null;
  last_outbound_dedupe_key: string | null;
  recent_inbound_dedupe_keys: string[];
  recent_outbound_dedupe_keys: string[];
  last_proactive_decision_token: string | null;
  pending_proactive_send: boolean;
  pending_proactive_send_started_at: string | null;
  pending_proactive_session_key: string | null;
  pending_proactive_run_id: string | null;
  pending_proactive_channel_id: string | null;
  pending_proactive_account_id: string | null;
  pending_proactive_target: string | null;
  proactive_greeting_enabled: boolean;
  idle_threshold_hours: number;
  proactive_opt_out: boolean;
  contact_pause?: ContactPause;
  unanswered_proactive_count: number;
  last_heartbeat_checked_at: string | null;
  last_decision: EngagementDecisionSummary | null;
  last_error: EngagementErrorSummary | null;
  primary_contact_fingerprint: string | null;
  contact_scope_status: 'unknown' | 'single' | 'conflict';
}

export function createDefaultEngagementState(userTimezone?: string): EngagementStateV3 {
  return {
    schema_version: ENGAGEMENT_SCHEMA_VERSION,
    state_revision: 0,
    user_timezone: userTimezone || Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
    last_user_message_at: null,
    last_proactive_checkin_at: null,
    last_outbound_reason: null,
    last_successful_proactive_message_id: null,
    last_inbound_dedupe_key: null,
    last_outbound_dedupe_key: null,
    recent_inbound_dedupe_keys: [],
    recent_outbound_dedupe_keys: [],
    last_proactive_decision_token: null,
    pending_proactive_send: false,
    pending_proactive_send_started_at: null,
    pending_proactive_session_key: null,
    pending_proactive_run_id: null,
    pending_proactive_channel_id: null,
    pending_proactive_account_id: null,
    pending_proactive_target: null,
    proactive_greeting_enabled: false,
    idle_threshold_hours: 7,
    proactive_opt_out: false,
    unanswered_proactive_count: 0,
    last_heartbeat_checked_at: null,
    last_decision: null,
    last_error: null,
    primary_contact_fingerprint: null,
    contact_scope_status: 'unknown',
  };
}

function validTimestamp(value: string | null): boolean {
  return value === null || (typeof value === 'string' && Number.isFinite(timestampMillis(value, 'UTC')));
}

function validKeys(value: unknown): boolean {
  return Array.isArray(value) && value.every(key => typeof key === 'string' && key.length > 0);
}

function validPause(pause: ContactPause | undefined): boolean {
  if (pause === undefined) return true;
  if (!pause || typeof pause !== 'object' || Array.isArray(pause)) return false;
  if (pause.kind === 'until_confirmed') return Object.keys(pause).length === 1;
  return pause.kind === 'until' && Object.keys(pause).length === 2 &&
    typeof pause.until_utc === 'string' && /^\d{4}-\d{2}-\d{2}T\S+Z$/.test(pause.until_utc) &&
    validTimestamp(pause.until_utc);
}

function validConsent(state: EngagementStateV3): boolean {
  const status = state.contact_scope_status;
  const fingerprint = state.primary_contact_fingerprint;
  const migration = state.legacy_migration;
  if (typeof state.proactive_opt_out !== 'boolean' || !validPause(state.contact_pause)) return false;
  if (migration !== undefined && !['fresh', 'blocked', 'imported'].includes(migration)) return false;
  if (!['unknown', 'single', 'conflict'].includes(status)) return false;
  if (fingerprint === null) return status !== 'single';
  return typeof fingerprint === 'string' && fingerprint.trim().length > 0;
}

function validCooldown(state: EngagementStateV3): boolean {
  return Number.isSafeInteger(state.unanswered_proactive_count) && state.unanswered_proactive_count >= 0 &&
    typeof state.pending_proactive_send === 'boolean' &&
    (!state.pending_proactive_send || state.pending_proactive_send_started_at !== null) &&
    validTimestamp(state.pending_proactive_send_started_at) &&
    validTimestamp(state.last_user_message_at) && validTimestamp(state.last_proactive_checkin_at);
}

// Never repair consent, recipients or cooldowns by silently supplying defaults.
// A missing key is a first use. A damaged record must stay untouched for recovery.
export function checkEngagementState(state: EngagementStateV3 | undefined): void {
  if (state === undefined) return;
  if (!state || state.schema_version !== ENGAGEMENT_SCHEMA_VERSION ||
      !Number.isSafeInteger(state.state_revision) || state.state_revision < 0 ||
      !validConsent(state) || !validCooldown(state) ||
      !validKeys(state.recent_inbound_dedupe_keys) || !validKeys(state.recent_outbound_dedupe_keys)) {
    throw new Error('Invalid engagement state. Restore a verified backup before retrying.');
  }
}
