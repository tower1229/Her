import * as fs from 'node:fs';
import * as path from 'node:path';
import type { OpenClawPluginApi, OpenClawPluginToolContext } from 'openclaw/plugin-sdk/core';
import { TIMELINE_PLUGIN_ID } from '../plugin_metadata';
import { timelineResolve } from '../tools/timeline_resolve';
import type { TimelineTransitionOutput } from '../tools/timeline_transition';
import { resolveWorkspaceDir, type TimelineRuntime } from './timeline_scope';

export const SCENE_PROVIDER_SYMBOL = Symbol.for('openclaw.ecosystem.scene-provider.v1');
const TICKET_TTL_MS = 30_000;
const MAX_TRANSITIONS = 512;
const MAX_TICKETS = 256;

export interface SceneLookup {
  query: string;
  mode: 'read_only_fast' | 'read_only';
}

export interface SceneReadRequest {
  toolCallId: string;
  runId?: string;
  agentId: string;
  sessionKey: string;
  workspaceDir: string;
  lookup: SceneLookup;
}

export type SceneReadResponse =
  | { ok: true; resolved: unknown; expectedEventId?: string }
  | { ok: false; code: string; message: string };

export interface SceneProviderV1 {
  readonly version: 1;
  readonly pluginId: string;
  matchesScope(workspaceRealPath: string, agentId: string): boolean;
  readScene(request: SceneReadRequest): Promise<SceneReadResponse>;
}

interface AuthorizationTicket {
  toolCallId: string;
  runId?: string;
  agentId: string;
  sessionKey: string;
  workspaceDir: string;
  workspaceRealPath: string;
  transitionState: string | null | undefined;
  expiresAt: number;
}

export function normalizeWorkspaceScope(dir: string): string {
  let resolved: string;
  try {
    resolved = fs.realpathSync.native(dir);
  } catch {
    resolved = path.resolve(dir);
  }
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function getRegistry(): Map<symbol, SceneProviderV1> {
  const holder = globalThis as Record<PropertyKey, unknown>;
  const existing = holder[SCENE_PROVIDER_SYMBOL];
  if (existing instanceof Map) {
    return existing as Map<symbol, SceneProviderV1>;
  }
  const created = new Map<symbol, SceneProviderV1>();
  holder[SCENE_PROVIDER_SYMBOL] = created;
  return created;
}

function registerProvider(provider: SceneProviderV1): () => void {
  const registry = getRegistry();
  const token = Symbol(provider.pluginId);
  registry.set(token, provider);
  let disposed = false;
  return () => {
    if (disposed) return;
    disposed = true;
    registry.delete(token);
  };
}

function setBounded<K, V>(map: Map<K, V>, key: K, value: V, limit: number): void {
  map.delete(key);
  map.set(key, value);
  if (map.size > limit) {
    const oldest = map.keys().next().value;
    if (oldest !== undefined) map.delete(oldest);
  }
}

export interface SceneProviderBridge {
  recordTransition(ctx: OpenClawPluginToolContext, result: TimelineTransitionOutput): void;
  dispose(): void;
}

/**
 * Exposes Her's read-only scene lookup to co-installed plugins via the in-process
 * SceneProvider v1 protocol without vendoring camera code or exposing timeline writes.
 * Every read requires and consumes a single-use ticket issued by before_tool_call.
 */
export function createSceneProviderBridge(
  api: OpenClawPluginApi,
  runtime: TimelineRuntime,
  now: () => number = () => Date.now(),
): SceneProviderBridge {
  const transitions = new Map<string, string | null>();
  const tickets = new Map<string, AuthorizationTicket>();

  const pruneExpiredTickets = (currentMs: number): void => {
    for (const [id, ticket] of tickets) {
      if (ticket.expiresAt <= currentMs) {
        tickets.delete(id);
      }
    }
  };

  const clearRun = (runId?: string): void => {
    if (!runId) return;
    transitions.delete(runId);
    for (const [id, ticket] of tickets) {
      if (ticket.runId === runId) {
        tickets.delete(id);
      }
    }
  };

  const unregisterProvider = registerProvider({
    version: 1,
    pluginId: TIMELINE_PLUGIN_ID,
    matchesScope(workspaceRealPath: string, agentId: string): boolean {
      try {
        const expected = normalizeWorkspaceScope(resolveWorkspaceDir(api, { agentId }));
        return expected === normalizeWorkspaceScope(workspaceRealPath);
      } catch {
        return false;
      }
    },
    async readScene(request: SceneReadRequest): Promise<SceneReadResponse> {
      const currentMs = now();
      pruneExpiredTickets(currentMs);
      const ticket = tickets.get(request.toolCallId);
      if (ticket) tickets.delete(request.toolCallId);
      if (
        !ticket
        || ticket.expiresAt <= currentMs
        || ticket.agentId !== request.agentId
        || ticket.sessionKey !== request.sessionKey
        || ticket.workspaceRealPath !== normalizeWorkspaceScope(request.workspaceDir)
        || (ticket.runId && request.runId && ticket.runId !== request.runId)
      ) {
        return {
          ok: false,
          code: 'SCENE_UNAUTHORIZED',
          message: '无法确认本次拍照请求的会话授权。',
        };
      }

      const currentTransition = ticket.runId && transitions.has(ticket.runId)
        ? transitions.get(ticket.runId)
        : ticket.transitionState;
      if (currentTransition === null) {
        return {
          ok: false,
          code: 'TRANSITION_FAILED',
          message: '现场变更失败，未拍摄。',
        };
      }

      try {
        const scope = runtime.scope({
          agentId: ticket.agentId,
          sessionKey: ticket.sessionKey,
          workspaceDir: ticket.workspaceDir,
        });
        const resolved = await timelineResolve(request.lookup, {
          ...scope,
          photoHistory: request.lookup.mode === 'read_only',
        });
        if (resolved.error) {
          return { ok: false, code: 'HISTORY_UNCLEAR', message: resolved.error.message };
        }
        return {
          ok: true,
          resolved,
          expectedEventId: request.lookup.mode === 'read_only_fast' && typeof currentTransition === 'string'
            ? currentTransition
            : undefined,
        };
      } catch {
        return { ok: false, code: 'SCENE_UNAVAILABLE', message: '暂时无法读取当前时间线场景。' };
      }
    },
  });

  const dispose = (): void => {
    unregisterProvider();
    tickets.clear();
    transitions.clear();
  };

  api.on(
    'before_tool_call',
    (event, ctx) => {
      const toolCallId = event.toolCallId ?? ctx.toolCallId;
      const agentId = ctx.agentId;
      const sessionKey = ctx.sessionKey;
      if (!toolCallId || !agentId || !sessionKey) return;
      try {
        const workspaceDir = resolveWorkspaceDir(api, { agentId, sessionKey });
        const workspaceRealPath = normalizeWorkspaceScope(workspaceDir);
        const runId = event.runId ?? ctx.runId;
        const currentMs = now();
        pruneExpiredTickets(currentMs);
        setBounded(
          tickets,
          toolCallId,
          {
            toolCallId,
            runId,
            agentId,
            sessionKey,
            workspaceDir,
            workspaceRealPath,
            transitionState: runId ? transitions.get(runId) : undefined,
            expiresAt: currentMs + TICKET_TTL_MS,
          },
          MAX_TICKETS,
        );
      } catch {
        // Leave no ticket when agent/workspace resolution fails so readScene fails closed.
      }
    },
    { matcher: ['stella_selfie'] },
  );

  api.on('agent_end', (event, ctx) => {
    clearRun(event.runId || ctx.runId);
  });

  api.on('gateway_stop', () => {
    dispose();
  });

  if (typeof api.lifecycle?.registerRuntimeLifecycle === 'function') {
    api.lifecycle.registerRuntimeLifecycle({
      id: 'timeline-scene-provider',
      dispose: () => dispose(),
    });
  }

  return {
    recordTransition(ctx: OpenClawPluginToolContext, result: TimelineTransitionOutput) {
      if (!ctx.runId) return;
      setBounded(transitions, ctx.runId, result.transition?.event_id ?? null, MAX_TRANSITIONS);
    },
    dispose,
  };
}
