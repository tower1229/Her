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
});
