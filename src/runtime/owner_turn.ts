import type { OpenClawPluginApi, OpenClawPluginToolContext } from 'openclaw/plugin-sdk/core';
import { normalizeWorkspace, privateRoute, privateWebChat, sameExternalInput, supportedContext } from './scene_provider_protocol';

declare const on: OpenClawPluginApi['on'];
type Prompt = Parameters<Parameters<typeof on<'before_prompt_build'>>[1]>[1];

function identity(ctx: Pick<Prompt, 'agentId' | 'sessionId' | 'sessionKey' | 'workspaceDir'>,
  sender?: string, account?: string) {
  if (!sender || !ctx.agentId || !ctx.sessionId || !ctx.sessionKey || !ctx.workspaceDir) return;
  return JSON.stringify([ctx.agentId, ctx.sessionId, ctx.sessionKey, normalizeWorkspace(ctx.workspaceDir), sender, account || 'default']);
}

export function privateTurns(api: OpenClawPluginApi, config: Record<string, unknown>) {
  const owners = new Map<string, string | false>();
  api.on('agent_end', (event, ctx) => { owners.delete(ctx.runId ?? event.runId ?? ''); });
  function observe(ctx: OpenClawPluginToolContext) {
    if (!ctx.runId || ctx.senderIsOwner === undefined) return;
    const key = ctx.senderIsOwner && supportedContext(ctx) && identity(ctx, ctx.requesterSenderId, ctx.agentAccountId);
    if (key === undefined) return;
    const prior = owners.get(ctx.runId);
    if (owners.size >= 128) owners.delete(owners.keys().next().value!);
    owners.set(ctx.runId, prior === undefined || prior === key ? key : false);
  }

  function check(ctx: Prompt) {
    const { agentId, sessionKey, memoryAudience, workspaceDir, channel, runId } = ctx;
    const { chat, sender } = ctx.channelContext ?? {};
    const peer = ctx.senderId ?? sender?.id;
    if (!agentId || !sessionKey || !workspaceDir || !ctx.sessionId || !runId || ctx.trigger !== 'user' ||
        ctx.hookInvocation?.cacheOnly || ctx.sandboxed || ctx.jobId || ctx.turnTainted || ctx.readOnly ||
        !sameExternalInput(ctx, channel) || (chat?.type && chat.type !== 'direct' && chat.type !== 'private') ||
        (ctx.senderId && sender?.id && ctx.senderId !== sender.id) ||
        (ctx.messageProvider && channel && ctx.messageProvider !== channel) ||
        !privateRoute(agentId, sessionKey, channel ?? '', peer, ctx.accountId)) return false;
    const targets = [sessionKey, peer];
    if (channel === 'webchat') {
      targets.push('webchat');
      if (sessionKey.startsWith('agent:' + agentId + ':dashboard:')) targets.push('dashboard');
    }
    if ([ctx.chatId, chat?.id, channel === 'webchat' && ctx.channelId].some(id => id && !targets.includes(id))) return false;
    const owner = owners.get(runId);
    if (owner === false || (owner && owner !== identity(ctx, peer, ctx.accountId))) return false;
    if (memoryAudience) {
      if (memoryAudience.kind !== 'owner-private' || memoryAudience.agentId !== agentId || !ctx.assertMemoryAudienceCurrent) return false;
      ctx.assertMemoryAudienceCurrent();
    } else if (!privateWebChat(agentId, sessionKey, channel) ||
        (config.ownerDeviceId ? ctx.requesterDeviceId !== config.ownerDeviceId : !owner)) return false;
    ctx.hookInvocation?.assertActive();
    ctx.toolAuthority?.assertActive();
    return !ctx.toolAuthority || ctx.toolAuthority.allows('timeline_resolve');
  }
  return { observe, check };
}
