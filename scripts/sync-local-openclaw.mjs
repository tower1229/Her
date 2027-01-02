#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { checkTargets, installChanges, planSync } from './local-sync-files.mjs';
import { packPlugin, repoRoot, runNpm } from './plugin-package.mjs';
import { patchOpenClawConfig } from './setup-openclaw-workspace.mjs';
import { defaultConfigPath, readConfig, saveConfig, TIMELINE_PLUGIN_ID, TIMELINE_VERSION } from './workspace-config.mjs';

function parseArgs(argv) {
  const options = { build: true, backup: true, restart: false };
  const paths = new Map([['--config', 'config'], ['--extension-dir', 'extension'], ['--workspace', 'workspace']]);
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      console.log('Usage: npm run sync:local-openclaw -- [--no-build] [--no-backup] [--restart] [--workspace <dir>] [--extension-dir <dir>] [--config <file>]');
      return null;
    }
    if (arg === '--no-build') options.build = false;
    else if (arg === '--no-backup') options.backup = false;
    else if (arg === '--restart') options.restart = true;
    else if (paths.has(arg)) {
      const value = argv[++i];
      if (!value?.trim() || value.startsWith('-')) throw new Error('Missing value for ' + arg);
      options[paths.get(arg)] = path.resolve(value);
    } else throw new Error('Unknown argument. Run --help for supported flags.');
  }
  options.explicitConfig = options.config !== undefined;
  options.config ??= defaultConfigPath();
  const state = path.resolve(process.env.OPENCLAW_STATE_DIR || path.dirname(options.config));
  options.state = state;
  options.extension ??= path.join(state, 'extensions', TIMELINE_PLUGIN_ID);
  options.workspace ??= path.join(state, 'workspace');
  options.skill = path.join(options.workspace, 'skills', 'timeline-skill');
  options.repo = path.resolve(repoRoot);
  return options;
}

function restartGateway(command, options) {
  const [file, ...prefix] = command;
  const env = { ...process.env };
  if (options.explicitConfig) {
    env.OPENCLAW_CONFIG_PATH = options.config;
    if (!process.env.OPENCLAW_STATE_DIR) env.OPENCLAW_STATE_DIR = options.state;
  }
  const result = spawnSync(file, [...prefix, 'gateway', 'restart'], {
    cwd: options.repo,
    env,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: 60_000,
    windowsHide: true,
  });
  if (result.error) {
    throw new Error('Synced files, but failed to restart OpenClaw Gateway: ' + result.error.message);
  }
  if (result.status !== 0) {
    const detail = [result.stderr, result.stdout].map(s => s?.trim()).filter(Boolean).join('\n');
    throw new Error('Synced files, but failed to restart OpenClaw Gateway' + (detail ? ': ' + detail : '.'));
  }
}

function openClawCliCommand() {
  // npm installs a .cmd shim on Windows. Invoke its JS entry without a shell.
  const entry = process.env.OPENCLAW_CLI_PATH;
  if (entry) {
    if (!path.isAbsolute(entry)) throw new Error('OPENCLAW_CLI_PATH must be absolute.');
    return /\.[cm]?js$/i.test(entry) ? [process.execPath, entry] : [entry];
  }
  if (process.platform === 'win32') {
    const dirs = [path.dirname(process.execPath), ...(process.env.PATH || '').split(path.delimiter)];
    for (const dir of dirs) {
      if (!path.isAbsolute(dir)) continue;
      const module = path.join(dir, 'node_modules/openclaw/openclaw.mjs');
      if (fs.existsSync(module)) return [process.execPath, module];
    }
  }
  return ['openclaw'];
}

function sync(options) {
  const restartCommand = options.restart ? openClawCliCommand() : null;
  checkTargets(options, TIMELINE_PLUGIN_ID);
  const { config, source } = readConfig(options.config);
  const updated = patchOpenClawConfig(config);
  if (options.build) runNpm(['run', 'build']);
  const pkg = packPlugin();
  if (pkg.name !== TIMELINE_PLUGIN_ID || pkg.version !== TIMELINE_VERSION) {
    throw new Error('Package and plugin manifest do not agree. Check the name and version before syncing.');
  }
  const changes = planSync(options, pkg.files);
  const backups = installChanges(changes, options.backup, apply => saveConfig(options.config, source, updated, apply));
  if (restartCommand) restartGateway(restartCommand, options);
  console.log(JSON.stringify({
    ok: true, version: pkg.version, extension: options.extension, skill: options.skill,
    config: options.config, changedFiles: changes.length, backups,
    restarted: options.restart,
    nextStep: options.restart ? null : 'openclaw gateway restart',
  }, null, 2));
}

try {
  const options = parseArgs(process.argv.slice(2));
  if (options) sync(options);
} catch (error) {
  console.error(error instanceof SyntaxError ? 'Invalid plugin manifest.' : error.message);
  process.exitCode = 1;
}
