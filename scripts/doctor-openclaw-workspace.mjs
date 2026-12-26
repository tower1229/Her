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

export function diagnoseTimelineV3({ workspaceDir, configPath }) {
  const issues = [];
  const warnings = [];
  const info = {
    version: '3.0.0',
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
    const cfg = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    const entry = cfg?.plugins?.entries?.[TIMELINE_PLUGIN_ID];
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
  if (fs.existsSync(path.join(workspaceDir, 'memory', 'engagement_state.json'))) {
    warnings.push('Legacy v2 memory/engagement_state.json found; Timeline v3 stores engagement state in OpenClaw openKeyedStoreV2 and this file can be removed.');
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

function main() {
  let workspaceDir = path.resolve(process.cwd());
  let configPath = process.env.OPENCLAW_CONFIG_PATH || path.join(defaultOpenClawHome(), 'openclaw.json');
  for (let i = 2; i < process.argv.length; i += 1) {
    if (process.argv[i] === '--workspace') workspaceDir = path.resolve(process.argv[++i] || '');
    else if (process.argv[i] === '--openclaw-config') configPath = path.resolve(process.argv[++i] || '');
  }
  const report = diagnoseTimelineV3({ workspaceDir, configPath });
  console.log(JSON.stringify(report, null, 2));
  process.exit(report.ok ? 0 : 1);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main();
}
