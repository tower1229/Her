import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { createInMemoryKeyedStoreV2 } from '../testing/in_memory_keyed_store';
import { searchHistoricalCandidates } from './timeline_resolution_policy';
import { makeTimelineEventKey, TimelineEventStore } from '../storage/timeline_event_store';
import { TimelineEventV3 } from '../lib/types';
import { emptyPersonaContract } from '../persona/persona_contract';
import { timelineResolve } from './timeline_resolve';
import { LlmJsonClient } from '../runtime/llm_json_client';

function seedEvent(overrides: Partial<TimelineEventV3> = {}): TimelineEventV3 {
  return {
    schema_version: '3.0',
    event_id: overrides.event_id || 'evt-seed-1',
    timestamp: overrides.timestamp || '2026-12-25T14:00:00+08:00',
    local_date: overrides.local_date || '2026-12-25',
    timezone: 'Asia/Shanghai',
    location: overrides.location || '家中书房',
    city: overrides.city || '上海',
    action: overrides.action || '整理蓝色笔记本里的读书摘录',
    activity_mode: overrides.activity_mode || 'work_or_study',
    appearance: overrides.appearance || '浅色针织家居服',
    emotion_primary: overrides.emotion_primary || '平静',
    lighting_hint: overrides.lighting_hint || '柔和午后窗光',
    location_props: overrides.location_props || ['蓝色笔记本', '书桌'],
    estimated_duration_minutes: overrides.estimated_duration_minutes ?? 90,
    status: overrides.status || 'active',
    source: overrides.source || 'async_agent_end',
    confidence: 0.9,
    fingerprint: overrides.fingerprint || 'fp-seed-1',
    ...overrides,
  };
}

describe('timelineResolve v3 (TC-02 / TC-04 / TC-05 / TC-09 / TC-12.2)', () => {
  it('does not promote an expired match or a duplicate into a current fact', async () => {
    const store = new TimelineEventStore(createInMemoryKeyedStoreV2<TimelineEventV3>());
    const old = seedEvent({ estimated_duration_minutes: 30 });
    await store.putEvent(old);
    for (const data of [
      { action: 'reuse_existing_fact', selected_event_id: old.event_id },
      { action: 'reuse_existing_fact', selected_event_id: old.event_id, request_type: 'past_point' },
      { action: 'generate_new_fact', generated_event: { ...old, timestamp: undefined } },
    ]) {
      const res = await timelineResolve({ query: '现在' }, {
        store, llmClient: { completeJson: jest.fn().mockResolvedValue({ data }) },
        currentTime: async () => ({ now: '2026-12-25T14:45:00+08:00', timezone: 'Asia/Shanghai' }),
        personaContext: async () => ({ contract: emptyPersonaContract(), should_constrain_generation: false }),
      });
      expect(res.result?.consumption.scene?.event_id).not.toBe(old.event_id);
    }
  });

  it('bounds historical scoring, keeps newer ties, and excludes future and unscoped rows', async () => {
    const backend = createInMemoryKeyedStoreV2<TimelineEventV3>();
    const store = new TimelineEventStore(backend, 'owner:');
    const now = '2026-12-25T06:00:00Z';
    const full = jest.spyOn(backend, 'entries').mockRejectedValue(new Error('PLUGIN_STATE_LIMIT_EXCEEDED'));
    const pages = jest.spyOn(backend, 'entriesInKeyRange');
    for (let i = -1; i <= 4096; i++) {
      const event = seedEvent({
        event_id: String(i), timestamp: new Date(Date.parse(now) - i * 1000).toISOString(),
        action: i === 4095 ? 'orchid tea' : i < 0 || i >= 4096 ? 'orchid tea honey' : 'tea',
      });
      await backend.register('owner:' + makeTimelineEventKey(event), event);
    }
    const old = seedEvent({ event_id: 'unscoped', action: 'orchid tea honey' });
    await backend.register(makeTimelineEventKey(old), old);
    const hits = await searchHistoricalCandidates(store, 'tea orchid honey', 15, now);
    expect(hits.map(event => event.event_id)).toEqual(['4095', ...Array.from({ length: 14 }, (_, i) => String(i))]);
    expect(pages).toHaveBeenCalledTimes(64);
    expect(pages.mock.calls.every(([page]) => page.limit === 64 && page.order === 'desc')).toBe(true);
    expect(full).not.toHaveBeenCalled();
  });

  it('returns INVALID_INPUT for blank query (TC-12.2)', async () => {
    const store = new TimelineEventStore(createInMemoryKeyedStoreV2<TimelineEventV3>());
    const res = await timelineResolve(
      { query: '   ' },
      {
        store,
        currentTime: async () => ({ now: '2026-12-25T14:15:00+08:00', timezone: 'Asia/Shanghai' }),
        personaContext: async () => ({ contract: emptyPersonaContract(), should_constrain_generation: false }),
      },
    );
    expect(res.ok).toBe(false);
    expect(res.error?.code).toBe('INVALID_INPUT');
  });

  it('answers Stella-Selfie Sparse query "现在" with ZERO LLM calls and full visual anchors (TC-09.1)', async () => {
    const store = new TimelineEventStore(createInMemoryKeyedStoreV2<TimelineEventV3>());
    await store.putEvent(seedEvent());
    const completeJson = jest.fn();

    const res = await timelineResolve(
      { query: '现在' },
      {
        store,
        llmClient: { completeJson },
        currentTime: async () => ({ now: '2026-12-25T14:20:00+08:00', timezone: 'Asia/Shanghai' }),
        personaContext: async () => ({ contract: emptyPersonaContract(), should_constrain_generation: false }),
      },
    );

    expect(res.ok).toBe(true);
    expect(res.resolution_summary.llm_calls).toBe(0);
    expect(completeJson).not.toHaveBeenCalled();
    expect(res.result?.consumption.fact.status).toBe('present');
    expect(res.result?.consumption.selfie_ready?.location).toContain('上海');
    expect(res.result?.consumption.scene?.lighting_hint).toBe('柔和午后窗光');
    expect(res.result?.consumption.scene?.location_props).toEqual(['蓝色笔记本', '书桌']);
  });

  it('returns 30m debounce empty_window for expired read_only_fast (TC-04.2)', async () => {
    const store = new TimelineEventStore(createInMemoryKeyedStoreV2<TimelineEventV3>());
    await store.putEvent(seedEvent({ timestamp: '2026-12-25T08:00:00+08:00', estimated_duration_minutes: 60 }));

    const res = await timelineResolve(
      { query: '现在', mode: 'read_only_fast' },
      {
        store,
        currentTime: async () => ({ now: '2026-12-25T14:00:00+08:00', timezone: 'Asia/Shanghai' }),
        personaContext: async () => ({ contract: emptyPersonaContract(), should_constrain_generation: false }),
      },
    );
    expect(res.ok).toBe(true);
    expect(res.resolution_summary.mode).toBe('empty_window');
    expect(res.result?.resolution.debounce_minutes).toBe(30);
    expect(res.result?.consumption.scene).toBeUndefined();
  });

  it('refines active macro event into a concrete child phase in a single llm.complete call (TC-05.1)', async () => {
    const store = new TimelineEventStore(createInMemoryKeyedStoreV2<TimelineEventV3>());
    await store.putEvent(seedEvent({
      event_id: 'evt-move-root',
      timestamp: '2026-12-25T08:00:00+08:00',
      location: '上海公寓',
      action: '搬家',
      activity_mode: 'transition',
      estimated_duration_minutes: 720,
      fingerprint: 'fp-move',
    }));

    const llmClient: LlmJsonClient = {
      completeJson: jest.fn(async () => ({
        ok: true as const,
        mode: 'direct' as const,
        rawText: '{}',
        data: {
          request_type: 'now',
          time_interpretation: 'Refining active macro moving event',
          action: 'generate_new_fact',
          rationale_summary: 'Currently packing kitchen boxes.',
          generated_event: {
            timestamp: '2026-12-25T11:00:00+08:00',
            location: '旧公寓客厅',
            city: '上海',
            action: '整理纸箱并封箱',
            activity_mode: 'domestic',
            appearance: '浅灰卫衣和运动裤',
            emotion_primary: '充实',
            lighting_hint: '明亮室内日光',
            location_props: ['纸箱', '胶带'],
            estimated_duration_minutes: 90,
            parent_event_tag: 'evt-move-root',
            parent_event_phase: 'packing',
            parent_event_progress: 0.25,
          },
        } as never,
      })),
    };

    const res = await timelineResolve(
      { query: '你现在在干嘛？' },
      {
        store,
        llmClient,
        currentTime: async () => ({ now: '2026-12-25T11:00:00+08:00', timezone: 'Asia/Shanghai' }),
        personaContext: async () => ({ contract: emptyPersonaContract(), should_constrain_generation: false }),
      },
    );

    expect(res.ok).toBe(true);
    expect(res.resolution_summary.llm_calls).toBe(1);
    expect(res.result?.consumption.scene?.parent_event_tag).toBe('evt-move-root');
    expect(res.result?.consumption.scene?.parent_event_phase).toBe('packing');
    expect(res.result?.consumption.scene?.parent_event_progress).toBe(0.25);
  });

  it('degrades gracefully to ok: true forgetfulness on internal LLM error (TC-12.2)', async () => {
    const store = new TimelineEventStore(createInMemoryKeyedStoreV2<TimelineEventV3>());
    const llmClient: LlmJsonClient = {
      completeJson: jest.fn(async () => { throw new Error('provider offline'); }),
    };
    const res = await timelineResolve(
      { query: '昨晚八点你在干嘛？' },
      {
        store,
        llmClient,
        currentTime: async () => ({ now: '2026-12-25T14:00:00+08:00', timezone: 'Asia/Shanghai' }),
        personaContext: async () => ({ contract: emptyPersonaContract(), should_constrain_generation: false }),
      },
    );
    expect(res.ok).toBe(true);
    expect(res.result?.consumption.fact.status).toBe('empty');
  });

  it('recalls 60-day-old historical event via token scoring for "上个月去大理那次你还记得吗？" (TC-02.6 & TC-09.4)', async () => {
    const store = new TimelineEventStore(createInMemoryKeyedStoreV2<TimelineEventV3>());
    await store.putEvent(seedEvent({
      event_id: 'evt-dali-60d',
      timestamp: '2026-10-20T16:00:00+08:00',
      local_date: '2026-10-20',
      location: '大理古城洱海边',
      city: '大理',
      action: '沿着环海路骑车吹风',
      appearance: '防晒衫和牛仔裤',
      fingerprint: 'fp-dali-60d',
    }));

    const completeJson = jest.fn(async (req: { userPrompt: string }) => {
      const payload = JSON.parse(req.userPrompt);
      const hasDali = payload.candidate_events.some((e: { event_id: string }) => e.event_id === 'evt-dali-60d');
      expect(hasDali).toBe(true);
      return {
        ok: true as const,
        mode: 'direct' as const,
        rawText: '{}',
        data: {
          request_type: 'past_range',
          time_interpretation: 'Historical trip recall',
          action: 'reuse_existing_fact',
          selected_event_id: 'evt-dali-60d',
          rationale_summary: 'Matched Dali trip from 2 months ago.',
        } as never,
      };
    });

    const res = await timelineResolve(
      { query: '上个月去大理那次你还记得吗？' },
      {
        store,
        llmClient: { completeJson },
        currentTime: async () => ({ now: '2026-12-25T14:00:00+08:00', timezone: 'Asia/Shanghai' }),
        personaContext: async () => ({ contract: emptyPersonaContract(), should_constrain_generation: false }),
      },
    );

    expect(res.ok).toBe(true);
    expect(res.resolution_summary.mode).toBe('read_only_hit');
    expect(res.result?.consumption.selfie_ready?.location).toContain('大理');
  });

  it('enforces read_only mode never writes generated facts and handles past_point/past_range (TC-02.1 ~ TC-02.5)', async () => {
    const store = new TimelineEventStore(createInMemoryKeyedStoreV2<TimelineEventV3>());
    const llmClient: LlmJsonClient = {
      completeJson: jest.fn(async () => ({
        ok: true as const,
        mode: 'direct' as const,
        rawText: '{}',
        data: {
          request_type: 'past_point',
          time_interpretation: 'Last night 20:00',
          action: 'generate_new_fact',
          rationale_summary: 'Attempted generation in read_only mode',
          generated_event: {
            timestamp: '2026-12-24T20:00:00+08:00',
            location: '客厅',
            action: '看电影',
            activity_mode: 'leisure',
            appearance: '家居服',
            emotion_primary: '放松',
          },
        } as never,
      })),
    };

    const res = await timelineResolve(
      { query: '昨晚八点你在做什么？', mode: 'read_only' },
      {
        store,
        llmClient,
        currentTime: async () => ({ now: '2026-12-25T14:00:00+08:00', timezone: 'Asia/Shanghai' }),
        personaContext: async () => ({ contract: emptyPersonaContract(), should_constrain_generation: false }),
      },
    );

    expect(res.ok).toBe(true);
    expect(res.resolution_summary.writes_attempted).toBe(0);
    expect(res.result?.consumption.fact.status).toBe('empty');
    expect(await store.queryEvents()).toHaveLength(0);
  });

  it('allows empty query in read_only_fast, falls back to keyword hit without llmClient, persists trace when requested, and blocks guard-violating generation', async () => {
    const store = new TimelineEventStore(createInMemoryKeyedStoreV2<TimelineEventV3>());
    await store.putEvent(seedEvent({
      event_id: 'evt-bookshop',
      timestamp: '2026-12-20T15:00:00+08:00',
      local_date: '2026-12-20',
      location: '独立书店',
      action: '翻看摄影集',
      estimated_duration_minutes: 60,
      fingerprint: 'fp-bookshop',
    }));

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'her-resolve-trace-'));
    const traceLogPath = path.join(tmpDir, 'trace.jsonl');
    try {
      // 1. read_only_fast allows empty query and omits trace when trace !== true
      const fastEmpty = await timelineResolve(
        { query: '', mode: 'read_only_fast' },
        {
          store,
          traceLogPath,
          currentTime: async () => ({ now: '2026-12-25T14:00:00+08:00', timezone: 'Asia/Shanghai' }),
          personaContext: async () => ({ contract: emptyPersonaContract(), should_constrain_generation: false }),
        },
      );
      expect(fastEmpty.ok).toBe(true);
      expect(fastEmpty.trace).toBeUndefined();
      expect(fs.existsSync(traceLogPath)).toBe(true);

      // 2. No llmClient + keyword hit returns deterministic read_only_hit; no match degrades to ok: true empty_window
      const kwHit = await timelineResolve(
        { query: '上次去独立书店看摄影集', trace: true },
        {
          store,
          currentTime: async () => ({ now: '2026-12-25T14:00:00+08:00', timezone: 'Asia/Shanghai' }),
          personaContext: async () => ({ contract: emptyPersonaContract(), should_constrain_generation: false }),
        },
      );
      expect(kwHit.ok).toBe(true);
      expect(kwHit.resolution_summary.mode).toBe('read_only_hit');
      expect(kwHit.resolution_summary.llm_calls).toBe(0);

      const noLlmMiss = await timelineResolve(
        { query: '完全不存在的关键词xyz', trace: true },
        {
          store,
          currentTime: async () => ({ now: '2026-12-25T14:00:00+08:00', timezone: 'Asia/Shanghai' }),
          personaContext: async () => ({ contract: emptyPersonaContract(), should_constrain_generation: false }),
        },
      );
      expect(noLlmMiss.ok).toBe(true);
      expect(noLlmMiss.result?.consumption.fact.status).toBe('empty');
      expect(noLlmMiss.trace?.error_code).toBe('INTERNAL_DEGRADED');

      // 3. Guard-rejected generated event (e.g. future timestamp) falls back to empty_window without writing
      const badGenClient: LlmJsonClient = {
        completeJson: jest.fn(async () => ({
          ok: true as const,
          mode: 'direct' as const,
          rawText: '{}',
          data: {
            request_type: 'now',
            action: 'generate_new_fact',
            rationale_summary: 'Future event attempt',
            generated_event: {
              timestamp: '2026-12-26T20:00:00+08:00',
              location: '未来餐厅',
              action: '吃晚饭',
              activity_mode: 'meal',
              appearance: '外套',
              emotion_primary: '开心',
            },
          } as never,
        })),
      };
      const blocked = await timelineResolve(
        { query: '明天晚上吃什么？' },
        {
          store,
          llmClient: badGenClient,
          currentTime: async () => ({ now: '2026-12-25T14:00:00+08:00', timezone: 'Asia/Shanghai' }),
          personaContext: async () => ({ contract: emptyPersonaContract(), should_constrain_generation: false }),
        },
      );
      expect(blocked.ok).toBe(true);
      expect(blocked.result?.consumption.fact.status).toBe('empty');
      expect(await store.queryEvents()).toHaveLength(1);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
