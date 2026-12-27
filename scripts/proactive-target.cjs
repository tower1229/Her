// @ts-check
// Shared by setup, doctor and the read-only heartbeat check.
const inspectHint = 'Inspect the existing Proactive check with openclaw automations list --all and openclaw automations show <job-id>.';

/**
 * @param {{ id?: string, agentId?: string, enabled?: boolean, payload?: {kind?: string},
 *   delivery?: { mode?: string, directPolicy?: string, target?: string, to?: string, channel?: string,
 *     accountId?: string, threadId?: string | number, completionDestination?: unknown } }} job
 * @param {string} agent
 * @param {string} jobId
 */
function verifyJob(job, agent, jobId) {
  if (!job || job.agentId !== agent || typeof job.enabled !== 'boolean' || typeof jobId !== 'string' ||
      job.id !== jobId || !/^[A-Za-z0-9][\w.-]{0,127}$/.test(jobId) ||
      job.payload?.kind !== 'agentTurn') {
    throw new Error('The selected automation is not an agent turn for the requested agent. ' + inspectHint);
  }
  const target = job.delivery;
  if (target?.mode !== 'announce' || (target.directPolicy != null && target.directPolicy !== 'allow') ||
      target.target !== 'owner' || target.to || target.channel || target.accountId ||
      target.threadId != null || target.completionDestination != null) {
    throw new Error('Expected owner DM delivery. Review the automation target before enabling greetings. ' + inspectHint);
  }
}

/** @param {readonly (string | number)[] | undefined} selectors */
function configuredOwner(selectors) {
  if (selectors?.length !== 1 || typeof selectors[0] !== 'string') return;
  const parsed = /^(?:account:([\w-]+):([\w-]+)|([\w-]+)):([^*:\s]+)$/i.exec(selectors[0].trim());
  if (!parsed || parsed[3]?.toLowerCase() === 'account') return;
  return { channelId: parsed[1] || parsed[3], accountId: parsed[2], senderId: parsed[4] };
}

/** @param {readonly (string | number)[] | undefined} selectors */
function ownerWarnings(selectors) {
  if (configuredOwner(selectors)) return [];
  return ['Without a direct target, greetings stay silent unless commands.ownerAllowFrom identifies one channel-qualified owner. Do not grant command access just for greetings.'];
}

module.exports = { verifyJob, inspectHint, configuredOwner, ownerWarnings };
