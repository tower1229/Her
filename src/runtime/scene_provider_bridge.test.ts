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

describe('SceneProvider v1 bridge', () => {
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
