#!/usr/bin/env node
import { TIMELINE_PLUGIN_ID, TIMELINE_VERSION, configSchema, readConfig, runWorkspaceCli, saveConfig, timelineEntry } from './workspace-config.mjs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export function patchOpenClawConfig(config) {
  const next = structuredClone(config ?? {});
  const entry = timelineEntry(next) ?? {};
  next.plugins ??= {};
  next.plugins.entries ??= {};
  next.plugins.entries[TIMELINE_PLUGIN_ID] = entry;
  entry.enabled ??= true;
  entry.config ??= {};
  for (const [name, field] of Object.entries(configSchema.properties)) {
    if (field.deprecated) delete entry.config[name];
  }
  if (entry.hooks && Object.hasOwn(entry.hooks, 'allowPromptInjection')) {
    entry.hooks.allowPromptModification ??= entry.hooks.allowPromptInjection;
    delete entry.hooks.allowPromptInjection;
  }
  return next;
}

export function main() {
  runWorkspaceCli('setup', options => {
    const configPath = options.openClawConfigPath;
    if (!options.configureOpenClaw) {
      console.log('Skipped openclaw.json update. No workspace files modified.');
      return;
    }
    const { config, source } = readConfig(configPath);
    const previous = timelineEntry(config)?.config ?? {};
    const updated = patchOpenClawConfig(config);
    const entry = timelineEntry(updated);
    const retiredSettings = Object.keys(previous).filter(k => !Object.hasOwn(entry.config, k));
    saveConfig(configPath, source, updated);
    console.log(JSON.stringify({ ok: true, version: TIMELINE_VERSION, configPath, retiredSettings,
      workspaceFilesModified: [],
      warnings: retiredSettings.length ? ['Retired settings removed. Existing host tasks were not changed.'] : [] }, null, 2));
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) main();
