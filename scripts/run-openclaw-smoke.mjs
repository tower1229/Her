// Real OpenClaw >=2026.12.21 integration smoke & optional Mock-Provider Gateway E2E.
import assert from 'node:assert/strict';
import { runGatewayE2e } from './gateway-probe.mjs';
import { npmCliPath, packPlugin } from './plugin-package.mjs';
import { checkConsentImport, checkPackedCli, checkScopedWrites } from './check-packed-plugin.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';

const scriptPath = fileURLToPath(import.meta.url);
const repoRoot = path.resolve(path.dirname(scriptPath), '..');
const pluginId = 'stella-timeline-plugin';

async function hostExport(dist, prefixes, name, options = {}) {
  const prefixList = Array.isArray(prefixes) ? prefixes : [prefixes];
  const files = fs.readdirSync(dist).filter((n) => prefixList.some((p) => n.startsWith(p)) && /\.(?:mjs|js)$/.test(n));
  for (const file of files) {
    const source = fs.readFileSync(path.join(dist, file), 'utf8');
    if (!source.includes(name)) continue;
    const alias = source.match(new RegExp(`\\b${name} as ([\\w$]+)`))?.[1]
      || source.match(new RegExp(`([\\w$]+) as ${name}\\b`))?.[1];
    const mod = await import(pathToFileURL(path.join(dist, file)).href);
    const resolved = mod[name] || (alias ? mod[alias] : undefined);
    if (typeof resolved === 'function') return resolved;
  }
  if (options.optional) return null;
  throw new Error(`Required host export missing: ${name}`);
}

if (!process.argv.includes('--probe')) {
  const hostRoot = path.resolve(process.env.OPENCLAW_PACKAGE_ROOT || path.join(repoRoot, 'node_modules/openclaw'));
  const hostVersion = JSON.parse(fs.readFileSync(path.join(hostRoot, 'package.json'), 'utf8')).version;
  const pluginApiRange = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8')).openclaw?.compat?.pluginApi;
  const satisfies = createRequire(path.join(hostRoot, 'package.json'))('semver').satisfies;
  assert.ok(satisfies(hostVersion, pluginApiRange, { includePrerelease: true }), `Host ${hostVersion} does not satisfy ${pluginApiRange}`);

  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'her-v3-smoke-'));
  const nodeBin = process.env.OPENCLAW_NODE_BIN || process.execPath;
  try {
    const pluginRoot = path.join(temp, 'node_modules', pluginId);
    const npmCli = npmCliPath();
    const tarball = path.join(temp, packPlugin(temp).filename);
    fs.writeFileSync(path.join(temp, 'package.json'), JSON.stringify({ name: 'her-package-probe', private: true }));
    const install = spawnSync(nodeBin, [
      npmCli, 'install', '--prefix', temp, '--offline', '--ignore-scripts', '--no-audit', '--no-fund',
      '--no-package-lock', '--no-save', tarball,
    ], { cwd: temp, encoding: 'utf8', timeout: 30_000, windowsHide: true });
    assert.equal(install.status, 0, install.stderr || install.stdout);

    const env = { ...process.env, OPENCLAW_STATE_DIR: path.join(temp, 'state'), OPENCLAW_CONFIG_PATH: path.join(temp, 'openclaw.json'), OPENCLAW_HOME: temp };
    checkPackedCli({ pluginRoot, nodeBin, npmCli, temp, env });
    const child = spawn(nodeBin, [scriptPath, '--probe', hostRoot, temp], { cwd: temp, env, stdio: 'inherit' });
    const status = await new Promise((resolve, reject) => {
      const t = setTimeout(() => child.kill(), 120000);
      child.once('error', (e) => { clearTimeout(t); reject(e); });
      child.once('exit', (c) => { clearTimeout(t); resolve(c); });
    });
    assert.equal(status, 0, 'Layer 1 host probe failed');

    if (process.argv.includes('--with-e2e')) {
      const e2e = await runGatewayE2e(hostRoot, pluginRoot, nodeBin, pluginId);
      console.log('Gateway E2E passed:', JSON.stringify(e2e));
    }
  } finally {
    fs.rmSync(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
} else {
  const [hostRoot, temp] = process.argv.slice(-2);
  const hostVersion = JSON.parse(fs.readFileSync(path.join(hostRoot, 'package.json'), 'utf8')).version;
  const dist = path.join(hostRoot, 'dist');
  const workspaceDir = path.join(temp, 'workspace');
  fs.mkdirSync(workspaceDir, { recursive: true });
  const config = {
    agents: { defaults: { workspace: workspaceDir } },
    memory: { search: { provider: 'none' } },
    plugins: {
      allow: [pluginId, 'memory-core'],
      load: { paths: [path.join(temp, 'node_modules', pluginId)] },
      entries: { [pluginId]: {
        enabled: true, hooks: { allowPromptModification: true, allowConversationAccess: true },
        config: { proactiveGreeting: { enabled: true, agentId: 'main' }, legacyEngagementRoot: 'v2-consent' },
      } },
    },
    tools: { profile: 'coding', alsoAllow: [pluginId] },
  };
  fs.writeFileSync(process.env.OPENCLAW_CONFIG_PATH, JSON.stringify(config));

  const load = await hostExport(dist, 'loader-', 'loadOpenClawPlugins');
  const resolveTools = await hostExport(dist, ['tools-', 'plugin-tools-', 'resolve-'], 'resolvePluginTools');

  const registry = await load({ config, workspaceDir, cache: false });
  const plugin = registry.plugins.find((p) => p.id === pluginId);
  assert.equal(plugin?.status, 'loaded', JSON.stringify({ plugin, diagnostics: registry.diagnostics }));

  const tools = await resolveTools({ context: { config, workspaceDir, agentId: 'main', sessionKey: 'agent:main:main', sandboxed: false }, runtimeRegistry: registry, existingToolNames: new Set(), toolAllowlist: [pluginId] });
  const transitionTool = tools.find((t) => t.name === 'timeline_transition');
  const resolveTool = tools.find((t) => t.name === 'timeline_resolve');
  assert.ok(transitionTool && resolveTool, 'Missing timeline tools');

  const hooks = registry.typedHooks.filter((h) => h.pluginId === pluginId).map((h) => h.hookName);
  for (const h of ['before_prompt_build', 'agent_end', 'heartbeat_prompt_contribution', 'after_tool_call', 'message_received', 'message_sent']) {
    assert.ok(hooks.includes(h), `Missing typed hook ${h}: ${JSON.stringify(hooks)}`);
  }

  // Write via zero-LLM transition, reload plugin, verify openKeyedStoreV2 persistence & Stella-Selfie consumption
  const trRes = await transitionTool.execute('smoke-1', { location: '西湖茶室', action: '品龙井看书', activityMode: 'leisure', appearance: '浅色针织衫', lightingHint: '柔光窗景', estimatedDurationMinutes: 90 });
  assert.equal(JSON.parse(trRes.content[0].text).ok, true);

  await checkConsentImport({ workspaceDir, pluginId, registry });
  const registry2 = await load({ config, workspaceDir, cache: false });
  await checkConsentImport({ workspaceDir, pluginId, registry: registry2, reload: true });
  const tools2 = await resolveTools({ context: { config, workspaceDir, agentId: 'main', sessionKey: 'agent:main:main', sandboxed: false }, runtimeRegistry: registry2, existingToolNames: new Set(), toolAllowlist: [pluginId] });
  const resolved = JSON.parse((await tools2.find((t) => t.name === 'timeline_resolve').execute('smoke-2', { query: '现在' })).content[0].text);
  assert.equal(resolved.ok, true);
  assert.equal(resolved.resolution_summary.llm_calls, 0);
  assert.ok(resolved.result.consumption.selfie_ready.location.includes('西湖茶室'));
  assert.equal(resolved.result.consumption.scene.lighting_hint, '柔光窗景');
  assert.equal(fs.existsSync(path.join(workspaceDir, 'memory')), false);
  assert.equal(fs.existsSync(path.join(workspaceDir, 'HEARTBEAT.md')), false);

  await checkScopedWrites({
    resolveTools, config, workspaceDir, registry: registry2, pluginId, tools: tools2,
    initialId: JSON.parse(trRes.content[0].text).transition.event_id,
  });

  // Policy gate verification
  const blockedConfig = structuredClone(config);
  blockedConfig.plugins.entries[pluginId].hooks = { allowPromptModification: false, allowConversationAccess: false };
  const blocked = await load({ config: blockedConfig, workspaceDir, cache: false, activate: false });
  const blockedHooks = blocked.typedHooks.filter((h) => h.pluginId === pluginId).map((h) => h.hookName);
  assert.ok(!blockedHooks.includes('before_prompt_build') && !blockedHooks.includes('agent_end') && !blockedHooks.includes('heartbeat_prompt_contribution'));

  console.log(JSON.stringify({ host: hostVersion, node: process.versions.node, plugin: plugin.status, tools: tools.map((t) => t.name), hooks, packedCli: 'passed', v2ConsentAfterReload: 'passed', agentIsolation: 'passed', atomicInterrupts: 'passed', persistenceAfterReload: 'passed', zeroLegacyFiles: 'passed', hookPolicyGates: 'passed' }));
  process.exit(0);
}
