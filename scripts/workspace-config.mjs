import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import manifest from '../openclaw.plugin.json' with { type: 'json' };

export const { id: TIMELINE_PLUGIN_ID, version: TIMELINE_VERSION, configSchema } = manifest;

function requireObject(value, field) {
  if (value !== undefined && (!value || typeof value !== 'object' || Array.isArray(value))) {
    throw new Error('Expected an object for ' + field + ' in openclaw.json. No changes were made.');
  }
}

function checkSetting(key, field, rule) {
  if (rule.type === 'integer') {
    if (!Number.isSafeInteger(field) || (rule.minimum !== undefined && field < rule.minimum)) throw new Error('Invalid integer for Timeline setting ' + key);
    return;
  }
  if (typeof field !== rule.type) throw new Error('Invalid type for Timeline setting ' + key);
  if (rule.type !== 'string') return;
  if ((rule.minLength && field.trim().length < rule.minLength) || (rule.pattern && !new RegExp(rule.pattern).test(field))) {
    throw new Error('Invalid value for Timeline setting ' + key);
  }
  if (key === 'userTimezone') {
    try {
      new Intl.DateTimeFormat('en', { timeZone: field });
    } catch {
      throw new Error('Invalid Timeline userTimezone. Specify an IANA timezone.');
    }
  }
}

function checkFields(value, schema) {
  for (const [key, rule] of Object.entries(schema.properties)) {
    if (!Object.hasOwn(value, key)) continue;
    const field = value[key];
    if (rule.type === 'object') {
      requireObject(field, key);
      checkFields(field, rule);
    } else checkSetting(key, field, rule);
  }
}

// Check only our branch. Unrelated plugin settings must round-trip untouched.
export function timelineEntry(config) {
  requireObject(config, 'openclaw.json');
  requireObject(config.plugins, 'plugins');
  requireObject(config.plugins?.entries, 'plugins.entries');
  const entry = config.plugins?.entries?.[TIMELINE_PLUGIN_ID];
  requireObject(entry, TIMELINE_PLUGIN_ID);
  requireObject(entry?.hooks, 'Timeline hooks');
  requireObject(entry?.config, 'Timeline config');
  const flags = [entry?.enabled, entry?.hooks?.allowConversationAccess, entry?.hooks?.allowPromptModification,
    entry?.hooks?.allowPromptInjection];
  if (flags.some(value => value !== undefined && typeof value !== 'boolean')) {
    throw new Error('Expected boolean Timeline enablement and hook settings. No changes were made.');
  }
  if (entry?.config) checkFields(entry.config, configSchema);
  return entry;
}

export function defaultConfigPath() {
  const env = process.env;
  if (env.OPENCLAW_CONFIG_PATH) return path.resolve(env.OPENCLAW_CONFIG_PATH);
  const profile = env.OPENCLAW_PROFILE?.trim();
  if (profile && !/^[A-Za-z0-9_-]+$/.test(profile)) throw new Error('Invalid OPENCLAW_PROFILE.');
  const suffix = profile && profile !== 'default' ? '-' + profile : '';
  const state = env.OPENCLAW_STATE_DIR || path.join(env.OPENCLAW_HOME || os.homedir(), '.openclaw' + suffix);
  return path.resolve(state, 'openclaw.json');
}

export function parseWorkspaceArgs(command, argv) {
  const setup = command === 'setup';
  const options = { workspace: process.cwd(), configureOpenClaw: true, enableProactiveGreeting: false };
  const flags = new Map([
    ['--workspace', 'workspace'], ['--openclaw-config', 'openClawConfigPath'],
    ['--agent', 'agentId'], ['--automation-id', 'automationId'],
  ]);
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      const extra = setup ? ' [--enable-proactive-greeting] [--no-configure-openclaw]' : '';
      console.log('Usage: openclaw-timeline-' + command + ' [--workspace <dir>] [--openclaw-config <path>] [--agent <id>] [--automation-id <id>]' + extra);
      return null;
    }
    if (setup && arg === '--enable-proactive-greeting') options.enableProactiveGreeting = true;
    else if (setup && arg === '--no-configure-openclaw') options.configureOpenClaw = false;
    else if (flags.has(arg)) {
      const value = argv[++i];
      if (!value?.trim() || value.startsWith('--')) throw new Error('Missing value for ' + arg);
      options[flags.get(arg)] = arg === '--workspace' || arg === '--openclaw-config' ? path.resolve(value) : value;
    } else throw new Error('Unknown argument. Run --help for supported flags.');
  }
  options.openClawConfigPath ??= defaultConfigPath();
  return options;
}

export function readConfig(configPath) {
  if (!fs.existsSync(configPath)) return { config: {}, source: undefined };
  const source = fs.readFileSync(configPath, 'utf8');
  try {
    const config = JSON.parse(source);
    if (!config || typeof config !== 'object' || Array.isArray(config)) throw new Error();
    return { config, source };
  } catch {
    // SyntaxError may include a fragment of the user's credentials.
    throw new Error('Expected a plain JSON object in openclaw.json. No changes were made.');
  }
}

// Stage a private sibling before enabling anything. Never replace a config
// changed by the operator or Gateway during the preflight.
export function saveConfig(configPath, source, config, beforeCommit) {
  const dir = path.dirname(configPath);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const staged = path.join(dir, '.timeline-' + randomUUID() + '.tmp');
  const check = () => {
    const stat = fs.lstatSync(configPath, { throwIfNoEntry: false });
    if (stat && !stat.isFile()) throw new Error('Specify a regular file with --openclaw-config.');
    if ((stat ? fs.readFileSync(configPath, 'utf8') : undefined) !== source) {
      throw new Error('OpenClaw configuration changed during setup. Review it and retry.');
    }
  };
  check();
  const fd = fs.openSync(staged, 'wx', 0o600);
  try {
    try {
      fs.writeFileSync(fd, JSON.stringify(config, null, 2) + '\n', 'utf8');
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    beforeCommit?.();
    check();
    fs.renameSync(staged, configPath);
  } finally {
    if (fs.existsSync(staged)) fs.unlinkSync(staged);
  }
}

export function runWorkspaceCli(command, run) {
  try {
    const options = parseWorkspaceArgs(command, process.argv.slice(2));
    if (options) run(options);
  } catch (error) {
    const message = error instanceof TypeError || error instanceof SyntaxError
      ? 'Invalid OpenClaw configuration or response. Check the file and Gateway.'
      : error.message;
    console.log(JSON.stringify({ ok: false, configUpdated: false, issues: [message] }));
    process.exitCode = 1;
  }
}
