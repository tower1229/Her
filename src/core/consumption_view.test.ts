import {
  buildConsumptionSceneFromEvent,
  buildEmptyConsumptionView,
  buildPresentConsumptionView,
  defaultDurationForActivityMode,
} from './consumption_view';
import { TimelineEventV3 } from '../lib/types';

describe('consumption_view — Stella-Selfie visual contract (TC-09)', () => {
  it('keeps the home in 上海市 indoors and respects an explicit outdoor scene', () => {
    const home: TimelineEventV3 = {
      schema_version: '3.0', event_id: 'evt-home', timestamp: '2026-12-27T13:00:00+08:00', local_date: '2026-12-27',
      timezone: 'Asia/Shanghai', location: '家中客厅 · 上海市 · 菜场旁', city: '上海', action: '休息',
      capture: { view: 'interior', mirror: 'unknown' }, activity_mode: 'rest', appearance: '浅色家居服。',
      emotion_primary: '平静', estimated_duration_minutes: 30, status: 'active',
      source: 'async_agent_end', confidence: 0.9, fingerprint: 'fp-home',
    };
    const scene = buildConsumptionSceneFromEvent(home);
    expect(scene.lighting_hint).toMatch(/indoor/);
    expect(scene.location_props ?? []).toEqual([]);
    expect(scene.summary).not.toContain('。，');
    const outside = buildConsumptionSceneFromEvent({ ...home, location: '购物中心步行区',
      capture: { view: 'outdoor', mirror: 'unavailable' } });
    expect(outside.lighting_hint).toMatch(/outdoor/);
  });

  it('preserves persisted visual fields (lighting, framing, props, mood, parent_event) into scene & selfie_ready', () => {
    const event: TimelineEventV3 = {
      schema_version: '3.0',
      event_id: 'evt-balcony-1',
      timestamp: '2026-12-25T17:40:00+08:00',
      local_date: '2026-12-25',
      timezone: 'Asia/Shanghai',
      location: '家中阳台',
      city: '上海',
      action: '泡了一壶乌龙茶，吹了会儿风',
      activity_mode: 'leisure',
      appearance: '浅色针织家居服',
      emotion_primary: '惬意',
      emotion_secondary: '放松',
      environment_mood: 'warm sunset calm',
      social_context: 'alone',
      location_props: ['茶壶', '阳台栏杆'],
      lighting_hint: '暖橙色落日逆光',
      framing_hint: '近景半身构图',
      estimated_duration_minutes: 45,
      status: 'active',
      parent_event_tag: 'evt-weekend-parent',
      parent_event_phase: 'balcony-tea',
      parent_event_progress: 0.6,
      source: 'async_agent_end',
      confidence: 0.9,
      fingerprint: 'fp-balcony',
    };

    const view = buildPresentConsumptionView({
      preset: 'now',
      semanticTarget: 'now',
      resolutionMode: 'read_only_fast_hit',
      sourceType: 'canon',
      event,
    });

    expect(view.fact.status).toBe('present');
    expect(view.selfie_ready?.location).toContain('上海');
    expect(view.selfie_ready?.location).toContain('家中阳台');
    expect(view.selfie_ready?.appearance).toBe('浅色针织家居服');
    expect(view.selfie_ready?.emotion).toBe('惬意, 放松');
    expect(view.selfie_ready?.time_of_day).toBe('evening');
    expect(view.scene?.lighting_hint).toBe('暖橙色落日逆光');
    expect(view.scene?.framing_hint).toBe('近景半身构图');
    expect(view.scene?.location_props).toEqual(['茶壶', '阳台栏杆']);
    expect(view.scene?.parent_event_tag).toBe('evt-weekend-parent');
    expect(view.scene?.parent_event_phase).toBe('balcony-tea');
    expect(view.scene?.parent_event_progress).toBe(0.6);
  });

  it('builds forgetfulness empty consumption view without scene or selfie_ready', () => {
    const empty = buildEmptyConsumptionView({ preset: 'past_point' });
    expect(empty.fact.status).toBe('empty');
    expect(empty.scene).toBeUndefined();
    expect(empty.selfie_ready).toBeUndefined();
    expect(defaultDurationForActivityMode('sleep')).toBe(420);
    expect(defaultDurationForActivityMode('bath')).toBe(30);
  });
});
