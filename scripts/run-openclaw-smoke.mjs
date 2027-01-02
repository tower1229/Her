// Real OpenClaw >=2026.12.21 integration smoke & optional Mock-Provider Gateway E2E.
import assert from 'node:assert/strict';
import { hostExport } from './host-export.mjs';
import { runGatewayE2e } from './gateway-probe.mjs';
import { npmCliPath, packPlugin, installArchives } from './plugin-package.mjs';
import { checkPackedCli } from './check-packed-plugin.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const scriptPath = fileURLToPath(import.meta.url);
const repoRoot = path.resolve(path.dirname(scriptPath), '..');
const pluginId = 'stella-timeline-plugin';

if (!process.argv.includes('--probe')) {
  const hostRoot = path.resolve(process.env.OPENCLAW_PACKAGE_ROOT || path.join(repoRoot, 'node_modules/openclaw'));
  const hostVersion = JSON.parse(fs.readFileSync(path.join(hostRoot, 'package.json'), 'utf8')).version;
  const pluginApiRange = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8')).openclaw?.compat?.pluginApi;
  const satisfies = createRequire(path.join(hostRoot, 'package.json'))('semver').satisfies;
  assert.ok(satisfies(hostVersion, pluginApiRange, { includePrerelease: true }), `Host ${hostVersion} does not satisfy ${pluginApiRange}`);

  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'her-v5-smoke-'));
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
    installArchives(hostRoot, nodeBin, env, [tarball]);
    const child = spawn(nodeBin, [scriptPath, '--probe', hostRoot, temp], { cwd: temp, env, stdio: 'inherit' });
    const status = await new Promise((resolve, reject) => {
      const t = setTimeout(() => child.kill(), 180000);
      child.once('error', (e) => { clearTimeout(t); reject(e); });
      child.once('exit', (c) => { clearTimeout(t); resolve(c); });
    });
    assert.equal(status, 0, 'Layer 1 host probe failed');

    if (process.argv.includes('--with-e2e')) {
      const e2e = await runGatewayE2e(hostRoot, [tarball], nodeBin);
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
  const entry = JSON.parse(fs.readFileSync(process.env.OPENCLAW_CONFIG_PATH, 'utf8')).plugins.entries[pluginId];
  assert.equal(entry.enabled, true);
  assert.equal(entry.config?.lifeAgents, undefined);
  const config = {
    agents: { defaults: { workspace: workspaceDir } },
    memory: { search: { provider: 'none' } },
    plugins: {
      allow: [pluginId, 'memory-core'],
      entries: { [pluginId]: entry },
    },
    tools: { profile: 'coding' },
  };
  fs.writeFileSync(process.env.OPENCLAW_CONFIG_PATH, JSON.stringify(config));

  const load = await hostExport(dist, 'loader-', 'loadOpenClawPlugins');
  const resolveTools = await hostExport(dist, ['tools-', 'plugin-tools-', 'resolve-'], 'resolvePluginTools');

  const registry = await load({ config, workspaceDir, cache: false });
  const plugin = registry.plugins.find((p) => p.id === pluginId);
  assert.equal(plugin?.status, 'loaded', JSON.stringify({ plugin, diagnostics: registry.diagnostics }));

  const tools = await resolveTools({ context: { config, workspaceDir, agentId: 'main', sessionKey: 'agent:main:main', sandboxed: false }, runtimeRegistry: registry, existingToolNames: new Set() });
  const transitionTool = tools.find((t) => t.name === 'timeline_transition');
  const resolveTool = tools.find((t) => t.name === 'timeline_resolve');
  assert.ok(transitionTool && resolveTool, 'Missing timeline tools');

  const hooks = registry.typedHooks.filter((h) => h.pluginId === pluginId).map((h) => h.hookName);
  for (const hook of ['before_tool_call', 'heartbeat_prompt_contribution', 'after_tool_call', 'message_received', 'message_sent']) {
    assert.ok(!hooks.includes(hook), 'Unexpected hook ' + hook);
  }
  assert.ok(hooks.includes('agent_end') && hooks.includes('before_prompt_build'), 'Missing private context hooks');
  // No trusted owner attached to this generic tools resolution.
  await assert.rejects(async () => transitionTool.execute('probe', { action: 'hello', baseRevision: 0 }),
    /invocation authority is unavailable outside an admitted run/);
  assert.deepEqual(fs.readdirSync(workspaceDir), []);
  console.log(JSON.stringify({ host: hostVersion, node: process.versions.node, plugin: plugin.status,
    tools: tools.map(t => t.name), hooks, packedCli: 'passed', unknownOwner: 'denied', install: 'defaults' }));
  process.exit(0);
}
