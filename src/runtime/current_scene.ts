import { prepareTimelineEvent, type TimelineAnchor } from '../core/event_candidate';
import { latestScene, pendingJourney } from '../core/life_scene';
import { OBSERVATION_PROMPT, needsMacroDetail, observationDraft } from '../core/observation';
import { verifiedEpisode } from '../core/scene_city';
import { sceneRhythm, isSleepGap } from '../core/world_rhythm';
import { formatTimestampInTimeZone } from '../lib/time-utils';
import { resolveAppearance, unspecifiedAppearance } from '../lib/inherit-appearance';
import type { TimelineEventV3 } from '../lib/types';
import type { PersonaContractV1 } from '../persona/persona_contract';
import { isEventActiveAt, type RecentWindowSnapshot } from '../storage/timeline_event_store';
import { describeCandidate } from '../tools/timeline_resolution_policy';
import type { TimelineResolveDependencies } from '../tools/timeline_resolve';
import { prepareLifeWindow } from './life_window';

interface Dependencies extends TimelineResolveDependencies {
  partition: string;
}

interface Observation {
  signal?: AbortSignal;
  assertActive(): void;
}

function localAnchor(anchor: TimelineAnchor, previous?: TimelineEventV3): TimelineAnchor {
  return previous?.timezone ? formatTimestampInTimeZone(new Date(anchor.now), previous.timezone) : anchor;
}

function modelInput(
  anchor: TimelineAnchor, persona: PersonaContractV1, window: RecentWindowSnapshot, previous?: TimelineEventV3,
) {
  const recent = window.recentEvents.length ? window.recentEvents.slice(-6) : previous ? [previous] : [];
  return JSON.stringify({
    anchor,
    world_rhythm: sceneRhythm(anchor, previous, persona.identity),
    ...(window.activeMacro && { active_macro: describeCandidate(window.activeMacro, Date.parse(anchor.now)) }),
    persona: {
      identity: persona.identity, rhythm: persona.rhythm, appearance: persona.appearance,
      temperament: persona.soul.temperament, habits: persona.memory.long_term_habits, scene: persona.scene,
      constraints: persona.constraints, world_rhythm_constraints: persona.world_rhythm_constraints,
    },
    recent: recent.map(event => describeCandidate(event, Date.parse(anchor.now))),
  });
}

// One instance per registered timeline. Callers can share a proposal, never
// another caller's authorization or right to commit. Storage CAS arbitrates
// between independent plugin instances and explicit transitions.
export class CurrentSceneObserver {
  private readonly pending = new Map<string, Promise<unknown>>();

  async observe(deps: Dependencies, invocation: Observation) {
    const { store, lookbackHours = 72 } = deps;
    const check = () => {
      invocation.signal?.throwIfAborted();
      invocation.assertActive();
    };
    check();
    const revision = await store.readRevision();
    const clock = await deps.currentTime();
    const { contract, should_constrain_generation: hasProfile } = await deps.personaContext();
    const window = await prepareLifeWindow(store, clock, contract, lookbackHours, true, check);
    check();
    const previous = latestScene(window) ?? (await store.queryEvents({ toIso: clock.now, limit: 1 }))[0];
    const anchor = localAnchor(clock, previous);
    const result = { anchor, window, contract };
    const parent = window.activeMacro;
    const refresh = async () => {
      const now = await deps.currentTime();
      const fresh = await store.listRecentWindow(now.now, lookbackHours);
      check();
      return { anchor: localAnchor(now, latestScene(fresh)), window: fresh, contract };
    };
    const active = window.activeInstant ?? parent;
    if (active && hasProfile && !active.fitting && unspecifiedAppearance(active.appearance)) {
      const day = await store.listDayEvents(active.local_date, active.timestamp);
      const style = resolveAppearance(day, active.appearance, undefined, contract.appearance, active.action, {
        scene: active, season: sceneRhythm(anchor, active)?.season,
      });
      if (!unspecifiedAppearance(style.appearance)) {
        await store.fillCurrentAppearance(active.event_id, style.appearance, (await deps.currentTime()).now,
          { revision, assertActive: check });
        return refresh();
      }
    }
    if (window.activeInstant || (parent && !needsMacroDetail(parent)) || !deps.llmClient ||
        (!previous && !hasProfile) || pendingJourney(previous) ||
        isSleepGap(anchor.now, contract.world_rhythm_constraints)) return result;
    if (revision !== await store.readRevision()) return refresh();
    check();
    const key = JSON.stringify([deps.partition, revision]);
    let proposal = this.pending.get(key);
    if (!proposal) {
      const timeoutMs = Math.min(deps.llmTimeoutMs ?? 12_000, 12_000);
      // Bound the shared proposal even if a provider ignores its abort signal.
      // One cancelled viewer cannot abort the request for another viewer.
      const request = deps.llmClient.completeJson({
        agentId: deps.agentId, purpose: 'timeline-v3-observe-current', systemPrompt: OBSERVATION_PROMPT,
        userPrompt: modelInput(anchor, contract, window, previous), allowIsolatedFallback: false,
        useUtilityModel: true, reasoning: 'off', maxTokens: 1536, timeoutMs, retryTransient: false,
      }).then(res => res.data);
      let timer: NodeJS.Timeout;
      const deadline = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('Current scene timed out')), timeoutMs);
        timer.unref();
      });
      proposal = Promise.race([request, deadline]).finally(() => clearTimeout(timer));
      this.pending.set(key, proposal);
    }
    try {
      const data = await proposal;
      check();
      const draft = observationDraft(data, anchor, contract, previous && verifiedEpisode(previous));
      if (!draft) return refresh();
      if (parent) {
        const remaining = Math.floor(parent.estimated_duration_minutes - (Date.parse(anchor.now) - Date.parse(parent.timestamp)) / 60_000);
        if (remaining < 1 || draft.location !== parent.location || draft.action === parent.action ||
            (draft.appearance && draft.appearance !== parent.appearance) ||
            (parent.activity_mode !== 'unknown' && draft.activity_mode !== parent.activity_mode)) return refresh();
        draft.appearance = parent.appearance;
        draft.estimated_duration_minutes = Math.min(remaining, draft.estimated_duration_minutes ?? 30);
      }
      const guard = await prepareTimelineEvent({
        draft, source: 'resolve_generated', anchor, store, window, persona: contract, parent,
        // The retained host store rejects explicit undefined fields. Keep
        // the child's inferred capture conditions on legacy parents.
        ...(parent && { phase: 'current_activity', facts: {
          ...(parent.capture && { capture: parent.capture }),
          ...(parent.place && { place: parent.place }),
        } }),
      });
      if (!guard.ok || !guard.event || (parent && guard.event.appearance !== parent.appearance)) return refresh();
      const now = (await deps.currentTime()).now;
      if (!isEventActiveAt(guard.event, Date.parse(now))) return refresh();
      // Expired duplicates are history. A fresh observation starts at the
      // observation instant and can only fill an empty, unchanged window.
      await store.commitScene(guard.event, 'observation', now, undefined, undefined, { revision, assertActive: check });
      return await refresh();
    } finally {
      if (this.pending.get(key) === proposal) this.pending.delete(key);
    }
  }
}
