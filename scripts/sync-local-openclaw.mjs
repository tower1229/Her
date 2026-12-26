#!/usr/bin/env node
import path from 'node:path';
import { checkTargets, installChanges, planSync } from './local-sync-files.mjs';
import { packPlugin, repoRoot, runNpm } from './plugin-package.mjs';
import { patchOpenClawConfigV3 } from './setup-openclaw-workspace.mjs';
import { defaultConfigPath, readConfig, saveConfig, TIMELINE_PLUGIN_ID, TIMELINE_VERSION } from './workspace-config.mjs';

function parseArgs(argv) {
  const options = { build: true, backup: true };
  const paths = new Map([['--config', 'config'], ['--extension-dir', 'extension'], ['--workspace', 'workspace']]);
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      console.log('Usage: npm run sync:local-openclaw -- [--no-build] [--no-backup] [--workspace <dir>] [--extension-dir <dir>] [--config <file>]');
      return null;
    }
    if (arg === '--no-build') options.build = false;
    else if (arg === '--no-backup') options.backup = false;
    else if (paths.has(arg)) {
      const value = argv[++i];
      if (!value?.trim() || value.startsWith('-')) throw new Error('Missing value for ' + arg);
      options[paths.get(arg)] = path.resolve(value);
    } else throw new Error('Unknown argument. Run --help for supported flags.');
  }
  options.config ??= defaultConfigPath();
  const state = path.resolve(process.env.OPENCLAW_STATE_DIR || path.dirname(options.config));
  options.extension ??= path.join(state, 'extensions', TIMELINE_PLUGIN_ID);
  options.workspace ??= path.join(state, 'workspace');
  options.skill = path.join(options.workspace, 'skills', 'timeline-skill');
  options.repo = path.resolve(repoRoot);
  return options;
}

function sync(options) {
  checkTargets(options, TIMELINE_PLUGIN_ID);
  const { config, source } = readConfig(options.config);
  const updated = patchOpenClawConfigV3(config);
  if (options.build) runNpm(['run', 'build']);
  const pkg = packPlugin();
  if (pkg.name !== TIMELINE_PLUGIN_ID || pkg.version !== TIMELINE_VERSION) {
    throw new Error('Package and plugin manifest do not agree. Check the name and version before syncing.');
  }
  const changes = planSync(options, pkg.files);
  const backups = installChanges(changes, options.backup, apply => saveConfig(options.config, source, updated, apply));
  console.log(JSON.stringify({
    ok: true, version: pkg.version, extension: options.extension, skill: options.skill,
    config: options.config, changedFiles: changes.length, backups,
  }, null, 2));
}

try {
  const options = parseArgs(process.argv.slice(2));
  if (options) sync(options);
} catch (error) {
  console.error(error instanceof SyntaxError ? 'Invalid plugin manifest.' : error.message);
  process.exitCode = 1;
}
