import type { OpenClawPluginApi } from 'openclaw/plugin-sdk/core';
import type { TimelineRow } from '../../timeline-operation-api';
import { registerTimelinePlugin } from '../runtime/openclaw_plugin_runtime';
import { privateInvocation } from '../runtime/scene_provider_protocol';
import { createInMemoryKeyedStoreV2 } from './in_memory_keyed_store';

type Input = Record<string, unknown>;
type Response = { content: { text: string }[]; details: Input };
type Factory = { create(ctx: Input): { execute(id: string, args: Input, signal?: AbortSignal): Promise<Response> } | null };
type Hook = (event: Input, ctx: Input) => unknown;
type Command = { handler(ctx: Input): Promise<{ text: string }> };

export function fakeHost(config: Input = {}, workspaceDir = process.cwd(),
  backend = createInMemoryKeyedStoreV2<TimelineRow>()) {
  let configured = workspaceDir;
  const tools = new Map<string, Factory>();
  const hooks = new Map<string, Hook[]>();
  const model = jest.fn();
  const warn = jest.fn();
  const open = jest.fn(() => backend);
  let command: Command;
  const disposal: (() => void)[] = [];
  registerTimelinePlugin({
    registerTool(tool: Factory, opts: { name: string }) { tools.set(opts.name, tool); },
    on(name: string, fn: Hook) { hooks.set(name, [...(hooks.get(name) ?? []), fn]); },
    registerCommand(c: Command) { command = c; },
    lifecycle: { registerRuntimeLifecycle(opts: { dispose: () => void }) { disposal.push(opts.dispose); } },
    config: {}, pluginConfig: config, logger: { warn },
    runtime: {
      state: { openKeyedStoreV2: open },
      llm: { complete: model },
      agent: { resolveAgentWorkspaceDir: () => configured },
    },
  } as unknown as OpenClawPluginApi);
  const base = { agentId: 'demo', sessionKey: 'agent:demo:main', sessionId: 'sid' };
  const ctx = {
    ...base, workspaceDir, requesterSenderId: 'self', senderIsOwner: true, messageChannel: 'webchat',
    runId: 'run', assertInvocationCurrent() {}, assertInputCommitAllowed() {},
  };
  const invoke = (name: string, args: Input, id: string, overrides: Input, signal?: AbortSignal) =>
    tools.get(name)!.create({ ...ctx, ...overrides })?.execute(id, args, signal) ??
    Promise.resolve<Response>({ details: { ok: false, code: 'private_owner_required', hidden: true }, content: [] });
  async function hook(name: string, event: Input = {}, overrides: Input = {}) {
    const results = [];
    for (const fn of hooks.get(name) ?? []) {
      results.push(await fn(event, { ...base, workspaceDir, runId: 'run', channel: 'webchat',
        trigger: 'user', requesterDeviceId: 'device', senderId: 'self', chatId: base.sessionKey, ...overrides }));
    }
    return results;
  }
  return {
    rebind: (dir: string) => { configured = dir; }, ctx, backend, tools, hooks, model, open, warn, hook, invoke, scope: privateInvocation(ctx),
    resolve: (args: Input = {}, overrides: Input = {}, signal?: AbortSignal) =>
      invoke('timeline_resolve', args, 'read', overrides, signal),
    write: (baseRevision = 0, action = '試著換上新外套', overrides: Input = {}, id = 'write-' + baseRevision) =>
      invoke('timeline_transition', { baseRevision, action }, id, overrides),
    command: (args = '', overrides: Input = {}) => command.handler({
      ...base, args, senderId: 'self', channel: 'webchat', isAuthorizedSender: true,
      senderIsOwner: true, assertOwnerCurrent() {}, ...overrides,
    }),
    dispose: () => disposal.forEach(fn => fn()),
  };
}
