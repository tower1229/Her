import type { OpenClawPluginApi, OpenClawPluginToolContext } from 'openclaw/plugin-sdk/core';

declare const on: OpenClawPluginApi['on'];
type PromptContext = Parameters<Parameters<typeof on<'before_prompt_build'>>[1]>[1];

function privateRoute(agentId?: string, key?: string) {
  if (!agentId || !key?.startsWith('agent:' + agentId + ':')) return false;
  return /^(?:main|dashboard:[\da-f-]+|(?:[^:]+:){0,2}direct:[^:]+)$/i.test(key.slice(agentId.length + 7))
    && !/:(?:group|thread|topic|channel|cron|subagent|automation):/i.test(key);
}

interface Owner {
  agentId: string;
  sessionKey: string;
  sessionId?: string;
  channel?: string;
  sender?: string;
}

export interface ObservationTurn {
  owner?: Owner | false;
  readOnly?: boolean;
  request?: { agentId: string; sessionKey: string; workspace: string; admission?: string; photo: boolean };
  observed?: { eventId?: string; at?: string };
  pendingOperation?: symbol;
}

// Owner webchat may have no memoryAudience on the prompt hook. Capture only
// host-provided requester identity from a tool factory in the same run.
export class ObservationTurns {
  private readonly turns = new Map<string, ObservationTurn>();

  get(runId?: string) {
    return runId ? this.turns.get(runId) : undefined;
  }

  suspend(runId?: string) {
    if (!runId) return;
    const turn = this.start(runId);
    turn.owner = false;
    turn.readOnly = true;
    delete turn.request;
    delete turn.observed;
  }

  // A rejected life operation cannot be replaced with a free-form write in
  // the same run. Only the latest structured retry may lift this restriction.
  beginOperation(runId?: string) {
    if (!runId) return;
    const turn = this.start(runId);
    const token = Symbol();
    turn.pendingOperation = token;
    return () => {
      if (turn.pendingOperation === token) delete turn.pendingOperation;
    };
  }

  private start(runId: string) {
    const existing = this.turns.get(runId);
    if (existing) return existing;
    const turn: ObservationTurn = {};
    this.turns.set(runId, turn);
    if (this.turns.size > 512) this.turns.delete(this.turns.keys().next().value!);
    return turn;
  }

  requester(ctx: OpenClawPluginToolContext) {
    if (!ctx.runId || !ctx.agentId || !ctx.sessionKey) return;
    const turn = this.start(ctx.runId);
    if (ctx.senderIsOwner === false || ctx.sandboxed || ctx.memoryFlush || ctx.backgroundRun ||
        (ctx.inputProvenance && ctx.inputProvenance.kind !== 'external_user') ||
        (ctx.memoryAudience && (ctx.memoryAudience.kind !== 'owner-private' || ctx.memoryAudience.agentId !== ctx.agentId))) {
      turn.owner = false;
    } else if (ctx.senderIsOwner && turn.owner !== false) {
      const owner = { agentId: ctx.agentId, sessionKey: ctx.sessionKey, sessionId: ctx.sessionId,
        channel: ctx.messageChannel, sender: ctx.requesterSenderId };
      turn.owner = !turn.owner || JSON.stringify(turn.owner) === JSON.stringify(owner) ? owner : false;
    }
  }

  authorize(ctx: PromptContext, workspace: string, photo: boolean, admission?: string) {
    if (!ctx.runId) return;
    const turn = this.start(ctx.runId);
    const prior = turn.request;
    const priorObservation = turn.observed;
    delete turn.request;
    delete turn.observed;
    turn.readOnly = true;
    if (!ctx.agentId || !ctx.sessionKey || !privateRoute(ctx.agentId, ctx.sessionKey)) return;
    const source = ctx.inputProvenance;
    const chat = ctx.channelContext?.chat;
    const sender = ctx.senderId ?? ctx.channelContext?.sender?.id;
    if (ctx.trigger !== 'user' || ctx.turnTainted || ctx.readOnly || ctx.sandboxed || ctx.jobId ||
        ctx.hookInvocation?.cacheOnly || turn.owner === false ||
        (chat?.type && chat.type !== 'direct' && chat.type !== 'private') ||
        (ctx.senderId && ctx.channelContext?.sender?.id && ctx.senderId !== ctx.channelContext.sender.id) ||
        (ctx.messageProvider && ctx.channel && ctx.messageProvider !== ctx.channel) ||
        (source && (source.kind !== 'external_user' || source.jobId || source.sourceTool || source.sourceRole ||
          source.sourceRelation || source.internalPluginId || (source.sourceSessionKey && source.sourceSessionKey !== ctx.sessionKey) ||
          (source.originSessionId && source.originSessionId !== ctx.sessionId) ||
          (source.sourceChannel && source.sourceChannel !== ctx.channel)))) return;
    if (ctx.memoryAudience) {
      if (ctx.memoryAudience.kind !== 'owner-private' || ctx.memoryAudience.agentId !== ctx.agentId ||
          !ctx.assertMemoryAudienceCurrent) return;
      ctx.assertMemoryAudienceCurrent();
    } else {
      const owner = turn.owner;
      if (!owner || owner.sessionKey !== ctx.sessionKey || owner.sessionId !== ctx.sessionId ||
          owner.agentId !== ctx.agentId || !sender || owner.sender !== sender || owner.channel !== ctx.channel) return;
      const web = ctx.channel === 'webchat' && /:(?:main|dashboard:[\da-f-]+)$/i.test(ctx.sessionKey);
      if (web ? [ctx.chatId, chat?.id].some(id => id && ![ctx.sessionKey, 'dashboard', 'webchat', sender].includes(id))
        : !chat?.type || (ctx.chatId ?? chat.id) !== sender) return;
    }
    if (prior && prior.admission === admission && prior.workspace === workspace && prior.photo === photo &&
        prior.sessionKey === ctx.sessionKey && prior.agentId === ctx.agentId) {
      turn.request = prior;
      turn.observed = priorObservation;
    } else {
      turn.request = { agentId: ctx.agentId, sessionKey: ctx.sessionKey, workspace, admission, photo };
    }
    return turn;
  }

  end(runId?: string) {
    if (runId) this.turns.delete(runId);
  }

  clear() {
    this.turns.clear();
  }
}
