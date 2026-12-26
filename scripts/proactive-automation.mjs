import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const inspectHint = 'Inspect the existing Proactive check with openclaw automations list --all and openclaw automations show <job-id>.';

function cliCommand() {
  // npm installs a .cmd shim on Windows. Invoke its JS entry without a shell.
  const entry = process.env.OPENCLAW_CLI_PATH;
  if (entry) {
    if (!path.isAbsolute(entry)) throw new Error('OPENCLAW_CLI_PATH must be absolute.');
    return /\.[cm]?js$/i.test(entry) ? [process.execPath, entry] : [entry];
  }
  if (process.platform === 'win32') {
    for (const dir of (process.env.PATH || '').split(path.delimiter)) {
      if (!path.isAbsolute(dir)) continue;
      const module = path.join(dir, 'node_modules/openclaw/openclaw.mjs');
      if (fs.existsSync(module)) return [process.execPath, module];
    }
  }
  return ['openclaw'];
}

function request(configPath, args) {
  const [file, ...prefix] = cliCommand();
  try {
    const output = execFileSync(file, [...prefix, 'automations', ...args, '--json'], {
      encoding: 'utf8', windowsHide: true, timeout: 20_000, maxBuffer: 4 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, OPENCLAW_CONFIG_PATH: configPath },
    });
    return JSON.parse(output);
  } catch {
    throw new Error('Could not verify OpenClaw Automations. Check the Gateway and CLI. ' + inspectHint);
  }
}

export function hasRetiredHeartbeat(config) {
  const agents = config.agents;
  return agents?.defaults?.heartbeat !== undefined ||
    Object.values(agents?.entries ?? {}).some(entry => entry?.heartbeat !== undefined) ||
    (Array.isArray(agents?.list) && agents.list.some(entry => entry?.heartbeat !== undefined));
}

export function selectAgent(config, workspaceDir, agentId) {
  const entries = Object.entries(config.agents?.entries ?? {});
  const selected = agentId || (entries.length === 1 ? entries[0][0] : undefined);
  if (selected) {
    const entry = entries.find(([id]) => id === selected)?.[1];
    if (entries.length && !entry) throw new Error('Unknown --agent.');
    const configured = entry?.workspace || (entries.length < 2 ? config.agents?.defaults?.workspace : undefined);
    if (configured && path.isAbsolute(configured) && path.relative(workspaceDir, configured) !== '') {
      throw new Error('The selected agent has a different workspace. Check --workspace and --agent.');
    }
    return selected;
  }
  if (!entries.length) return 'main';
  const matching = entries.filter(([, entry]) => entry.workspace && path.relative(workspaceDir, entry.workspace) === '');
  if (matching.length === 1) return matching[0][0];
  throw new Error('Multiple agents configured. Select the intended owner with --agent <id>.');
}

function verifyJob(job, agent, jobId) {
  if (!job || job.agentId !== agent || typeof job.enabled !== 'boolean' || typeof jobId !== 'string' ||
      job.id !== jobId || !/^[A-Za-z0-9][\w.-]{0,127}$/.test(jobId) ||
      job.payload?.kind !== 'agentTurn') {
    throw new Error('The selected automation is not an agent turn for the requested agent. ' + inspectHint);
  }
  if (job.delivery?.mode !== 'announce' || job.delivery.directPolicy === 'block' ||
      job.delivery.target !== 'owner' || job.delivery.to || job.delivery.channel) {
    throw new Error('Expected owner DM delivery. Review the automation target before enabling greetings. ' + inspectHint);
  }
}

// Never add, recreate, reschedule or retarget a job. A renamed or migrated
// monitor requires its operator-supplied ID. Doctor always passes enable=false.
export function checkProactiveAutomation({ config, configPath, workspaceDir, agentId, automationId, enable = false }) {
  if (hasRetiredHeartbeat(config)) {
    throw new Error('Retired heartbeat settings detected. Run openclaw doctor --fix and review the migrated job first.');
  }
  if (config.cron?.enabled === false) throw new Error('The OpenClaw scheduler is disabled (cron.enabled).');
  const agent = selectAgent(config, workspaceDir, agentId);
  if (!/^[a-z0-9][a-z0-9_-]*$/i.test(agent)) throw new Error('Invalid agent ID.');
  const list = request(configPath, ['list', '--all', '--agent', agent]);
  const matches = (list.jobs ?? []).filter(job => job.agentId === agent && (automationId
    ? job.id === automationId
    : job.name === 'Proactive check (' + agent + ')' || job.name === 'Proactive check'));
  if (matches.length !== 1 || (!automationId && list.hasMore)) {
    throw new Error('Cannot identify a unique proactive check. ' + inspectHint + ' Specify --automation-id <id>.');
  }
  const id = matches[0].id;
  let job = matches[0];
  verifyJob(job, agent, id);
  if (!job.enabled && enable) {
    try {
      request(configPath, ['enable', id]);
      job = request(configPath, ['get', id]);
      verifyJob(job, agent, id);
    } catch {
      throw new Error('Could not confirm enablement. The automation may already be enabled. ' + inspectHint);
    }
  }
  if (!job.enabled) throw new Error('Proactive check is disabled. ' + inspectHint);
  return { id, agentId: agent, enabled: true, delivery: 'owner' };
}
