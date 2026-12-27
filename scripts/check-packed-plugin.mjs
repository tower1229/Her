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
    'doctor-openclaw-workspace.mjs', 'legacy-engagement.cjs', 'proactive-automation.mjs',
    'proactive-target.cjs', 'setup-openclaw-workspace.mjs', 'workspace-config.mjs',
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
  assert.equal(plugin.hooks.allowConversationAccess, true);
  assert.equal(plugin.hooks.allowPromptModification, true);
  assert.equal(plugin.config.proactiveGreeting.enabled, false);
  assert.equal(cfg.agents, undefined);
  assert.equal(invoke('doctor').ok, true);
  assert.deepEqual(fs.readdirSync(workspace), []);
}

export async function checkConsentImport({ workspaceDir, pluginId, registry, reload = false }) {
  const file = path.join(workspaceDir, 'v2-consent', 'engagement_state.json');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  // Change the old fixture on reload to prove the persisted refusal wins.
  const source = JSON.stringify({
    schema_version: '1.0', proactive_opt_out: !reload, contact_scope_status: 'unknown',
    primary_contact_fingerprint: null, unanswered_proactive_count: 2,
    last_user_message_at: null, last_proactive_checkin_at: null, pending_proactive_send: false,
  });
  fs.writeFileSync(file, source);
  const hook = name => registry.typedHooks.find(h => h.pluginId === pluginId && h.hookName === name).handler;
  const sessionKey = 'agent:main:main';
  await hook('message_received')({
    from: 'test-owner', content: 'hello', timestamp: Date.now(), messageId: reload ? 'after' : 'before', sessionKey,
  }, { channelId: 'test', senderId: 'test-owner', conversationId: 'test-owner', sessionKey });
  const result = await hook('heartbeat_prompt_contribution')(
    { agentId: 'main', sessionKey, heartbeatName: 'Proactive check (main)' },
    { agentId: 'main', sessionKey, trigger: 'heartbeat', channelId: 'test', chatId: 'test-owner' },
  );
  assert.match(result?.prependContext ?? '', /opted_out/);
  assert.match(result.prependContext, /NO_REPLY/);
  assert.equal(fs.readFileSync(file, 'utf8'), source);
}

export async function checkScopedWrites({ resolveTools, config, workspaceDir, registry, pluginId, tools, initialId }) {
  const other = await resolveTools({
    context: { config, workspaceDir, agentId: 'other', sessionKey: 'agent:other:main', sandboxed: false },
    runtimeRegistry: registry, existingToolNames: new Set(), toolAllowlist: [pluginId],
  });
  const read = async (list) => {
    const tool = list.find((item) => item.name === 'timeline_resolve');
    const response = await tool.execute('read', { query: '现在', mode: 'read_only_fast' });
    const result = JSON.parse(response.content[0].text);
    assert.equal(result.ok, true);
    assert.equal(result.resolution_summary.llm_calls, 0);
    return result.result;
  };
  assert.deepEqual((await read(other)).episodes, []);
  const writer = tools.find((item) => item.name === 'timeline_transition');
  const changes = await Promise.all(['书店', '公园'].map(async (location, i) => {
    const res = await writer.execute('race-' + i, {
      mode: 'interrupt', location, action: '散步', activityMode: 'leisure', estimatedDurationMinutes: 60,
    });
    const change = JSON.parse(res.content[0].text);
    assert.equal(change.ok, true, JSON.stringify(change));
    assert.equal(change.llm_calls, 0);
    return { ...change.transition, location };
  }));
  const first = changes.find((change) => change.truncated_event_id === initialId);
  assert.ok(first, 'First transaction must truncate the previous scene');
  const second = changes.find((change) => change.truncated_event_id === first.event_id);
  assert.ok(second, 'Second transaction must see the first committed replacement');
  assert.equal((await read(tools)).consumption.scene.location, second.location);
  assert.deepEqual((await read(other)).episodes, []);
}
