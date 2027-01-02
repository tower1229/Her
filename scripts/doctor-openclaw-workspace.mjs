#!/usr/bin/env node
import fs from 'node:fs';
import { TIMELINE_PLUGIN_ID, TIMELINE_VERSION, configSchema, readConfig, runWorkspaceCli, timelineEntry } from './workspace-config.mjs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export function diagnoseTimeline({ workspaceDir, configPath, agentId }) {
  const issues = [];
  const warnings = [];
  const { config } = readConfig(configPath);
  const entry = timelineEntry(config);
  if (!fs.existsSync(configPath)) issues.push('OpenClaw config not found.');
  if (!entry || entry.enabled === false) issues.push('Timeline plugin is not enabled.');
  const settings = entry?.config ?? {};
  const retiredSettings = Object.keys(settings).filter(k => configSchema.properties[k]?.deprecated);
  if (retiredSettings.length) warnings.push('Retired settings are ignored. Review old host tasks separately.');
  if (entry?.hooks?.allowConversationAccess === false || entry?.hooks?.allowPromptModification === false) {
    warnings.push('Host policy disables automatic context. Use the timeline tools when available.');
  }
  const personaSource = settings.personaSource ?? 'profile';
  if (personaSource === 'legacy') warnings.push('Only the last valid import is used. Use /timeline import-legacy to refresh.');
  if (personaSource === 'profile' && !fs.existsSync(path.join(workspaceDir, 'persona', 'PERSONA_PROFILE.md'))) {
    warnings.push('Profile unavailable. The timeline works without it.');
  }
  const target = agentId || 'main';
  const agent = config.agents?.entries?.[target] ?? (Array.isArray(config.agents?.list)
    ? config.agents.list.find(item => item?.id === target) : undefined);
  const policies = [config.tools, agent?.tools];
  const tools = {};
  for (const name of ['timeline_resolve', 'timeline_transition']) {
    const denied = policies.some(p => Array.isArray(p?.deny) && p.deny.some(key =>
      [name, TIMELINE_PLUGIN_ID, '*', 'group:plugins'].includes(key)));
    tools[name] = denied ? 'denied' : entry?.enabled === false ? 'disabled' : 'unverified';
    if (denied) warnings.push('Host policy denies ' + name + '.');
  }
  const info = { version: TIMELINE_VERSION, workspaceDir, configPath, retiredSettings,
    personaSource, agentId: target, profile: agent?.tools?.profile ?? config.tools?.profile ?? 'host default',
    tools, automaticContext: entry?.hooks?.allowConversationAccess === false || entry?.hooks?.allowPromptModification === false ||
      tools.timeline_resolve === 'denied' ? 'restricted' : 'unverified',
    lastInjection: 'unverified', queryFallback: tools.timeline_resolve };
  return { ok: issues.length === 0, issues, warnings, info };
}

export function main() {
  runWorkspaceCli('doctor', ({ workspace, agentId, openClawConfigPath }) => {
    const report = diagnoseTimeline({ workspaceDir: workspace, configPath: openClawConfigPath, agentId });
    console.log(JSON.stringify(report, null, 2));
    process.exitCode = report.ok ? 0 : 1;
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main();
}
