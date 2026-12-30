import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { createInMemoryKeyedStoreV2 } from '../testing/in_memory_keyed_store';
import { TimelineEventStore } from '../storage/timeline_event_store';
import { TimelineEventV3 } from '../lib/types';
import { PERSONA_LIFECYCLE_PROTOCOL, handlePersonaLifecycleAfterToolCall } from './persona_lifecycle_hook';

describe('handlePersonaLifecycleAfterToolCall (HER-6)', () => {
  it('keeps appearance but suppresses an unverified legacy city and related environment', async () => {
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'her-legacy-city-'));
    try {
      const store = new TimelineEventStore(createInMemoryKeyedStoreV2<TimelineEventV3>());
      const event = {
        toolName: 'persona_commit_initialization',
        result: { ok: true, lifecycle_event: {
          protocol: PERSONA_LIFECYCLE_PROTOCOL, action: 'initialized', home_city: '京都',
          home_timezone: 'Asia/Tokyo', home_city_id: 'CN-330100', base_environment: '未经核对的旧住址',
          default_home_style: '棉衬衫',
        } },
      };
      const result = await handlePersonaLifecycleAfterToolCall({ event, workspaceDir: ws, eventStore: store });
      const seeded = await store.getEventById(result.eventId!);
      expect(seeded).toMatchObject({ location: '家中', appearance: '棉衬衫' });
      expect(seeded).not.toHaveProperty('city');
      expect(seeded).not.toHaveProperty('city_id');
    } finally {
      fs.rmSync(ws, { recursive: true, force: true });
    }
  });
  it('seeds an initial active timeline event in persona home_timezone on initialization and truncates prior on rebuild', async () => {
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'her-init-hook-'));
    try {
      fs.mkdirSync(path.join(ws, 'persona'), { recursive: true });
      fs.writeFileSync(
        path.join(ws, 'persona', 'PERSONA_PROFILE.md'),
        [
          '# PERSONA_PROFILE',
          '',
          '## Meta',
          '- schema_version: 1.0',
          '- home_city: Tokyo',
          '- home_country: JP',
          '- home_timezone: Asia/Tokyo',
          '',
          '## Identity',
          '- base_environment: 东京采光极佳的木质公寓书房',
          '',
          '## Daily Rhythm Tendencies',
          '- morning_bias: [泡手冲咖啡翻看设计画册]',
          '',
          '## Appearance Tendencies',
          '- default_home_style: 米白色亚麻居家衬衫',
          '',
        ].join('\n'),
        'utf8',
      );

      const store = new TimelineEventStore(createInMemoryKeyedStoreV2<TimelineEventV3>());
      const initTime = new Date('2026-12-26T00:30:00Z'); // 09:30 in Asia/Tokyo (+09:00)

      const first = await handlePersonaLifecycleAfterToolCall({
        event: {
          toolName: 'persona_commit_initialization',
          result: {
            details: {
              ok: true,
              lifecycle_event: {
                protocol: PERSONA_LIFECYCLE_PROTOCOL,
                action: 'initialized',
                revision: 1,
                workspace_dir: ws,
                agent_id: 'main',
                home_city: 'Tokyo',
                home_timezone: 'Asia/Tokyo',
                base_environment: '东京采光极佳的木质公寓书房',
                default_home_style: '米白色亚麻居家衬衫',
              },
            },
          },
        },
        workspaceDir: ws,
        eventStore: store,
        now: () => initTime,
      });

      expect(first.handled).toBe(true);
      expect(first.reason).toBe('seeded_initial_scene_initialized');
      const seeded = await store.getEventById(first.eventId!);
      expect(seeded?.city).toBe('Tokyo');
      expect(seeded?.timezone).toBe('Asia/Tokyo');
      expect(seeded?.timestamp).toBe('2026-12-26T09:30:00+09:00');
      expect(seeded?.location).toBe('东京采光极佳的木质公寓书房');
      expect(seeded?.appearance).toBe('米白色亚麻居家衬衫');
      expect(seeded?.action).toBe('泡手冲咖啡翻看设计画册');

      // Rebuild truncates the prior active event and seeds a fresh one
      const rebuilt = await handlePersonaLifecycleAfterToolCall({
        event: {
          toolName: 'persona_rebuild_managed_profile',
          result: {
            content: [
              {
                type: 'text',
                text: JSON.stringify({
                  ok: true,
                  lifecycle_event: {
                    protocol: PERSONA_LIFECYCLE_PROTOCOL,
                    action: 'rebuilt',
                    revision: 2,
                    workspace_dir: ws,
                    home_city: 'Hangzhou',
                    home_timezone: 'Asia/Shanghai',
                    base_environment: '杭州西湖边露台公寓',
                    default_home_style: '浅灰针织家居服',
                  },
                }),
              },
            ],
          },
        },
        workspaceDir: ws,
        eventStore: store,
        now: () => new Date('2026-12-26T01:00:00Z'),
      });

      expect(rebuilt.handled).toBe(true);
      expect(rebuilt.truncatedEventId).toBe(first.eventId);
      const oldEvt = await store.getEventById(first.eventId!);
      expect(oldEvt?.status).toBe('truncated');
    } finally {
      fs.rmSync(ws, { recursive: true, force: true });
    }
  });

  it('safely skips tool errors, malformed/non-matching payloads, and seeds fallback scenes across time bands', async () => {
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'her-init-edge-'));
    try {
      const store = new TimelineEventStore(createInMemoryKeyedStoreV2<TimelineEventV3>());

      const errRes = await handlePersonaLifecycleAfterToolCall({
        event: { toolName: 'persona_commit_initialization', error: 'disk full' },
        workspaceDir: ws,
        eventStore: store,
      });
      expect(errRes).toEqual({ handled: false, reason: 'tool_error' });

      const malformedRes = await handlePersonaLifecycleAfterToolCall({
        event: {
          toolName: 'persona_commit_initialization',
          result: { content: [{ type: 'text', text: '{not-json' }] },
        },
        workspaceDir: ws,
        eventStore: store,
      });
      expect(malformedRes).toEqual({ handled: false, reason: 'no_lifecycle_event' });

      const failedToolRes = await handlePersonaLifecycleAfterToolCall({
        event: {
          toolName: 'persona_commit_initialization',
          result: { details: { ok: false, lifecycle_event: { protocol: PERSONA_LIFECYCLE_PROTOCOL, action: 'initialized' } } },
        },
        workspaceDir: ws,
        eventStore: store,
      });
      expect(failedToolRes).toEqual({ handled: false, reason: 'no_lifecycle_event' });

      // Late night fallback without PERSONA_PROFILE.md (02:00 UTC)
      const nightRes = await handlePersonaLifecycleAfterToolCall({
        event: {
          toolName: 'persona_commit_initialization',
          result: {
            ok: true,
            lifecycle_event: {
              protocol: PERSONA_LIFECYCLE_PROTOCOL,
              action: 'initialized',
              home_timezone: 'UTC',
            },
          },
        },
        workspaceDir: ws,
        eventStore: store,
        now: () => new Date('2026-12-26T02:00:00Z'),
      });
      expect(nightRes.handled).toBe(true);
      const nightEvt = await store.getEventById(nightRes.eventId!);
      expect(nightEvt?.activity_mode).toBe('rest');
      expect(nightEvt?.location).toBe('家中');

      // Evening fallback (20:00 UTC)
      const eveningRes = await handlePersonaLifecycleAfterToolCall({
        event: {
          toolName: 'persona_commit_initialization',
          result: {
            ok: true,
            lifecycle_event: {
              protocol: PERSONA_LIFECYCLE_PROTOCOL,
              action: 'initialized',
              home_timezone: 'UTC',
            },
          },
        },
        workspaceDir: ws,
        eventStore: store,
        now: () => new Date('2026-12-26T20:00:00Z'),
      });
      expect(eveningRes.handled).toBe(true);
      const eveningEvt = await store.getEventById(eveningRes.eventId!);
      expect(eveningEvt?.emotion_primary).toBe('放松');
    } finally {
      fs.rmSync(ws, { recursive: true, force: true });
    }
  });

  it('skips outdoor rhythm habits, strips daytime clauses at night, and isolates pre-rebuild events from recent/history scans', async () => {
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'her-rebuild-isolation-'));
    try {
      fs.mkdirSync(path.join(ws, 'persona'), { recursive: true });
      fs.writeFileSync(
        path.join(ws, 'persona', 'PERSONA_PROFILE.md'),
        [
          '# PERSONA_PROFILE',
          '',
          '## Meta',
          '- schema_version: 1.0',
          '- home_city: 无锡',
          '- home_country: 中国',
          '- home_timezone: Asia/Shanghai',
          '',
          '## Identity',
          '- base_environment: 江苏省无锡市老城区一处带斜屋顶的采光阁楼，木质长桌靠窗摆放，白天能看见屋檐树影与运河方向的天光，室内划分出裁剪工作区和窗边小憩角。',
          '',
          '## Daily Rhythm Tendencies',
          '- evening_bias:',
          '  - 收工后习惯去运河边慢走吹风，把白天的琐碎情绪散一散',
          '  - 晚饭偏爱老街面馆',
          '',
          '## Appearance Tendencies',
          '- default_home_style: 宽松柔软的水洗棉T恤或旧亚麻衬衫配阔腿棉裤',
          '',
        ].join('\n'),
        'utf8',
      );

      const store = new TimelineEventStore(createInMemoryKeyedStoreV2<TimelineEventV3>());
      // Seed a prior persona's expired Chongqing event from yesterday
      await store.putEvent({
        schema_version: '3.0',
        event_id: 'evt-old-chongqing',
        timestamp: '2026-12-28T20:02:59+08:00',
        local_date: '2026-12-28',
        timezone: 'Asia/Shanghai',
        location: '家中客厅 · 重庆市 · 老街',
        city: '重庆',
        city_id: 'CN-500000',
        action: '在暖灯下放松下来',
        activity_mode: 'leisure',
        appearance: '燕麦色卫衣',
        emotion_primary: '放松',
        estimated_duration_minutes: 75,
        status: 'active',
        source: 'explicit_transition',
        confidence: 0.9,
        fingerprint: 'fp-old-cq',
      });

      const rebuilt = await handlePersonaLifecycleAfterToolCall({
        event: {
          toolName: 'persona_rebuild_managed_profile',
          result: {
            details: {
              ok: true,
              lifecycle_event: {
                protocol: PERSONA_LIFECYCLE_PROTOCOL,
                action: 'rebuilt',
                revision: 5,
                workspace_dir: ws,
                agent_id: 'main',
                home_city: '无锡',
                home_city_id: 'CN-320200',
                home_country: '中国',
                home_timezone: 'Asia/Shanghai',
                base_environment: '江苏省无锡市老城区一处带斜屋顶的采光阁楼，木质长桌靠窗摆放，白天能看见屋檐树影与运河方向的天光，室内划分出裁剪工作区和窗边小憩角。',
                default_home_style: '宽松柔软的水洗棉T恤或旧亚麻衬衫配阔腿棉裤',
              },
            },
          },
        },
        workspaceDir: ws,
        eventStore: store,
        now: () => new Date('2026-12-29T12:36:25.952Z'), // 20:36:25 +08:00
      });

      expect(rebuilt.handled).toBe(true);
      const seeded = await store.getEventById(rebuilt.eventId!);
      expect(seeded?.action).toBe('在暖灯下放松下来，享受晚间的个人时间');
      expect(seeded?.location).not.toContain('白天');
      expect(seeded?.location).toContain('采光阁楼');

      // Recent window and keyword search must NOT leak the pre-rebuild Chongqing event
      const window = await store.listRecentWindow('2026-12-29T20:44:00+08:00', 72);
      expect(window.recentEvents.map((e) => e.event_id)).toEqual([rebuilt.eventId]);
      expect(await store.queryEvents({ keyword: '重庆' })).toEqual([]);
      // Direct ID lookup remains auditable
      expect((await store.getEventById('evt-old-chongqing'))?.city).toBe('重庆');
    } finally {
      fs.rmSync(ws, { recursive: true, force: true });
    }
  });

  it('filters English outdoor evening habits and strips English daytime clauses at night', async () => {
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'her-en-night-'));
    try {
      fs.mkdirSync(path.join(ws, 'persona'), { recursive: true });
      fs.writeFileSync(
        path.join(ws, 'persona', 'PERSONA_PROFILE.md'),
        [
          '# PERSONA_PROFILE',
          '',
          '## Meta',
          '- schema_version: 1.0',
          '- home_city: Seattle',
          '- home_country: US',
          '- home_timezone: America/Los_Angeles',
          '',
          '## Identity',
          '- base_environment: A quiet wooden loft studio, during the day bright sunlight pours in over the desk, with a cozy reading corner.',
          '',
          '## Daily Rhythm Tendencies',
          '- evening_bias:',
          '  - Stroll along the riverside park after work',
          '  - Brew chamomile tea and sketch quietly at the desk',
          '',
          '## Appearance Tendencies',
          '- default_home_style: Soft wool sweater and lounge pants',
          '',
        ].join('\n'),
        'utf8',
      );

      const store = new TimelineEventStore(createInMemoryKeyedStoreV2<TimelineEventV3>());
      const seeded = await handlePersonaLifecycleAfterToolCall({
        event: {
          toolName: 'persona_commit_initialization',
          result: {
            details: {
              ok: true,
              lifecycle_event: {
                protocol: PERSONA_LIFECYCLE_PROTOCOL,
                action: 'initialized',
                revision: 1,
                workspace_dir: ws,
                agent_id: 'main',
                home_timezone: 'America/Los_Angeles',
              },
            },
          },
        },
        workspaceDir: ws,
        eventStore: store,
        now: () => new Date('2026-12-30T04:30:00Z'), // 20:30 PST (winter night)
      });

      expect(seeded.handled).toBe(true);
      const evt = await store.getEventById(seeded.eventId!);
      expect(evt?.action).toBe('Brew chamomile tea and sketch quietly at the desk');
      expect(evt?.location).not.toMatch(/during the day|sunlight/i);
      expect(evt?.location).toContain('quiet wooden loft studio');
    } finally {
      fs.rmSync(ws, { recursive: true, force: true });
    }
  });
});
