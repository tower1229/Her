import { isStringList, prepareTimelineEvent, type SceneDraft, type TimelineAnchor } from '../core/event_candidate';
import { buildTraceV3, makeTraceId, type TimelineTraceV3 } from '../core/trace';
import { ACTIVITY_MODES, type ActivityMode } from '../lib/timeline_semantics';
import { timestampMillis } from '../lib/timeline-time';
import { addMinutesToTimestampString } from '../lib/time-utils';
import { SOCIAL_CONTEXTS, type TimelineEventV3, type TimelineSocialContext } from '../lib/types';
import { clearPersonaProfileMemo } from '../persona/load_persona_contract';
import type { PersonaContractV1 } from '../persona/persona_contract';
import { buildPersonaEffectEmission, type PersonaEffectEmission, type PersonaPatchV1 } from '../persona/persona_effect_exchange';
import { measureLlmCalls, type LlmJsonClient } from '../runtime/llm_json_client';
import type { RecentWindowSnapshot, TimelineEventStore } from '../storage/timeline_event_store';
import { appendTraceLog } from '../storage/trace_log';

const WRITABLE_MODES = ['interrupt', 'insert_micro_task', 'append'] as const;
type WritableMode = typeof WRITABLE_MODES[number];
export type TransitionMode = WritableMode | 'reject';

export interface TimelineTransitionInput {
  directive?: string;
  location?: string;
  city?: string;
  action?: string;
  activityMode?: ActivityMode;
  appearance?: string;
  appearanceChangeReason?: string;
  emotionTags?: string[];
  estimatedDurationMinutes?: number;
  mode?: WritableMode;
  lightingHint?: string;
  framingHint?: string;
  locationProps?: string[];
  environmentMood?: string;
  socialContext?: TimelineSocialContext;
  personaPatch?: PersonaPatchV1;
}

export interface TimelineTransitionDependencies {
  store: TimelineEventStore;
  currentTime: () => Promise<TimelineAnchor>;
  personaContext: (allowLegacyLlm?: boolean) => Promise<{ contract: PersonaContractV1; should_constrain_generation: boolean }>;
  workspaceDir: string;
  agentId?: string;
  llmClient?: LlmJsonClient;
  traceLogPath?: string;
  llmTimeoutMs?: number;
}

export interface TimelineTransitionOutput {
  ok: boolean;
  trace_id: string;
  transition?: {
    event_id: string;
    summary: string;
    mode: TransitionMode;
    estimated_duration_minutes: number;
    started_at: string;
    expected_end_at: string;
    truncated_event_id?: string | null;
    parent_event_tag?: string;
    requires_persona_update: boolean;
    persona_patch?: PersonaPatchV1;
    persona_patch_digest?: string;
    persona_effect?: PersonaEffectEmission;
  };
  llm_calls: number;
  notes: string[];
  trace?: TimelineTraceV3;
}

interface TransitionPlan extends SceneDraft {
  interruption_handling: TransitionMode;
  reject_reason?: string;
  summary?: string;
  persona_patch?: PersonaPatchV1;
}

const TRANSITION_SYSTEM_PROMPT = [
  'You are the Timeline v3 state transition planner.',
  'Given user directive, current anchor time, persona, and currently active events, plan a single state transition.',
  'Choose interruption_handling:',
  '- "interrupt": stop current active event and switch to the new activity/location.',
  '- "insert_micro_task": insert a brief sub-task inside a long active macro event (>120m) without ending the macro event.',
  '- "append": start a new event when no active event conflicts.',
  '- "reject": reject physically impossible or contradictory requests with reject_reason.',
  'Only emit persona_patch if this is a confirmed long-term life change in one of the 6 allowed domains:',
  '- {"type":"relocation","city":"<City>","country":"optional","timezone":"optional"}',
  '- {"type":"career_change","occupation_style":"<Style>"}',
  '- {"type":"durable_rhythm_change","windows":{"sleep":{"start":"01:00","end":"09:00"}}}',
  '- {"type":"appearance_style_shift","default_home_style":"optional","default_outing_style":"optional","aesthetic_bias":"optional","style_constraints_add":["optional"]}',
  '- {"type":"living_environment_change","base_environment":"optional","common_zones_add":["optional"],"plausible_locations_add":["optional"]}',
  '- {"type":"durable_habit_change","long_term_habits_add":["optional"],"durable_commitments_add":["optional"],"important_non_temporal_facts_add":["optional"],"plausible_activities_add":["optional"]}',
  'Return a JSON object with interruption_handling, summary, location, action, optional activity_mode, appearance, emotional and visual fields, and a positive integer estimated_duration_minutes. For reject, include reject_reason.',
].join('\n');

function structuredPlan(input: TimelineTransitionInput, window: RecentWindowSnapshot): TransitionPlan {
  return {
    interruption_handling: input.mode ?? (window.activeInstant ? 'interrupt' : 'append'),
    location: input.location,
    action: input.action,
    city: input.city,
    activity_mode: input.activityMode,
    appearance: input.appearance,
    appearance_change_reason: input.appearanceChangeReason,
    emotion_primary: input.emotionTags?.[0],
    emotion_secondary: input.emotionTags?.[1],
    estimated_duration_minutes: input.estimatedDurationMinutes,
    lighting_hint: input.lightingHint,
    framing_hint: input.framingHint,
    location_props: input.locationProps,
    environment_mood: input.environmentMood,
    social_context: input.socialContext,
    persona_patch: input.personaPatch,
  };
}

async function planDirective(
  directive: string, llm: LlmJsonClient, deps: TimelineTransitionDependencies,
  anchor: TimelineAnchor, window: RecentWindowSnapshot, persona?: PersonaContractV1,
): Promise<TransitionPlan> {
  const response = await llm.completeJson<TransitionPlan>({
    agentId: deps.agentId || 'main',
    systemPrompt: TRANSITION_SYSTEM_PROMPT,
    userPrompt: JSON.stringify({
      directive, anchor, persona,
      active_instant: window.activeInstant,
      active_macro: window.activeMacro,
    }),
    purpose: 'timeline-v3-transition',
    timeoutMs: deps.llmTimeoutMs,
  });
  return response.data;
}

function microTaskProgress(now: string, parent: TimelineEventV3): number {
  const elapsed = timestampMillis(now) - timestampMillis(parent.timestamp);
  const fraction = elapsed / (parent.estimated_duration_minutes * 60_000);
  return Math.min(1, Math.max(0, Number(fraction.toFixed(2))));
}

type Transition = NonNullable<TimelineTransitionOutput['transition']>;

function committedTransition(
  event: TimelineEventV3, mode: WritableMode, summary: string | undefined,
  truncatedEventId: string | undefined, effect: PersonaEffectEmission | undefined,
): Transition {
  return {
    event_id: event.event_id,
    summary: summary?.trim() || `${event.location}：${event.action}`,
    mode,
    estimated_duration_minutes: event.estimated_duration_minutes,
    started_at: event.timestamp,
    expected_end_at: event.ended_at ?? addMinutesToTimestampString(event.timestamp, event.estimated_duration_minutes) ?? event.timestamp,
    truncated_event_id: truncatedEventId ?? null,
    ...(event.parent_event_tag ? { parent_event_tag: event.parent_event_tag } : {}),
    requires_persona_update: Boolean(effect),
    ...(effect ? {
      persona_patch: effect.patch, persona_patch_digest: effect.patch_digest, persona_effect: effect,
    } : {}),
  };
}

function transitionResult(
  outcome: 'committed' | 'rejected' | 'error', message: string, llmCalls: number,
  traceLogPath?: string, transition?: Transition,
): TimelineTransitionOutput {
  const notes = [message];
  const effect = transition?.persona_effect;
  if (effect) notes.push(`Emitted persona_effect (${effect.patch.type}) for Zhuang-Yan after_tool_call sync.`);
  const trace = buildTraceV3({
    operation: 'timeline_transition', outcome, llm_calls: llmCalls, notes,
    ...(outcome === 'error' ? { error_code: 'TRANSITION_FAILED' } : {}),
    ...(transition ? {
      event_id: transition.event_id,
      details: {
        mode: transition.mode, truncatedEventId: transition.truncated_event_id,
        personaEffectEmitted: Boolean(effect), personaEffectType: effect?.patch.type,
      },
    } : {}),
  }, makeTraceId('tlt'));
  appendTraceLog(trace, traceLogPath);
  return {
    ok: outcome === 'committed', trace_id: trace.trace_id, llm_calls: llmCalls, notes, trace,
    ...(transition ? { transition } : {}),
  };
}

export async function timelineTransition(
  input: TimelineTransitionInput,
  deps: TimelineTransitionDependencies,
): Promise<TimelineTransitionOutput> {
  const llm = measureLlmCalls(deps.llmClient);
  const reject = (message: string, outcome: 'rejected' | 'error' = 'error') =>
    transitionResult(outcome, message, llm?.callCount ?? 0, deps.traceLogPath);

  const structured = input?.location !== undefined || input?.action !== undefined;
  if (structured && (typeof input.location !== 'string' || !input.location.trim() ||
      typeof input.action !== 'string' || !input.action.trim())) {
    return reject('Structured transitions require both location and action');
  }
  if (input?.directive !== undefined && typeof input.directive !== 'string') return reject('Invalid directive');
  const directive = input?.directive?.trim() ?? '';
  if (!structured && !directive) return reject('timeline_transition requires either (location + action) or directive');
  const planner = structured ? undefined : llm;
  if (!structured && !planner) return reject('Timeline LLM client unavailable for natural-language directive');
  if (input.mode !== undefined && !WRITABLE_MODES.includes(input.mode)) return reject('Invalid transition mode');
  if (input.emotionTags !== undefined && !isStringList(input.emotionTags)) return reject('Invalid emotionTags');

  try {
    const anchor = await deps.currentTime();
    const { contract: persona, should_constrain_generation } = await deps.personaContext(!structured);
    const window = await deps.store.listRecentWindow(anchor.now);
    const plan = planner
      ? await planDirective(directive, planner, deps, anchor, window, should_constrain_generation ? persona : undefined)
      : structuredPlan(input, window);
    const mode = plan?.interruption_handling;
    if (mode === 'reject') {
      const reason = typeof plan.reject_reason === 'string' && plan.reject_reason.trim();
      return reject('Transition rejected: ' + (reason || 'Incompatible physical state constraints.'), 'rejected');
    }
    if (!WRITABLE_MODES.includes(mode)) return reject('Invalid transition plan');
    const parent = mode === 'insert_micro_task' ? window.activeMacro : null;
    if (mode === 'insert_micro_task' && !parent) return reject('A micro-task requires an active macro event', 'rejected');

    const change = input.appearance || plan.appearance_change_reason;
    const guard = await prepareTimelineEvent({
      draft: {
        ...plan,
        appearance_transition: change ? 'change_required' : undefined,
        appearance_change_reason: plan.appearance_change_reason ?? 'explicit_transition',
      },
      source: 'explicit_transition', anchor, persona, store: deps.store, parent,
      ...(parent ? { phase: 'micro_task', progress: microTaskProgress(anchor.now, parent) } : {}),
    });
    if (!guard.ok || !guard.event) return reject('Transition blocked by guard: ' + guard.issues.join('; '), 'rejected');

    // Prepare optional metadata before the transaction. Only expose it after a confirmed write.
    const effect = plan.persona_patch ? buildPersonaEffectEmission({
      workspaceDir: deps.workspaceDir, agentId: deps.agentId, transitionEventId: guard.event.event_id, patch: plan.persona_patch,
    }) : undefined;
    const result = await deps.store.commitScene(guard.event, mode, anchor.now);
    if (!result.written || !result.event) return reject('Timeline transition was not committed');
    if (effect) clearPersonaProfileMemo();
    const transition = committedTransition(
      result.event, mode, typeof plan.summary === 'string' ? plan.summary : undefined, result.truncatedEventId, effect,
    );
    const message = result.truncatedEventId
      ? 'State transition interrupted prior active event and committed.' : 'State transition committed.';
    return transitionResult('committed', message, llm?.callCount ?? 0, deps.traceLogPath, transition);
  } catch {
    return reject('Transition failed. Check the timeline before retrying.');
  }
}

export const timelineTransitionToolSpec = {
  name: 'timeline_transition',
  description:
    'Commit an explicit physical state/location/activity transition (e.g. go shower, go for a walk, move cities, change job). Supply structured fields (location + action) for zero-LLM instant execution, or pass a natural-language directive.',
  inputSchema: {
    type: 'object',
    properties: {
      directive: { type: 'string', description: 'Optional natural-language directive when structured fields are not provided.' },
      location: { type: 'string', description: 'New concrete location.' },
      city: { type: 'string', description: 'Optional city name.' },
      action: { type: 'string', description: 'New concrete ongoing activity.' },
      activityMode: {
        type: 'string',
        enum: ACTIVITY_MODES,
      },
      appearance: { type: 'string', description: 'Current outfit/appearance if changed.' },
      appearanceChangeReason: { type: 'string' },
      emotionTags: { type: 'array', items: { type: 'string' } },
      estimatedDurationMinutes: { type: 'integer', minimum: 1 },
      mode: { type: 'string', enum: WRITABLE_MODES },
      lightingHint: { type: 'string' },
      framingHint: { type: 'string' },
      locationProps: { type: 'array', items: { type: 'string' } },
      environmentMood: { type: 'string' },
      socialContext: { type: 'string', enum: SOCIAL_CONTEXTS },
      personaPatch: {
        type: 'object',
        description: 'Optional Zhuang-Yan Persona Patch (6 closed domains: relocation, career_change, durable_rhythm_change, appearance_style_shift, living_environment_change, durable_habit_change).',
      },
    },
    additionalProperties: false,
  },
  outputSchema: {
    type: 'object',
    properties: {
      ok: { type: 'boolean' },
      trace_id: { type: 'string' },
      llm_calls: { type: 'integer' },
      transition: { type: 'object' },
      notes: { type: 'array', items: { type: 'string' } },
    },
  },
};
