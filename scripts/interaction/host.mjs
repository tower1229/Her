// Public plugin surfaces only. Each run has a subprocess, state and workspace of its own.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { hostExport } from '../host-export.mjs';

export const PERSONA = 'persona-plugin';
export const TIMELINE = 'stella-timeline-plugin';
export const MARK = '[PERSONA_INTERACTION_V1]';
export const MAIN = 'agent:main:main';
export const SCENE = {
  location: '工作室画桌前', action: '整理水彩颜料盘', activityMode: 'leisure',
  appearance: '浅色棉麻长袖', estimatedDurationMinutes: 90, emotionTags: ['平静'],
};

export function hostConfig(dir, paths, deviceId, disabled = false) {
  const ids = Object.keys(paths);
  const entries = Object.fromEntries(ids.map(id => [id, {
    enabled: true,
    hooks: { allowPromptModification: true, allowConversationAccess: true,
      ...(id === PERSONA && { allowModelRequest: true }) },
    config: id === TIMELINE
      ? { enableAsyncExtraction: false, proactiveGreeting: {
        enabled: disabled !== TIMELINE, agentId: 'main', userTimezone: 'Asia/Shanghai',
      } }
      : { ...(deviceId && { ownerDeviceId: deviceId }), enablePromptInjection: disabled !== PERSONA },
  }]));
  return {
    agents: {
      defaults: { workspace: path.join(dir, 'workspaces') },
      entries: {
        main: { workspace: path.join(dir, 'workspaces', 'main') },
        other: { workspace: path.join(dir, 'workspaces', 'other') },
      },
    },
    memory: { search: { provider: 'none' } },
    plugins: { allow: [...ids, 'memory-core'], load: { paths: Object.values(paths) }, entries },
    tools: { profile: 'coding', alsoAllow: ids },
  };
}

export async function openHost({ hostRoot, dir, paths, deviceId }, disabled = false) {
  const dist = path.join(hostRoot, 'dist');
  const load = await hostExport(dist, 'loader-', 'loadOpenClawPlugins');
  const resolveTools = await hostExport(dist, ['tools-', 'plugin-tools-', 'resolve-'], 'resolvePluginTools');
  const config = hostConfig(dir, paths, deviceId, disabled);
  const workspaceDir = config.agents.entries.main.workspace;
  for (const { workspace } of Object.values(config.agents.entries)) fs.mkdirSync(workspace, { recursive: true });
  fs.writeFileSync(process.env.OPENCLAW_CONFIG_PATH, JSON.stringify(config));
  const registry = await load({ config, workspaceDir, cache: false });
  const ids = Object.keys(paths);
  const registered = registry.plugins.filter(p => ids.includes(p.id) && p.status === 'loaded').map(p => p.id);
  assert.deepEqual(registered, ids, 'Unexpected plugin selection or registration order');
  const ctx = {
    config, workspaceDir, agentId: 'main', sessionKey: MAIN, sandboxed: false, trigger: 'user',
    channel: 'webchat', channelId: MAIN, messageProvider: 'webchat', chatId: MAIN, senderId: 'cli',
    channelContext: { sender: { id: 'cli' } }, requesterDeviceId: deviceId, turnTainted: false,
  };
  const tools = await resolveTools({
    context: ctx, runtimeRegistry: registry, existingToolNames: new Set(), toolAllowlist: ids,
  });
  const hook = (id, name, event, context = ctx) => {
    const entry = registry.typedHooks.find(h => h.pluginId === id && h.hookName === name);
    assert.ok(entry, 'Missing ' + id + ' hook ' + name);
    return entry.handler(event, context);
  };
  async function command(name, args = '') {
    const item = registry.commands.find(c => (c.command?.name ?? c.name) === name);
    const result = await (item.command ?? item).handler({ ...ctx, args, commandBody: '/' + name + ' ' + args });
    return result.text;
  }
  async function tool(name, params, expectedOk = true) {
    const t = tools.find(item => item.name === name);
    assert.ok(t, 'Missing ' + name);
    const raw = await t.execute(crypto.randomUUID(), params);
    const result = raw.details ?? JSON.parse(raw.content[0].text);
    assert.equal(result.ok, expectedOk, name + ' unexpected status: ' + JSON.stringify(result.error ?? result.notes));
    return { raw, result };
  }
  async function prompt(text, extra = {}) {
    const parts = {};
    const turn = { ...ctx, runId: crypto.randomUUID(), ...extra };
    for (const id of ids) {
      const result = await hook(id, 'before_prompt_build', { prompt: text, messages: [] }, turn);
      const built = [result?.prependSystemContext, result?.prependContext].filter(Boolean).join('\n');
      assert.ok(!built.includes(MARK), 'Preferences must stay out of replayable context');
      const hasRequestHook = registry.typedHooks.some(h => h.pluginId === id && h.hookName === 'before_model_request');
      if (id === PERSONA && hasRequestHook) {
        const event = { runtime: 'embedded', requestKind: 'turn', messages: [], payload: { system_instruction: built } };
        const request = await hook(id, 'before_model_request', event, turn);
        parts[id] = request?.payload.system_instruction ?? built;
        await hook(id, 'agent_end', { success: true, runId: turn.runId, messages: [] }, turn);
      } else parts[id] = built;
    }
    assert.doesNotMatch(JSON.stringify(parts), /PRIVATE_(NOTE|UNKNOWN|OTHER)/);
    return parts;
  }
  const file = name => path.join(workspaceDir, name);
  const user = text => fs.writeFileSync(file('USER.md'), text);
  return { ctx, registered, hook, command, tool, prompt, file, user };
}

// Use only canonical, machine-produced output here. Tolerant parsing is covered by C01–C08.
export function readProducedFields(text) {
  const blocks = text.split('- Support reception mode:\n');
  if (blocks.length === 1) return {};
  assert.equal(blocks.length, 2);
  const fields = {};
  for (const line of blocks[1].split('\n')) {
    if (!line.startsWith('  - ')) break;
    const [, key, value] = /^  - ([a-z_]+): ([a-z_]+)$/.exec(line);
    assert.ok(!Object.hasOwn(fields, key));
    fields[key] = value;
  }
  return fields;
}

export async function initialize(host, draft, legacyDraft, choices, city = 'CN/上海') {
  const { command, tool, prompt, hook, file } = host;
  await command('persona', legacyDraft ? 'init' : 'init --city ' + city);
  const during = (await prompt('好的'))[PERSONA];
  assert.ok(during && !during.includes(MARK));
  const interview = async (action, fields = {}) => {
    const { result } = await tool('persona_interview_advance', { action, ...fields });
    return result.state;
  };
  const projections = (legacyDraft ?? draft).projections;
  const answers = readProducedFields(projections.user ?? projections['USER.md']);
  let state;
  if (legacyDraft) {
    await interview('set_human_mbti', { human_mbti: 'INTJ' });
    await interview('set_gender', { gender: 'Female' });
    await interview('set_name', { persona_name: 'Iris' });
    await interview('set_age', { persona_age: 27 });
    for (const [support_field, support_value] of Object.entries(answers)) {
      await interview('set_support_mode_field', { support_field, support_value });
    }
    state = await interview('set_user_facts', {
      user_facts: { name: 'Lin', call_them: 'Lin', pronouns: 'he/him', timezone: 'Asia/Shanghai' },
    });
  } else {
    const initial = await interview('status');
    if (initial.step === 0) await interview('confirm_overwrite', { confirmed: true });
    await interview('set_human_mbti', { human_mbti: 'INTJ' });
    await interview('set_gender', { gender: 'Female' });
    await interview('set_name', { persona_name: 'Iris' });
    await interview('set_age', { persona_age: 27 });
    let latestStep = 6;
    for (const [support_field, support_value] of Object.entries(answers)) {
      const next = await interview('set_support_mode', { support_field, support_value });
      latestStep = next.step;
    }
    if (latestStep === 6) {
      await interview('set_support_mode', { skip_remaining: true });
    }
    await interview('set_user_facts', { user_facts: { pronouns_asked: true } });
    state = await interview('confirm_preview', { confirmed: true });
    assert.deepEqual(state.support_reception_mode, answers);
    assert.ok(Object.keys(answers).length <= 2);
  }
  const { step, sample } = state;
  assert.equal(step, 8);
  if (!legacyDraft) assert.ok(sample, 'Current persona must lock an interview sample');
  const params = JSON.parse(JSON.stringify(sample ? draft : legacyDraft), (_, value) => typeof value !== 'string' ? value :
    value.replace(/\{\{([\w.]+)\}\}/g, (_, key) => {
      const item = key.split('.').reduce((obj, k) => obj != null && Object.hasOwn(obj, k) ? obj[k] : undefined, sample);
      assert.equal(typeof item, 'string', 'Missing sample slot ' + key);
      return key === 'home_area' && sample.country_code !== 'CN' ? sample.country_code + '/' + item : item;
    }));
  const toolName = 'persona_commit_initialization';
  const blocked = await hook(PERSONA, 'before_tool_call', { toolName, params: { preferences: answers } });
  // The original v2 hook required approval for every commit. The current
  // hook blocks malformed input before issuing a one-time approval.
  const preSampling = legacyDraft && !sample;
  if (preSampling) assert.equal(blocked.requireApproval?.severity, 'critical');
  else assert.equal(blocked.block, true);
  if (!legacyDraft) {
    const denied = await hook(PERSONA, 'before_tool_call', { toolName, params });
    assert.equal(denied.requireApproval?.severity, 'critical', denied.blockReason);
    await denied.requireApproval.onResolution('deny');
    assert.ok(!fs.existsSync(file('persona/PERSONA_PROFILE.md')));
  }
  const approval = await hook(PERSONA, 'before_tool_call', { toolName, params });
  assert.equal(approval.requireApproval?.severity, 'critical', approval.blockReason);
  assert.deepEqual(approval.requireApproval.allowedDecisions, ['allow-once', 'deny']);
  if (preSampling) assert.equal(approval.requireApproval.onResolution, undefined);
  else await approval.requireApproval.onResolution('allow-once');
  const { result, raw } = await tool(toolName, params);
  assert.equal(result.revision, 1);
  assert.equal(result.lifecycle_event.action, 'initialized');
  const user = fs.readFileSync(file('USER.md'), 'utf8').replaceAll('\r\n', '\n');
  assert.deepEqual(readProducedFields(user), answers);
  return { event: { toolName, result: raw }, user };
}
