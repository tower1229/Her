import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import type { OpenClawPluginApi } from 'openclaw/plugin-sdk/core';
import { PERSONA_CACHE_NAMESPACE } from '../persona/extract_legacy_persona_contract';
import type { EngagementStateV3 } from '../engagement/engagement_state';

jest.mock('openclaw/plugin-sdk/core', () => ({
  definePluginEntry: <T>(entry: T) => entry,
  KeyedAsyncQueue: class MockKeyedAsyncQueue {
    private tails = new Map<string, Promise<unknown>>();
    enqueue<T>(key: string, task: () => Promise<T>): Promise<T> {
      const prev = this.tails.get(key) ?? Promise.resolve();
      const next = prev.catch(() => undefined).then(task);
      this.tails.set(key, next);
      return next;
    }
  },
}));

import { createInMemoryKeyedStoreV2 } from '../testing/in_memory_keyed_store';
// Load after the SDK mock. esbuild follows ES imports and does not hoist jest.mock.
const plugin = require('../../index') as typeof import('../../index');
const { registerTimelineV3Plugin, resolveWorkspaceDir } =
  require('./openclaw_plugin_runtime') as typeof import('./openclaw_plugin_runtime');

function required<T>(value: T | undefined, name: string): T {
  if (value === undefined) throw new Error('Expected ' + name);
  return value;
}

interface RegisteredTool {
  name: string;
  execute(id: string, params: object): Promise<{ details: { ok: boolean; result?: { episodes: unknown[] } } }>;
}

function createMockPluginApi(workspaceDir: string, llmComplete: jest.Mock) {
  const stores = new Map<string, ReturnType<typeof createInMemoryKeyedStoreV2>>();
  const tools: Array<(context: object) => RegisteredTool> = [];
  const hooks = new Map<string, (...args: unknown[]) => Promise<unknown>>();
  type AgentContext = { agentId?: string; agentSessionKey?: string; sessionKey?: string };
  const commands: Array<{ name: string; handler: (ctx?: AgentContext) => Promise<{ text: string }> }> = [];
  const memoryPromptSupplements: Array<() => string[]> = [];
  const memoryCorpusSupplements: Array<{ search: (p: AgentContext & { query: string }) => Promise<unknown[]>; get: (p: AgentContext & { lookup: string }) => Promise<unknown> }> = [];
  const sessionExtensions: Array<{ namespace: string }> = [];

  const api = {
    id: 'stella-timeline-plugin',
    name: 'Stella Timeline Plugin',
    config: { agents: { defaults: { workspace: workspaceDir } } },
    pluginConfig: { enablePromptTimelineContext: true, enableAsyncExtraction: true },
    logger: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() },
    runtime: {
      state: {
        openKeyedStoreV2: jest.fn(({ namespace }: { namespace: string }) => {
          if (!stores.has(namespace)) stores.set(namespace, createInMemoryKeyedStoreV2());
          return stores.get(namespace);
        }),
        resolveStateDir: () => path.join(workspaceDir, '.state'),
      },
      llm: { complete: llmComplete },
      agent: { resolveAgentWorkspaceDir: () => workspaceDir },
    },
    registerTool: jest.fn((factory) => tools.push(factory)),
    on: jest.fn((name: string, handler: (...args: unknown[]) => Promise<unknown>) => hooks.set(name, handler)),
    registerMemoryPromptSupplement: jest.fn((fn) => memoryPromptSupplements.push(fn)),
    registerMemoryCorpusSupplement: jest.fn((sup) => memoryCorpusSupplements.push(sup)),
    registerCommand: jest.fn((cmd) => commands.push(cmd)),
    session: {
      state: {
        registerSessionExtension: jest.fn((ext) => sessionExtensions.push(ext)),
      },
    },
    resolvePath: (p: string) => path.resolve(workspaceDir, p),
  } as unknown as OpenClawPluginApi;

  return {
    api, tools, hooks, commands, memoryPromptSupplements, memoryCorpusSupplements, sessionExtensions,
    tool(name: string, context: object) {
      return required(tools.map(factory => factory(context)).find(tool => tool.name === name), name);
    },
    hook: (name: string) => required(hooks.get(name), name),
    status: (context?: AgentContext) => required(commands.find(cmd => cmd.name === 'timeline'), 'timeline').handler(context),
    corpus: () => required(memoryCorpusSupplements[0], 'memory corpus'),
    store: (namespace: string) => required(stores.get(namespace), namespace),
  };
}

describe('openclaw_plugin_runtime v3 (TC-07.5 / TC-12.1)', () => {
  it('isolates agent and workspace across tools, prompts, commands, corpus and lifecycle writes', async () => {
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'her-rt-scope-'));
    try {
      const mock = createMockPluginApi(ws, jest.fn());
      expect(plugin.default).toBe(plugin.timelinePluginEntry);
      expect(plugin.default.id).toBe('stella-timeline-plugin');
      required(plugin.default.register, 'entry register')(mock.api);
      const a = { agentId: 'alice', workspaceDir: ws };
      const b = { agentId: 'bob', workspaceDir: ws };
      const c = { agentId: 'alice', workspaceDir: path.join(ws, 'other') };
      const write = await mock.tool('timeline_transition', a).execute('1', { location: 'private garden', action: 'read' });
      expect(write.details.ok).toBe(true);
      const corpus = mock.corpus();
      const [hit] = await corpus.search({ agentSessionKey: 'agent:alice:main', query: 'garden' }) as Array<{path: string}>;
      if (!hit) throw new Error('Missing garden event');
      expect(hit.path).toBeTruthy();
      expect(await corpus.search({ agentId: 'bob', query: 'garden' })).toEqual([]);
      expect(await corpus.get({ agentId: 'bob', lookup: hit.path })).toBeNull();
      expect((await mock.status({ agentId: 'bob' })).text).not.toContain('garden');
      expect((await mock.status({ sessionKey: 'agent:alice:main' })).text).toContain('garden');
      for (const ctx of [b, c]) {
        expect((await mock.tool('timeline_resolve', ctx).execute('2', { mode: 'read_only_fast' })).details.result?.episodes).toEqual([]);
        expect(JSON.stringify(await mock.hook('before_prompt_build')({ prompt: '现在' }, ctx))).not.toContain('garden');
      }
      await mock.hook('after_tool_call')({
        toolName: 'persona_rebuild_managed_profile',
        result: { ok: true, lifecycle_event: {
          protocol: 'persona_lifecycle_v2', action: 'rebuilt', workspace_dir: ws, agent_id: 'alice', base_environment: 'wrong',
        } },
      }, b);
      expect((await mock.status({ agentId: 'bob' })).text).not.toContain('wrong');
      expect((await mock.status({ agentId: 'alice' })).text).toContain('garden');
    } finally {
      fs.rmSync(ws, { recursive: true, force: true });
    }
  });

  it('requires a consistent scope and honors the selected greeting agent on a shared workspace', async () => {
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'her-rt-greeting-'));
    try {
      const mock = createMockPluginApi(ws, jest.fn());
      const greeting = { enabled: true, agentId: 'alice', userTimezone: 'UTC' };
      Object.assign(mock.api.pluginConfig!, { proactiveGreeting: greeting });
      Object.assign(mock.api.config.agents!, { entries: { alice: {}, bob: {} } });
      registerTimelineV3Plugin(mock.api);
      await expect(mock.status({})).rejects.toThrow('Missing Timeline agent');
      await expect(mock.status({ agentId: 'alice', sessionKey: 'agent:bob:main' })).rejects.toThrow('Conflicting');
      await expect(mock.status({ sessionKey: 'agent:bob:main', agentSessionKey: 'agent:alice:main' }))
        .rejects.toThrow('Conflicting');
      await expect(mock.status({ sessionKey: 'main', agentSessionKey: 'agent:alice:main' })).resolves.toHaveProperty('text');
      const received = mock.hook('message_received');
      await expect(received({ sessionKey: 'agent:alice:main', content: 'opt out' }, { sessionKey: 'agent:bob:main' }))
        .rejects.toThrow('Conflicting');
      await received({ sessionKey: 'agent:alice:main', from: 'owner', content: '不要主动联系我' }, {
        channelId: 'test', conversationId: 'owner', senderId: 'owner',
      });
      const preflight = mock.hook('heartbeat_prompt_contribution');
      const conflict = await preflight({ agentId: 'alice' }, { sessionKey: 'agent:bob:main' });
      expect(conflict).toMatchObject({ prependContext: expect.stringContaining('NO_REPLY') });
      const run = (agentId: string) => {
        const event = { agentId, sessionKey: 'agent:' + agentId + ':main' };
        return preflight(event, { ...event, trigger: 'heartbeat', channelId: 'test', chatId: 'owner' });
      };
      expect(await run('bob')).toBeUndefined();
      expect(await run('alice')).toEqual({ prependContext: expect.stringContaining('opted_out') });
      greeting.agentId = 'bob';
      expect(await run('bob')).toEqual({ prependContext: expect.stringContaining('missing_last_user_message') });
      greeting.agentId = '';
      expect(await run('bob')).toBeUndefined();
    } finally {
      fs.rmSync(ws, { recursive: true, force: true });
    }
  });

  it('J02/J06/J08/J09/J11 verifies private scope and reloads preferences without revision changes', async () => {
    const ws = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'her-rt-binding-')));
    const user = path.join(ws, 'USER.md');
    const inspect = jest.spyOn(require('node:fs') as typeof fs, 'lstatSync');
    const reads = () => inspect.mock.calls.filter(([file]) => path.resolve(String(file)) === user).length;
    jest.useFakeTimers({ now: new Date('2026-12-25T06:00:00Z') });
    try {
      const llm = jest.fn();
      const mock = createMockPluginApi(ws, llm);
      const greeting = { enabled: false, agentId: 'main', userTimezone: 'Asia/Shanghai' };
      Object.assign(mock.api.pluginConfig!, { proactiveGreeting: greeting });
      registerTimelineV3Plugin(mock.api);
      const received = mock.hook('message_received');
      const preflight = mock.hook('heartbeat_prompt_contribution');
      const event = { agentId: 'main', sessionKey: 'agent:main:cron:demo:run:1' };
      const target = { ...event, channelId: 'test', chatId: 'ann', trigger: 'heartbeat' };
      const route = { channelId: 'test', conversationId: 'ann', sessionKey: 'agent:main:main', senderId: 'ann' };
      const msg = { from: 'ann', senderId: 'ann', messageId: 'hello', content: 'hello', timestamp: Date.parse('2026-12-25T00:00:00Z') };
      const attempt = (patch: object = {}) => preflight(event, { ...target, ...patch });
      const entries = () => mock.store('timeline-engagement-v3').entries();
      const last = async () => (await entries())[0]?.value as EngagementStateV3;
      const snapshot = async () => (await last()).last_decision?.rule_snapshot;
      const decline = { prependContext: expect.stringContaining('NO_REPLY') };

      for (const bad of [
        {}, { ...route, sessionKey: 'agent:main:test:group:id' }, { ...route, senderId: 'bob' },
        { ...route, conversationId: 'channel:room' }, { ...route, workspaceDir: path.join(ws, 'other') },
        { ...route, isGroup: true }, { ...route, senderIsOwner: false },
      ]) await received({ ...msg, content: '今天不要主动联系我' }, bad);
      for (const metadata of [{ isGroup: true }, { guildId: 'guild' }, { isForwarded: true }]) {
        await received({ ...msg, metadata }, route);
      }
      expect(await entries()).toHaveLength(0);
      await received(msg, route);
      expect(await attempt()).toBeUndefined();
      await mock.hook('before_prompt_build')({ prompt: '你现在在做什么？' }, route);
      await mock.tool('timeline_resolve', route).execute('read', { mode: 'read_only_fast' });
      await mock.hook('agent_end')({ success: true, messages: [] }, route);
      greeting.enabled = true;
      for (const patch of [
        { trigger: 'user' }, { inputProvenance: { kind: 'inter_session' } }, { turnTainted: true },
        { chatId: 'bob' }, { chatId: 'group:ann' }, { senderId: 'bob' }, { workspaceDir: path.join(ws, 'other') },
        { sessionKey: 'agent:main:test:group:room' }, { sessionKey: 'agent:main:main' }, { chatId: undefined },
      ]) expect(await attempt(patch)).toMatchObject(decline);
      expect(reads()).toBe(0);
      expect(await attempt()).toMatchObject(decline);
      expect(await snapshot()).toMatchObject({ requiredIdleHours: 7, closenessPreference: 'respectful' });
      expect(reads()).toBe(1);

      fs.mkdirSync(path.join(ws, 'persona'));
      const profile = path.join(ws, 'persona', 'PERSONA_PROFILE.md');
      const legacy = '# PERSONA_PROFILE\n## Meta\n- schema_version: 1.0\n## Soul\n- closeness_preference: proactive\n';
      fs.writeFileSync(profile, legacy);
      expect(await attempt()).toMatchObject({ prependContext: expect.stringContaining('closeness: proactive') });
      await mock.hook('message_sent')({
        to: 'ann', success: false, sessionKey: event.sessionKey, messageId: 'failed',
      }, { channelId: 'test', sessionKey: event.sessionKey });
      expect((await last()).pending_proactive_send).toBe(false);
      const header = '- Support reception mode:\n';
      for (const field of ['pacing: fast', 'version: 2', 'closeness_preference: bad', 'version: 1\n  - version: 1']) {
        fs.writeFileSync(user, header + '  - ' + field);
        expect(await attempt()).toMatchObject(decline);
        expect(await snapshot()).toMatchObject({ requiredIdleHours: 7, closenessPreference: 'respectful' });
      }
      const updated = header + '  - closeness_preference: reserved\n- Notes: PRIVATE_MARKER';
      fs.writeFileSync(path.join(ws, 'replacement'), updated);
      fs.renameSync(path.join(ws, 'replacement'), user);
      expect(await attempt()).toMatchObject(decline);
      expect(await snapshot()).toMatchObject({ requiredIdleHours: 10.5, requiredMinIntervalHours: 36 });
      expect(fs.readFileSync(profile, 'utf8')).toBe(legacy);
      expect(fs.readFileSync(user, 'utf8')).toBe(updated);
      fs.unlinkSync(user);
      fs.mkdirSync(user);
      expect(await attempt()).toMatchObject({ prependContext: expect.stringContaining('state_unavailable') });
      fs.rmdirSync(user);
      expect(await attempt()).toMatchObject({ prependContext: expect.stringContaining('closeness: proactive') });
      expect(JSON.stringify([await entries(), mock.api.logger])).not.toContain('PRIVATE_MARKER');
      expect(llm).not.toHaveBeenCalled();
    } finally {
      inspect.mockRestore();
      jest.useRealTimers();
      fs.rmSync(ws, { recursive: true, force: true });
    }
  });

  it('J05/J13 rejects unknown tool results and seeds a successful revision just once on replay', async () => {
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'her-rt-lifecycle-'));
    try {
      const mock = createMockPluginApi(ws, jest.fn());
      registerTimelineV3Plugin(mock.api);
      const tool = mock.hook('after_tool_call');
      const result = { details: { ok: true, lifecycle_event: {
        protocol: 'persona_lifecycle_v2', action: 'initialized', revision: 1,
        workspace_dir: ws, agent_id: 'main', base_environment: 'lifecycle-marker',
      } } };
      const invoke = (toolName: string) => tool({ toolName, result }, { agentId: 'main', workspaceDir: ws });
      await invoke('unknown_tool');
      await invoke('persona_rebuild_managed_profile');
      expect(await mock.corpus().search({ query: 'lifecycle-marker' })).toEqual([]);
      const commit = () => invoke('persona_commit_initialization');
      await Promise.all([commit(), commit()]);
      await commit();
      expect(await mock.corpus().search({ query: 'lifecycle-marker' })).toHaveLength(1);
      expect(mock.api.logger?.warn).not.toHaveBeenCalled();
    } finally {
      fs.rmSync(ws, { recursive: true, force: true });
    }
  });

  it('never extracts legacy persona on fast reads or structured writes and reuses a warm cache on hooks', async () => {
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'her-rt-legacy-'));
    try {
      fs.writeFileSync(path.join(ws, 'SOUL.md'), 'Lives in Kyoto.');
      const complete = jest.fn(async ({ purpose }) => ({
        text: purpose === 'timeline-legacy-persona-extract'
          ? JSON.stringify({ schema_version: '1.0', identity: { home_city: 'Kyoto' } })
          : '{"action":"return_empty"}',
      }));
      const mock = createMockPluginApi(ws, complete);
      registerTimelineV3Plugin(mock.api);
      const resolve = mock.tool('timeline_resolve', { workspaceDir: ws });
      const transition = mock.tool('timeline_transition', { workspaceDir: ws });
      const lookup = jest.spyOn(mock.store(PERSONA_CACHE_NAMESPACE), 'lookup');
      expect((await resolve.execute('1', { mode: 'read_only_fast' })).details.ok).toBe(true);
      expect((await transition.execute('2', { location: 'home', action: 'read' })).details.ok).toBe(true);
      expect((await resolve.execute('3', { query: '现在' })).details.ok).toBe(true);
      expect(complete).not.toHaveBeenCalled();
      expect(lookup).toHaveBeenCalledTimes(3);
      const cold = await resolve.execute('4', { query: '去年去了哪里', trace: true });
      expect(cold.details).toMatchObject({ resolution_summary: { llm_calls: 2 }, trace: { llm_calls: 2 } });
      lookup.mockClear();
      const warm = await resolve.execute('5', { query: '去年去了哪里' });
      expect(lookup).toHaveBeenCalledTimes(1);
      expect(warm.details).toMatchObject({ resolution_summary: { llm_calls: 1 } });
      expect(complete.mock.calls.filter(([p]) => p.purpose === 'timeline-legacy-persona-extract')).toHaveLength(1);
      complete.mockClear();
      const prompt = await mock.hook('before_prompt_build')({ prompt: '现在' }, { workspaceDir: ws });
      expect(JSON.stringify(prompt)).toContain('Kyoto');
      expect(complete).not.toHaveBeenCalled();
    } finally {
      fs.rmSync(ws, { recursive: true, force: true });
    }
  });

  it('registers 2 tools, 6 typed hooks, memory supplements, session extension, and /timeline command', async () => {
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'her-rt-'));
    try {
      // Write legacy SOUL.md without PERSONA_PROFILE.md to verify before_prompt_build NEVER calls LLM
      fs.writeFileSync(path.join(ws, 'SOUL.md'), '# Soul\nGentle companion.', 'utf8');
      const llmComplete = jest.fn(async () => ({ text: '{"has_new_event":false}' }));
      const mock = createMockPluginApi(ws, llmComplete);

      registerTimelineV3Plugin(mock.api);

      expect(mock.tools).toHaveLength(2);
      expect([...mock.hooks.keys()].sort()).toEqual([
        'after_tool_call',
        'agent_end',
        'before_prompt_build',
        'heartbeat_prompt_contribution',
        'message_received',
        'message_sent',
      ]);
      expect(mock.memoryPromptSupplements).toHaveLength(1);
      expect(mock.memoryCorpusSupplements).toHaveLength(1);
      expect(mock.sessionExtensions.map((e) => e.namespace)).toEqual(['timeline_active']);
      expect(mock.commands.map((c) => c.name)).toEqual(['timeline']);

      // before_prompt_build must be strictly zero-LLM even when only legacy SOUL.md exists
      const bpb = mock.hook('before_prompt_build');
      const bpbRes = (await bpb({ prompt: '你在干嘛', messages: [] }, { workspaceDir: ws })) as {
        prependSystemContext?: string;
        prependContext?: string;
      };
      expect(bpbRes.prependSystemContext).toContain('[TIMELINE_V3_GUIDANCE]');
      expect(bpbRes.prependSystemContext).toContain('静默背景原则');
      expect(bpbRes.prependContext).toContain('[TIMELINE_V3_CONTEXT]');
      expect(llmComplete).not.toHaveBeenCalled();

      // Casual greeting must NOT inject prependContext (prevents over-eager scene disclosure)
      const greetRes = (await bpb({ prompt: '哈喽', messages: [] }, { workspaceDir: ws })) as {
        prependSystemContext?: string;
        prependContext?: string;
      };
      expect(greetRes.prependSystemContext).toContain('静默背景原则');
      expect(greetRes.prependContext).toBeUndefined();

      // Zero-LLM /timeline command
      const cmdRes = await mock.status();
      expect(JSON.parse(cmdRes.text).version).toBe('3.0.0');
      expect(llmComplete).not.toHaveBeenCalled();

      // resolveWorkspaceDir normalizes consistently across hooks even without ctx.workspaceDir
      expect(resolveWorkspaceDir(mock.api, {})).toBe(path.resolve(ws));
      expect(resolveWorkspaceDir(mock.api, { workspaceDir: `${ws}${path.sep}.` })).toBe(path.resolve(ws));
    } finally {
      fs.rmSync(ws, { recursive: true, force: true });
    }
  });

  it('skips persona runs even in code mode, resumes extraction next turn and redacts errors', async () => {
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'her-rt-turn-'));
    try {
      const complete = jest.fn(async () => { throw new Error('429 PRIVATE_PROVIDER_DETAIL'); });
      const mock = createMockPluginApi(ws, complete);
      registerTimelineV3Plugin(mock.api);
      const ctx = { workspaceDir: ws, sessionKey: 'agent:main:chat' };
      const end = mock.hook('agent_end');
      const reply = { role: 'assistant', content: '好，继续。' };
      await mock.hook('after_tool_call')({ toolName: 'persona_interview_advance', runId: 'one' }, ctx);
      await end({ runId: 'one', success: true, messages: [reply] }, ctx);
      for (const toolName of ['image_generate', 'timeline_resolve', 'timeline_transition']) {
        await mock.hook('after_tool_call')({ toolName, runId: toolName }, ctx);
        await end({ runId: toolName, success: true, messages: [reply] }, ctx);
      }
      const nested = { role: 'custom', customType: 'openclaw.nested-tool.v1', details: { toolName: 'persona_rebuild_managed_profile' } };
      await end({ success: true, messages: [nested, reply] }, ctx);
      await end({ success: true, messages: [{ role: 'toolResult', toolName: 'persona_commit_initialization' }, reply] }, ctx);
      expect(complete).not.toHaveBeenCalled();
      await end({ success: true, messages: [nested, { role: 'user', content: '今天呢？' }, reply] }, ctx);
      expect(complete).toHaveBeenCalledTimes(1);
      expect(mock.api.logger.warn).toHaveBeenCalledWith('Timeline background extraction failed: rate_limit');
    } finally {
      fs.rmSync(ws, { recursive: true, force: true });
    }
  });

  it('serializes concurrent agent_end extractions for the same session via KeyedAsyncQueue (TC-07.5)', async () => {
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'her-rt-queue-'));
    try {
      fs.mkdirSync(path.join(ws, 'persona'), { recursive: true });
      fs.writeFileSync(path.join(ws, 'persona', 'PERSONA_PROFILE.md'), '# PERSONA_PROFILE\n## Meta\n- schema_version: 1.0\n- home_city: 上海\n', 'utf8');

      const order: string[] = [];
      let call = 0;
      const llmComplete = jest.fn(async () => {
        const idx = ++call;
        order.push(`start-${idx}`);
        await new Promise((r) => setTimeout(r, idx === 1 ? 60 : 10));
        order.push(`end-${idx}`);
        return { text: '{"has_new_event":false}' };
      });

      const mock = createMockPluginApi(ws, llmComplete);
      registerTimelineV3Plugin(mock.api);
      const agentEnd = mock.hook('agent_end');

      await Promise.all([
        agentEnd({ success: true, messages: [{ role: 'assistant', content: '第一句' }] }, { workspaceDir: ws, sessionKey: 's-1' }),
        agentEnd({ success: true, messages: [{ role: 'assistant', content: '第二句' }] }, { workspaceDir: ws, sessionKey: 's-1' }),
      ]);

      expect(order).toEqual(['start-1', 'end-1', 'start-2', 'end-2']);
    } finally {
      fs.rmSync(ws, { recursive: true, force: true });
    }
  });

  it('wires memory corpus supplement, after_tool_call lifecycle hook, disabled prompt context, array user messages, and failed agent_end skip', async () => {
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'her-rt-wired-'));
    try {
      const llmComplete = jest.fn(async () => ({ text: '{"has_new_event":false}' }));
      const mock = createMockPluginApi(ws, llmComplete);
      registerTimelineV3Plugin(mock.api);

      // 1. Trigger after_tool_call lifecycle hook -> seeds active event visible in corpus supplement & /timeline
      const afterToolCall = mock.hook('after_tool_call');
      await afterToolCall(
        {
          toolName: 'persona_commit_initialization',
          result: {
            details: {
              ok: true,
              lifecycle_event: {
                protocol: 'persona_lifecycle_v2',
                action: 'initialized',
                workspace_dir: ws,
                home_city: 'Hangzhou',
                home_timezone: 'Asia/Shanghai',
                base_environment: '西湖边采光公寓',
                default_home_style: '米白棉麻居家服',
              },
            },
          },
        },
        { workspaceDir: ws },
      );

      const corpus = mock.corpus();
      const searchHits = (await corpus.search({ query: '西湖边' })) as Array<{ id: string; path: string }>;
      expect(searchHits).toHaveLength(1);
      const firstHit = required(searchHits[0], 'West Lake event');
      const fetched = (await corpus.get({ lookup: firstHit.path })) as { id: string; content: string } | null;
      expect(fetched?.id).toBe(firstHit.id);
      expect(fetched?.content).toContain('西湖边采光公寓');
      expect(await corpus.get({ lookup: 'timeline/does-not-exist' })).toBeNull();

      // 2. before_prompt_build extracts user prompt from array content blocks when event.prompt is omitted
      const bpb = mock.hook('before_prompt_build');
      const fromBlocks = (await bpb(
        { messages: [{ role: 'user', content: [{ type: 'text', text: '你现在在干嘛？' }] }] },
        { workspaceDir: ws },
      )) as { prependContext?: string };
      expect(fromBlocks.prependContext).toContain('[TIMELINE_ACTIVE_SCENE]');
      expect(fromBlocks.prependContext).toContain('西湖边采光公寓');

      // 3. agent_end skips extraction when success === false
      const agentEnd = mock.hook('agent_end');
      await agentEnd({ success: false, messages: [{ role: 'assistant', content: '刚去公园了' }] }, { workspaceDir: ws });
      expect(llmComplete).not.toHaveBeenCalled();

      // 4. enablePromptTimelineContext: false disables before_prompt_build injection
      const disabledMock = createMockPluginApi(ws, llmComplete);
      disabledMock.api.pluginConfig = { enablePromptTimelineContext: false };
      registerTimelineV3Plugin(disabledMock.api);
      expect(await disabledMock.hook('before_prompt_build')({ prompt: '你在干嘛', messages: [] }, { workspaceDir: ws })).toBeUndefined();
    } finally {
      fs.rmSync(ws, { recursive: true, force: true });
    }
  });
});
