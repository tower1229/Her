import { extractMessageText, messageRole } from '../core/conversation_context';
import { prepareTimelineEvent, type SceneDraft } from '../core/event_candidate';
import { verifiedEpisode } from '../core/scene_city';
import type { TimelineEventV3 } from '../lib/types';
import { TIMELINE_TOOL_NAMES } from '../plugin_metadata';
import type { TimelineEventStore } from '../storage/timeline_event_store';
import type { PersonaContractV1 } from '../persona/persona_contract';
import { PERSONA_LIFECYCLE_TOOL_NAMES } from './persona_lifecycle_hook';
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
  event?: SceneDraft & { timestamp?: string };
}

const EXTRACTOR_SYSTEM_PROMPT = [
  'You are the background Timeline v3 lived-fact extractor.',
  'Given the latest user_message, assistant_reply, and existing_recent_events, decide whether assistant_reply newly stated a concrete lived scene/activity (location + action) not already covered in existing_recent_events.',
  'Ignore pure opinions, general habits, meta talk, or hypotheticals.',
  'A photo, caption, imagined setting or camera change alone is not a lived event. Keep the immediate setting in location and a grounded city only in city. Omit unknown cities.',
  'When has_new_event is true, extract grounded visual details (appearance, lighting_hint, framing_hint, location_props, environment_mood, social_context).',
  'Output strict JSON only:',
  '{"has_new_event":boolean,"event":{"location":"string","city":"optional","action":"string","activity_mode":"leisure","appearance":"string","appearance_transition":"inherit|change_required|change_allowed","appearance_change_reason":"optional","emotion_primary":"string","emotion_secondary":"optional","environment_mood":"optional","social_context":"alone|with_friends|in_conversation|public","location_props":["string"],"lighting_hint":"optional","framing_hint":"optional","estimated_duration_minutes":45}}',
].join('\n');

const BACKGROUND_EXTRACTION_MAX_TIMEOUT_MS = 22_000;
const BACKGROUND_EXTRACTION_MAX_TEXT_CHARS = 1_200;
export const PERSONA_TURN_TOOLS = ['persona_interview_advance', ...PERSONA_LIFECYCLE_TOOL_NAMES] as const;
const personaTools = new Set<string>(PERSONA_TURN_TOOLS);
const imageTools = new Set(['image_generate', 'stella_selfie']);
const TIMELINE_TOOL_NAME_SET = new Set<string>(TIMELINE_TOOL_NAMES.filter(name => !imageTools.has(name)));
export const SKIP_EXTRACTION_TOOLS = [...PERSONA_TURN_TOOLS, ...TIMELINE_TOOL_NAME_SET, ...imageTools] as const;

function truncateForExtraction(text: string): string {
  if (text.length <= BACKGROUND_EXTRACTION_MAX_TEXT_CHARS) return text;
  return `${text.slice(0, BACKGROUND_EXTRACTION_MAX_TEXT_CHARS)}…`;
}

function isControlOnlyReply(text: string): boolean {
  const normalized = text.trim().toUpperCase();
  return normalized === 'HEARTBEAT_OK' || normalized === 'NO_REPLY';
}

function mentionsTool(msg: unknown, names: ReadonlySet<string>): boolean {
  if (!msg || typeof msg !== 'object') return false;
  const rec = msg as Record<string, unknown>;
  if (rec.customType === 'openclaw.nested-tool.v1' && rec.details && typeof rec.details === 'object') {
    const name = (rec.details as { toolName?: unknown }).toolName;
    if (typeof name === 'string' && names.has(name)) return true;
  }
  for (const key of ['toolName', 'tool_name', 'name']) {
    if (typeof rec[key] === 'string' && names.has(rec[key] as string)) {
      return true;
    }
  }
  if (Array.isArray(rec.tool_calls)) {
    for (const tc of rec.tool_calls) {
      if (!tc || typeof tc !== 'object') continue;
      const fn = (tc as { function?: { name?: unknown }; name?: unknown }).function?.name
        ?? (tc as { name?: unknown }).name;
      if (typeof fn === 'string' && names.has(fn)) return true;
    }
  }
  if (Array.isArray(rec.content)) {
    for (const part of rec.content) {
      if (!part || typeof part !== 'object') continue;
      const p = part as Record<string, unknown>;
      const type = typeof p.type === 'string' ? p.type : '';
      const name = typeof p.name === 'string' ? p.name : (typeof p.toolName === 'string' ? p.toolName : '');
      if ((type === 'tool_use' || type === 'toolCall' || type === 'tool_result' || type === 'toolResult') && names.has(name)) {
        return true;
      }
    }
  }
  return false;
}

function currentTurn(messages: readonly unknown[]) {
  const userIndex = messages.findLastIndex(message => messageRole(message) === 'user');
  const replies = messages.slice(userIndex + 1);
  return {
    userText: extractMessageText(messages[userIndex]),
    assistantText: extractMessageText(replies.findLast(message => messageRole(message) === 'assistant')),
    usedTimelineTool: replies.some(msg => mentionsTool(msg, TIMELINE_TOOL_NAME_SET)),
    usedImageTool: replies.some(msg => mentionsTool(msg, imageTools)),
    personaTurn: replies.some(msg => mentionsTool(msg, personaTools)),
  };
}

export async function runBackgroundExtraction(
  input: BackgroundExtractInput,
  deps: BackgroundExtractDeps,
): Promise<BackgroundExtractResult> {
  const { userText, assistantText, usedTimelineTool, usedImageTool, personaTurn } = currentTurn(input.messages);
  if (personaTurn) return { extracted: false, written: false, reason: 'persona_interview' };

  if (!assistantText) {
    return { extracted: false, written: false, reason: 'no_assistant_text' };
  }
  if (isControlOnlyReply(assistantText)) {
    return { extracted: false, written: false, reason: 'control_reply_skipped' };
  }
  if (usedTimelineTool) {
    return { extracted: false, written: false, reason: 'timeline_tool_already_used' };
  }
  if (usedImageTool) return { extracted: false, written: false, reason: 'image_turn' };

  if (/^(?:我(?:正在|在|刚到|去)|假如|假设|要不要|周末要不要|想象|如果).*(?:逛|出发|商场|购物|旅行|去|店|街|公园)/.test(userText.trim())) {
    return { extracted: false, written: false, reason: 'user_or_hypothetical' };
  }
  const revision = await deps.store.readRevision();
  const { now, timezone } = await deps.currentTime();
  const recentWindow = await deps.store.listRecentWindow(now, deps.lookbackHours ?? 72);
  const effectiveTimeoutMs = Math.min(deps.llmTimeoutMs ?? BACKGROUND_EXTRACTION_MAX_TIMEOUT_MS, BACKGROUND_EXTRACTION_MAX_TIMEOUT_MS);

  const llmRes = await deps.llmClient.completeJson<ExtractorPayload>({
    agentId: input.agentId || 'main',
    systemPrompt: EXTRACTOR_SYSTEM_PROMPT,
    userPrompt: JSON.stringify({
      anchor: { now, timezone },
      user_message: truncateForExtraction(userText),
      assistant_reply: truncateForExtraction(assistantText),
      existing_recent_events: recentWindow.recentEvents.slice(-6).map(verifiedEpisode).map((e) => ({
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

  if (llmRes.data?.has_new_event !== true || !llmRes.data.event) {
    return { extracted: false, written: false, reason: 'no_new_event' };
  }

  const draft = llmRes.data.event;
  const { contract: persona } = await deps.personaContext();
  const guard = await prepareTimelineEvent({
    draft, timestamp: draft.timestamp, source: 'async_agent_end',
    anchor: { now, timezone }, persona, store: deps.store, window: recentWindow,
  });
  if (!guard.ok || !guard.event) {
    const reason = guard.issues.includes('missing_required_fields')
      ? 'missing_required_fields' : 'guard_rejected:' + guard.issues.join(',');
    return { extracted: true, written: false, reason };
  }

  const written = await deps.store.commitScene(
    guard.event, 'implicit', now, 120, recentWindow.activeInstant?.event_id ?? null, { revision },
  );
  return {
    extracted: true,
    written: written.written,
    reason: written.written ? 'committed' : (written.reason || 'deduped'),
    event: written.event || written.existing,
  };
}
