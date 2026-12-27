import { legacyFingerprint } from './legacy_migration';
import { extendPause, isPaused, isQuoted, mentionsToday, requestedPause } from './contact_pause';
import { buildContactFingerprint, configuredOwnerFingerprint, isPrivateInbound } from './contact_scope';
import { effectiveCloseness, type PreferenceBlock } from './interaction_preferences';
import type { TimelineEventV3 } from '../lib/types';
import type { PersonaContractV1 } from '../persona/persona_contract';
import {
  type EngagementStateStore,
  type EngagementStateV3,
  appendRecentKey,
  createDecisionToken,
  hashDedupeKey,
  resolveProactiveGreetingConfig,
  withLastError,
} from './engagement_state';
import { shouldSendProactiveGreeting, toDecisionSummary } from './should_send_proactive_greeting';

interface IncomingFacts {
  isGroup?: boolean;
  senderIsOwner?: boolean;
  sessionKey?: string;
  senderId?: string;
  messageId?: string;
  replyToIsQuote?: boolean;
  replyToId?: string;
  replyToIdFull?: string;
  replyToSender?: string;
  replyToBody?: string;
}

export interface TypedMessageReceivedEvent extends IncomingFacts {
  from?: string;
  threadId?: string | number;
  content?: string;
  body?: string;
  bodyForAgent?: string;
  transcript?: string;
  timestamp?: number;
  metadata?: Record<string, unknown>;
}

export interface TypedMessageHookContext extends IncomingFacts {
  runId?: string;
  channelId?: string;
  accountId?: string;
  conversationId?: string;
  senderUsername?: string;
}

export interface TypedMessageSentEvent {
  to?: string;
  content?: string;
  success?: boolean;
  error?: string;
  messageId?: string;
  sessionKey?: string;
  runId?: string;
  timestamp?: number;
}

export interface HeartbeatContributionContext {
  workspaceDir: string;
  sessionKey?: string;
  runId?: string;
  channel?: string;
  channelId?: string;
  accountId?: string;
  chatId?: string;
  targetFingerprint?: string;
}

export interface EngagementHookDeps {
  workspaceDir: string;
  store: EngagementStateStore;
  pluginConfig?: Record<string, unknown>;
  hostConfig?: unknown;
  now?: () => Date;
  onUnavailable?: () => void;
  readPreferences?: () => PreferenceBlock;
  activeTimelineEvent?: () => Promise<TimelineEventV3 | null>;
  personaContract?: () => Promise<PersonaContractV1 | null>;
}

const OPT_OUT_PATTERNS = [
  /(?:不(?:要|想|可以)?|别)(?:再联系|主动联系|恢复联系|恢复问候|继续联系)/i,
  /(?:do not|don'?t) opt in/i,
  /别太频繁/i,
  /少联系/i,
  /别主动联系/i,
  /不要主动联系/i,
  /不想被主动联系/i,
  /别老发/i,
  /不要老发/i,
  /stop reaching out/i,
  /don'?t message me/i,
  /do not message me/i,
  /opt out/i,
];

// Only an explicit, affirmative message can reverse a prior refusal. A quote,
// question or negated sentence containing the same words is not consent.
const OPT_IN_PATTERNS = [
  /^(?:现在|以后|请)?(?:可以主动联系|可以再联系|恢复联系|恢复问候|继续联系)(?:我)?(?:了|吧)?[。！!]?$/,
  /^(?:you can (?:message me|reach out)|opt in)[.!]?$/i,
];

function normalizeText(raw?: string): string {
  return String(raw || '')
    .replace(/<media:[^>]+>/gi, ' ')
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function inferInboundText(event: TypedMessageReceivedEvent): string {
  const transcript = normalizeText(event.transcript);
  if (transcript) return transcript;
  return normalizeText(event.bodyForAgent || event.body || event.content);
}

export { buildContactFingerprint } from './contact_scope';

function clearPending(state: EngagementStateV3): EngagementStateV3 {
  return {
    ...state,
    pending_proactive_send: false,
    pending_proactive_send_started_at: null,
    pending_proactive_session_key: null,
    pending_proactive_run_id: null,
    pending_proactive_channel_id: null,
    pending_proactive_account_id: null,
    pending_proactive_target: null,
  };
}

function expirePendingIfNeeded(state: EngagementStateV3, now: Date, timeoutMinutes: number): EngagementStateV3 {
  if (!state.pending_proactive_send) return state;
  const startedAt = Date.parse(state.pending_proactive_send_started_at ?? '');
  if (Number.isFinite(startedAt) && now.getTime() - startedAt < timeoutMinutes * 60_000) return state;
  return withLastError(clearPending(state), {
    code: 'pending_send_timeout',
    message: `Cleared stale pending proactive send after ${timeoutMinutes} minutes.`,
  }, now);
}

function matchesPending(state: EngagementStateV3, event: TypedMessageSentEvent, ctx: TypedMessageHookContext): boolean {
  if (!state.pending_proactive_send) return false;
  if (event.sessionKey && ctx.sessionKey && event.sessionKey !== ctx.sessionKey) return false;
  const session = event.sessionKey || ctx.sessionKey;
  if (state.pending_proactive_session_key && session !== state.pending_proactive_session_key) return false;
  if (event.runId && ctx.runId && event.runId !== ctx.runId) return false;
  if (state.pending_proactive_run_id && (event.runId || ctx.runId) !== state.pending_proactive_run_id) return false;
  if (state.pending_proactive_channel_id && ctx.channelId !== state.pending_proactive_channel_id) return false;
  if (state.pending_proactive_account_id && ctx.accountId !== state.pending_proactive_account_id) return false;
  if (state.pending_proactive_target && event.to !== state.pending_proactive_target) return false;
  const primary = state.primary_contact_fingerprint;
  if (!primary) return Boolean(state.pending_proactive_target);
  if (!event.to?.trim()) return false;
  return buildContactFingerprint({ from: event.to }, ctx) === primary ||
    buildContactFingerprint({ from: event.to }) === primary ||
    legacyFingerprint(event.to) === primary;
}

function markContactScope(
  state: EngagementStateV3,
  fingerprint: string | null,
  oldFingerprint: string | null,
  previousUnscoped: string | null,
): EngagementStateV3 {
  // A disabled legacy guard cannot establish a private audience.
  if (!fingerprint || state.contact_scope_status === 'conflict') return state;
  const primary = state.primary_contact_fingerprint;
  if (primary && primary !== fingerprint && primary !== oldFingerprint && primary !== previousUnscoped) {
    return { ...state, contact_scope_status: 'conflict' };
  }
  return {
    ...state, primary_contact_fingerprint: fingerprint, contact_scope_status: 'single',
    ...(oldFingerprint && state.legacy_migration === 'blocked' ? { legacy_contact_fingerprint: oldFingerprint } : {}),
  };
}

export async function handleTypedMessageReceived(
  event: TypedMessageReceivedEvent,
  ctx: TypedMessageHookContext,
  deps: EngagementHookDeps,
): Promise<EngagementStateV3> {
  const config = resolveProactiveGreetingConfig(deps.pluginConfig, deps.hostConfig);
  const received = deps.now?.() ?? new Date();
  const sent = event.timestamp;
  const dated = typeof sent === 'number' && Number.isSafeInteger(sent) && sent > 0 && sent <= received.getTime();
  const now = dated ? new Date(sent) : received;
  const inboundText = inferInboundText(event);
  const text = (event.content ?? event.body ?? event.bodyForAgent ?? event.transcript ?? '').trim();
  const quoted = isQuoted(event, ctx);
  const messageId = event.messageId?.trim() || ctx.messageId?.trim();
  const fingerprint = buildContactFingerprint(event, ctx);
  const host = deps.hostConfig as { commands?: { ownerAllowFrom?: (string | number)[] } } | undefined;
  const owners = host?.commands?.ownerAllowFrom;
  const direct = dated && messageId && !quoted && isPrivateInbound(event, ctx) &&
    (!owners?.length || fingerprint === configuredOwnerFingerprint(owners));
  const dedupeKey = hashDedupeKey([
    ctx.channelId, ctx.accountId, ctx.conversationId, fingerprint,
    messageId || [event.timestamp, inboundText],
  ]);
  const identity = event.from || ctx.senderId || ctx.senderUsername;
  const oldFingerprint = identity ? legacyFingerprint(identity) : null;
  const previousUnscoped = buildContactFingerprint({ from: identity });

  return deps.store.update(deps.workspaceDir, config.userTimezone, (current) => {
    const normalized = expirePendingIfNeeded(current, received, config.pendingSendTimeoutMinutes);
    if (normalized.recent_inbound_dedupe_keys.includes(dedupeKey)) {
      return normalized;
    }

    let next = markContactScope(normalized, fingerprint, oldFingerprint, previousUnscoped);
    next = {
      ...next,
      proactive_greeting_enabled: config.enabled,
      idle_threshold_hours: config.idleThresholdHours,
      last_inbound_dedupe_key: dedupeKey,
      recent_inbound_dedupe_keys: appendRecentKey(next.recent_inbound_dedupe_keys, dedupeKey),
    };

    if (!inboundText) return next;

    const previous = next.last_user_message_at ? Date.parse(next.last_user_message_at) : -Infinity;
    const isNew = now.getTime() >= previous;
    if (isNew) {
      const answered = !next.last_proactive_checkin_at || now.getTime() >= Date.parse(next.last_proactive_checkin_at);
      next = {
        ...next, last_user_message_at: now.toISOString(),
        unanswered_proactive_count: answered ? 0 : next.unanswered_proactive_count,
      };
    }

    const sameContact = fingerprint && next.contact_scope_status === 'single' && next.primary_contact_fingerprint === fingerprint;
    const pause = direct && sameContact && isNew
      ? requestedPause(text, now.getTime(), received.getTime(), config.confirmedUserTimezone)
      : undefined;
    if (pause) {
      next = { ...next, contact_pause: extendPause(next.contact_pause, pause) };
      if (pause.kind === 'until_confirmed') {
        return withLastError(next, {
          code: 'contact_timezone_unconfirmed',
          message: 'Check the recipient timezone. An explicit request is required to resume contact.',
        }, now);
      }
      return next;
    }

    // A malformed, stale or quoted "today" request must never fall through to
    // the broader permanent opt-out matcher. Only literal consent can resume.
    if (quoted || mentionsToday(inboundText)) return next;
    if (OPT_OUT_PATTERNS.some(pattern => pattern.test(inboundText))) {
      next = { ...next, proactive_opt_out: true };
    } else if (sameContact && direct && now.getTime() > previous &&
               OPT_IN_PATTERNS.some(pattern => pattern.test(text))) {
      delete next.contact_pause;
      next.proactive_opt_out = false;
    }
    return next;
  });
}

export async function handleTypedMessageSent(
  event: TypedMessageSentEvent,
  ctx: TypedMessageHookContext,
  deps: EngagementHookDeps,
): Promise<EngagementStateV3 | null> {
  const config = resolveProactiveGreetingConfig(deps.pluginConfig, deps.hostConfig);
  const current = await deps.store.load(deps.workspaceDir, config.userTimezone);
  if (!matchesPending(current, event, ctx)) return null;

  const now = deps.now ? deps.now() : (typeof event.timestamp === 'number' ? new Date(event.timestamp) : new Date());
  const dedupeKey = event.messageId?.trim()
    ? `msg:${event.messageId.trim()}`
    : hashDedupeKey([ctx.channelId, ctx.accountId, event.to, event.timestamp, event.success === true, event.content]);

  return deps.store.update(deps.workspaceDir, config.userTimezone, (state) => {
    const normalized = expirePendingIfNeeded(state, now, config.pendingSendTimeoutMinutes);
    // A concurrent heartbeat can replace the reservation between the fast read and CAS.
    if (!matchesPending(normalized, event, ctx) || normalized.recent_outbound_dedupe_keys.includes(dedupeKey)) {
      return normalized;
    }

    const clearedPending = {
      ...clearPending(normalized),
      last_outbound_dedupe_key: dedupeKey,
      recent_outbound_dedupe_keys: appendRecentKey(normalized.recent_outbound_dedupe_keys, dedupeKey),
    };

    if (event.success === true) {
      return {
        ...clearedPending,
        last_proactive_checkin_at: now.toISOString(),
        last_outbound_reason: 'proactive_greeting',
        last_successful_proactive_message_id: event.messageId || null,
        unanswered_proactive_count: normalized.unanswered_proactive_count + 1,
      };
    }

    return withLastError(
      clearedPending,
      { code: 'proactive_send_failed', message: String(event.error || 'Proactive send failed') },
      now,
    );
  });
}

export function declineGreeting(reason: string): { prependContext: string } {
  return {
    prependContext: [
      'Proactive greeting preflight: send is NOT allowed for this automation turn.',
      'Decision reason: ' + reason + '.',
      'Reply exactly NO_REPLY and do not send any user-facing message.',
    ].join('\n'),
  };
}

export async function prepareProactiveHeartbeatContribution(
  hbCtx: HeartbeatContributionContext,
  deps: EngagementHookDeps,
): Promise<{ prependContext?: string } | undefined> {
  try {
    return await evaluateGreeting(hbCtx, deps);
  } catch {
    deps.onUnavailable?.();
    return declineGreeting('state_unavailable');
  }
}

function unverifiedTarget(state: EngagementStateV3, ctx: HeartbeatContributionContext): string | undefined {
  if (state.legacy_migration === 'blocked') return 'migration_blocked';
  if (state.contact_scope_status === 'conflict') return 'multi_contact_workspace';
  if (!state.last_user_message_at) return 'missing_last_user_message';
  const expected = ctx.targetFingerprint ?? buildContactFingerprint({ from: ctx.chatId }, ctx);
  if (state.contact_scope_status !== 'single' || !expected || expected !== state.primary_contact_fingerprint) {
    return 'scope_unavailable';
  }
  return undefined;
}

const DISTANCE = {
  reserved: 'Give space. No question or invitation.',
  respectful: 'Leave any response entirely optional.',
  proactive: 'At most one gentle invitation, easily declined.',
};

const EXPRESSION = {
  low: 'Show care through a concrete detail, with understated wording.',
  medium: 'Express care naturally, balancing words with a concrete detail.',
  high: 'Express care plainly and directly as a wish for them, without assuming how they feel.',
};

const INTENSITY = {
  low: 'Stay calm and understated even if the scene is exciting. No exclamations or amplified feelings.',
  medium: 'Keep emotional emphasis moderate at most.',
  high: 'Natural emotional emphasis is welcome but optional. Never exaggerate.',
};

async function evaluateGreeting(hbCtx: HeartbeatContributionContext, deps: EngagementHookDeps) {
  const config = resolveProactiveGreetingConfig(deps.pluginConfig, deps.hostConfig);
  if (!config.enabled) return undefined;
  const now = deps.now ? deps.now() : new Date();
  let block: PreferenceBlock | undefined;
  let restricted = false;
  if (deps.readPreferences) {
    const before = await deps.store.load(deps.workspaceDir, config.userTimezone);
    const denied = unverifiedTarget(before, hbCtx);
    if (denied) return declineGreeting(denied);
    restricted = before.proactive_opt_out || isPaused(before.contact_pause, now);
    if (!restricted) block = deps.readPreferences();
  }
  const [activeEvent, persona] = restricted ? [null, null] :
    await Promise.all([deps.activeTimelineEvent?.(), deps.personaContract?.()]);
  const closeness = effectiveCloseness(block, persona?.soul.closeness_preference);
  const { expressiveness, emotional_intensity_tolerance: intensity } = block?.preferences ?? {};

  const committed = await deps.store.update(deps.workspaceDir, config.userTimezone, (current) => {
    // A second contact may have arrived while reading the scene or USER.md.
    if (deps.readPreferences && unverifiedTarget(current, hbCtx)) throw new Error('Greeting target changed');
    const normalized = expirePendingIfNeeded(current, now, config.pendingSendTimeoutMinutes);
    const decision = shouldSendProactiveGreeting(normalized, now, config, activeEvent, persona, closeness);
    // If a user resumed while a blocked check was in progress, leave the
    // next eligible turn to read fresh preferences. Never send on resume.
    if (restricted && decision.ok) throw new Error('Greeting restriction changed');
    const base: EngagementStateV3 = {
      ...normalized,
      proactive_greeting_enabled: config.enabled,
      idle_threshold_hours: config.idleThresholdHours,
      last_heartbeat_checked_at: now.toISOString(),
      last_decision: toDecisionSummary(decision, now),
    };
    if (!decision.ok) return base;
    return {
      ...base,
      last_proactive_decision_token: createDecisionToken(now),
      pending_proactive_send: true,
      pending_proactive_send_started_at: now.toISOString(),
      pending_proactive_session_key: hbCtx.sessionKey || null,
      pending_proactive_run_id: hbCtx.runId || null,
      pending_proactive_channel_id: hbCtx.channel || hbCtx.channelId || null,
      pending_proactive_account_id: hbCtx.accountId || null,
      pending_proactive_target: hbCtx.chatId || null,
    };
  });

  const decision = committed.last_decision;
  if (!decision) throw new Error('Missing committed greeting decision');
  if (!decision.ok) return declineGreeting(decision.reason_code);

  const sceneCue = activeEvent
    ? `Current lived scene cue: you are at "${activeEvent.location}" (${activeEvent.action}, mood: ${activeEvent.emotion_primary}). You may lightly weave this atmosphere into the greeting naturally.`
    : '';
  const personaCue = persona?.soul.emotional_style
    ? `Persona tone anchor: ${persona.soul.emotional_style}.`
    : '';
  const hour = Number((decision.local_time || '').split(':')[0]);
  const rhythmBias = !persona
    ? []
    : hour >= 5 && hour < 12
      ? persona.rhythm.morning_bias
      : hour >= 12 && hour < 18
        ? persona.rhythm.afternoon_bias
        : hour >= 18 && hour < 23
          ? persona.rhythm.evening_bias
          : persona.rhythm.late_night_bias;
  const rhythmCue = rhythmBias.length > 0
    ? `Current time-of-day rhythm tendency: ${rhythmBias.slice(0, 2).join('; ')}.`
    : '';
  const habitCue = persona?.memory.long_term_habits.length
    ? `Natural personal habit cue (optional): ${persona.memory.long_term_habits.slice(0, 2).join('; ')}.`
    : '';

  return {
    prependContext: [
      'Proactive greeting preflight: send is ALLOWED for this automation turn.',
      'Send exactly ONE short, warm, low-pressure proactive greeting now. Use at most two short sentences.',
      'Speak from your own scene. Never invent the recipient’s traits, schedule, feelings or shared history.',
      'Do not mention automation, timers, idle thresholds, or internal checks.',
      'Do not ask multiple questions and do not send follow-up messages.',
      `Contact (closeness: ${closeness}). ${DISTANCE[closeness]}`,
      expressiveness && EXPRESSION[expressiveness],
      intensity && INTENSITY[intensity],
      'Scene, tone and habits are optional background. Keep them within these limits.',
      sceneCue,
      personaCue,
      rhythmCue,
      habitCue,
    ]
      .filter(Boolean)
      .join('\n'),
  };
}
