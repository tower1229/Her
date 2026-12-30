import type { OpenClawPluginApi, OpenClawPluginToolContext } from 'openclaw/plugin-sdk/core';
import { buildPresentConsumptionView } from '../core/consumption_view';
import type { TimelineConsumptionView } from '../lib/types';
import { TIMELINE_PLUGIN_ID } from '../plugin_metadata';
import { timelineResolve } from '../tools/timeline_resolve';
import type { TimelineTransitionOutput } from '../tools/timeline_transition';
import { resolveWorkspaceDir, type TimelineRuntime } from './timeline_scope';
import { normalizeWorkspaceScope, registerSceneProvider, type SceneInvocation, type SceneReadRequest,
  type SceneReadResponse, type SceneReference } from './scene_provider_protocol';
import type { ObservationTurn } from './observation_turn';

export { normalizeWorkspaceScope, SCENE_PROVIDER_SYMBOL, SCENE_PROVIDER_V2_SYMBOL, type SceneLookup,
  type SceneProviderV1, type SceneProviderV2, type SceneReadRequest, type SceneReadResponse } from './scene_provider_protocol';

const TICKET_TTL_MS = 30_000;
const MAX_TRANSITIONS = 512;
const MAX_TICKETS = 256;

interface AuthorizationTicket extends SceneInvocation {
  workspaceRealPath: string;
  transitionState: string | null | undefined;
  expiresAt: number;
  request?: ObservationTurn['request'];
  signal?: AbortSignal;
  intent: 'history' | 'previous' | 'current';
  canFill: boolean;
}

function setBounded<K, V>(map: Map<K, V>, key: K, value: V, limit: number): void {
  map.delete(key);
  map.set(key, value);
  if (map.size > limit) {
    const oldest = map.keys().next().value;
    if (oldest !== undefined) map.delete(oldest);
  }
}

export interface SceneProviderBridge {
  beginTransition(ctx: OpenClawPluginToolContext): void;
  recordTransition(ctx: OpenClawPluginToolContext, result: TimelineTransitionOutput): void;
  dispose(): void;
}

const denied = { ok: false, code: 'SCENE_UNAUTHORIZED', message: '无法确认本次拍照请求的会话授权。' } as const;
const changed = { ok: false, code: 'TRANSITION_FAILED', message: '现场变更失败或已失效，未拍摄。' } as const;
const unavailable = { ok: false, code: 'SCENE_UNAVAILABLE', message: '暂时无法确认生活现场，未拍摄。' } as const;
const missing = { ok: false, code: 'SCENE_MISSING', message: '没有找到可确认的拍摄现场。' } as const;

// Only camera-facing facts cross the v2 boundary. Do not forward the
// resolver's prose, confidence, history, or other actor's information.
function cameraView(view: TimelineConsumptionView) {
  const scene = view.scene;
  return {
    query: { preset: view.query.preset }, fact: { status: view.fact.status },
    ...(scene && { scene: {
      event_id: scene.event_id, location: scene.location, activity: scene.activity, activity_mode: scene.activity_mode,
      appearance: scene.appearance, capture: scene.capture, place: scene.place,
      city: scene.city, city_id: scene.city_id, city_selector: scene.city_selector,
      local_timestamp: scene.local_timestamp, observed_timestamp: scene.observed_timestamp, timezone: scene.timezone,
      calendar_date: scene.calendar_date, time_of_day: scene.time_of_day, season: scene.season,
      daylight_phase: scene.daylight_phase, lighting_hint: scene.lighting_hint, location_props: scene.location_props,
      framing_hint: scene.framing_hint,
    } }),
  };
}

// Both versions consume the same single-use ticket. Only v2 current observation
// can fill a gap, and only for the specific private request admitted by Her.
export function createSceneProviderBridge(
  api: OpenClawPluginApi,
  runtime: TimelineRuntime,
  now: () => number = () => Date.now(),
): SceneProviderBridge {
  const transitions = new Map<string, string | null>();
  const tickets = new Map<string, AuthorizationTicket>();
  let disposed = false;

  function prune(currentMs: number) {
    for (const [id, ticket] of tickets) if (ticket.expiresAt <= currentMs) tickets.delete(id);
  }

  function take(request: SceneInvocation): AuthorizationTicket | undefined {
    const ticket = tickets.get(request.toolCallId);
    tickets.delete(request.toolCallId);
    if (disposed || !ticket || ticket.expiresAt <= now() || ticket.signal?.aborted ||
        ticket.agentId !== request.agentId || ticket.sessionKey !== request.sessionKey ||
        ticket.workspaceRealPath !== normalizeWorkspaceScope(request.workspaceDir) ||
        (ticket.runId && request.runId && ticket.runId !== request.runId) ||
        (ticket.request && runtime.turns.get(ticket.runId)?.request !== ticket.request)) return;
    return ticket;
  }

  function transition(ticket: AuthorizationTicket) {
    return ticket.runId && transitions.has(ticket.runId) ? transitions.get(ticket.runId) : ticket.transitionState;
  }

  const readScene = async (request: SceneReadRequest, visualOnly = false): Promise<SceneReadResponse> => {
    const ticket = take(request);
    const mode = request.lookup?.mode;
    // Treat the registry as an untyped boundary. In particular a missing mode
    // must never reach timelineResolve's write-capable default.
    if (!ticket || (mode !== 'read_only' && mode !== 'read_only_fast') || typeof request.lookup.query !== 'string') return denied;
    const expected = transition(ticket);
    if (expected === null) return changed;
    try {
      const scope = runtime.scope(ticket);
      const resolved = await timelineResolve({ mode, query: request.lookup.query }, { ...scope, photoHistory: mode === 'read_only' });
      if (resolved.error) return { ok: false, code: 'HISTORY_UNCLEAR', message: resolved.error.message };
      if (transition(ticket) !== expected) return changed;
      if (!resolved.result || resolved.result.window.preset === 'unknown' || !resolved.resolution_summary.sources.length) return unavailable;
      const view = resolved.result.consumption;
      return { ok: true, resolved: { ok: true, result: { consumption: visualOnly ? cameraView(view) : view } },
        expectedEventId: mode === 'read_only_fast' ? expected : undefined };
    } catch {
      return unavailable;
    }
  };

  const observeCurrent = async (request: SceneInvocation & { signal?: AbortSignal }): Promise<SceneReadResponse> => {
    const ticket = take(request);
    if (!ticket || ticket.intent !== 'current' || ticket.runId !== request.runId ||
        Object.keys(request).some(k => !['agentId', 'sessionKey', 'workspaceDir', 'toolCallId', 'runId', 'signal'].includes(k))) return denied;
    const expected = transition(ticket);
    if (expected === null) return changed;
    const turn = runtime.turns.get(ticket.runId);
    const binding = ticket.request;
    if (turn?.owner === false || (binding && (binding.workspace !== ticket.workspaceRealPath ||
        binding.agentId !== ticket.agentId || binding.sessionKey !== ticket.sessionKey))) return denied;
    const mayFill = ticket.canFill && binding && turn?.request === binding;
    const assertActive = () => {
      ticket.signal?.throwIfAborted();
      request.signal?.throwIfAborted();
      if (disposed || ticket.expiresAt <= now() || transition(ticket) !== expected ||
          (binding && (runtime.turns.get(ticket.runId)?.request !== binding || turn?.owner === false))) {
        throw new Error('Observation is no longer current');
      }
    };
    try {
      assertActive();
      const deps = runtime.scope(ticket);
      const bound = expected ?? turn?.observed?.eventId;
      if (expected === undefined && turn?.observed && !bound) return missing;
      const observe = mayFill && !bound;
      // A fresh toolCallId in the same admission must not retry a failed
      // proposal. Reserve the attempt before yielding, as the prompt hook does.
      if (observe && turn) turn.observed = {};
      const current = observe ? await runtime.observer.observe(deps, { assertActive, signal: request.signal }) : undefined;
      const anchor = current?.anchor ?? await deps.currentTime();
      const window = current?.window ?? await deps.store.listRecentWindow(anchor.now, deps.lookbackHours);
      assertActive();
      const event = window.activeInstant ?? window.activeMacro;
      if (bound && event?.event_id !== bound) return changed;
      if (!event) return missing;
      const at = expected ? anchor.now : turn?.observed?.at ?? anchor.now;
      if (observe && turn) turn.observed = { eventId: event.event_id, at };
      const consumption = buildPresentConsumptionView({
        event, preset: 'now', observeAtIso: at, resolutionMode: 'observe_current', sourceType: 'canon',
      });
      return { ok: true, resolved: { ok: true, result: { consumption: cameraView(consumption) } }, expectedEventId: event.event_id };
    } catch {
      return transition(ticket) !== expected ? changed : unavailable;
    }
  };

  async function revisitScene(request: SceneInvocation & { reference: SceneReference }): Promise<SceneReadResponse> {
    const ticket = take(request);
    if (!ticket || ticket.intent !== 'previous' || ticket.runId !== request.runId ||
        typeof request.reference?.eventId !== 'string' || typeof request.reference.observedAt !== 'string') return denied;
    if (transition(ticket) !== undefined) return changed;
    const { eventId, observedAt } = request.reference;
    try {
      const { store, currentTime } = runtime.scope(ticket);
      const revision = await store.readRevision();
      const event = await store.atObservation(eventId, observedAt, (await currentTime()).now);
      if (!event) return missing;
      if (revision !== await store.readRevision() || transition(ticket) !== undefined) return changed;
      if (disposed || ticket.signal?.aborted || ticket.expiresAt <= now()) return unavailable;
      const view = buildPresentConsumptionView({
        event, preset: 'past_point', observeAtIso: observedAt, resolutionMode: 'revisit_scene', sourceType: 'canon',
      });
      return { ok: true, resolved: { ok: true, result: { consumption: cameraView(view) } }, expectedEventId: eventId };
    } catch {
      return unavailable;
    }
  }

  const provider = {
    pluginId: TIMELINE_PLUGIN_ID,
    matchesScope(workspaceRealPath: string, agentId: string) {
      try {
        return normalizeWorkspaceScope(resolveWorkspaceDir(api, { agentId })) === normalizeWorkspaceScope(workspaceRealPath);
      } catch {
        return false;
      }
    },
    readScene,
  };
  const unregisterV1 = registerSceneProvider({ ...provider, version: 1 });
  const unregisterV2 = registerSceneProvider({
    ...provider, version: 2, observeCurrent, revisitScene, readScene: request => readScene(request, true),
  });
  const dispose = () => {
    disposed = true;
    unregisterV1();
    unregisterV2();
    runtime.turns.clear();
    tickets.clear();
    transitions.clear();
  };

  api.on('before_tool_call', (event, ctx) => {
    const toolCallId = event.toolCallId ?? ctx.toolCallId;
    const { agentId, sessionKey } = ctx;
    if (disposed || event.toolName !== 'stella_selfie' || !toolCallId) return;
    tickets.delete(toolCallId);
    if (!agentId || !sessionKey || (ctx.toolCallId && ctx.toolCallId !== toolCallId) ||
        (event.runId && ctx.runId && event.runId !== ctx.runId) || ctx.requester?.senderIsOwner === false) return;
    try {
      const workspaceDir = resolveWorkspaceDir(api, { agentId, sessionKey });
      const runId = event.runId ?? ctx.runId;
      const currentMs = now();
      prune(currentMs);
      const params = event.params ?? {};
      const intent = params.intent ?? 'current';
      if (intent !== 'current' && intent !== 'history' && intent !== 'previous') return;
      const request = runtime.turns.get(runId)?.request;
      const canFill = Boolean(request?.photo && (ctx.trigger === undefined || ctx.trigger === 'user') &&
        (params.intent === 'current' || params.intent === undefined) && params.mode !== 'mirror' &&
        params.composition !== 'closer' && !params.historyQuery && !params.setting);
      setBounded(tickets, toolCallId, {
        toolCallId, runId, agentId, sessionKey, workspaceDir,
        workspaceRealPath: normalizeWorkspaceScope(workspaceDir), request, canFill, signal: ctx.abortSignal,
        intent, transitionState: runId ? transitions.get(runId) : undefined,
        expiresAt: currentMs + TICKET_TTL_MS,
      }, MAX_TICKETS);
    } catch {
      tickets.delete(toolCallId);
    }
  }, { matcher: ['stella_selfie'] });

  api.on('agent_end', (event, ctx) => {
    const id = event.runId || ctx.runId;
    if (!id) return;
    runtime.turns.end(id);
    transitions.delete(id);
    for (const [key, ticket] of tickets) if (ticket.runId === id) tickets.delete(key);
  });
  api.on('gateway_stop', dispose);
  api.lifecycle?.registerRuntimeLifecycle?.({ id: 'timeline-scene-provider', dispose });

  return {
    beginTransition(ctx) {
      if (ctx.runId) setBounded(transitions, ctx.runId, null, MAX_TRANSITIONS);
    },
    recordTransition(ctx, result) {
      if (!ctx.runId) return;
      setBounded(transitions, ctx.runId, result.ok ? result.transition?.event_id ?? null : null, MAX_TRANSITIONS);
    },
    dispose,
  };
}
