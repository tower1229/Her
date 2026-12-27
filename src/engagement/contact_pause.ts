import type { ContactPause } from './engagement_contract';
import type { TypedMessageHookContext, TypedMessageReceivedEvent } from './engagement_hooks';

// "From today on" is ongoing, so keep the original opt-out matcher for it.
const ONGOING = /今天(?:起|开始|以后|之后)|\bfrom today (?:on|onwards?)\b/gi;
// Unquoted replies must be a complete, short acknowledgment. Do not
// silently discard arbitrary clauses or interpret a requested reply as consent.
const ACKNOWLEDGMENT = /[。！!，,]\s*(?:请)?只(?:需)?回(?:复)?\s*(?:“[\p{L}\p{N} ]{1,12}”|"[\p{L}\p{N} ]{1,12}"|好的?|收到|明白了?|知道了|ok)[。！!]?$/iu;
const REQUESTS = [
  /^(?:请)?今天(?:请)?(?:不要|别)(?:来找我|主动联系我)[。！!]?$/,
  /^(?:please )?(?:don't|don’t|do not) (?:contact me|message me|reach out(?: to me)?) today[.!]?$/i,
];

export function mentionsToday(text: string): boolean {
  return /今天|\btoday\b/i.test(text.replace(ONGOING, ''));
}

export function isQuoted(event: TypedMessageReceivedEvent, ctx: TypedMessageHookContext): boolean {
  return [event, ctx, event.metadata].some(fact => fact && (
    fact.replyToIsQuote || fact.replyToId || fact.replyToIdFull || fact.replyToBody || fact.replyToSender
  ));
}

// Find the first instant of a different local date. This also handles a skipped
// midnight and the short or long days around daylight-saving transitions.
function nextDateStart(sent: number, timeZone: string): number {
  const formatter = new Intl.DateTimeFormat('en-CA', { timeZone, dateStyle: 'short' });
  const today = formatter.format(sent);
  let low = sent;
  let high = sent + 48 * 3_600_000;
  while (high - low > 1) {
    const mid = Math.floor((low + high) / 2);
    if (formatter.format(mid) === today) low = mid;
    else high = mid;
  }
  return high;
}

export function requestedPause(
  text: string, sent: number, received: number, confirmedZone?: string,
): ContactPause | undefined {
  const command = text.replace(ACKNOWLEDGMENT, '');
  if (!REQUESTS.some(pattern => pattern.test(command)) || sent > received) return;
  if (!confirmedZone) {
    // A message older than every possible local day is already stale.
    if (received - sent >= 48 * 3_600_000) return;
    return { kind: 'until_confirmed' };
  }
  const until = nextDateStart(sent, confirmedZone);
  return until > received ? { kind: 'until', until_utc: new Date(until).toISOString() } : undefined;
}

export function isPaused(pause: ContactPause | undefined, now: Date): boolean {
  return Boolean(pause && (pause.kind === 'until_confirmed' || now.getTime() < Date.parse(pause.until_utc)));
}

export function extendPause(current: ContactPause | undefined, requested: ContactPause): ContactPause {
  if (current?.kind === 'until_confirmed') return current;
  if (current && requested.kind === 'until' && Date.parse(current.until_utc) > Date.parse(requested.until_utc)) return current;
  return requested;
}
