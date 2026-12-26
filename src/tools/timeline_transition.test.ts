import { PERSONA_EFFECT_PROTOCOL, computePatchDigest } from '../persona/persona_effect_exchange';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { createInMemoryKeyedStoreV2 } from '../testing/in_memory_keyed_store';
import { TimelineEventStore } from '../storage/timeline_event_store';
import { TimelineEventV3 } from '../lib/types';
import { emptyPersonaContract } from '../persona/persona_contract';
import { timelineTransition } from './timeline_transition';
import { LlmJsonClient } from '../runtime/llm_json_client';

describe('timelineTransition v3 (TC-08)', () => {
  it('serializes competing interrupts even when the initial window was empty', async () => {
    const backend = createInMemoryKeyedStoreV2<TimelineEventV3>();
    const now = '2026-12-25T14:20:00+08:00';
    const results = await Promise.all(['阳台', '书房', '公园'].map(location =>
      timelineTransition({ location, action: '看书', mode: 'interrupt', activityMode: 'leisure' }, {
        store: new TimelineEventStore(backend),
        workspaceDir: '/ws',
        currentTime: async () => ({ now, timezone: 'Asia/Shanghai' }),
        personaContext: async () => ({ contract: emptyPersonaContract(), should_constrain_generation: false }),
      }),
    ));
    expect(results.every(result => result.ok)).toBe(true);
    const window = await new TimelineEventStore(backend).listRecentWindow(now);
    expect(window.activeEvents).toHaveLength(1);
    expect(window.recentEvents.filter(event => event.status === 'truncated')).toHaveLength(2);
  });

  it('commits structured transition with ZERO LLM calls and truncates prior active event (TC-08.1 & TC-08.5)', async () => {
    const store = new TimelineEventStore(createInMemoryKeyedStoreV2<TimelineEventV3>());
    await store.putEvent({
      schema_version: '3.0',
      event_id: 'evt-study-1',
      timestamp: '2026-12-25T14:00:00+08:00',
      local_date: '2026-12-25',
      timezone: 'Asia/Shanghai',
      location: '家中书房',
      action: '看小说',
      activity_mode: 'leisure',
      appearance: '浅色家居服',
      emotion_primary: '平静',
      estimated_duration_minutes: 120,
      status: 'active',
      source: 'async_agent_end',
      confidence: 0.9,
      fingerprint: 'fp-study',
    });

    const workspaceDir = fs.mkdtempSync(path.join(os.tmpdir(), 'her-trans-'));
    try {
      const first = await timelineTransition(
        {
          location: '楼下公园',
          action: '陪用户散步',
          activityMode: 'exercise',
          appearance: '轻便外套和运动鞋',
          estimatedDurationMinutes: 30,
          mode: 'interrupt',
        },
        {
          store,
          workspaceDir,
          currentTime: async () => ({ now: '2026-12-25T14:20:00+08:00', timezone: 'Asia/Shanghai' }),
          personaContext: async () => ({ contract: emptyPersonaContract(), should_constrain_generation: false }),
        },
      );

      expect(first.ok).toBe(true);
      expect(first.llm_calls).toBe(0);
      expect(first.transition?.truncated_event_id).toBe('evt-study-1');
      const oldEvent = await store.getEventById('evt-study-1');
      expect(oldEvent?.status).toBe('truncated');
      expect(oldEvent?.estimated_duration_minutes).toBe(20);

      // Consecutive transition within 5 minutes succeeds without bucket conflicts (TC-08.5)
      const second = await timelineTransition(
        {
          location: '街角咖啡馆',
          action: '买热拿铁',
          activityMode: 'leisure',
          estimatedDurationMinutes: 20,
          mode: 'interrupt',
        },
        {
          store,
          workspaceDir,
          currentTime: async () => ({ now: '2026-12-25T14:25:00+08:00', timezone: 'Asia/Shanghai' }),
          personaContext: async () => ({ contract: emptyPersonaContract(), should_constrain_generation: false }),
        },
      );
      expect(second.ok).toBe(true);
      expect(second.transition?.truncated_event_id).toBe(first.transition?.event_id);
    } finally {
      fs.rmSync(workspaceDir, { recursive: true, force: true });
    }
  });

  it('inserts micro-task inside active macro event without truncating parent (TC-08.3)', async () => {
    const store = new TimelineEventStore(createInMemoryKeyedStoreV2<TimelineEventV3>());
    await store.putEvent({
      schema_version: '3.0',
      event_id: 'evt-travel-parent',
      timestamp: '2026-12-25T08:00:00+08:00',
      local_date: '2026-12-25',
      timezone: 'Asia/Shanghai',
      location: '大理古城',
      action: '一日游',
      activity_mode: 'leisure',
      appearance: '风衣牛仔裤',
      emotion_primary: '开心',
      estimated_duration_minutes: 600,
      status: 'active',
      source: 'explicit_transition',
      confidence: 0.95,
      fingerprint: 'fp-travel',
    });

    const workspaceDir = fs.mkdtempSync(path.join(os.tmpdir(), 'her-micro-'));
    try {
      const res = await timelineTransition(
        {
          location: '古城小吃街',
          action: '买烤乳扇',
          activityMode: 'meal',
          estimatedDurationMinutes: 15,
          mode: 'insert_micro_task',
        },
        {
          store,
          workspaceDir,
          currentTime: async () => ({ now: '2026-12-25T13:00:00+08:00', timezone: 'Asia/Shanghai' }),
          personaContext: async () => ({ contract: emptyPersonaContract(), should_constrain_generation: false }),
        },
      );
      expect(res.ok).toBe(true);
      expect(res.transition?.parent_event_tag).toBe('evt-travel-parent');
      expect(res.transition?.truncated_event_id).toBeNull();
      const parent = await store.getEventById('evt-travel-parent');
      expect(parent?.status).toBe('active');
    } finally {
      fs.rmSync(workspaceDir, { recursive: true, force: true });
    }
  });

  it('rejects physically impossible natural-language directive via single llm.complete (TC-08.2 & TC-08.4)', async () => {
    const store = new TimelineEventStore(createInMemoryKeyedStoreV2<TimelineEventV3>());
    const llmClient: LlmJsonClient = {
      completeJson: jest.fn(async () => ({
        ok: true as const,
        mode: 'direct' as const,
        rawText: '{}',
        data: {
          interruption_handling: 'reject',
          reject_reason: '不能瞬移到月球',
          summary: '',
          location: '',
          action: '',
        } as never,
      })),
    };
    const res = await timelineTransition(
      { directive: '立刻瞬移去月球散步' },
      {
        store,
        llmClient,
        workspaceDir: os.tmpdir(),
        currentTime: async () => ({ now: '2026-12-25T14:00:00+08:00', timezone: 'Asia/Shanghai' }),
        personaContext: async () => ({ contract: emptyPersonaContract(), should_constrain_generation: false }),
      },
    );
    expect(res.ok).toBe(false);
    expect(res.llm_calls).toBe(1);
    expect(res.notes[0]).toContain('不能瞬移到月球');
  });

  it('commits natural-language directive via single llm.complete and emits standardized after_tool_call_v2 persona_effect for Zhuang-Yan (TC-08.2 & TC-10.3)', async () => {
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'her-trans-zy-'));
    const workspaceDir = path.join(temp, 'workspace');
    try {
      fs.mkdirSync(workspaceDir, { recursive: true });
      const patch = { type: 'relocation' as const, city: 'Hangzhou' };
      const expectedDigest = computePatchDigest(patch);

      const store = new TimelineEventStore(createInMemoryKeyedStoreV2<TimelineEventV3>());
      const llmClient: LlmJsonClient = {
        completeJson: jest.fn(async () => ({
          ok: true as const,
          mode: 'direct' as const,
          rawText: '{}',
          data: {
            interruption_handling: 'append',
            summary: '搬到杭州新家',
            location: '杭州西湖区新公寓',
            city: 'Hangzhou',
            action: '正式搬家入住杭州',
            activity_mode: 'transition',
            appearance: '轻便卫衣',
            emotion_primary: '期待',
            estimated_duration_minutes: 180,
            persona_patch: patch,
          } as never,
        })),
      };

      const res = await timelineTransition(
        { directive: '我决定正式搬到杭州长住了' },
        {
          store,
          llmClient,
          workspaceDir,
          agentId: 'main',
          currentTime: async () => ({ now: '2026-12-25T15:00:00+08:00', timezone: 'Asia/Shanghai' }),
          personaContext: async () => ({ contract: emptyPersonaContract(), should_constrain_generation: false }),
        },
      );

      expect(res.ok).toBe(true);
      expect(res.llm_calls).toBe(1);
      expect(res.transition?.requires_persona_update).toBe(true);
      expect(res.transition?.persona_patch).toEqual(patch);
      expect(res.transition?.persona_patch_digest).toBe(expectedDigest);
      expect(res.transition?.persona_effect).toEqual({
        protocol: PERSONA_EFFECT_PROTOCOL,
        transition_event_id: res.transition?.event_id,
        patch,
        patch_digest: expectedDigest,
        workspace_dir: path.resolve(workspaceDir),
        agent_id: 'main',
      });
      expect(fs.existsSync(path.join(workspaceDir, '.timeline-effects'))).toBe(false);
      expect(fs.existsSync(path.join(workspaceDir, 'memory'))).toBe(false);
    } finally {
      fs.rmSync(temp, { recursive: true, force: true });
    }
  });

  it('fails cleanly on missing inputs or missing llmClient, and preserves prior active event atomicity when guard blocks transition', async () => {
    const store = new TimelineEventStore(createInMemoryKeyedStoreV2<TimelineEventV3>());
    await store.putEvent({
      schema_version: '3.0',
      event_id: 'evt-sleep-prior',
      timestamp: '2026-12-25T01:30:00+08:00',
      local_date: '2026-12-25',
      timezone: 'Asia/Shanghai',
      location: '卧室',
      action: '睡觉',
      activity_mode: 'sleep',
      appearance: '睡衣',
      emotion_primary: '平静',
      estimated_duration_minutes: 420,
      status: 'active',
      source: 'explicit_transition',
      confidence: 0.9,
      fingerprint: 'fp-sleep-prior',
    });

    const missingInput = await timelineTransition(
      {},
      {
        store,
        workspaceDir: os.tmpdir(),
        currentTime: async () => ({ now: '2026-12-25T02:00:00+08:00', timezone: 'Asia/Shanghai' }),
        personaContext: async () => ({ contract: emptyPersonaContract(), should_constrain_generation: false }),
      },
    );
    expect(missingInput.ok).toBe(false);
    expect(missingInput.notes[0]).toContain('requires either');

    const noLlmDirective = await timelineTransition(
      { directive: '去喝咖啡' },
      {
        store,
        workspaceDir: os.tmpdir(),
        currentTime: async () => ({ now: '2026-12-25T14:00:00+08:00', timezone: 'Asia/Shanghai' }),
        personaContext: async () => ({ contract: emptyPersonaContract(), should_constrain_generation: false }),
      },
    );
    expect(noLlmDirective.ok).toBe(false);
    expect(noLlmDirective.notes[0]).toContain('LLM client unavailable');

    // Guard blocks exercise at 02:00 and MUST NOT truncate the prior active event
    const guardBlocked = await timelineTransition(
      {
        location: '健身房',
        action: '高强度力量训练',
        activityMode: 'exercise',
        mode: 'interrupt',
      },
      {
        store,
        workspaceDir: os.tmpdir(),
        currentTime: async () => ({ now: '2026-12-25T02:00:00+08:00', timezone: 'Asia/Shanghai' }),
        personaContext: async () => ({ contract: emptyPersonaContract(), should_constrain_generation: false }),
      },
    );
    expect(guardBlocked.ok).toBe(false);
    expect(guardBlocked.notes[0]).toContain('Transition blocked by guard');
    expect((await store.getEventById('evt-sleep-prior'))?.status).toBe('active');
  });
});
