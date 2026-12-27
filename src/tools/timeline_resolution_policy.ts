import type { SceneDraft } from '../core/event_candidate';
import { projectEpisode } from '../core/scene_city';
import type { TimelineEventV3 } from '../lib/types';
import { timestampMillis } from '../lib/timeline-time';
import { isEventActiveAt, searchableText, type TimelineEventStore } from '../storage/timeline_event_store';

const CURRENT_STATE_QUERY_RE = /^(现在|此刻|目前|now|right now|你在干嘛|你现在在干嘛|你现在在做什么|你在做什么|你现在在哪|你在哪|在忙吗|什么状态)[？?！!。.\s]*$/i;

export function isCurrentStateQuery(query: string): boolean {
  return CURRENT_STATE_QUERY_RE.test(query.trim());
}

const QUERY_STOPWORDS = new Set([
  '你', '我', '他', '她', '的', '了', '吗', '呢', '吧', '呀', '啊', '在', '是', '有',
  '什么', '怎么', '哪', '哪里', '时候', '那次', '上次', '最近', '上个月', '去年',
  '还', '记得', '干嘛', '做什么', '做', '过', '去', '来', '这', '那',
]);

export function extractQueryTokens(query: string): string[] {
  const cleaned = query.toLowerCase().replace(/[？?！!。，,、；;：:"'“”‘’()（）\[\]【】\s]+/g, ' ').trim();
  if (!cleaned) return [];
  const tokens = new Set<string>();

  for (const latin of cleaned.match(/[a-z0-9_-]{2,}/g) || []) {
    if (!QUERY_STOPWORDS.has(latin)) tokens.add(latin);
  }

  for (const run of cleaned.match(/[\u4e00-\u9fff]{2,}/g) || []) {
    let stripped = run;
    for (const sw of ['上个月', '什么时候', '还记得吗', '还记得', '你在干嘛', '你在做什么', '做什么', '干嘛', '那次', '上次', '最近', '昨天', '昨晚', '上午', '下午', '晚上']) {
      stripped = stripped.split(sw).join(' ');
    }
    for (const seg of stripped.split(/\s+/).filter((s) => s.length >= 2)) {
      if (!QUERY_STOPWORDS.has(seg)) tokens.add(seg);
      for (let i = 0; i <= seg.length - 2; i += 1) {
        const bi = seg.slice(i, i + 2);
        if (!QUERY_STOPWORDS.has(bi)) tokens.add(bi);
      }
    }
  }

  return [...tokens];
}

export async function searchHistoricalCandidates(store: TimelineEventStore, query: string, limit = 15, throughIso?: string) {
  return (await rankHistory(store, query, limit, throughIso)).map(item => item.event);
}

export async function rankHistory(store: TimelineEventStore, query: string, limit: number, throughIso?: string,
  filter?: (event: TimelineEventV3) => boolean) {
  const tokens = extractQueryTokens(query);
  if (tokens.length === 0 || limit <= 0) return [];
  const scored: Array<{ event: TimelineEventV3; score: number }> = [];
  for await (const event of store.historicalEvents(throughIso)) {
    if (filter && !filter(event)) continue;
    const hay = searchableText(event);
    let score = 0;
    for (const tok of tokens) {
      if (hay.includes(tok)) score += tok.length;
    }
    // The store yields newest first. Insert after ties without reparsing dates.
    if (score <= 0 || (scored.length === limit && score <= (scored.at(-1)?.score ?? 0))) continue;
    const index = scored.findIndex(item => score > item.score);
    scored.splice(index === -1 ? scored.length : index, 0, { event, score });
    if (scored.length > limit) scored.pop();
  }
  return scored;
}

export interface LlmResolveDecision {
  request_type?: 'now' | 'past_point' | 'past_range';
  time_interpretation?: string;
  action?: 'reuse_existing_fact' | 'generate_new_fact' | 'return_empty';
  selected_event_id?: string;
  continuity?: { judged?: boolean; is_continuing?: boolean; reason?: string };
  rationale_summary?: string;
  generated_event?: SceneDraft & {
    timestamp?: string;
    internal_monologue?: string;
    parent_event_tag?: string;
    parent_event_phase?: string;
    parent_event_progress?: number;
    confidence?: number;
  };
}

// Retain exactly the candidates shown to the model. An ID outside this list
// cannot be chosen or used as a parent, even if it exists elsewhere in storage.
export async function collectCandidates(
  store: TimelineEventStore, active: TimelineEventV3[], matches: TimelineEventV3[], now: string,
): Promise<TimelineEventV3[]> {
  const fromIso = new Date(timestampMillis(now) - 30 * 86_400_000).toISOString();
  const recent = await store.queryEvents({ fromIso, toIso: now, limit: 40 });
  const byId = new Map<string, TimelineEventV3>();
  for (const event of [...active, ...matches, ...recent]) {
    byId.set(event.event_id, event);
    if (byId.size === 35) break;
  }
  return [...byId.values()];
}

export function describeCandidate(source: TimelineEventV3, nowMs: number) {
  const { event, city } = projectEpisode(source);
  return {
    event_id: event.event_id,
    timestamp: event.timestamp,
    local_date: event.local_date,
    location: event.location,
    city: city?.selector,
    action: event.action,
    activity_mode: event.activity_mode,
    appearance: event.appearance,
    emotion_primary: event.emotion_primary,
    estimated_duration_minutes: event.estimated_duration_minutes,
    elapsed_minutes: Math.max(0, Math.round((nowMs - timestampMillis(event.timestamp)) / 60_000)),
    is_active: isEventActiveAt(event, nowMs),
    parent_event_tag: event.parent_event_tag,
    parent_event_phase: event.parent_event_phase,
    parent_event_progress: event.parent_event_progress,
  };
}

export const RESOLVE_SYSTEM_PROMPT = [
  'You are the Timeline v3 unified temporal resolver.',
  'Given user_query, anchor, world_rhythm, persona, and candidate_events (active, keyword matches, then recent), decide in ONE step:',
  '1. Classify request_type: "now" | "past_point" | "past_range". ("昨晚" -> past_range, "昨晚八点" -> past_point, "最近一次..." -> past_range).',
  '2. Prefer reusing an existing candidate_event (action="reuse_existing_fact", selected_event_id=<exact event_id>).',
  '3. Macro event refinement: if a candidate has estimated_duration_minutes > 120, has no parent_event_tag, is currently active, and no active child phase covers now, set action="generate_new_fact" with parent_event_tag=<exact parent event_id>, distinct parent_event_phase, and parent_event_progress in [0,1]. NEVER refine an event that already has parent_event_tag.',
  '4. If mode is "read_only", NEVER output action="generate_new_fact".',
  '5. In "allow_generate", use "return_empty" for late-night sleep gaps or hard persona/rhythm conflicts, with a forgetfulness rationale_summary.',
  '6. Keep location an immediate setting. Only supply a grounded real city in city (CC/area/city for ambiguity). Omit unknown cities and landmarks. Never assume travel occurs at home.',
  'Use grounded lighting_hint, framing_hint, location_props, environment_mood, social_context and appearance coherent with the event.',
  'Output strict JSON only matching:',
  '{"request_type":"now|past_point|past_range","time_interpretation":"string","action":"reuse_existing_fact|generate_new_fact|return_empty","selected_event_id":"optional","continuity":{"judged":true,"is_continuing":true,"reason":"string"},"rationale_summary":"string","generated_event":{"timestamp":"ISO","location":"string","city":"optional","action":"string","activity_mode":"leisure","appearance":"string","appearance_transition":"inherit|change_required|change_allowed","appearance_change_reason":"optional","emotion_primary":"string","emotion_secondary":"optional","environment_mood":"optional","social_context":"alone|with_friends|in_conversation|public","location_props":["string"],"lighting_hint":"optional","framing_hint":"optional","estimated_duration_minutes":60,"parent_event_tag":"optional","parent_event_phase":"optional","parent_event_progress":0.5,"confidence":0.8}}',
].join('\n');
