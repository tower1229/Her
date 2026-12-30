import { isStringList, prepareTimelineEvent, type SceneDraft, type TimelineAnchor } from '../core/event_candidate';
import { resolveCity, type City } from '../geography';
import { latestScene, lifeScene, OPERATIONS, type LifeRequest } from '../core/life_scene';
import { verifiedEpisode } from '../core/scene_city';
import { sceneRhythm } from '../core/world_rhythm';
import { buildTraceV3, makeTraceId, type TimelineTraceV3 } from '../core/trace';
import { ACTIVITY_MODES, type ActivityMode } from '../lib/timeline_semantics';
import { timestampMillis } from '../lib/timeline-time';
import { addMinutesToTimestampString } from '../lib/time-utils';
import { SOCIAL_CONTEXTS, type TimelineEventV3, type TimelineSocialContext } from '../lib/types';
import { clearPersonaProfileMemo } from '../persona/load_persona_contract';
import type { PersonaContractV1 } from '../persona/persona_contract';
import { ALLOWED_PERSONA_PATCH_TYPES, buildPersonaEffectEmission, normalizePersonaPatchV1, type PersonaEffectEmission, type PersonaPatchV1 } from '../persona/persona_effect_exchange';
import { measureLlmCalls, type LlmJsonClient } from '../runtime/llm_json_client';
import type { RecentWindowSnapshot, TimelineEventStore } from '../storage/timeline_event_store';
import { appendTraceLog } from '../storage/trace_log';

const WRITABLE_MODES = ['interrupt', 'insert_micro_task', 'append'] as const;
type WritableMode = typeof WRITABLE_MODES[number];
export type TransitionMode = WritableMode | 'reject';

export interface TimelineTransitionInput extends LifeRequest {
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
  requireOperation?: boolean;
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
    journey?: TimelineEventV3['journey'];
    appearance: string;
    place?: string;
    mirror?: string;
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

const CITY_INPUT = 'Use the exact city name or CC/city first. Use CC/area/city for namesakes only with a known catalog area. Never guess area codes. Keep location city-free.';
const TRANSITION_SYSTEM_PROMPT = [
  'You are the Timeline v3 state transition planner.',
  CITY_INPUT,
  'Keep location an immediate setting. Never infer travel destinations from the home address.',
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
  '- {"type":"appearance_style_shift","default_home_style":"optional","default_outing_style":"optional","default_exercise_style":"optional","aesthetic_bias":"optional","style_constraints_add":["optional"]}',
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
    place_name: input.placeName,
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
      world_rhythm: sceneRhythm(anchor, latestScene(window), persona?.identity),
      active_instant: window.activeInstant && verifiedEpisode(window.activeInstant),
      active_macro: window.activeMacro && verifiedEpisode(window.activeMacro),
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

// A directive may have an explicit city as well as a planner result. Never
// let either one overwrite a conflicting relocation, or resolve an ambiguous
// explicit name using a city guessed by the planner.
function transitionDestination(name?: string, patch?: PersonaPatchV1, requested?: City) {
  let target = requested;
  if (patch?.type === 'relocation') {
    const normalized = normalizePersonaPatchV1(patch);
    if (normalized?.type !== 'relocation') return { ok: false } as const;
    const city = resolveCity(normalized);
    if (!city || (target && city.id !== target.id)) return { ok: false } as const;
    target = city;
  }
  if (name !== undefined) {
    const city = resolveCity({ city: name, id: target?.id });
    if (!city) return { ok: false } as const;
    target = city;
  }
  return { ok: true, city: target } as const;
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
    appearance: event.appearance,
    ...(event.place && { place: event.place.name }),
    ...(event.capture && { mirror: event.capture.mirror }),
    ...(event.journey && { journey: event.journey }),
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
  if (effect) notes.push(`Emitted persona_effect (${effect.patch.type}) for Zhuang-Yan after_tool_call sync. This confirms only the timeline write, not the separate profile update.`);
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

  if (deps.requireOperation && !input?.operation) {
    return reject('Do not replace a failed trip or shopping operation with a generic event. Correct the operation or ask the user for the missing information.', 'rejected');
  }
  if (input?.operation && !OPERATIONS.includes(input.operation)) return reject('Invalid operation');
  if (input?.operation && input.personaPatch) return reject('Travel and shopping do not change the permanent profile');
  const structured = !!input?.operation || input?.location !== undefined || input?.action !== undefined;
  if (!input?.operation && structured && (typeof input.location !== 'string' || !input.location.trim() ||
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
    const requested = transitionDestination(input.city, input.personaPatch);
    if (!requested.ok) return reject('Unverified or ambiguous city. Confirm CC/area/city and timezone.', 'rejected');
    const anchor = await deps.currentTime();
    const { contract: persona, should_constrain_generation } = await deps.personaContext(!structured);
    const window = await deps.store.listRecentWindow(anchor.now);
    const life = input.operation ? lifeScene(input, latestScene(window), timestampMillis(anchor.now), persona) : undefined;
    if (typeof life === 'string') return reject(life, 'rejected');
    const plan: TransitionPlan = life ? { ...life.draft, interruption_handling: 'interrupt' } : planner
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

    const destination = life ? transitionDestination(plan.city) : planner
      ? transitionDestination(plan.city, plan.persona_patch, requested.city) : requested;
    if (!destination.ok) return reject('Unverified, ambiguous or conflicting city. Confirm CC/area/city and timezone.', 'rejected');
    const change = life || input.appearance || plan.appearance_change_reason;
    const guard = await prepareTimelineEvent({
      draft: {
        ...plan, city: destination.city?.selector,
        appearance_transition: change ? 'change_required' : undefined,
        appearance_change_reason: plan.appearance_change_reason,
      },
      source: 'explicit_transition', anchor, persona, store: deps.store, parent, window, facts: life?.facts,
      statedAppearance: Boolean(input.appearance && !life),
      relocation: (input.personaPatch ?? plan.persona_patch)?.type === 'relocation',
      ...(parent ? { phase: 'micro_task', progress: microTaskProgress(anchor.now, parent) } : {}),
    });
    if (!guard.ok || !guard.event) return reject('Transition blocked by guard: ' + guard.issues.join('; '), 'rejected');

    // Prepare optional metadata before the transaction. Only expose it after a confirmed write.
    const patch = input.personaPatch ?? plan.persona_patch;
    const effect = patch ? buildPersonaEffectEmission({
      workspaceDir: deps.workspaceDir, agentId: deps.agentId, transitionEventId: guard.event.event_id, patch,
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
    'Change your own physical state only after accepting a request. Use operation for shopping and travel. If it fails, correct the operation or ask for clarification. Departure starts a journey, never instant arrival. For other changes supply location + action, or a directive. Wait for a committed transition before requesting a photo.',
  inputSchema: {
    type: 'object',
    properties: {
      operation: { type: 'string', enum: OPERATIONS, description: 'Use go_shopping + placeName to set out. go_home starts the trip home. travel + city starts a trip, cancel_trip cancels. At the store use try_on + item (also for changing garments), return_item, leave_shop (returns garment and goes outside), or buy only after explicit checkout.' },
      placeName: { type: 'string', description: 'Only an explicitly requested known public place, e.g. 前滩太古里. Omit for unnamed venues.' },
      departAt: { type: 'string', description: 'Only for a scheduled trip, ISO timestamp with offset. Omit for immediate departure.' },
      item: { type: 'string', maxLength: 50, description: 'Garment including color for try_on or explicit purchase.' },
      priceYuan: { type: 'number', minimum: 0, description: 'Only a known payment amount, never estimate.' },
      directive: { type: 'string', description: 'Optional natural-language directive when structured fields are not provided.' },
      location: { type: 'string', description: 'New concrete location.' },
      city: { type: 'string', description: CITY_INPUT },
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
        required: ['type'],
        properties: {
          type: { type: 'string', enum: ALLOWED_PERSONA_PATCH_TYPES },
          city: { type: 'string', description: CITY_INPUT }, country: { type: 'string' }, timezone: { type: 'string' },
          occupation_style: { type: 'string' }, base_environment: { type: 'string' },
          default_home_style: { type: 'string' }, default_outing_style: { type: 'string' },
          default_exercise_style: { type: 'string' }, aesthetic_bias: { type: 'string' },
          windows: { type: 'object', additionalProperties: true },
          ...Object.fromEntries([
            'style_constraints_add', 'style_constraints_remove', 'common_zones_add', 'common_zones_remove',
            'plausible_locations_add', 'long_term_habits_add', 'long_term_habits_remove', 'durable_commitments_add',
            'important_non_temporal_facts_add', 'plausible_activities_add',
          ].map(key => [key, { type: 'array', items: { type: 'string' } }])),
        },
        additionalProperties: false,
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
