import { realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Scene } from '../lib/types';
import type { OpenClawPluginToolContext } from 'openclaw/plugin-sdk/core';

export type SceneInvocation = {
  agentId: string; sessionKey: string; sessionId: string; runId: string;
  workspace: string; sender: string; channel: string; account: string;
};
export function normalizeWorkspace(dir: string) {
  const real = realpathSync.native(resolve(dir));
  return process.platform === 'win32' ? real.toLowerCase() : real;
}

// A forwarded or queued route cannot inherit the sender's private turn.
export function sameExternalInput(ctx: Pick<OpenClawPluginToolContext, 'inputProvenance' | 'sessionKey' | 'sessionId'>, channel?: string) {
  const source = ctx.inputProvenance;
  return !source || (source.kind === 'external_user' && !source.jobId && !source.sourceTool && !source.sourceRole &&
    !source.sourceRelation && !source.internalPluginId && (!source.sourceSessionKey || source.sourceSessionKey === ctx.sessionKey) &&
    (!source.originSessionId || source.originSessionId === ctx.sessionId) &&
    (!source.sourceChannel || source.sourceChannel === channel));
}

function matchingDelivery(ctx: OpenClawPluginToolContext) {
  const route = ctx.deliveryContext;
  if (!route) return true;
  if (route.threadId != null || route.deliveryIntent || (route.channel && route.channel !== ctx.messageChannel) ||
      (route.accountId && route.accountId !== (ctx.agentAccountId || 'default'))) return false;
  if (!route.to || route.to === ctx.requesterSenderId || route.to === ctx.sessionKey) return true;
  return ctx.messageChannel === 'webchat' && (route.to === 'webchat' ||
    (route.to === 'dashboard' && ctx.sessionKey?.startsWith('agent:' + ctx.agentId + ':dashboard:')));
}

export function privateWebChat(agent: string, sessionKey: string, channel?: string) {
  return channel === 'webchat' && (sessionKey === 'agent:' + agent + ':main' ||
    (sessionKey.startsWith('agent:' + agent + ':') && /^dashboard:[0-9a-f-]+$/i.test(sessionKey.slice(('agent:' + agent + ':').length))));
}

export function privateRoute(agent: string, sessionKey: string, channel: string, sender?: string, account?: string) {
  const prefix = 'agent:' + agent + ':';
  if (!sessionKey.startsWith(prefix)) return false;
  const route = sessionKey.slice(prefix.length);
  if (route === 'main' || privateWebChat(agent, sessionKey, channel)) return true;
  const direct = /^(?:([^:]+):(?:([^:]+):)?)?direct:([^:]+)$/.exec(route);
  return !!direct && (!sender || direct[3] === sender) && (!direct[1] || direct[1] === channel) &&
    (!direct[2] || direct[2] === (account || 'default'));
}

// Tool catalogs can be built before a live requester or audience is bound.
export function supportedContext(ctx: OpenClawPluginToolContext) {
  const { agentId, messageChannel, sessionKey, memoryAudience } = ctx;
  if (ctx.senderIsOwner === false || ctx.backgroundRun || ctx.memoryFlush || ctx.sandboxed ||
      !sameExternalInput(ctx, messageChannel) || !matchingDelivery(ctx)) return false;
  if (memoryAudience && (memoryAudience.kind !== 'owner-private' || (agentId && memoryAudience.agentId !== agentId))) return false;
  if (messageChannel && messageChannel !== 'webchat' && !memoryAudience && ctx.runId) return false;
  return !(agentId && sessionKey && messageChannel) ||
    privateRoute(agentId, sessionKey, messageChannel, ctx.requesterSenderId, ctx.agentAccountId);
}

export function privateInvocation(ctx: OpenClawPluginToolContext, signal?: AbortSignal): SceneInvocation {
  const { agentId, sessionKey, sessionId, runId, workspaceDir, requesterSenderId, messageChannel, memoryAudience } = ctx;
  if (signal?.aborted || !ctx.assertInvocationCurrent || !agentId || !sessionId || !runId ||
      !requesterSenderId || !messageChannel || !workspaceDir || !sessionKey?.startsWith('agent:' + agentId + ':') ||
      ctx.senderIsOwner !== true || !supportedContext(ctx)) throw new Error('Private invocation required');
  ctx.assertInvocationCurrent();
  if (memoryAudience) {
    if (memoryAudience.kind !== 'owner-private' || memoryAudience.agentId !== agentId || !ctx.assertMemoryAudienceCurrent) {
      throw new Error('Owner-only audience required');
    }
    ctx.assertMemoryAudienceCurrent();
  } else {
    if (!privateWebChat(agentId, sessionKey, messageChannel)) throw new Error('Unverified private session');
  }
  return { agentId, sessionKey, sessionId, runId, workspace: normalizeWorkspace(workspaceDir),
    sender: requesterSenderId, channel: messageChannel, account: ctx.agentAccountId ?? '' };
}

export const PUBLISHED_SCENES = Symbol.for('openclaw.ecosystem.published-scenes.v1');

export interface PublishedSceneSource {
  readonly readTool?: string;
  resolvePublished(ref: string, invocation: SceneInvocation): Promise<
    { ok: true; kind: 'current' | 'history'; scene: Scene } | { ok: false; code: 'expired' | 'changed' | 'unavailable' }
  >;
}
