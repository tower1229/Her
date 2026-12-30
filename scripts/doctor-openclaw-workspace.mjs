#!/usr/bin/env node
import fs from 'node:fs';
import { TIMELINE_PLUGIN_ID, TIMELINE_VERSION, readConfig, runWorkspaceCli, timelineEntry } from './workspace-config.mjs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { inspectLegacyEngagement } from './legacy-engagement.cjs';
import { ownerWarnings } from './proactive-target.cjs';
import { checkProactiveAutomation, hasRetiredHeartbeat } from './proactive-automation.mjs';

export function diagnoseTimelineV3({ workspaceDir, configPath, agentId, automationId }) {
  const issues = [];
  const warnings = [];
  let legacyRoot;
  let greetingsEnabled = false;
  const info = {
    version: TIMELINE_VERSION,
    workspaceDir,
    configPath,
    hasManagedPersonaProfile: fs.existsSync(path.join(workspaceDir, 'persona', 'PERSONA_PROFILE.md')),
    hasIdentityAvatar: false,
    heartbeatMdRequired: false,
    dailyLogRequired: false,
  };

  const identityPath = path.join(workspaceDir, 'IDENTITY.md');
  if (fs.existsSync(identityPath)) {
    const idText = fs.readFileSync(identityPath, 'utf8');
    info.hasIdentityAvatar = /^Avatar:\s*.+/m.test(idText);
  }

  if (!fs.existsSync(configPath)) {
    issues.push(`OpenClaw config not found at ${configPath}`);
  } else {
    const { config: cfg } = readConfig(configPath);
    const entry = timelineEntry(cfg);
    legacyRoot = entry?.config?.legacyEngagementRoot ?? entry?.config?.canonicalMemoryRoot;
    if (hasRetiredHeartbeat(cfg)) warnings.push('Run openclaw doctor --fix to migrate retired heartbeat settings.');
    if (!entry || entry.enabled === false) {
      issues.push(`Plugin ${TIMELINE_PLUGIN_ID} is not enabled in openclaw.json`);
    } else {
      if (entry.hooks?.allowPromptModification === false) {
        issues.push('hooks.allowPromptModification is false (blocks before_prompt_build & proactive greeting)');
      }
      if (entry.hooks?.allowConversationAccess === false) {
        issues.push('hooks.allowConversationAccess is false (blocks agent_end async extraction)');
      }
      if (Object.hasOwn(entry.hooks || {}, 'allowPromptInjection')) {
        warnings.push('Deprecated hooks.allowPromptInjection key present; run openclaw-timeline-setup to migrate to allowPromptModification.');
      }
      if (entry.config?.selfie !== undefined) {
        warnings.push('Legacy plugins.entries.stella-timeline-plugin.config.selfie is no longer used; move camera settings to plugins.entries.stella-selfie.config.');
      }
      greetingsEnabled = entry.config?.proactiveGreeting?.enabled === true;
      if (greetingsEnabled) {
        warnings.push(...ownerWarnings(cfg.commands?.ownerAllowFrom));
        try {
          const owner = entry.config.proactiveGreeting.agentId;
          if (!owner && Object.keys(cfg.agents?.entries ?? {}).length > 1) {
            throw new Error('Set proactiveGreeting.agentId with setup --enable-proactive-greeting --agent <id>.');
          }
          if (owner && agentId && owner !== agentId) throw new Error('The configured greeting agent differs from --agent.');
          info.automation = checkProactiveAutomation({ config: cfg, configPath, workspaceDir, agentId: owner || agentId, automationId });
        } catch (error) {
          issues.push(error.message);
        }
      }
    }
  }

  if (!info.hasManagedPersonaProfile) {
    warnings.push('persona/PERSONA_PROFILE.md not found; Timeline v3 will fall back to legacy SOUL/MEMORY/IDENTITY extraction.');
  }

  const agentsMdPath = path.join(workspaceDir, 'AGENTS.md');
  if (fs.existsSync(agentsMdPath)) {
    const agentsText = fs.readFileSync(agentsMdPath, 'utf8');
    if (/^##\s+Timeline Daily Log Contract\b/m.test(agentsText)) {
      warnings.push('Legacy v2 "## Timeline Daily Log Contract" section found in AGENTS.md; remove it so the agent does not write timeline entries into memory/YYYY-MM-DD.md.');
    }
  }
  const legacy = inspectLegacyEngagement(workspaceDir, legacyRoot);
  info.legacyEngagement = legacy.status;
  if (legacy.status === 'blocked') {
    (greetingsEnabled ? issues : warnings).push(legacy.reason + ' Unverified consent blocks proactive greetings.');
  } else if (legacy.status === 'valid') {
    warnings.push('Keep the legacy engagement_state.json as a backup. Consent is imported on first use by each agent.');
  }
  if (fs.existsSync(path.join(workspaceDir, '.timeline-cache'))) {
    warnings.push('Legacy v2 .timeline-cache directory found; Timeline v3 caches persona extraction in OpenClaw openKeyedStoreV2 and this directory can be removed.');
  }
  const heartbeatMdPath = path.join(workspaceDir, 'HEARTBEAT.md');
  if (fs.existsSync(heartbeatMdPath)) {
    const hbText = fs.readFileSync(heartbeatMdPath, 'utf8');
    if (/stella-timeline|proactive_greeting|engagement_state/i.test(hbText)) {
      warnings.push('Legacy v2 timeline proactive-greeting instructions found in HEARTBEAT.md; Timeline v3 uses heartbeat_prompt_contribution instead.');
    }
  }

  return { ok: issues.length === 0, issues, warnings, info };
}

export function main() {
  runWorkspaceCli('doctor', ({ workspace, agentId, automationId, openClawConfigPath }) => {
    const report = diagnoseTimelineV3({ workspaceDir: workspace, configPath: openClawConfigPath, agentId, automationId });
    console.log(JSON.stringify(report, null, 2));
    process.exitCode = report.ok ? 0 : 1;
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main();
}
