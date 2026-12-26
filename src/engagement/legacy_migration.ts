import { createHash } from 'node:crypto';
import { inspectLegacyEngagement } from '../../scripts/legacy-engagement.cjs';
import type { EngagementStateV3 } from './engagement_contract';

function later(a: string | null, b: string | null): string | null {
  return a && (!b || Date.parse(a) >= Date.parse(b)) ? a : b;
}

export function legacyFingerprint(identity: string): string {
  return createHash('sha256').update('contact|' + identity.trim().toLowerCase()).digest('hex');
}

// A v2 file is read only until the first successful CAS. Never copy arbitrary
// workspace data into the host store or relax a more recent refusal on recovery.
export function migrateLegacyEngagement(
  base: EngagementStateV3,
  workspace: string,
  expectedRoot?: string,
): EngagementStateV3 {
  const source = inspectLegacyEngagement(workspace, expectedRoot);
  if (source.status === 'fresh') {
    return base.legacy_migration === 'blocked' ? base : { ...base, legacy_migration: 'fresh' };
  }
  if (source.status === 'blocked') {
    // Persist clear restrictions even if the rest of the file needs repair.
    return {
      ...base, legacy_migration: 'blocked',
      proactive_opt_out: base.proactive_opt_out || source.optOut === true,
      contact_scope_status: source.conflict ? 'conflict' : base.contact_scope_status,
    };
  }
  const { optOut, contact, count, inbound, checkin, pendingSince } = source;
  // Carry the cooldown without correlating new receipts with the v2 session.
  const lastCheck = later(checkin, pendingSince);
  const { legacy_contact_fingerprint: oldFingerprint, ...imported } = base;
  const primary = base.primary_contact_fingerprint;
  const conflict = source.conflict || base.contact_scope_status === 'conflict' ||
    Boolean(primary && contact && primary !== contact && oldFingerprint !== contact);
  return {
    ...imported,
    legacy_migration: 'imported',
    proactive_opt_out: optOut || base.proactive_opt_out,
    contact_scope_status: conflict ? 'conflict' : primary || contact ? 'single' : 'unknown',
    primary_contact_fingerprint: primary ?? contact,
    last_user_message_at: later(base.last_user_message_at, inbound),
    last_proactive_checkin_at: later(base.last_proactive_checkin_at, lastCheck),
    unanswered_proactive_count: Math.max(base.unanswered_proactive_count, count),
  };
}
