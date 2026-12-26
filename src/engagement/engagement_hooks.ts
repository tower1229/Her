import { legacyFingerprint } from './legacy_migration';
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

export interface TypedMessageReceivedEvent {
  from?: string;
  content?: string;
  body?: string;
  bodyForAgent?: string;
  transcript?: string;
  timestamp?: number;
  messageId?: string;
  metadata?: Record<string, unknown>;
}

export interface TypedMessageHookContext {
  channelId?: string;
  accountId?: string;
  conversationId?: string;
  sessionKey?: string;
  senderId?: string;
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
}

export interface EngagementHookDeps {
  workspaceDir: string;
  store: EngagementStateStore;
  pluginConfig?: Record<string, unknown>;
  hostConfig?: unknown;
  now?: () => Date;
  onUnavailable?: () => void;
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

export function buildContactFingerprint(event: TypedMessageReceivedEvent, ctx?: TypedMessageHookContext): string | null {
  const id = (event.from || ctx?.senderId || ctx?.senderUsername || '').trim().toLowerCase();
  if (!id) return null;
  return hashDedupeKey(['contact', id]);
}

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
  if (state.pending_proactive_run_id && event.runId !== state.pending_proactive_run_id) return false;
  if (state.pending_proactive_channel_id && ctx.channelId !== state.pending_proactive_channel_id) return false;
  if (state.pending_proactive_account_id && ctx.accountId !== state.pending_proactive_account_id) return false;
  if (state.pending_proactive_target) return event.to === state.pending_proactive_target;
  const primary = state.primary_contact_fingerprint;
  return !primary || buildContactFingerprint({ from: event.to }) === primary ||
    Boolean(event.to && legacyFingerprint(event.to) === primary);
}

function markContactScope(
  state: EngagementStateV3,
  fingerprint: string | null,
  singleUserGuard: boolean,
  oldFingerprint: string | null,
): EngagementStateV3 {
  if (!singleUserGuard || !fingerprint || state.contact_scope_status === 'conflict') return state;
  const primary = state.primary_contact_fingerprint;
  if (primary && primary !== fingerprint && primary !== oldFingerprint) {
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
  const now = deps.now ? deps.now() : (typeof event.timestamp === 'number' ? new Date(event.timestamp) : new Date());
  const inboundText = inferInboundText(event);
  const fingerprint = buildContactFingerprint(event, ctx);
  const dedupeKey = hashDedupeKey([
    ctx.channelId, ctx.accountId, ctx.conversationId, fingerprint,
    event.messageId?.trim() || [event.timestamp, inboundText],
  ]);
  const identity = event.from || ctx.senderId || ctx.senderUsername;
  const oldFingerprint = identity ? legacyFingerprint(identity) : null;

  return deps.store.update(deps.workspaceDir, config.userTimezone, (current) => {
    const normalized = expirePendingIfNeeded(current, now, config.pendingSendTimeoutMinutes);
    if (normalized.recent_inbound_dedupe_keys.includes(dedupeKey)) {
      return normalized;
    }

    let next = markContactScope(normalized, fingerprint, config.singleUserGuard, oldFingerprint);
    next = {
      ...next,
      proactive_greeting_enabled: config.enabled,
      idle_threshold_hours: config.idleThresholdHours,
      last_inbound_dedupe_key: dedupeKey,
      recent_inbound_dedupe_keys: appendRecentKey(next.recent_inbound_dedupe_keys, dedupeKey),
    };

    if (!inboundText) return next;

    const isNew = !next.last_user_message_at || Date.parse(next.last_user_message_at) <= now.getTime();
    if (isNew) {
      next = { ...next, last_user_message_at: now.toISOString(), unanswered_proactive_count: 0 };
    }

    if (OPT_OUT_PATTERNS.some((p) => p.test(inboundText))) {
      next = { ...next, proactive_opt_out: true };
    } else if (isNew && fingerprint && next.contact_scope_status !== 'conflict' &&
               OPT_IN_PATTERNS.some((p) => p.test(inboundText))) {
      next = { ...next, proactive_opt_out: false };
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

async function evaluateGreeting(hbCtx: HeartbeatContributionContext, deps: EngagementHookDeps) {
  const config = resolveProactiveGreetingConfig(deps.pluginConfig, deps.hostConfig);
  if (!config.enabled) return undefined;
  const now = deps.now ? deps.now() : new Date();
  const [activeEvent, persona] = await Promise.all([deps.activeTimelineEvent?.(), deps.personaContract?.()]);

  const committed = await deps.store.update(deps.workspaceDir, config.userTimezone, (current) => {
    const normalized = expirePendingIfNeeded(current, now, config.pendingSendTimeoutMinutes);
    const decision = shouldSendProactiveGreeting(normalized, now, config, activeEvent ?? null, persona ?? null);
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
    ? `Persona tone anchor: ${persona.soul.emotional_style}${persona.soul.closeness_preference ? ` (closeness: ${persona.soul.closeness_preference})` : ''}.`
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
      'Send exactly ONE short, warm, low-pressure proactive greeting now.',
      sceneCue,
      personaCue,
      rhythmCue,
      habitCue,
      'Do not mention automation, timers, idle thresholds, or internal checks.',
      'Do not ask multiple questions and do not send follow-up messages.',
    ]
      .filter(Boolean)
      .join('\n'),
  };
}
