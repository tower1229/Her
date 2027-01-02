import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { checkTargets } from './local-sync-files.mjs';

// Real junctions require the same Windows privileges as the host link probe.
// Keep this assertion in the smoke suite so the pure Jest tests run in sandboxes.
function checkSyncJunction(temp, pluginRoot, id) {
  const extension = path.join(temp, 'linked-extension');
  fs.symlinkSync(pluginRoot, extension, 'junction');
  assert.throws(() => checkTargets({
    repo: path.join(temp, 'source'), extension,
    skill: path.join(temp, 'skill'), config: path.join(temp, 'config.json'),
  }, id), /file type or link/);
  fs.unlinkSync(extension);
  assert.ok(fs.existsSync(path.join(pluginRoot, 'openclaw.plugin.json')));
}

export function checkPackedCli({ pluginRoot, nodeBin, npmCli, temp, env }) {
  const { bin, name } = JSON.parse(fs.readFileSync(path.join(pluginRoot, 'package.json'), 'utf8'));
  checkSyncJunction(temp, pluginRoot, name);
  const icon = fs.readFileSync(path.join(pluginRoot, 'assets', 'icon.png'));
  assert.equal(icon.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
  assert.ok(icon.length <= 512 * 1024, 'ClawHub catalog icon exceeds 512 KiB');
  const docs = path.join(pluginRoot, 'docs');
  const verifier = path.join(docs, 'protocols', 'interaction-preferences', 'v1', 'examples', 'verify.mjs');
  const check = spawnSync(nodeBin, [verifier], { cwd: temp, encoding: 'utf8', timeout: 15_000, env, windowsHide: true });
  assert.equal(check.status, 0, check.error?.message || check.stderr || check.stdout);
  const guides = fs.readdirSync(docs, { recursive: true }).filter(file => file.endsWith('.md'));
  for (const file of ['README.md', 'README_ZH.md', 'CHANGELOG.md', 'skills/timeline-skill/SKILL.md',
    ...guides.map(file => path.join('docs', file))]) {
    const markdown = fs.readFileSync(path.join(pluginRoot, file), 'utf8');
    for (const [, target] of markdown.matchAll(/\]\(([^)#\s]+)(?:#[^)]*)?\)/g)) {
      if (/^[a-z]+:/i.test(target)) continue;
      const linked = path.resolve(pluginRoot, path.dirname(file), target);
      assert.ok(linked.startsWith(pluginRoot + path.sep) && fs.existsSync(linked), file + ' has a broken link to ' + target);
    }
  }
  const distFiles = fs.readdirSync(path.join(pluginRoot, 'dist'), { recursive: true });
  assert.ok(distFiles.includes('timeline-operation-api.js'));
  for (const file of distFiles) {
    assert.doesNotMatch(file, /\.test\.|(^|[\\/])(__tests__|integration|testing)([\\/]|$)/);
  }
  const releaseScripts = fs.readdirSync(path.join(pluginRoot, 'scripts')).sort();
  assert.deepEqual(releaseScripts, [
    'doctor-openclaw-workspace.mjs', 'setup-openclaw-workspace.mjs', 'workspace-config.mjs',
  ]);
  for (const dir of ['node_modules', 'memory', 'src', 'coverage', '.env']) {
    assert.ok(!fs.existsSync(path.join(pluginRoot, dir)), 'Unexpected package path ' + dir);
  }
  const workspace = path.join(temp, 'cli-workspace');
  const config = path.join(temp, 'cli-config.json');
  fs.mkdirSync(workspace);
  function invoke(command, expectedStatus = 0) {
    const name = 'openclaw-timeline-' + command;
    assert.ok(fs.existsSync(path.join(pluginRoot, bin[name])));
    const shim = name + (process.platform === 'win32' ? '.cmd' : '');
    assert.ok(fs.existsSync(path.join(temp, 'node_modules', '.bin', shim)));
    const result = spawnSync(nodeBin, [
      npmCli, 'exec', '--offline', '--no', '--', name,
      '--workspace', workspace, '--openclaw-config', config,
    ], { cwd: temp, encoding: 'utf8', timeout: 15_000, env, windowsHide: true });
    assert.equal(result.status, expectedStatus, result.stderr || result.stdout);
    return JSON.parse(result.stdout);
  }
  assert.equal(invoke('doctor', 1).ok, false);
  assert.equal(invoke('setup').ok, true);
  const cfg = JSON.parse(fs.readFileSync(config, 'utf8'));
  const plugin = cfg.plugins.entries[name];
  assert.equal(plugin.enabled, true);
  assert.equal(plugin.hooks, undefined);
  assert.deepEqual(plugin.config, {});
  assert.equal(cfg.agents, undefined);
  assert.equal(invoke('doctor').ok, true);
  assert.deepEqual(fs.readdirSync(workspace), []);
}
