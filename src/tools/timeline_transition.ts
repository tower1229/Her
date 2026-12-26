import { TimelineEventV3, TimelineSocialContext } from '../lib/types';
import { ActivityMode, isActivityMode } from '../lib/timeline_semantics';
import { computeFingerprint } from '../lib/fingerprint';
import { addMinutesToTimestampString, formatDate, parseTimestampParts } from '../lib/time-utils';
import { timestampMillis } from '../lib/timeline-time';
import { TimelineEventStore } from '../storage/timeline_event_store';
import { appendTraceLog } from '../storage/trace_log';
import { defaultDurationForActivityMode } from '../core/consumption_view';
import { validateAndNormalizeEvent } from '../core/event_guard';
import { buildTraceV3, makeTraceId, TimelineTraceV3 } from '../core/trace';
import { PersonaContractV1 } from '../persona/persona_contract';
import { clearPersonaProfileMemo } from '../persona/load_persona_contract';
import {
  PersonaEffectEmission,
  PersonaPatchV1,
  buildPersonaEffectEmission,
  normalizePersonaPatchV1,
} from '../persona/persona_effect_exchange';
import { LlmJsonClient } from '../runtime/llm_json_client';

export type TransitionMode = 'interrupt' | 'insert_micro_task' | 'append' | 'reject';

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
  mode?: Exclude<TransitionMode, 'reject'>;
  lightingHint?: string;
  framingHint?: string;
  locationProps?: string[];
  environmentMood?: string;
  socialContext?: TimelineSocialContext;
  personaPatch?: PersonaPatchV1;
}

export interface TimelineTransitionDependencies {
  store: TimelineEventStore;
  currentTime: () => Promise<{ now: string; timezone: string }>;
  personaContext: () => Promise<{ contract: PersonaContractV1; should_constrain_generation: boolean }>;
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

interface LlmTransitionPlan {
  interruption_handling: TransitionMode;
  reject_reason?: string;
  summary: string;
  location: string;
  city?: string;
  action: string;
  activity_mode?: ActivityMode;
  appearance?: string;
  appearance_change_reason?: string;
  emotion_primary?: string;
  emotion_secondary?: string;
  estimated_duration_minutes?: number;
  lighting_hint?: string;
  framing_hint?: string;
  location_props?: string[];
  environment_mood?: string;
  social_context?: TimelineSocialContext;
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
  'Output strict JSON only.',
].join('\n');

export async function timelineTransition(
  input: TimelineTransitionInput,
  deps: TimelineTransitionDependencies,
): Promise<TimelineTransitionOutput> {
  const traceId = makeTraceId('tlt');
  let llmCalls = 0;

  try {
    const hasStructured = Boolean(input.location?.trim() && input.action?.trim());
    if (!hasStructured && !input.directive?.trim()) {
      throw new Error('timeline_transition requires either (location + action) or directive');
    }

    const { now, timezone } = await deps.currentTime();
    const personaLoaded = await deps.personaContext();
    const persona = personaLoaded.contract;
    const recentWindow = await deps.store.listRecentWindow(now, 72, 7, 120);

    let mode: TransitionMode;
    let summary: string;
    let location: string;
    let city: string | undefined;
    let action: string;
    let activityMode: ActivityMode;
    let appearance: string;
    let appearanceChangeReason: string | undefined;
    let emotionPrimary: string;
    let emotionSecondary: string | undefined;
    let durationMinutes: number;
    let lightingHint: string | undefined;
    let framingHint: string | undefined;
    let locationProps: string[] | undefined;
    let environmentMood: string | undefined;
    let socialContext: TimelineSocialContext | undefined;
    let personaPatch: PersonaPatchV1 | undefined;

    if (hasStructured) {
      // Zero-LLM fast path when main model supplies structured arguments directly.
      mode = input.mode || (recentWindow.activeInstant ? 'interrupt' : 'append');
      location = input.location!.trim();
      city = input.city?.trim() || persona.identity.home_city;
      action = input.action!.trim();
      summary = `${location}：${action}`;
      activityMode = isActivityMode(input.activityMode) ? input.activityMode : 'unknown';
      appearance = input.appearance?.trim() || persona.appearance.default_home_style || '日常穿着';
      appearanceChangeReason = input.appearanceChangeReason;
      emotionPrimary = input.emotionTags?.[0]?.trim() || '平静';
      emotionSecondary = input.emotionTags?.[1]?.trim();
      durationMinutes = input.estimatedDurationMinutes || defaultDurationForActivityMode(activityMode);
      lightingHint = input.lightingHint;
      framingHint = input.framingHint;
      locationProps = input.locationProps;
      environmentMood = input.environmentMood;
      socialContext = input.socialContext;
      personaPatch = normalizePersonaPatchV1(input.personaPatch) ?? undefined;
    } else {
      if (!deps.llmClient) {
        throw new Error('Timeline LLM client unavailable for natural-language directive');
      }
      llmCalls = 1;
      const res = await deps.llmClient.completeJson<LlmTransitionPlan>({
        agentId: deps.agentId || 'main',
        systemPrompt: TRANSITION_SYSTEM_PROMPT,
        userPrompt: JSON.stringify({
          directive: input.directive,
          anchor: { now, timezone },
          persona: personaLoaded.should_constrain_generation ? persona : undefined,
          active_instant: recentWindow.activeInstant,
          active_macro: recentWindow.activeMacro,
        }),
        purpose: 'timeline-v3-transition',
        timeoutMs: deps.llmTimeoutMs,
      });
      const plan = res.data;
      if (plan.interruption_handling === 'reject') {
        const notes = [`Transition rejected: ${plan.reject_reason || 'Incompatible physical state constraints.'}`];
        const trace = buildTraceV3({
          operation: 'timeline_transition',
          outcome: 'rejected',
          llm_calls: llmCalls,
          notes,
        }, traceId);
        if (deps.traceLogPath) appendTraceLog(trace as unknown as Record<string, unknown>, deps.traceLogPath);
        return { ok: false, trace_id: traceId, llm_calls: llmCalls, notes, trace };
      }

      mode = plan.interruption_handling || 'interrupt';
      summary = plan.summary || `${plan.location}：${plan.action}`;
      location = String(plan.location || '').trim();
      city = plan.city?.trim() || persona.identity.home_city;
      action = String(plan.action || '').trim();
      activityMode = isActivityMode(plan.activity_mode) ? plan.activity_mode : 'unknown';
      appearance = plan.appearance?.trim() || persona.appearance.default_home_style || '日常穿着';
      appearanceChangeReason = plan.appearance_change_reason;
      emotionPrimary = plan.emotion_primary?.trim() || '平静';
      emotionSecondary = plan.emotion_secondary?.trim();
      durationMinutes = plan.estimated_duration_minutes || defaultDurationForActivityMode(activityMode);
      lightingHint = plan.lighting_hint;
      framingHint = plan.framing_hint;
      locationProps = plan.location_props;
      environmentMood = plan.environment_mood;
      socialContext = plan.social_context;
      personaPatch = normalizePersonaPatchV1(plan.persona_patch) ?? undefined;
    }

    const eventId = `trans-${Date.now()}${String(Math.floor(Math.random() * 100)).padStart(2, '0')}`;
    const nowParts = parseTimestampParts(now);
    const localDate = nowParts ? formatDate(nowParts) : now.slice(0, 10);

    let parentEventTag: string | undefined;
    let parentEventPhase: string | undefined;
    let parentEventProgress: number | undefined;
    if (mode === 'insert_micro_task' && recentWindow.activeMacro) {
      const parent = recentWindow.activeMacro;
      parentEventTag = parent.event_id;
      parentEventPhase = 'micro_task';
      const elapsedMin = Math.max(0, (timestampMillis(now) - timestampMillis(parent.timestamp)) / 60_000);
      parentEventProgress = Math.min(1, Number((elapsedMin / Math.max(1, parent.estimated_duration_minutes)).toFixed(2)));
    }

    const candidateEvent: TimelineEventV3 = {
      schema_version: '3.0',
      event_id: eventId,
      timestamp: now,
      local_date: localDate,
      timezone,
      location,
      ...(city ? { city } : {}),
      action,
      activity_mode: activityMode,
      appearance,
      emotion_primary: emotionPrimary,
      ...(emotionSecondary ? { emotion_secondary: emotionSecondary } : {}),
      ...(environmentMood ? { environment_mood: environmentMood } : {}),
      ...(socialContext ? { social_context: socialContext } : {}),
      ...(locationProps?.length ? { location_props: locationProps } : {}),
      ...(lightingHint ? { lighting_hint: lightingHint } : {}),
      ...(framingHint ? { framing_hint: framingHint } : {}),
      estimated_duration_minutes: durationMinutes,
      status: 'active',
      ...(parentEventTag ? { parent_event_tag: parentEventTag, parent_event_phase: parentEventPhase, parent_event_progress: parentEventProgress } : {}),
      source: 'explicit_transition',
      confidence: 0.95,
      fingerprint: computeFingerprint({ timestamp: now, location, action }),
    };

    const dayEvents = await deps.store.listDayEvents(localDate);
    const guard = validateAndNormalizeEvent({
      candidate: candidateEvent,
      nowIso: now,
      dayEvents,
      parentEvent: mode === 'insert_micro_task' ? recentWindow.activeMacro : null,
      persona,
      appearanceLogic: input.appearance || appearanceChangeReason
        ? {
            transition: 'change_required',
            changeReason: appearanceChangeReason || 'explicit_transition',
            outfitMode: 'unknown',
          }
        : undefined,
    });

    if (!guard.ok || !guard.event) {
      const notes = [`Transition blocked by guard: ${guard.issues.join('; ')}`];
      return { ok: false, trace_id: traceId, llm_calls: llmCalls, notes };
    }

    // 2. Write new event first (atomicity: never truncate prior event before new event succeeds).
    await deps.store.putEvent(guard.event);

    // 3. Truncate interrupted active event after new event is persisted.
    let truncatedEventId: string | null = null;
    if (mode === 'interrupt') {
      const toInterrupt = recentWindow.activeInstant || recentWindow.activeMacro;
      if (toInterrupt) {
        const res = await deps.store.truncateEvent(toInterrupt.event_id, now);
        if (res.truncated) truncatedEventId = toInterrupt.event_id;
      }
    }

    // 3. Emit standardized persona_effect payload for Zhuang-Yan's `after_tool_call` listener.
    const personaEffect = personaPatch
      ? buildPersonaEffectEmission({
          workspaceDir: deps.workspaceDir,
          agentId: deps.agentId || 'main',
          transitionEventId: eventId,
          patch: personaPatch,
        })
      : undefined;
    if (personaEffect) {
      clearPersonaProfileMemo();
    }

    const expectedEndAt = addMinutesToTimestampString(now, guard.event.estimated_duration_minutes) ?? now;
    const notes: string[] = [
      mode === 'interrupt' ? 'State transition interrupted prior active event and committed.' : 'State transition committed.',
    ];
    if (personaEffect) {
      notes.push(`Emitted persona_effect (${personaEffect.patch.type}) for Zhuang-Yan after_tool_call sync.`);
    }

    const trace = buildTraceV3({
      operation: 'timeline_transition',
      outcome: 'committed',
      llm_calls: llmCalls,
      event_id: eventId,
      notes,
      details: {
        mode,
        truncatedEventId,
        personaEffectEmitted: Boolean(personaEffect),
        personaEffectType: personaEffect?.patch.type,
      },
    }, traceId);
    if (deps.traceLogPath) appendTraceLog(trace as unknown as Record<string, unknown>, deps.traceLogPath);

    return {
      ok: true,
      trace_id: traceId,
      llm_calls: llmCalls,
      transition: {
        event_id: eventId,
        summary,
        mode,
        estimated_duration_minutes: guard.event.estimated_duration_minutes,
        started_at: now,
        expected_end_at: expectedEndAt,
        truncated_event_id: truncatedEventId,
        ...(parentEventTag ? { parent_event_tag: parentEventTag } : {}),
        requires_persona_update: Boolean(personaEffect),
        ...(personaEffect
          ? {
              persona_patch: personaEffect.patch,
              persona_patch_digest: personaEffect.patch_digest,
              persona_effect: personaEffect,
            }
          : {}),
      },
      notes,
      trace,
    };
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    const trace = buildTraceV3({
      operation: 'timeline_transition',
      outcome: 'error',
      llm_calls: llmCalls,
      error_code: 'TRANSITION_FAILED',
      notes: [`Transition failed: ${msg}`],
    }, traceId);
    if (deps.traceLogPath) appendTraceLog(trace as unknown as Record<string, unknown>, deps.traceLogPath);
    return {
      ok: false,
      trace_id: traceId,
      llm_calls: llmCalls,
      notes: [`Transition failed: ${msg}`],
      trace,
    };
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
        enum: ['sleep', 'bath', 'meal', 'work_or_study', 'commute', 'exercise', 'social', 'shopping', 'leisure', 'domestic', 'errands', 'transition', 'rest', 'unknown'],
      },
      appearance: { type: 'string', description: 'Current outfit/appearance if changed.' },
      appearanceChangeReason: { type: 'string' },
      emotionTags: { type: 'array', items: { type: 'string' } },
      estimatedDurationMinutes: { type: 'integer' },
      mode: { type: 'string', enum: ['interrupt', 'insert_micro_task', 'append'] },
      lightingHint: { type: 'string' },
      framingHint: { type: 'string' },
      locationProps: { type: 'array', items: { type: 'string' } },
      environmentMood: { type: 'string' },
      socialContext: { type: 'string', enum: ['alone', 'with_friends', 'in_conversation', 'public', 'unknown'] },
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
