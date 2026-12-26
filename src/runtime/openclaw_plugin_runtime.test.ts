import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import type { OpenClawPluginApi } from 'openclaw/plugin-sdk/core';

jest.mock('openclaw/plugin-sdk/core', () => ({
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

import { createInMemoryKeyedStoreV2 } from '../storage/keyed_store_adapter';
import { registerTimelineV3Plugin, resolveWorkspaceDir } from './openclaw_plugin_runtime';

function createMockPluginApi(workspaceDir: string, llmComplete: jest.Mock) {
  const stores = new Map<string, ReturnType<typeof createInMemoryKeyedStoreV2>>();
  const tools: Array<(...args: unknown[]) => unknown> = [];
  const hooks = new Map<string, (...args: unknown[]) => Promise<unknown>>();
  const commands: Array<{ name: string; handler: () => Promise<{ text: string }> }> = [];
  const memoryPromptSupplements: Array<() => string[]> = [];
  const memoryCorpusSupplements: Array<{ search: (p: { query: string }) => Promise<unknown[]>; get: (p: { lookup: string }) => Promise<unknown> }> = [];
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

  return { api, tools, hooks, commands, memoryPromptSupplements, memoryCorpusSupplements, sessionExtensions };
}

describe('openclaw_plugin_runtime v3 (TC-07.5 / TC-12.1)', () => {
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
      const bpb = mock.hooks.get('before_prompt_build')!;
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
      const cmdRes = await mock.commands[0].handler();
      expect(JSON.parse(cmdRes.text).version).toBe('3.0.0');
      expect(llmComplete).not.toHaveBeenCalled();

      // resolveWorkspaceDir normalizes consistently across hooks even without ctx.workspaceDir
      expect(resolveWorkspaceDir(mock.api, {})).toBe(path.resolve(ws));
      expect(resolveWorkspaceDir(mock.api, { workspaceDir: `${ws}${path.sep}.` })).toBe(path.resolve(ws));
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
      const agentEnd = mock.hooks.get('agent_end')!;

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
      const afterToolCall = mock.hooks.get('after_tool_call')!;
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

      const corpus = mock.memoryCorpusSupplements[0];
      const searchHits = (await corpus.search({ query: '西湖边' })) as Array<{ id: string; path: string }>;
      expect(searchHits).toHaveLength(1);
      const fetched = (await corpus.get({ lookup: searchHits[0].path })) as { id: string; content: string } | null;
      expect(fetched?.id).toBe(searchHits[0].id);
      expect(fetched?.content).toContain('西湖边采光公寓');
      expect(await corpus.get({ lookup: 'timeline/does-not-exist' })).toBeNull();

      // 2. before_prompt_build extracts user prompt from array content blocks when event.prompt is omitted
      const bpb = mock.hooks.get('before_prompt_build')!;
      const fromBlocks = (await bpb(
        { messages: [{ role: 'user', content: [{ type: 'text', text: '你现在在干嘛？' }] }] },
        { workspaceDir: ws },
      )) as { prependContext?: string };
      expect(fromBlocks.prependContext).toContain('[TIMELINE_ACTIVE_SCENE]');
      expect(fromBlocks.prependContext).toContain('西湖边采光公寓');

      // 3. agent_end skips extraction when success === false
      const agentEnd = mock.hooks.get('agent_end')!;
      await agentEnd({ success: false, messages: [{ role: 'assistant', content: '刚去公园了' }] }, { workspaceDir: ws });
      expect(llmComplete).not.toHaveBeenCalled();

      // 4. enablePromptTimelineContext: false disables before_prompt_build injection
      const disabledMock = createMockPluginApi(ws, llmComplete);
      disabledMock.api.pluginConfig = { enablePromptTimelineContext: false };
      registerTimelineV3Plugin(disabledMock.api);
      expect(await disabledMock.hooks.get('before_prompt_build')!({ prompt: '你在干嘛', messages: [] }, { workspaceDir: ws })).toBeUndefined();
    } finally {
      fs.rmSync(ws, { recursive: true, force: true });
    }
  });
});
