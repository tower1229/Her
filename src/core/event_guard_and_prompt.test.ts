import { emptyPersonaContract } from '../persona/persona_contract';
import { formatTimestampInTimeZone } from '../lib/time-utils';
import { resolveCountryCodeFromPersona } from '../lib/country';
import { validateAndNormalizeEvent, checkSceneDiversityHint } from './event_guard';
import {
  buildDynamicTimelinePromptContext,
  buildSilentBackgroundNote,
  buildStaticTimelineSystemGuidance,
  shouldInjectDetailedTimelineContext,
} from './prompt_context';
import { buildConversationStickinessFromMessages } from './conversation_context';
import { TimelineEventV3 } from '../lib/types';

function makeEvent(overrides: Partial<TimelineEventV3> = {}): TimelineEventV3 {
  return {
    schema_version: '3.0',
    event_id: overrides.event_id || 'evt-1',
    timestamp: overrides.timestamp || '2026-12-25T15:00:00+08:00',
    local_date: '2026-12-25',
    timezone: 'Asia/Shanghai',
    location: '家中书房',
    action: '看小说',
    activity_mode: 'leisure',
    appearance: '浅色针织衫',
    emotion_primary: '平静',
    estimated_duration_minutes: 60,
    status: 'active',
    source: 'async_agent_end',
    confidence: 0.85,
    fingerprint: 'fp-1',
    ...overrides,
  };
}

describe('event_guard, prompt_context, and conversation_context (TC-01 / TC-05 / TC-06)', () => {
  it('blocks recursive macro event refinement (TC-05.2)', () => {
    const childParent = makeEvent({ event_id: 'evt-child', parent_event_tag: 'evt-root' });
    const nested = makeEvent({ event_id: 'evt-grandchild', parent_event_tag: 'evt-child' });
    const res = validateAndNormalizeEvent({
      candidate: nested,
      nowIso: '2026-12-25T15:10:00+08:00',
      dayEvents: [childParent],
      parentEvent: childParent,
    });
    expect(res.ok).toBe(false);
    expect(res.issues).toContain('macro_recursion_blocked');
  });

  it('flags 3 consecutive indoor events for scene diversity (TC-06.3)', () => {
    const indoor = [
      makeEvent({ event_id: 'e1', activity_mode: 'rest' }),
      makeEvent({ event_id: 'e2', activity_mode: 'rest' }),
      makeEvent({ event_id: 'e3', activity_mode: 'rest' }),
    ];
    expect(checkSceneDiversityHint(indoor)).toMatch(/repeated 3 consecutive times/i);
  });

  it('builds static system guidance and dynamic prompt context with [TIMELINE_ACTIVE_SCENE] and stickiness', () => {
    const active = makeEvent({ lighting_hint: '柔和午后窗光', location_props: ['笔记本', '咖啡杯'] });
    const stickiness = buildConversationStickinessFromMessages(
      [{ role: 'user', timestamp: Date.parse('2026-12-25T15:05:00+08:00') }],
      '2026-12-25T15:08:00+08:00',
      10,
    );
    expect(stickiness.should_prefer_continuity).toBe(true);

    const sys = buildStaticTimelineSystemGuidance();
    expect(sys).toContain('[TIMELINE_V3_GUIDANCE]');
    expect(sys).toContain('静默背景原则');
    const ctx = buildDynamicTimelinePromptContext({
      nowIso: '2026-12-25T15:08:00+08:00',
      timezone: 'Asia/Shanghai',
      activeInstant: active,
      activeMacro: null,
      recentEvents: [active],
      conversation: stickiness,
    });
    expect(ctx).toContain('[TIMELINE_ACTIVE_SCENE]');
    expect(ctx).toContain('season=winter');
    expect(ctx).toContain('柔和午后窗光');
    expect(ctx).toContain('conversation_stickiness: active');

    // Expired event stored with status='active' renders as (completed) in recent_72h_events
    const expired = makeEvent({ event_id: 'evt-old', timestamp: '2026-12-24T15:00:00+08:00', status: 'active' });
    const ctxWithExpired = buildDynamicTimelinePromptContext({
      nowIso: '2026-12-25T15:08:00+08:00',
      timezone: 'Asia/Shanghai',
      activeInstant: active,
      activeMacro: null,
      recentEvents: [expired, active],
      conversation: stickiness,
    });
    expect(ctxWithExpired).toContain('[2026-12-24T15:00:00+08:00] (completed)');
    expect(ctxWithExpired).toContain('[2026-12-25T15:00:00+08:00] (active)');

    const silent = buildSilentBackgroundNote(active, null);
    expect(silent).toContain('[TIMELINE_SILENT_BACKGROUND]');
    expect(silent).toContain('background_only=true');
    expect(silent).not.toContain('柔和午后窗光');
    expect(silent).not.toContain('咖啡杯');

    expect(shouldInjectDetailedTimelineContext('哈喽')).toBe(false);
    expect(shouldInjectDetailedTimelineContext('在吗')).toBe(false);
    expect(shouldInjectDetailedTimelineContext('帮我写个正则')).toBe(false);
    expect(shouldInjectDetailedTimelineContext('hi')).toBe(false);
    expect(shouldInjectDetailedTimelineContext('你在干嘛')).toBe(true);
    expect(shouldInjectDetailedTimelineContext('穿的什么')).toBe(true);
    expect(shouldInjectDetailedTimelineContext('发张自拍')).toBe(true);
    expect(shouldInjectDetailedTimelineContext('昨晚干嘛了')).toBe(true);
    expect(shouldInjectDetailedTimelineContext('走吧去散步')).toBe(true);
  });

  it('enforces persona appearance non_triggers, exercise default, and scene implausibility guards (HER-3 & HER-4)', () => {

    const persona = emptyPersonaContract();
    persona.identity.home_city = '深圳';
    persona.identity.home_country = '中国';
    persona.identity.home_timezone = 'Asia/Shanghai';
    persona.identity.base_environment = '采光极佳的个人温馨公寓';
    persona.identity.common_zones = ['创意工作间', '商业街区'];
    persona.memory.long_term_habits = ['饭后泡一壶乌龙茶'];
    persona.appearance.default_exercise_style = '浅灰透气运动套装';
    persona.appearance.non_triggers = ['下楼拿快递'];
    persona.appearance.style_constraints = ['偏好低饱和色系'];
    persona.scene.implausible_or_rare_locations = ['喧闹夜店'];
    persona.constraints.avoid = ['极限蹦极'];

    // HER-1: timezone & country resolution
    const tokyoNow = formatTimestampInTimeZone(new Date('2026-12-26T00:00:00Z'), 'Asia/Tokyo');
    expect(tokyoNow.now).toBe('2026-12-26T09:00:00+09:00');
    expect(resolveCountryCodeFromPersona('中国', '-05:00')).toBe('CN');
    expect(resolveCountryCodeFromPersona('USA', '+08:00')).toBe('US');

    // HER-3: non_triggers preserves same-day outfit
    const prior = makeEvent({ event_id: 'e-home', appearance: '浅米色针织家居服' });
    const pickup = validateAndNormalizeEvent({
      candidate: makeEvent({ event_id: 'e-pickup', location: '小区门口', action: '下楼拿快递', appearance: '全新礼服' }),
      nowIso: '2026-12-25T15:20:00+08:00',
      dayEvents: [prior],
      persona,
    });
    expect(pickup.ok).toBe(true);
    expect(pickup.event?.appearance).toBe('浅米色针织家居服');

    // HER-4: implausible location rejected for generated/extracted events
    const bad = validateAndNormalizeEvent({
      candidate: makeEvent({ event_id: 'e-club', location: '市中心喧闹夜店', action: '喝酒蹦迪', source: 'async_agent_end' }),
      nowIso: '2026-12-25T15:20:00+08:00',
      dayEvents: [prior],
      persona,
    });
    expect(bad.ok).toBe(false);
    expect(bad.issues.some((i) => i.startsWith('persona_implausible_location'))).toBe(true);

    // HER-4: prompt_context enriches persona_anchor on scene queries
    const ctx = buildDynamicTimelinePromptContext({
      nowIso: '2026-12-25T15:20:00+08:00',
      timezone: 'Asia/Shanghai',
      activeInstant: prior,
      activeMacro: null,
      recentEvents: [prior],
      persona,
    });
    expect(ctx).toContain('base_env=采光极佳的个人温馨公寓');
    expect(ctx).toContain('zones=创意工作间,商业街区');
    expect(ctx).toContain('habits=饭后泡一壶乌龙茶');
    expect(ctx).toContain('style_rules=偏好低饱和色系');
  });
});
