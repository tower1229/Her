import * as crypto from 'crypto';
import { KeyedStoreV2Like } from '../storage/keyed_store_adapter';

export const ENGAGEMENT_STATE_NAMESPACE = 'timeline-engagement-v3';
export const ENGAGEMENT_SCHEMA_VERSION = '3.0';
const MAX_RECENT_DEDUPE_KEYS = 64;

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

export interface EngagementStateV3 {
  schema_version: '3.0';
  state_revision: number;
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
  unanswered_proactive_count: number;
  last_heartbeat_checked_at: string | null;
  last_decision: EngagementDecisionSummary | null;
  last_error: EngagementErrorSummary | null;
  primary_contact_fingerprint: string | null;
  contact_scope_status: 'unknown' | 'single' | 'conflict';
}

export interface ResolvedActiveHours {
  start: string;
  end: string;
  timezone?: string;
}

export interface ResolvedProactiveGreetingConfig {
  enabled: boolean;
  idleThresholdHours: number;
  minHoursBetweenCheckins: number;
  unansweredPenaltyThreshold: number;
  unansweredPenaltyIdleHours: number;
  pendingSendTimeoutMinutes: number;
  singleUserGuard: boolean;
  userTimezone: string;
  activeHours: ResolvedActiveHours;
}

function readString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

function readBool(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

function readInt(value: unknown, fallback: number): number {
  return Number.isInteger(value) && Number(value) > 0 ? Number(value) : fallback;
}

export function resolveProactiveGreetingConfig(
  pluginConfig?: Record<string, unknown>,
  hostConfig?: unknown,
): ResolvedProactiveGreetingConfig {
  const pg = (pluginConfig?.proactiveGreeting as Record<string, unknown> | undefined) || {};
  const defaults = ((hostConfig as { agents?: { defaults?: Record<string, unknown> } } | undefined)?.agents?.defaults) || {};
  const hbActive = ((defaults.heartbeat as { activeHours?: Record<string, unknown> } | undefined)?.activeHours) || {};

  const userTimezone =
    readString(pg.userTimezone)
    || readString(defaults.userTimezone)
    || Intl.DateTimeFormat().resolvedOptions().timeZone
    || 'UTC';

  return {
    enabled: readBool(pg.enabled, false),
    idleThresholdHours: readInt(pg.idleThresholdHours, 7),
    minHoursBetweenCheckins: readInt(pg.minHoursBetweenCheckins, 24),
    unansweredPenaltyThreshold: readInt(pg.unansweredPenaltyThreshold, 2),
    unansweredPenaltyIdleHours: readInt(pg.unansweredPenaltyIdleHours, 72),
    pendingSendTimeoutMinutes: readInt(pg.pendingSendTimeoutMinutes, 20),
    singleUserGuard: readBool(pg.singleUserGuard, true),
    userTimezone,
    activeHours: {
      start: readString(pg.activeHoursStart) || readString(hbActive.start) || '09:00',
      end: readString(pg.activeHoursEnd) || readString(hbActive.end) || '21:30',
      timezone: readString(hbActive.timezone) || userTimezone,
    },
  };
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

export function hashDedupeKey(parts: readonly unknown[]): string {
  return crypto.createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 24);
}

export function appendRecentKey(existing: readonly string[], key: string): string[] {
  const next = existing.filter((k) => k !== key);
  next.push(key);
  return next.slice(-MAX_RECENT_DEDUPE_KEYS);
}

export function createDecisionToken(now: Date): string {
  return `pg-${now.getTime()}-${crypto.randomBytes(6).toString('hex')}`;
}

export function withLastError(
  state: EngagementStateV3,
  error: { code: string; message: string },
  now: Date,
): EngagementStateV3 {
  return {
    ...state,
    last_error: {
      ts: now.toISOString(),
      code: error.code,
      message: error.message,
    },
  };
}

export function makeEngagementStateKey(workspaceDir: string): string {
  const hash = crypto.createHash('sha256').update(workspaceDir || 'default').digest('hex').slice(0, 16);
  return `engagement:${hash}`;
}

export class EngagementStateStore {
  constructor(private readonly store: KeyedStoreV2Like<EngagementStateV3>) {}

  async load(workspaceDir: string, userTimezone?: string): Promise<EngagementStateV3> {
    const key = makeEngagementStateKey(workspaceDir);
    const existing = await this.store.lookup(key);
    return existing ? { ...createDefaultEngagementState(userTimezone), ...existing } : createDefaultEngagementState(userTimezone);
  }

  /**
   * Optimistic CAS update using `openKeyedStoreV2.observe` + `compareAndApply`.
   * Retries up to `maxRetries` times on concurrent modification conflicts.
   */
  async update(
    workspaceDir: string,
    userTimezone: string,
    mutator: (current: EngagementStateV3) => EngagementStateV3,
    maxRetries = 8,
  ): Promise<EngagementStateV3> {
    const key = makeEngagementStateKey(workspaceDir);

    if (typeof this.store.observe === 'function' && typeof this.store.compareAndApply === 'function') {
      for (let attempt = 0; attempt < maxRetries; attempt += 1) {
        const obs = await this.store.observe(key);
        const base = obs.value
          ? { ...createDefaultEngagementState(userTimezone), ...obs.value }
          : createDefaultEngagementState(userTimezone);
        const mutated = mutator(base);
        const next: EngagementStateV3 = {
          ...mutated,
          schema_version: ENGAGEMENT_SCHEMA_VERSION,
          state_revision: base.state_revision + 1,
        };
        const applied = await this.store.compareAndApply(key, obs.comparison, {
          operation: 'update',
          action: 'set',
          value: next,
        });
        if (applied.status === 'applied' || applied.status === 'unchanged') {
          return next;
        }
      }
      throw new Error('EngagementStateStore CAS conflict persisted after retries');
    }

    const base = await this.load(workspaceDir, userTimezone);
    const next: EngagementStateV3 = {
      ...mutator(base),
      schema_version: ENGAGEMENT_SCHEMA_VERSION,
      state_revision: base.state_revision + 1,
    };
    await this.store.register(key, next);
    return next;
  }
}
