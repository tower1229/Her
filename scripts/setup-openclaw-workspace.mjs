#!/usr/bin/env node
import { TIMELINE_PLUGIN_ID, TIMELINE_VERSION, configSchema, readConfig, runWorkspaceCli, saveConfig, timelineEntry } from './workspace-config.mjs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { inspectLegacyEngagement } from './legacy-engagement.cjs';
import { ownerWarnings } from './proactive-target.cjs';
import { checkProactiveAutomation, hasRetiredHeartbeat, selectAgent } from './proactive-automation.mjs';

function supportedFields(config, schema) {
  return Object.fromEntries(Object.entries(config).filter(([key]) => Object.hasOwn(schema.properties, key)));
}

export function patchOpenClawConfigV3(config, options = {}) {
  const next = structuredClone(config ?? {});
  const entry = timelineEntry(next) ?? { enabled: true, config: {} };
  next.plugins ??= {};
  next.plugins.entries ??= {};
  next.plugins.entries[TIMELINE_PLUGIN_ID] = entry;
  entry.enabled ??= true;
  const rawConfig = entry.config ?? {};
  const cleanConfig = supportedFields(rawConfig, configSchema);

  cleanConfig.enablePromptTimelineContext ??= true;
  cleanConfig.enableAsyncExtraction ??= true;
  if (typeof rawConfig.canonicalMemoryRoot === 'string') {
    cleanConfig.legacyEngagementRoot ??= rawConfig.canonicalMemoryRoot;
  }

  const greetingSchema = configSchema.properties.proactiveGreeting;
  cleanConfig.proactiveGreeting = {
    enabled: false,
    singleUserGuard: true,
    ...supportedFields(cleanConfig.proactiveGreeting ?? {}, greetingSchema),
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

  return next;
}

export function main() {
  runWorkspaceCli('setup', setup);
}

function setup(options) {
  const configPath = options.openClawConfigPath;
  if (!options.configureOpenClaw) {
    console.log('Skipped openclaw.json update (--no-configure-openclaw). v3.0 does not modify AGENTS.md, SOUL.md, HEARTBEAT.md, or memory/.');
    return;
  }

  const { config: existing, source } = readConfig(configPath);
  const updated = patchOpenClawConfigV3(existing, options);
  const entry = updated.plugins.entries[TIMELINE_PLUGIN_ID];
  const legacy = inspectLegacyEngagement(options.workspace, entry.config.legacyEngagementRoot);
  const greeting = entry.config.proactiveGreeting;
  if (options.enableProactiveGreeting) {
    if (legacy.status === 'blocked') throw new Error(legacy.reason + ' Proactive greetings remain blocked.');
    if (!entry.enabled || !entry.hooks.allowPromptModification || !entry.hooks.allowConversationAccess) {
      throw new Error('The plugin and its conversation and prompt hooks must be enabled.');
    }
    greeting.agentId = selectAgent(updated, options.workspace, options.agentId || greeting.agentId);
  }
  let automation;
  try {
    saveConfig(configPath, source, updated, () => {
      if (!options.enableProactiveGreeting) return;
      automation = checkProactiveAutomation({
        config: updated, configPath, workspaceDir: options.workspace,
        agentId: greeting.agentId, automationId: options.automationId, enable: true,
      });
    });
  } catch (error) {
    if (automation) throw new Error('Automation is enabled but config could not be saved. Review the job and config before retrying.');
    throw error;
  }

  console.log(JSON.stringify({
    ok: true,
    version: TIMELINE_VERSION,
    configPath,
    workspaceFilesModified: [],
    proactiveGreetingEnabled: greeting.enabled,
    automation,
    warnings: [
      ...(existing?.plugins?.entries?.[TIMELINE_PLUGIN_ID]?.config?.selfie !== undefined
        ? ['Removed legacy plugins.entries.stella-timeline-plugin.config.selfie; configure camera settings under plugins.entries.stella-selfie.config instead.']
        : []),
      ...(greeting.enabled ? ownerWarnings(updated.commands?.ownerAllowFrom) : []),
      ...(hasRetiredHeartbeat(updated) ? ['Run openclaw doctor --fix to migrate retired heartbeat settings.'] : []),
      ...(legacy.status === 'blocked' ? [legacy.reason + ' Unverified consent blocks proactive greetings.'] : []),
    ],
    hooks: entry.hooks,
  }, null, 2));
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main();
}
