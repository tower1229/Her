#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const TIMELINE_PLUGIN_ID = 'stella-timeline-plugin';

function defaultOpenClawHome() {
  const envHome = process.env.OPENCLAW_STATE_DIR || process.env.OPENCLAW_HOME;
  if (typeof envHome === 'string' && envHome.trim()) return path.resolve(envHome);
  return path.join(os.homedir(), '.openclaw');
}

function parseArgs(argv) {
  const options = {
    workspace: path.resolve(process.cwd()),
    openClawConfigPath: null,
    enableProactiveGreeting: false,
    configureOpenClaw: true,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--workspace') options.workspace = path.resolve(argv[++i] || '');
    else if (arg === '--openclaw-config') options.openClawConfigPath = path.resolve(argv[++i] || '');
    else if (arg === '--enable-proactive-greeting') options.enableProactiveGreeting = true;
    else if (arg === '--no-configure-openclaw') options.configureOpenClaw = false;
    else if (arg === '--help' || arg === '-h') {
      console.log('Usage: openclaw-timeline-setup [--workspace <dir>] [--openclaw-config <path>] [--enable-proactive-greeting] [--no-configure-openclaw]');
      process.exit(0);
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return options;
}

const ALLOWED_V3_CONFIG_KEYS = new Set([
  'enableTrace',
  'traceLogPath',
  'enablePromptTimelineContext',
  'promptTimelineLookbackHours',
  'promptTimelineMacroThresholdMinutes',
  'enableAsyncExtraction',
  'llmTimeoutMs',
  'proactiveGreeting',
]);

const ALLOWED_PROACTIVE_GREETING_KEYS = new Set([
  'enabled',
  'idleThresholdHours',
  'minHoursBetweenCheckins',
  'unansweredPenaltyThreshold',
  'unansweredPenaltyIdleHours',
  'pendingSendTimeoutMinutes',
  'singleUserGuard',
  'activeHoursStart',
  'activeHoursEnd',
  'userTimezone',
]);

export function patchOpenClawConfigV3(config, options = {}) {
  const next = JSON.parse(JSON.stringify(config ?? {}));
  next.plugins ??= {};
  next.plugins.entries ??= {};
  next.plugins.entries[TIMELINE_PLUGIN_ID] ??= { enabled: true, config: {} };
  const entry = next.plugins.entries[TIMELINE_PLUGIN_ID];
  entry.enabled ??= true;
  const rawConfig = entry.config && typeof entry.config === 'object' ? entry.config : {};
  const cleanConfig = {};
  for (const [key, value] of Object.entries(rawConfig)) {
    if (ALLOWED_V3_CONFIG_KEYS.has(key)) {
      cleanConfig[key] = value;
    }
  }

  cleanConfig.enablePromptTimelineContext ??= true;
  cleanConfig.enableAsyncExtraction ??= true;

  const rawGreeting =
    cleanConfig.proactiveGreeting && typeof cleanConfig.proactiveGreeting === 'object'
      ? cleanConfig.proactiveGreeting
      : {};
  const cleanGreeting = {};
  for (const [key, value] of Object.entries(rawGreeting)) {
    if (ALLOWED_PROACTIVE_GREETING_KEYS.has(key)) {
      cleanGreeting[key] = value;
    }
  }
  cleanConfig.proactiveGreeting = {
    enabled: Boolean(options.enableProactiveGreeting),
    singleUserGuard: true,
    ...cleanGreeting,
    ...(options.enableProactiveGreeting ? { enabled: true } : {}),
  };
  entry.config = cleanConfig;

  entry.hooks ??= {};
  entry.hooks.allowConversationAccess ??= true;
  if (Object.hasOwn(entry.hooks, 'allowPromptInjection') && !Object.hasOwn(entry.hooks, 'allowPromptModification')) {
    entry.hooks.allowPromptModification = entry.hooks.allowPromptInjection;
  }
  delete entry.hooks.allowPromptInjection;
  entry.hooks.allowPromptModification ??= true;

  if (options.enableProactiveGreeting) {
    next.agents ??= {};
    next.agents.defaults ??= {};
    next.agents.defaults.heartbeat ??= {};
    const hb = next.agents.defaults.heartbeat;
    hb.every ??= '30m';
    hb.target ??= 'last';
    hb.directPolicy ??= 'allow';
    hb.isolatedSession ??= true;
    hb.lightContext ??= true;
  }

  return next;
}

function main() {
  const options = parseArgs(process.argv.slice(2));
  const openClawHome = defaultOpenClawHome();
  const configPath = options.openClawConfigPath
    || process.env.OPENCLAW_CONFIG_PATH
    || path.join(openClawHome, 'openclaw.json');

  if (!options.configureOpenClaw) {
    console.log('Skipped openclaw.json update (--no-configure-openclaw). v3.0 does not modify AGENTS.md, SOUL.md, HEARTBEAT.md, or memory/.');
    return;
  }

  const existing = fs.existsSync(configPath) ? JSON.parse(fs.readFileSync(configPath, 'utf8')) : {};
  const updated = patchOpenClawConfigV3(existing, options);
  fs.mkdirSync(path.dirname(configPath), { recursive: true });
  fs.writeFileSync(configPath, `${JSON.stringify(updated, null, 2)}\n`, 'utf8');

  console.log(JSON.stringify({
    ok: true,
    version: '3.0.0',
    configPath,
    workspaceFilesModified: [],
    proactiveGreetingEnabled: Boolean(updated.plugins.entries[TIMELINE_PLUGIN_ID].config.proactiveGreeting.enabled),
    heartbeatConfigured: Boolean(options.enableProactiveGreeting),
    hooks: updated.plugins.entries[TIMELINE_PLUGIN_ID].hooks,
  }, null, 2));
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main();
}
