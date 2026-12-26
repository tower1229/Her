import { TimelineEventV3, TimelineSocialContext } from '../lib/types';
import { TIMELINE_TOOL_NAMES } from '../plugin_metadata';
import { ActivityMode, isActivityMode } from '../lib/timeline_semantics';
import { computeFingerprint } from '../lib/fingerprint';
import { formatDate, parseTimestampParts } from '../lib/time-utils';
import { TimelineEventStore } from '../storage/timeline_event_store';
import { defaultDurationForActivityMode } from '../core/consumption_view';
import { validateAndNormalizeEvent } from '../core/event_guard';
import { PersonaContractV1 } from '../persona/persona_contract';
import { LlmJsonClient } from './llm_json_client';

export interface BackgroundExtractInput {
  messages: readonly unknown[];
  agentId?: string;
  sessionKey?: string;
}

export interface BackgroundExtractDeps {
  store: TimelineEventStore;
  llmClient: LlmJsonClient;
  currentTime: () => Promise<{ now: string; timezone: string }>;
  personaContext: () => Promise<{ contract: PersonaContractV1; should_constrain_generation: boolean }>;
  lookbackHours?: number;
  llmTimeoutMs?: number;
}

export interface BackgroundExtractResult {
  extracted: boolean;
  written: boolean;
  reason: string;
  event?: TimelineEventV3;
}

interface ExtractorPayload {
  has_new_event?: boolean;
  event?: {
    timestamp?: string;
    location?: string;
    city?: string;
    action?: string;
    activity_mode?: ActivityMode;
    appearance?: string;
    appearance_transition?: 'inherit' | 'change_required' | 'change_allowed' | 'unknown';
    appearance_change_reason?: string;
    emotion_primary?: string;
    emotion_secondary?: string;
    environment_mood?: string;
    social_context?: TimelineSocialContext;
    location_props?: string[];
    lighting_hint?: string;
    framing_hint?: string;
    estimated_duration_minutes?: number;
  };
}

const EXTRACTOR_SYSTEM_PROMPT = [
  'You are the background Timeline v3 lived-fact extractor.',
  'Given the latest user_message, assistant_reply, and existing_recent_events, decide whether assistant_reply newly stated a concrete lived scene/activity (location + action) not already covered in existing_recent_events.',
  'Ignore pure opinions, general habits, meta talk, or hypotheticals.',
  'When has_new_event is true, extract rich visual details (appearance, lighting_hint, framing_hint, location_props, environment_mood, social_context) if grounded in the reply so downstream selfie generation stays 100% consistent.',
  'Output strict JSON only:',
  '{"has_new_event":boolean,"event":{"location":"string","city":"optional","action":"string","activity_mode":"leisure","appearance":"string","appearance_transition":"inherit|change_required|change_allowed","appearance_change_reason":"optional","emotion_primary":"string","emotion_secondary":"optional","environment_mood":"optional","social_context":"alone|with_friends|in_conversation|public","location_props":["string"],"lighting_hint":"optional","framing_hint":"optional","estimated_duration_minutes":45}}',
].join('\n');

function extractText(msg: unknown): string {
  if (!msg) return '';
  if (typeof msg === 'string') return msg.trim();
  if (typeof msg !== 'object') return '';
  const rec = msg as Record<string, unknown>;
  if (typeof rec.text === 'string') return rec.text.trim();
  if (typeof rec.content === 'string') return rec.content.trim();
  if (Array.isArray(rec.content)) {
    return rec.content.map(extractText).filter(Boolean).join('\n').trim();
  }
  return '';
}

function getRole(msg: unknown): string {
  if (!msg || typeof msg !== 'object') return '';
  const role = (msg as { role?: unknown }).role;
  return typeof role === 'string' ? role : '';
}

const BACKGROUND_EXTRACTION_MAX_TIMEOUT_MS = 22_000;
const BACKGROUND_EXTRACTION_MAX_TEXT_CHARS = 1_200;
const TIMELINE_TOOL_NAME_SET = new Set<string>(TIMELINE_TOOL_NAMES);

function truncateForExtraction(text: string): string {
  if (text.length <= BACKGROUND_EXTRACTION_MAX_TEXT_CHARS) return text;
  return `${text.slice(0, BACKGROUND_EXTRACTION_MAX_TEXT_CHARS)}…`;
}

function isControlOnlyReply(text: string): boolean {
  const normalized = text.trim().toUpperCase();
  return normalized === 'HEARTBEAT_OK' || normalized === 'NO_REPLY';
}

function messageMentionsTimelineTool(msg: unknown): boolean {
  if (!msg || typeof msg !== 'object') return false;
  const rec = msg as Record<string, unknown>;
  for (const key of ['toolName', 'tool_name', 'name']) {
    if (typeof rec[key] === 'string' && TIMELINE_TOOL_NAME_SET.has(rec[key] as string)) {
      return true;
    }
  }
  if (Array.isArray(rec.tool_calls)) {
    for (const tc of rec.tool_calls) {
      if (!tc || typeof tc !== 'object') continue;
      const fn = (tc as { function?: { name?: unknown }; name?: unknown }).function?.name
        ?? (tc as { name?: unknown }).name;
      if (typeof fn === 'string' && TIMELINE_TOOL_NAME_SET.has(fn)) return true;
    }
  }
  if (Array.isArray(rec.content)) {
    for (const part of rec.content) {
      if (!part || typeof part !== 'object') continue;
      const p = part as Record<string, unknown>;
      const type = typeof p.type === 'string' ? p.type : '';
      const name = typeof p.name === 'string' ? p.name : (typeof p.toolName === 'string' ? p.toolName : '');
      if ((type === 'tool_use' || type === 'toolCall' || type === 'tool_result' || type === 'toolResult') && TIMELINE_TOOL_NAME_SET.has(name)) {
        return true;
      }
    }
  }
  return false;
}

function turnAlreadyUsedTimelineTool(messages: readonly unknown[]): boolean {
  let lastUserIdx = -1;
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    if (getRole(messages[i]) === 'user') {
      lastUserIdx = i;
      break;
    }
  }
  const slice = lastUserIdx >= 0 ? messages.slice(lastUserIdx + 1) : messages;
  return slice.some(messageMentionsTimelineTool);
}

export async function runBackgroundExtraction(
  input: BackgroundExtractInput,
  deps: BackgroundExtractDeps,
): Promise<BackgroundExtractResult> {
  const messages = input.messages || [];
  const reversed = [...messages].reverse();
  const lastAssistant = reversed.find((m) => getRole(m) === 'assistant');
  const lastUser = reversed.find((m) => getRole(m) === 'user');
  const assistantText = extractText(lastAssistant);
  const userText = extractText(lastUser);

  if (!assistantText) {
    return { extracted: false, written: false, reason: 'no_assistant_text' };
  }
  if (isControlOnlyReply(assistantText)) {
    return { extracted: false, written: false, reason: 'control_reply_skipped' };
  }
  if (turnAlreadyUsedTimelineTool(messages)) {
    return { extracted: false, written: false, reason: 'timeline_tool_already_used' };
  }

  const { now, timezone } = await deps.currentTime();
  const personaLoaded = await deps.personaContext();
  const persona = personaLoaded.contract;
  const recentWindow = await deps.store.listRecentWindow(now, deps.lookbackHours ?? 72);
  const effectiveTimeoutMs = Math.min(deps.llmTimeoutMs ?? BACKGROUND_EXTRACTION_MAX_TIMEOUT_MS, BACKGROUND_EXTRACTION_MAX_TIMEOUT_MS);

  const llmRes = await deps.llmClient.completeJson<ExtractorPayload>({
    agentId: input.agentId || 'main',
    systemPrompt: EXTRACTOR_SYSTEM_PROMPT,
    userPrompt: JSON.stringify({
      anchor: { now, timezone },
      user_message: truncateForExtraction(userText),
      assistant_reply: truncateForExtraction(assistantText),
      existing_recent_events: recentWindow.recentEvents.slice(-6).map((e) => ({
        timestamp: e.timestamp,
        location: e.location,
        action: e.action,
        appearance: e.appearance,
      })),
    }),
    purpose: 'timeline-v3-agent-end-extract',
    timeoutMs: effectiveTimeoutMs,
    useUtilityModel: true,
    reasoning: 'off',
    maxTokens: 600,
    allowIsolatedFallback: false,
    outputSchema: {
      type: 'object',
      properties: {
        has_new_event: { type: 'boolean' },
        event: { type: 'object' },
      },
      required: ['has_new_event'],
    },
  });

  if (!llmRes.data?.has_new_event || !llmRes.data.event) {
    return { extracted: false, written: false, reason: 'no_new_event' };
  }

  const raw = llmRes.data.event;
  if (!raw.location?.trim() || !raw.action?.trim()) {
    return { extracted: true, written: false, reason: 'missing_required_fields' };
  }

  const eventTs = raw.timestamp && !Number.isNaN(Date.parse(raw.timestamp)) ? raw.timestamp : now;
  const parts = parseTimestampParts(eventTs);
  const localDate = parts ? formatDate(parts) : eventTs.slice(0, 10);
  const activityMode: ActivityMode = isActivityMode(raw.activity_mode) ? raw.activity_mode : 'unknown';

  const candidate: TimelineEventV3 = {
    schema_version: '3.0',
    event_id: `evt-ext-${Date.now()}-${Math.floor(Math.random() * 900 + 100)}`,
    timestamp: eventTs,
    local_date: localDate,
    timezone,
    location: raw.location.trim(),
    ...(raw.city || persona.identity.home_city ? { city: String(raw.city || persona.identity.home_city) } : {}),
    action: raw.action.trim(),
    activity_mode: activityMode,
    appearance: raw.appearance?.trim() || persona.appearance.default_home_style || '日常穿着',
    emotion_primary: raw.emotion_primary?.trim() || '平静',
    ...(raw.emotion_secondary ? { emotion_secondary: raw.emotion_secondary.trim() } : {}),
    ...(raw.environment_mood ? { environment_mood: raw.environment_mood.trim() } : {}),
    ...(raw.social_context ? { social_context: raw.social_context } : {}),
    ...(Array.isArray(raw.location_props) && raw.location_props.length > 0 ? { location_props: raw.location_props.map(String) } : {}),
    ...(raw.lighting_hint ? { lighting_hint: raw.lighting_hint.trim() } : {}),
    ...(raw.framing_hint ? { framing_hint: raw.framing_hint.trim() } : {}),
    estimated_duration_minutes: raw.estimated_duration_minutes || defaultDurationForActivityMode(activityMode),
    status: 'active',
    source: 'async_agent_end',
    confidence: 0.85,
    fingerprint: computeFingerprint({ timestamp: eventTs, location: raw.location.trim(), action: raw.action.trim() }),
  };

  const dayEvents = await deps.store.listDayEvents(localDate);
  const guard = validateAndNormalizeEvent({
    candidate,
    nowIso: now,
    dayEvents,
    persona,
    appearanceLogic: raw.appearance_transition
      ? {
          transition: raw.appearance_transition,
          changeReason: raw.appearance_change_reason || 'unspecified',
          outfitMode: 'unknown',
        }
      : undefined,
  });

  if (!guard.ok || !guard.event) {
    return { extracted: true, written: false, reason: `guard_rejected:${guard.issues.join(',')}` };
  }

  const written = await deps.store.appendWithDedupe(guard.event);
  if (written.written && recentWindow.activeInstant && recentWindow.activeInstant.event_id !== guard.event.event_id) {
    await deps.store.truncateEvent(recentWindow.activeInstant.event_id, guard.event.timestamp);
  }
  return {
    extracted: true,
    written: written.written,
    reason: written.written ? 'committed' : (written.reason || 'deduped'),
    event: written.event || written.existing,
  };
}
