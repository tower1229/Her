import { createInMemoryKeyedStoreV2 } from '../testing/in_memory_keyed_store';
import { TimelineEventStore } from '../storage/timeline_event_store';
import { TimelineEventV3 } from '../lib/types';
import { emptyPersonaContract } from '../persona/persona_contract';
import { runBackgroundExtraction } from './background_extractor';
import type { LlmJsonClient, LlmJsonRequest } from './llm_json_client';

describe('runBackgroundExtraction (TC-07)', () => {
  it.each([
    { role: 'assistant', tool_calls: [{ function: { name: 'image_generate' } }] },
    { role: 'toolResult', toolName: 'image_generate' },
    { role: 'custom', customType: 'openclaw.nested-tool.v1', details: { toolName: 'image_generate' } },
  ])('does not convert a photo or caption into a lived event %j', async tool => {
    const deps = {
      store: new TimelineEventStore(createInMemoryKeyedStoreV2<TimelineEventV3>()),
      currentTime: jest.fn(), personaContext: jest.fn(), llmClient: { completeJson: jest.fn() },
    };
    const result = await runBackgroundExtraction({ messages: [
      { role: 'user', content: '拍张旅行照' }, tool, { role: 'assistant', content: '在江边散步。' },
    ] }, deps);
    expect(result).toMatchObject({ written: false, reason: 'image_turn' });
    expect(deps.currentTime).not.toHaveBeenCalled();
    expect(deps.llmClient.completeJson).not.toHaveBeenCalled();
  });
  it.each([
    { role: 'assistant', tool_calls: [null, { function: { name: 'timeline_resolve' } }] },
    { role: 'assistant', tool_calls: [{ name: 'timeline_transition' }] },
    { role: 'tool', tool_name: 'timeline_transition' },
    { role: 'toolResult', name: 'timeline_resolve' },
    { role: 'assistant', content: [null, { type: 'toolCall', toolName: 'timeline_resolve' }] },
    { role: 'assistant', content: [{ type: 'tool_result', name: 'timeline_transition' }] },
  ])('skips the current turn for tool evidence %j before any storage or model access', async tool => {
    const deps = {
      store: new TimelineEventStore(createInMemoryKeyedStoreV2<TimelineEventV3>()),
      currentTime: jest.fn(), personaContext: jest.fn(), llmClient: { completeJson: jest.fn() },
    };
    const result = await runBackgroundExtraction({ messages: [
      { role: 'user', content: '刚去哪了' }, tool, { role: 'assistant', content: '刚去看书' },
    ] }, deps);
    expect(result.reason).toBe('timeline_tool_already_used');
    expect(deps.currentTime).not.toHaveBeenCalled();
    expect(deps.llmClient.completeJson).not.toHaveBeenCalled();
  });

  it('ignores previous-turn tools, bounds text and keeps only the current reply', async () => {
    const completeJson = jest.fn(async (_request: LlmJsonRequest) => ({
      ok: true as const, mode: 'direct' as const, rawText: '{}', data: { has_new_event: false } as never,
    }));
    const result = await runBackgroundExtraction({ agentId: 'other', messages: [
      { role: 'assistant', name: 'timeline_transition', content: 'previous' },
      { role: 'user', content: 'user'.repeat(600) }, null,
      { role: 'assistant', content: ['text', { type: 'text', text: 'x'.repeat(1500) }] },
    ] }, {
      store: new TimelineEventStore(createInMemoryKeyedStoreV2()),
      currentTime: async () => ({ now: '2026-12-25T10:00:00Z', timezone: 'UTC' }),
      personaContext: jest.fn(), llmClient: { completeJson }, llmTimeoutMs: 3000,
    });
    expect(result.reason).toBe('no_new_event');
    const request = completeJson.mock.calls[0]?.[0];
    if (!request) throw new Error('Missing extraction request');
    expect(request).toMatchObject({ agentId: 'other', timeoutMs: 3000 });
    const payload = JSON.parse(request.userPrompt);
    expect(payload.assistant_reply).toHaveLength(1201);
    expect(payload.user_message).toBe('user'.repeat(300) + '…');
    expect(request.userPrompt).not.toContain('previous');
  });

  it('backfills the past without ending the current scene or inheriting its later outfit', async () => {
    const store = new TimelineEventStore(createInMemoryKeyedStoreV2<TimelineEventV3>());
    const now = '2026-12-25T15:10:00+08:00';
    await store.putEvent({
      schema_version: '3.0', event_id: 'current', timestamp: '2026-12-25T15:00:00+08:00',
      local_date: '2026-12-25', timezone: 'Asia/Shanghai', location: '公园', action: '散步',
      activity_mode: 'leisure', appearance: '蓝色外套', emotion_primary: '开心', estimated_duration_minutes: 60,
      status: 'active', source: 'explicit_transition', confidence: 1, fingerprint: 'park',
    });
    const result = await runBackgroundExtraction({ messages: [{ role: 'assistant', content: '上午在家看书' }] }, {
      store,
      currentTime: async () => ({ now, timezone: 'Asia/Shanghai' }),
      personaContext: async () => ({ contract: emptyPersonaContract(), should_constrain_generation: false }),
      llmClient: { completeJson: async () => ({
        ok: true, mode: 'direct', rawText: '{}',
        data: { has_new_event: true, event: {
          timestamp: '2026-12-25T09:00:00+08:00', location: '家', action: '看书', appearance: '睡衣',
        } } as never,
      }) },
    });
    expect(result.written).toBe(true);
    expect(result.event?.appearance).toBe('睡衣');
    expect((await store.listRecentWindow(now)).activeInstant?.event_id).toBe('current');
    expect((await store.getEventById('current'))?.ended_at).toBeUndefined();
  });

  it.each([
    ['2026-12-25T15:10:00+08:00', 'newer_scene'],
    ['2026-12-25T15:10:10+08:00', 'future_event_not_allowed'],
  ])('keeps a simultaneous user transition when a delayed extractor returns %s', async (timestamp, reason) => {
    const store = new TimelineEventStore(createInMemoryKeyedStoreV2<TimelineEventV3>());
    const now = '2026-12-25T15:10:00+08:00';
    const result = await runBackgroundExtraction({ messages: [{ role: 'assistant', content: '在书店逛逛' }] }, {
      store,
      currentTime: async () => ({ now, timezone: 'Asia/Shanghai' }),
      personaContext: async () => ({ contract: emptyPersonaContract(), should_constrain_generation: false }),
      llmClient: { completeJson: async () => {
        await store.commitScene({
          schema_version: '3.0', event_id: 'explicit', timestamp: now,
          local_date: '2026-12-25', timezone: 'Asia/Shanghai', location: '公园', action: '散步',
          activity_mode: 'leisure', appearance: '蓝色外套', emotion_primary: '开心', estimated_duration_minutes: 60,
          status: 'active', source: 'explicit_transition', confidence: 1, fingerprint: 'park',
        }, 'interrupt', now);
        return {
          ok: true, mode: 'direct', rawText: '{}',
          data: { has_new_event: true, event: { timestamp, location: '书店', action: '逛街' } } as never,
        };
      } },
    });
    expect(result.written).toBe(false);
    expect(result.reason).toContain(reason);
    expect(await store.queryEvents()).toEqual([expect.objectContaining({ event_id: 'explicit', status: 'active' })]);
  });

  it('extracts implicit lived event with visual details and deduplicates repeats', async () => {
    const store = new TimelineEventStore(createInMemoryKeyedStoreV2<TimelineEventV3>());
    const llmClient: LlmJsonClient = {
      completeJson: jest.fn(async () => ({
        ok: true as const,
        mode: 'direct' as const,
        rawText: '{}',
        data: {
          has_new_event: true,
          event: {
            location: '家中阳台',
            city: '上海',
            action: '泡了一壶乌龙茶，吹了会儿风',
            activity_mode: 'leisure',
            appearance: '浅色针织家居服',
            emotion_primary: '惬意',
            lighting_hint: '暖橙色落日逆光',
            location_props: ['茶壶'],
            estimated_duration_minutes: 45,
          },
        } as never,
      })),
    };

    const deps = {
      store,
      llmClient,
      currentTime: async () => ({ now: '2026-12-25T17:40:00+08:00', timezone: 'Asia/Shanghai' }),
      personaContext: async () => ({ contract: emptyPersonaContract(), should_constrain_generation: false }),
    };

    const messages = [
      { role: 'user', content: '刚忙完去干嘛了？' },
      { role: 'assistant', content: '刚去阳台泡了壶乌龙茶，吹了会儿风。' },
    ];

    const first = await runBackgroundExtraction({ messages }, deps);
    expect(first.written).toBe(true);
    expect(first.event?.lighting_hint).toBe('暖橙色落日逆光');
    expect(first.event?.source).toBe('async_agent_end');

    const second = await runBackgroundExtraction({ messages }, deps);
    expect(second.written).toBe(false);
    expect(second.reason).toBe('duplicate_recent_event');
  });

  it('rejects rhythm-violating extracted events via guard (e.g. lunch at 03:00)', async () => {
    const store = new TimelineEventStore(createInMemoryKeyedStoreV2<TimelineEventV3>());
    const llmClient: LlmJsonClient = {
      completeJson: jest.fn(async () => ({
        ok: true as const,
        mode: 'direct' as const,
        rawText: '{}',
        data: {
          has_new_event: true,
          event: {
            location: '餐厅',
            action: '吃午饭',
            activity_mode: 'meal',
            appearance: '日常装',
            emotion_primary: '开心',
          },
        } as never,
      })),
    };

    const res = await runBackgroundExtraction(
      { messages: [{ role: 'assistant', content: '我在吃午饭' }] },
      {
        store,
        llmClient,
        currentTime: async () => ({ now: '2026-12-25T03:00:00+08:00', timezone: 'Asia/Shanghai' }),
        personaContext: async () => ({ contract: emptyPersonaContract(), should_constrain_generation: false }),
      },
    );
    expect(res.written).toBe(false);
    expect(res.reason).toContain('guard_rejected');
  });

  it('fast-skips HEARTBEAT_OK / NO_REPLY and turns that already used timeline_resolve or timeline_transition', async () => {
    const store = new TimelineEventStore(createInMemoryKeyedStoreV2<TimelineEventV3>());
    const completeJson = jest.fn(async (_request: LlmJsonRequest) => ({
      ok: true as const, mode: 'direct' as const, rawText: '{}', data: { has_new_event: false } as never,
    }));
    const deps = {
      store,
      llmClient: { completeJson },
      currentTime: async () => ({ now: '2026-12-25T17:40:00+08:00', timezone: 'Asia/Shanghai' }),
      personaContext: async () => ({ contract: emptyPersonaContract(), should_constrain_generation: false }),
    };

    const hb = await runBackgroundExtraction(
      { messages: [{ role: 'user', content: 'ping' }, { role: 'assistant', content: 'HEARTBEAT_OK' }] },
      deps,
    );
    expect(hb.reason).toBe('control_reply_skipped');

    const toolUsed = await runBackgroundExtraction(
      {
        messages: [
          { role: 'user', content: '去咖啡馆吧' },
          { role: 'assistant', content: [{ type: 'tool_use', name: 'timeline_transition' }] },
          { role: 'toolResult', toolName: 'timeline_transition', content: '{"ok":true}' },
          { role: 'assistant', content: '已经换好衣服到咖啡馆啦' },
        ],
      },
      deps,
    );
    expect(toolUsed.reason).toBe('timeline_tool_already_used');
    expect(completeJson).not.toHaveBeenCalled();

    // Verify lightweight utility options and 22s timeout cap on normal extraction
    await runBackgroundExtraction(
      { messages: [{ role: 'user', content: '刚干嘛了' }, { role: 'assistant', content: '刚在阳台泡茶' }] },
      { ...deps, llmTimeoutMs: 45_000 },
    );
    expect(completeJson).toHaveBeenCalledTimes(1);
    const req = completeJson.mock.calls[0]?.[0];
    if (!req) throw new Error('Missing extraction request');
    expect(req.useUtilityModel).toBe(true);
    expect(req.reasoning).toBe('off');
    expect(req.maxTokens).toBe(600);
    expect(req.allowIsolatedFallback).toBe(false);
    expect(req.timeoutMs).toBeLessThanOrEqual(22_000);
  });

  it('truncates previous activeInstant (including same-second evt-init) when a new implicit lived scene is committed', async () => {
    const store = new TimelineEventStore(createInMemoryKeyedStoreV2<TimelineEventV3>());
    const now = '2026-12-26T14:20:50+09:00';
    await store.putEvent({
      schema_version: '3.0',
      event_id: 'evt-init-1798262450491-996',
      timestamp: now,
      local_date: '2026-12-26',
      timezone: 'Asia/Tokyo',
      location: '采光良好的旧城画室',
      city: 'Tokyo',
      action: '在熟悉的空间里处理手头的事',
      activity_mode: 'leisure',
      appearance: '浅米色家居服',
      emotion_primary: '平静',
      estimated_duration_minutes: 90,
      status: 'active',
      source: 'explicit_transition',
      confidence: 0.9,
      fingerprint: 'fp-init',
    });

    const llmClient: LlmJsonClient = {
      completeJson: jest.fn(async () => ({
        ok: true as const,
        mode: 'direct' as const,
        rawText: '{}',
        data: {
          has_new_event: true,
          event: {
            location: '涩谷街角手冲咖啡馆窗边',
            city: 'Tokyo',
            action: '喝着浅烘手冲咖啡翻看画册',
            activity_mode: 'leisure',
            appearance: '浅米色棉麻宽松长袖',
            emotion_primary: '惬意',
            lighting_hint: '柔和午后窗光',
            estimated_duration_minutes: 90,
          },
        } as never,
      })),
    };

    const res = await runBackgroundExtraction(
      {
        messages: [
          { role: 'user', content: '刚忙完去干嘛了？' },
          { role: 'assistant', content: '刚溜达到涩谷街角的手冲咖啡馆喝手冲咖啡呢。' },
        ],
      },
      {
        store,
        llmClient,
        currentTime: async () => ({ now, timezone: 'Asia/Tokyo' }),
        personaContext: async () => ({ contract: emptyPersonaContract(), should_constrain_generation: false }),
      },
    );

    expect(res.written).toBe(true);
    const oldInit = await store.getEventById('evt-init-1798262450491-996');
    expect(oldInit?.status).toBe('truncated');
    const win = await store.listRecentWindow(now, 72);
    expect(win.activeInstant?.event_id).toBe(res.event?.event_id);
    expect(win.activeInstant?.location).toBe('涩谷街角手冲咖啡馆窗边');
  });
});
