import * as crypto from 'node:crypto';
import { isValidTimezone } from '../lib/timeline-time';
import { readBoolean, readNonBlankString, readPositiveInteger } from '../lib/config-values';
import { timelinePartitionId, type KeyedStoreV2Like } from '../storage/keyed_store_adapter';
import { migrateLegacyEngagement } from './legacy_migration';
import {
  checkEngagementState, createDefaultEngagementState, ENGAGEMENT_SCHEMA_VERSION, type EngagementStateV3,
} from './engagement_contract';
export {
  createDefaultEngagementState, ENGAGEMENT_SCHEMA_VERSION,
  type EngagementDecisionSummary, type EngagementErrorSummary, type EngagementStateV3,
} from './engagement_contract';

export const ENGAGEMENT_STATE_NAMESPACE = 'timeline-engagement-v3';
const MAX_RECENT_DEDUPE_KEYS = 64;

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
  confirmedUserTimezone?: string;
  activeHours: ResolvedActiveHours;
}

export function resolveProactiveGreetingConfig(
  pluginConfig?: Record<string, unknown>,
  hostConfig?: unknown,
): ResolvedProactiveGreetingConfig {
  const pg = (pluginConfig?.proactiveGreeting as Record<string, unknown> | undefined) || {};
  const defaults = ((hostConfig as { agents?: { defaults?: Record<string, unknown> } } | undefined)?.agents?.defaults) || {};

  const preferred = readNonBlankString(pg.userTimezone) || readNonBlankString(defaults.userTimezone);
  const userTimezone = preferred
    || Intl.DateTimeFormat().resolvedOptions().timeZone
    || 'UTC';

  return {
    enabled: readBoolean(pg.enabled, false),
    idleThresholdHours: readPositiveInteger(pg.idleThresholdHours, 7),
    minHoursBetweenCheckins: readPositiveInteger(pg.minHoursBetweenCheckins, 24),
    unansweredPenaltyThreshold: readPositiveInteger(pg.unansweredPenaltyThreshold, 2),
    unansweredPenaltyIdleHours: readPositiveInteger(pg.unansweredPenaltyIdleHours, 72),
    pendingSendTimeoutMinutes: readPositiveInteger(pg.pendingSendTimeoutMinutes, 20),
    singleUserGuard: readBoolean(pg.singleUserGuard, true),
    userTimezone,
    confirmedUserTimezone: preferred && /^[a-z]/i.test(preferred) && isValidTimezone(preferred) ? preferred : undefined,
    activeHours: {
      start: readNonBlankString(pg.activeHoursStart) || '09:00',
      end: readNonBlankString(pg.activeHoursEnd) || '21:30',
      timezone: preferred || 'user',
    },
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

function previousStateKey(workspaceDir: string): string {
  const hash = crypto.createHash('sha256').update(workspaceDir || 'default').digest('hex').slice(0, 16);
  return `engagement:${hash}`;
}

export function makeEngagementStateKey(workspaceDir: string, agentId = 'main'): string {
  return 'engagement:' + timelinePartitionId(agentId, workspaceDir);
}

export class EngagementStateStore {
  constructor(
    private readonly store: KeyedStoreV2Like<EngagementStateV3>,
    private readonly agentId = 'main',
    private readonly legacyRoot?: string,
  ) {}

  private migrated(state?: EngagementStateV3): state is EngagementStateV3 & { legacy_migration: 'imported' | 'fresh' } {
    return state?.legacy_migration === 'imported' ||
      (state?.legacy_migration === 'fresh' && this.legacyRoot === undefined);
  }

  async load(workspaceDir: string, userTimezone?: string): Promise<EngagementStateV3> {
    const existing = await this.store.lookup(makeEngagementStateKey(workspaceDir, this.agentId));
    checkEngagementState(existing);
    if (this.migrated(existing)) return existing;
    return this.update(workspaceDir, userTimezone ?? createDefaultEngagementState().user_timezone, current => current);
  }

  private async initialState(
    workspaceDir: string, timezone: string, existing?: EngagementStateV3,
  ): Promise<EngagementStateV3> {
    checkEngagementState(existing);
    if (this.migrated(existing)) return existing;
    const base = { ...createDefaultEngagementState(timezone), ...existing };
    if (!existing) {
      // The preview build keyed consent only by workspace. Carry over its
      // restrictions, never its pending target, session or conversation.
      const previous = await this.store.lookup(previousStateKey(workspaceDir));
      checkEngagementState(previous);
      if (previous) {
        base.proactive_opt_out = previous.proactive_opt_out;
        if (previous.contact_pause) base.contact_pause = previous.contact_pause;
        base.contact_scope_status = previous.contact_scope_status;
        base.primary_contact_fingerprint = previous.primary_contact_fingerprint;
        base.last_proactive_checkin_at = previous.last_proactive_checkin_at;
        base.unanswered_proactive_count = previous.unanswered_proactive_count;
      }
    }
    return migrateLegacyEngagement(base, workspaceDir, this.legacyRoot);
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
    const key = makeEngagementStateKey(workspaceDir, this.agentId);
    if (!this.store.observe || !this.store.compareAndApply) {
      throw new Error('Engagement state requires atomic compareAndApply');
    }
    for (let attempt = 0; attempt < maxRetries; attempt++) {
      const obs = await this.store.observe(key);
      const base = await this.initialState(workspaceDir, userTimezone, obs.value);
      const next: EngagementStateV3 = {
        ...mutator(base),
        schema_version: ENGAGEMENT_SCHEMA_VERSION,
        state_revision: base.state_revision + 1,
      };
      checkEngagementState(next);
      const applied = await this.store.compareAndApply(key, obs.comparison, {
        operation: 'update', action: 'set', value: next,
      });
      if (applied.status !== 'conflict') return next;
    }
    throw new Error('EngagementStateStore CAS conflict persisted after retries');
  }
}
