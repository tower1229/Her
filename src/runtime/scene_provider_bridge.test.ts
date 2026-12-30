import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { OpenClawPluginApi } from 'openclaw/plugin-sdk/core';
import { createInMemoryKeyedStoreV2 } from '../testing/in_memory_keyed_store';
import { TimelineEventStore } from '../storage/timeline_event_store';
import type { TimelineEventV3 } from '../lib/types';
import {
  createSceneProviderBridge,
  normalizeWorkspaceScope,
  SCENE_PROVIDER_SYMBOL,
  type SceneProviderV1,
} from './scene_provider_bridge';
import type { TimelineRuntime } from './timeline_scope';
import { ObservationTurns } from './observation_turn';
import { CurrentSceneObserver } from './current_scene';
import { findSceneProvider } from './scene_provider_protocol';

function findLatestProvider(workspaceDir: string, agentId: string): SceneProviderV1 | undefined {
  const holder = globalThis as Record<PropertyKey, unknown>;
  const map = holder[SCENE_PROVIDER_SYMBOL];
  if (!(map instanceof Map)) return undefined;
  const normalized = normalizeWorkspaceScope(workspaceDir);
  const providers = [...map.values()] as SceneProviderV1[];
  for (let i = providers.length - 1; i >= 0; i -= 1) {
    if (providers[i]?.version === 1 && providers[i]!.matchesScope(normalized, agentId)) {
      return providers[i];
    }
  }
  return undefined;
}

describe('SceneProvider bridge', () => {
  let ws: string;
  let otherWs: string;
  let store: TimelineEventStore;
  let hooks: Map<string, (event: Record<string, unknown>, ctx: Record<string, unknown>) => unknown>;
  let api: OpenClawPluginApi;
  let runtime: TimelineRuntime;
  let nowMs: number;

  beforeEach(async () => {
    ws = fs.mkdtempSync(path.join(os.tmpdir(), 'her-scene-bridge-'));
    otherWs = fs.mkdtempSync(path.join(os.tmpdir(), 'her-scene-other-'));
    nowMs = Date.parse('2026-12-29T12:00:00Z');
    store = new TimelineEventStore(createInMemoryKeyedStoreV2<TimelineEventV3>());
    await store.putEvent({
      schema_version: '3.0',
      event_id: 'evt-current',
      timestamp: '2026-12-29T19:50:00+08:00',
      local_date: '2026-12-29',
      timezone: 'Asia/Shanghai',
      location: '家中客厅窗边',
      city: '上海',
      city_id: 'CN-310000',
      action: '喝热茶',
      activity_mode: 'leisure',
      appearance: '浅灰针织衫',
      emotion_primary: '放松',
      estimated_duration_minutes: 90,
      status: 'active',
      source: 'explicit_transition',
      confidence: 0.9,
      fingerprint: 'fp-current',
    });

    hooks = new Map();
    api = {
      id: 'stella-timeline-plugin',
      config: { agents: { defaults: { workspace: ws } } },
      on(name: string, handler: (event: Record<string, unknown>, ctx: Record<string, unknown>) => unknown) {
        hooks.set(name, handler);
      },
      lifecycle: {},
    } as unknown as OpenClawPluginApi;

    runtime = {
      turns: new ObservationTurns(),
      observer: new CurrentSceneObserver(),
      config: { enablePromptTimelineContext: true, enableAsyncExtraction: true },
      scope: (ctx: { agentId?: string; workspaceDir?: string } | undefined) => ({
        agentId: (ctx?.agentId as string) || 'main',
        workspaceDir: (ctx?.workspaceDir as string) || ws,
        partition: 'test:',
        store,
        lookbackHours: 72,
        currentTime: async () => ({ now: '2026-12-29T20:00:00+08:00', timezone: 'Asia/Shanghai' }),
        personaContext: async () => ({
          contract: {
            schema_version: '1.0',
            identity: { common_zones: [], routine_context: [] },
            soul: { values: [] },
            memory: {
              long_term_habits: [],
              long_term_preferences: [],
              durable_commitments: [],
              recurring_patterns: [],
              important_non_temporal_facts: [],
            },
            rhythm: {
              weekday_bias: [],
              weekend_bias: [],
              morning_bias: [],
              afternoon_bias: [],
              evening_bias: [],
              late_night_bias: [],
            },
            appearance: { change_triggers: [], non_triggers: [], style_constraints: [] },
            scene: {
              plausible_locations: [],
              plausible_activities: [],
              rare_but_possible_scenes: [],
              implausible_or_rare_locations: [],
              implausible_or_rare_activities: [],
            },
            constraints: { must: [], should: [], avoid: [] },
          },
          should_constrain_generation: false,
          available_sources: [],
          trace: {
            source_kind: 'defaults_only',
            files_found: [],
            parse_warnings: [],
            cache_status: 'not_applicable',
            extraction_attempts: 0,
            validation_failures: [],
          },
        }),
        greetingDeps: () => {
          throw new Error('unused');
        },
      }),
    } as unknown as TimelineRuntime;
  });

  afterEach(() => {
    fs.rmSync(ws, { recursive: true, force: true });
    fs.rmSync(otherWs, { recursive: true, force: true });
  });

  it('v2 shares the v1 ticket and never falls through to generation for unauthorized input', async () => {
    const bridge = createSceneProviderBridge(api, runtime, () => nowMs);
    const base = { runId: 'one', agentId: 'main', sessionKey: 'agent:main:main', workspaceDir: ws };
    const ctx = { ...base, trigger: 'user', memoryAudience: { kind: 'owner-private', agentId: 'main' },
      assertMemoryAudienceCurrent: () => {} } as Parameters<ObservationTurns['authorize']>[0];
    const issue = (toolCallId: string, params = {}) => {
      hooks.get('before_tool_call')!({ ...base, toolName: 'stella_selfie', toolCallId, params }, ctx);
      return { ...base, toolCallId };
    };
    const observer = jest.spyOn(runtime.observer, 'observe');
    try {
      const current = findSceneProvider(ws, 'main')!;
      if (current.version !== 2) throw new Error('Expected v2 provider');
      const legacy = findLatestProvider(ws, 'main')!;
      const ticket = issue('readonly');
      expect((await current.observeCurrent(ticket)).ok).toBe(true);
      const fast = { query: '现在', mode: 'read_only_fast' as const };
      expect((await legacy.readScene({ ...ticket, lookup: fast })).ok).toBe(false);
      for (const lookup of [undefined, {}, { query: '现在' }, { query: '现在', mode: 'allow_generate' }]) {
        expect(await legacy.readScene({ ...issue('forged'), lookup } as never)).toMatchObject({ code: 'SCENE_UNAUTHORIZED' });
      }
      runtime.turns.authorize(ctx, normalizeWorkspaceScope(ws), true, 'a');
      const aborted = new AbortController();
      aborted.abort();
      const changed = issue('changed');
      runtime.turns.authorize(ctx, normalizeWorkspaceScope(ws), true, 'b');
      const expired = issue('ttl');
      nowMs += 31_000;
      for (const request of [changed, expired, { ...issue('scope'), workspaceDir: otherWs },
        { ...issue('session'), sessionKey: 'agent:main:direct:other' }, { ...issue('run'), runId: undefined },
        { ...issue('tamper'), appearance: '西装' }, { ...issue('abort'), signal: aborted.signal },
        issue('past', { intent: 'history' }), issue('fantasy', { intent: 'creative' })]) {
        expect((await current.observeCurrent(request)).ok).toBe(false);
      }
      for (const params of [{ mode: 'mirror' }, { composition: 'closer' }]) {
        expect((await current.observeCurrent(issue('read', params))).ok).toBe(true);
      }
      expect(observer).not.toHaveBeenCalled();
      const first = issue('new');
      const photo = await current.observeCurrent(first);
      expect(photo).toMatchObject({ ok: true, resolved: { result: { consumption: {
        scene: { event_id: 'evt-current', daylight_phase: 'dark' },
      } } } });
      expect(JSON.stringify(photo)).not.toMatch(/internal_monologue|persona|episodes|confidence|social_context|fingerprint/);
      expect((await current.observeCurrent(first)).ok).toBe(false);
      expect(observer).toHaveBeenCalledTimes(1);
      bridge.beginTransition(base);
      expect(await current.observeCurrent(issue('changing'))).toMatchObject({ code: 'TRANSITION_FAILED' });
      bridge.recordTransition(base, { ok: false, trace_id: 'test', notes: [], llm_calls: 0 });
      expect(await current.observeCurrent(issue('failed'))).toMatchObject({ code: 'TRANSITION_FAILED' });
      expect(observer).toHaveBeenCalledTimes(1);
      expect((await store.queryEvents())).toHaveLength(1);
    } finally {
      bridge.dispose();
    }
    expect(findSceneProvider(ws, 'main')).toBeUndefined();
  });

  it('does not retry a failed proposal with another camera call until a new user admission', async () => {
    const bridge = createSceneProviderBridge(api, runtime, () => nowMs);
    try {
      const provider = findSceneProvider(ws, 'main')!;
      if (provider.version !== 2) throw new Error('Expected v2 provider');
      const base = { runId: 'retry', agentId: 'main', sessionKey: 'agent:main:main', workspaceDir: ws };
      const ctx = { ...base, trigger: 'user', memoryAudience: { kind: 'owner-private', agentId: 'main' },
        assertMemoryAudienceCurrent: () => {} } as Parameters<ObservationTurns['authorize']>[0];
      const take = (toolCallId: string, messageId: string) => {
        runtime.turns.authorize(ctx, normalizeWorkspaceScope(ws), true, messageId);
        hooks.get('before_tool_call')!({ ...base, toolName: 'stella_selfie', toolCallId, params: {} }, ctx);
        return provider.observeCurrent({ ...base, toolCallId });
      };
      const observer = jest.spyOn(runtime.observer, 'observe').mockRejectedValueOnce(new Error('timeout'));
      expect(await take('first', 'a')).toMatchObject({ code: 'SCENE_UNAVAILABLE' });
      expect(await take('retry', 'a')).toMatchObject({ code: 'SCENE_MISSING' });
      expect(observer).toHaveBeenCalledTimes(1);
      expect((await take('new', 'b')).ok).toBe(true);
      expect(observer).toHaveBeenCalledTimes(2);
    } finally {
      bridge.dispose();
    }
  });

  it('matches only the bound workspace and enforces single-use before_tool_call tickets', async () => {
    const bridge = createSceneProviderBridge(api, runtime, () => nowMs);
    try {
      const provider = findLatestProvider(ws, 'main');
      expect(provider).toBeDefined();
      expect(findLatestProvider(otherWs, 'main')).toBeUndefined();

      // Without ticket -> fail closed
      const unauthorized = await provider!.readScene({
        toolCallId: 'tc-missing',
        runId: 'run-1',
        agentId: 'main',
        sessionKey: 'agent:main:main',
        workspaceDir: ws,
        lookup: { query: '现在', mode: 'read_only_fast' },
      });
      expect(unauthorized).toMatchObject({ ok: false, code: 'SCENE_UNAUTHORIZED' });

      // Issue ticket via before_tool_call
      const beforeTool = hooks.get('before_tool_call')!;
      beforeTool(
        { toolName: 'stella_selfie', toolCallId: 'tc-1', runId: 'run-1', params: {} },
        { agentId: 'main', sessionKey: 'agent:main:main', runId: 'run-1', toolCallId: 'tc-1' },
      );

      // First read succeeds
      const ok = await provider!.readScene({
        toolCallId: 'tc-1',
        runId: 'run-1',
        agentId: 'main',
        sessionKey: 'agent:main:main',
        workspaceDir: ws,
        lookup: { query: '现在', mode: 'read_only_fast' },
      });
      expect(ok.ok).toBe(true);
      if (ok.ok) {
        const eventId = ((ok.resolved as { result: { consumption: { scene: { event_id: string } } } }).result.consumption.scene.event_id);
        expect(eventId).toBe('evt-current');
      }

      // Replay with same toolCallId fails closed
      const replay = await provider!.readScene({
        toolCallId: 'tc-1',
        runId: 'run-1',
        agentId: 'main',
        sessionKey: 'agent:main:main',
        workspaceDir: ws,
        lookup: { query: '现在', mode: 'read_only_fast' },
      });
      expect(replay).toMatchObject({ ok: false, code: 'SCENE_UNAUTHORIZED' });
    } finally {
      bridge.dispose();
    }
  });

  it('rejects cross-session tickets, blocks after failed transition, propagates expectedEventId, and cleans up on gateway_stop', async () => {
    const bridge = createSceneProviderBridge(api, runtime, () => nowMs);
    const provider = findLatestProvider(ws, 'main')!;
    const beforeTool = hooks.get('before_tool_call')!;

    // Wrong sessionKey consumes & rejects ticket
    beforeTool(
      { toolName: 'stella_selfie', toolCallId: 'tc-scope', runId: 'run-s', params: {} },
      { agentId: 'main', sessionKey: 'agent:main:main', runId: 'run-s', toolCallId: 'tc-scope' },
    );
    expect(await provider.readScene({
      toolCallId: 'tc-scope',
      runId: 'run-s',
      agentId: 'main',
      sessionKey: 'agent:main:other',
      workspaceDir: ws,
      lookup: { query: '现在', mode: 'read_only_fast' },
    })).toMatchObject({ ok: false, code: 'SCENE_UNAUTHORIZED' });

    // Failed same-turn transition blocks readScene
    bridge.recordTransition({ runId: 'run-fail' }, { ok: false, trace_id: 't1', llm_calls: 0, notes: ['failed'] });
    beforeTool(
      { toolName: 'stella_selfie', toolCallId: 'tc-fail', runId: 'run-fail', params: {} },
      { agentId: 'main', sessionKey: 'agent:main:main', runId: 'run-fail', toolCallId: 'tc-fail' },
    );
    expect(await provider.readScene({
      toolCallId: 'tc-fail',
      runId: 'run-fail',
      agentId: 'main',
      sessionKey: 'agent:main:main',
      workspaceDir: ws,
      lookup: { query: '现在', mode: 'read_only_fast' },
    })).toMatchObject({ ok: false, code: 'TRANSITION_FAILED' });

    // Successful same-turn transition propagates expectedEventId for read_only_fast only
    bridge.recordTransition(
      { runId: 'run-ok' },
      {
        ok: true,
        trace_id: 't2',
        llm_calls: 0,
        notes: [],
        transition: {
          event_id: 'evt-new',
          summary: 'ok',
          mode: 'interrupt',
          estimated_duration_minutes: 30,
          started_at: '2026-12-29T20:00:00+08:00',
          expected_end_at: '2026-12-29T20:30:00+08:00',
          requires_persona_update: false,
          appearance: '毛衣',
        },
      },
    );
    beforeTool(
      { toolName: 'stella_selfie', toolCallId: 'tc-ok-fast', runId: 'run-ok', params: {} },
      { agentId: 'main', sessionKey: 'agent:main:main', runId: 'run-ok', toolCallId: 'tc-ok-fast' },
    );
    const fast = await provider.readScene({
      toolCallId: 'tc-ok-fast',
      runId: 'run-ok',
      agentId: 'main',
      sessionKey: 'agent:main:main',
      workspaceDir: ws,
      lookup: { query: '现在', mode: 'read_only_fast' },
    });
    expect(fast).toMatchObject({ ok: true, expectedEventId: 'evt-new' });

    beforeTool(
      { toolName: 'stella_selfie', toolCallId: 'tc-ok-hist', runId: 'run-ok', params: {} },
      { agentId: 'main', sessionKey: 'agent:main:main', runId: 'run-ok', toolCallId: 'tc-ok-hist' },
    );
    const hist = await provider.readScene({
      toolCallId: 'tc-ok-hist',
      runId: 'run-ok',
      agentId: 'main',
      sessionKey: 'agent:main:main',
      workspaceDir: ws,
      lookup: { query: '喝热茶', mode: 'read_only' },
    });
    expect(hist.ok).toBe(true);
    if (hist.ok) {
      expect(hist.expectedEventId).toBeUndefined();
    }

    // gateway_stop disposes provider cleanly
    hooks.get('gateway_stop')!({}, {});
    expect(findLatestProvider(ws, 'main')).toBeUndefined();
  });
});
