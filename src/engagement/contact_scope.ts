import { configuredOwner } from '../../scripts/proactive-target.cjs';
import { hashDedupeKey } from './engagement_state';
import type { TypedMessageHookContext, TypedMessageReceivedEvent } from './engagement_hooks';

function peerId(value: string, channel: string): string {
  const id = value.trim();
  return id.toLowerCase().startsWith(channel + ':') ? id.slice(channel.length + 1) : id;
}

// Previous records covered only a sender ID. On a matching incoming message
// replace that hash in place. A bare ID is never enough to bind owner delivery.
export function buildContactFingerprint(event: TypedMessageReceivedEvent, ctx?: TypedMessageHookContext): string | null {
  const id = (event.from || ctx?.senderId || ctx?.senderUsername || '').trim();
  if (!id) return null;
  const channel = ctx?.channelId?.trim().toLowerCase();
  if (!channel) return hashDedupeKey(['contact', id.toLowerCase()]);
  const account = ctx?.accountId?.trim().toLowerCase() || 'default';
  return hashDedupeKey(['contact', channel, account, peerId(id, channel)]);
}

// Only an explicit channel-qualified owner is usable without a direct chatId.
// An account-less selector may identify the default account only.
export function configuredOwnerFingerprint(selectors?: readonly (string | number)[]): string | undefined {
  const route = configuredOwner(selectors);
  if (!route?.senderId || !route.channelId) return;
  return buildContactFingerprint({ from: route.senderId }, route) ?? undefined;
}

// message_received has no reliable isGroup bit. Require a positive match
// between the private route and sender, even when the session is shared.
export function isPrivateInbound(event: TypedMessageReceivedEvent, ctx: TypedMessageHookContext): boolean {
  const channel = ctx.channelId?.trim().toLowerCase();
  const meta = event.metadata;
  const session = ctx.sessionKey || event.sessionKey;
  if (!channel || !event.from?.trim() || !ctx.conversationId?.trim() || !session ||
      !(event.senderId?.trim() || ctx.senderId?.trim()) || event.isGroup || ctx.isGroup ||
      event.senderIsOwner === false || ctx.senderIsOwner === false || meta?.senderIsOwner === false ||
      (event.sessionKey && ctx.sessionKey && event.sessionKey !== ctx.sessionKey) ||
      (event.messageId && ctx.messageId && event.messageId !== ctx.messageId) ||
      event.threadId != null || meta?.threadId != null || meta?.guildId || meta?.groupId || meta?.isGroup ||
      meta?.channelName || meta?.topicName || meta?.isForwarded || meta?.forwardedFrom ||
      (meta?.chatType && meta.chatType !== 'direct' && meta.chatType !== 'private')) return false;

  const from = peerId(event.from, channel);
  const route = /^agent:[\w-]+:(.+)$/.exec(session)?.[1];
  if (!from || /^(?:(?:group|channel|thread|topic):|-)|@g\.us$/i.test(from) || !route) return false;
  const direct = 'direct:' + from;
  const account = ctx.accountId?.trim().toLowerCase() || 'default';
  if (!['main', direct, channel + ':' + direct, channel + ':' + account + ':' + direct].includes(route)) return false;
  return [ctx.conversationId, event.senderId, ctx.senderId, meta?.senderId, meta?.originatingTo]
    .every(value => value == null || (typeof value === 'string' && peerId(value, channel) === from));
}
