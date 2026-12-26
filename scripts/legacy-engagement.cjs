// @ts-check
// Shared by the CLI (including before a repository build) and the runtime.
const fs = require('node:fs');
const path = require('node:path');

/** @param {string} workspace @param {string} target */
function inside(workspace, target) {
  const relative = path.relative(workspace, target);
  return relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative);
}

/** @param {unknown} value @returns {value is string | null} */
function timestamp(value) {
  return value === null || (typeof value === 'string' && Number.isFinite(Date.parse(value)));
}

/**
 * @typedef {{ status: 'fresh' }} Fresh
 * @typedef {{ status: 'blocked', reason: string, optOut?: boolean, conflict?: boolean }} Blocked
 * @typedef {{ status: 'valid', optOut: boolean, conflict: boolean, contact: string | null,
 *   count: number, inbound: string | null, checkin: string | null, pendingSince: string | null }} Valid
 */
/**
 * @param {string} workspace
 * @param {string} [root]
 * @returns {Fresh | Blocked | Valid}
 */
function inspectLegacyEngagement(workspace, root) {
  const directory = root ?? 'memory';
  try {
    if (typeof directory !== 'string' || !directory.trim() || path.isAbsolute(directory)) {
      return { status: 'blocked', reason: 'legacyEngagementRoot must be workspace-relative.' };
    }
    const target = path.resolve(workspace, directory, 'engagement_state.json');
    if (!inside(workspace, target)) {
      return { status: 'blocked', reason: 'legacyEngagementRoot must be inside the workspace.' };
    }
    const stat = fs.lstatSync(target, { throwIfNoEntry: false });
    if (!stat) {
      if (root !== undefined || fs.lstatSync(target + '.bak', { throwIfNoEntry: false })) {
        return { status: 'blocked', reason: 'Expected v2 engagement_state.json is missing.' };
      }
      return { status: 'fresh' };
    }
    if (!stat.isFile() || stat.size > 256 * 1024 || !inside(fs.realpathSync(workspace), fs.realpathSync(target))) {
      return { status: 'blocked', reason: 'Unsafe or oversized v2 engagement_state.json.' };
    }
    /** @type {Record<string, unknown>} */
    const data = JSON.parse(fs.readFileSync(target, 'utf8'));
    const {
      proactive_opt_out: optOut, contact_scope_status: scope, primary_contact_fingerprint: contact,
      unanswered_proactive_count: count, last_user_message_at: inbound, last_proactive_checkin_at: checkin,
      pending_proactive_send: pending, pending_proactive_send_started_at: started,
    } = data;
    if (data.schema_version !== '1.0' || typeof optOut !== 'boolean' ||
        (scope !== 'unknown' && scope !== 'single' && scope !== 'conflict') ||
        (contact !== null && (typeof contact !== 'string' || !/^[a-f0-9]{64}$/.test(contact))) ||
        (scope === 'single' && !contact) || typeof count !== 'number' || !Number.isSafeInteger(count) || count < 0 ||
        !timestamp(inbound) || !timestamp(checkin) || typeof pending !== 'boolean' ||
        (pending && (!started || !timestamp(started)))) {
      return {
        status: 'blocked', reason: 'Invalid v2 engagement_state.json. Restore a verified backup.',
        optOut: optOut === true, conflict: scope === 'conflict',
      };
    }
    return {
      status: 'valid', optOut, conflict: scope === 'conflict', contact, count, inbound, checkin,
      pendingSince: pending && typeof started === 'string' ? started : null,
    };
  } catch {
    return { status: 'blocked', reason: 'Could not read v2 engagement_state.json. Check access and JSON syntax.' };
  }
}

module.exports = { inspectLegacyEngagement };
