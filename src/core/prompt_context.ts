import { resolveHome } from '../geography';
import { verifiedEpisode } from './scene_city';
import { TimelineEventV3 } from '../lib/types';
import { PersonaContractV1 } from '../persona/persona_contract';
import { isEventActiveAt } from '../storage/timeline_event_store';
import { sceneRhythm } from './world_rhythm';
import { buildConsumptionSceneFromEvent, buildSelfieReadyFromScene } from './consumption_view';
import { ConversationStickinessContext } from './conversation_context';
import { checkSceneDiversityHint } from './event_guard';

export interface PromptTimelineContextInput {
  nowIso: string;
  timezone: string;
  activeInstant: TimelineEventV3 | null;
  activeMacro: TimelineEventV3 | null;
  recentEvents: TimelineEventV3[];
  persona?: PersonaContractV1;
  conversation?: ConversationStickinessContext;
}

const DETAILED_TIMELINE_INTENT_RE =
  /(现在|此刻|刚刚|刚才|昨晚|昨天|前天|今天|这几天|最近|上个月|上次|那时|在干嘛|在做什么|在忙什么|忙啥|在哪|哪里|到哪|到了|到达|买了|多少钱|付款|结账|风衣|还给|近一点|袖口|拍一张|前置|出发|旅行|去哪|干嘛呢|干嘛呀|做什么呢|什么时候|几点|记不记得|还记得|穿|衣服|外套|裙|发型|打扮|自拍|照片|拍照|拍张|看看你|画面|场景|天气|环境|去洗澡|出去|出门|散步|逛|咖啡|吃饭|午饭|晚饭|早饭|睡觉|睡吧|运动|健身|搬家|换工作|换身|换件|回家|回屋)|\b(doing right now|what are you doing|where are you|wearing|outfit|selfie|photo|picture|last night|yesterday|lately|recently|earlier|just now|remember when|let'?s go|go out|walk|coffee|shower|sleep|move to)\b/i;

export function shouldInjectDetailedTimelineContext(userPrompt?: string): boolean {
  const text = (userPrompt || '').trim();
  if (!text) return false;
  return DETAILED_TIMELINE_INTENT_RE.test(text) ||
    /再拍一张|换个镜头|前置近拍|拍近一点|\b(another shot|same shot|front camera)\b/i.test(text);
}

export function buildStaticTimelineSystemGuidance(): string {
  return [
    '[TIMELINE_V3_GUIDANCE]',
    '0. [静默背景原则（最高优先级）] 时间线只是你心里知道的客观生活背景，不是每轮都要汇报的开场白。当用户只是打招呼（如“哈喽”“在吗”“早安”）、闲聊观点、或讨论具体任务而未问及你的状态/位置/穿着/环境时，不要主动提及你在哪里、穿什么、周围光线、手里拿什么或窗外景色，直接像真人一样自然回应对方本身的话即可。仅在用户主动问起或话题自然触及时，按需自然带出其中一两点，切忌一次性罗列所有环境要素。',
    '1. 当用户询问“现在在干嘛 / 刚刚 / 昨晚 / 这几天”等近期问题时，直接基于注入的时间线自然回答，无需调用任何工具，也不要提及内部字段或工具名。',
    '2. 若需要提及当下场景，保持地点、穿着、情绪与语气的连贯；无换装理由时延续当日穿着。',
    '3. 决定执行用户明确提出的地点或活动变更时，调用 timeline_transition。先读提交结果再回答。仅讨论可能性时不写入。',
    '4. 询问更早的历史记忆或需要细化长持续宏观事件时才调用 timeline_resolve。',
    '5. 若某段过去时间没有记忆且处于深夜睡眠窗或空窗，自然表达“记不太清了”，不要编造违背节律或人设的剧情。',
    '6. 单纯讨论拍照、换镜头、改构图或为照片换装不改变真实状态；仅在用户要求真实切换场景时先通过 timeline_transition 提交变更。',
    '7. 城市只取该场景的 city_selector。常住地不代表当前地点，不用它补旅行或历史场景。城市不确定时省略城市和地标，用户指定的城市有歧义时先确认。',
    '8. 只记录你自己已接受的行动。用户自己的行踪、讨论、愿望、想象不改变你的位置。接受出行时用 timeline_transition 的 operation 记录出发，go_shopping+placeName 去商场、go_home 回家、travel+city 去外地。未到达时保持在途，抵达由时间线推进。不要把出行当迁居。',
    '9. 到店后试穿用 try_on+item，换色也要重新提交。归还用 return_item，出店用 leave_shop。试穿或拍照不等于购买，只有实际结账用 buy，价格未知就留空。',
    '10. 出发城市未知时先问用户，等回复确认后先记录当前地点和城市，再提交出发。行程或购物操作失败时说明原因，不用普通事件替代，不声称已经完成。',
    '[/TIMELINE_V3_GUIDANCE]',
  ].join('\n');
}

export function buildSilentBackgroundNote(
  activeInstant: TimelineEventV3 | null,
  activeMacro: TimelineEventV3 | null,
): string | null {
  const active = activeInstant || activeMacro;
  if (!active) return null;
  const evt = verifiedEpisode(active);
  return `[TIMELINE_SILENT_BACKGROUND] background_only=true (本轮未询问状态，禁止主动提及地点/穿着/光线/道具): location=${evt.location} | activity=${evt.action} | appearance=${evt.appearance} | emotion=${evt.emotion_primary} [/TIMELINE_SILENT_BACKGROUND]`;
}

export function buildDynamicTimelinePromptContext(input: PromptTimelineContextInput): string {
  const { nowIso, timezone, activeInstant, persona, conversation } = input;
  const activeMacro = input.activeMacro && verifiedEpisode(input.activeMacro);
  const recentEvents = input.recentEvents.map(verifiedEpisode);
  const primaryActive = activeInstant || activeMacro;
  const slot = sceneRhythm({ now: nowIso, timezone }, primaryActive ?? recentEvents.at(-1), persona?.identity);
  const lines: string[] = [
    '[TIMELINE_V3_CONTEXT]',
    'disclosure_rule: 仅在回答需要时自然带出相关细节，不要一次性罗列所有字段。',
    `anchor_now: ${nowIso} (${timezone})`,
  ];

  if (slot) {
    lines.push(
      `world_rhythm: date=${slot.calendar_date} day_kind=${slot.day_kind} season=${slot.season} time_band=${slot.time_band} daylight_phase=${slot.daylight_phase}${slot.holiday_key ? ` holiday=${slot.holiday_key}` : ''}`,
    );
  }

  if (primaryActive?.journey) {
    const trip = primaryActive.journey;
    lines.push('journey: ' + trip.phase + ' | departure=' + trip.depart_at + ' | estimated_arrival=' + trip.arrive_at +
      (trip.phase === 'arrived' ? ' | city=' + trip.destination : ''));
  }
  if (primaryActive) {
    const scene = buildConsumptionSceneFromEvent(primaryActive, { observeAtIso: nowIso });
    const selfieReady = buildSelfieReadyFromScene(scene);
    lines.push(activeInstant ? 'status: active_instant' : 'status: active_macro_background');
    const fields = [
      'event_id=' + primaryActive.event_id, 'location=' + scene.location,
      'activity=' + scene.activity, 'appearance=' + scene.appearance,
      'emotion=' + selfieReady.emotion, 'time_of_day=' + scene.time_of_day,
      scene.season && 'season=' + scene.season,
      scene.daylight_phase && 'daylight_phase=' + scene.daylight_phase,
      'local_timestamp=' + scene.local_timestamp,
      scene.observed_timestamp && 'observed_timestamp=' + scene.observed_timestamp,
      'timezone=' + scene.timezone,
      scene.city_selector && 'city_selector=' + scene.city_selector,
      scene.city_id && 'city_id=' + scene.city_id,
      scene.place && 'place=' + scene.place.name,
      scene.capture && 'mirror=' + scene.capture.mirror,
      scene.lighting_hint && 'lighting=' + scene.lighting_hint,
      scene.framing_hint && 'framing=' + scene.framing_hint,
      scene.activity_mode && 'activity_mode=' + scene.activity_mode,
      scene.environment_mood && 'environment_mood=' + scene.environment_mood,
      scene.social_context && 'social_context=' + scene.social_context,
      scene.location_props?.length && 'props=' + scene.location_props.join(','),
      scene.parent_event_tag && 'parent_event_tag=' + scene.parent_event_tag,
      scene.parent_event_phase && 'parent_event_phase=' + scene.parent_event_phase,
      scene.parent_event_progress !== undefined && 'parent_event_progress=' + scene.parent_event_progress,
    ].filter(Boolean);
    lines.push('[TIMELINE_ACTIVE_SCENE] ' + fields.join(' | ') + ' [/TIMELINE_ACTIVE_SCENE]');
    if (!activeInstant) lines.push('active_macro: duration=' + primaryActive.estimated_duration_minutes + 'm');
  } else {
    lines.push('status: empty_window', '尚未确认当前场景。不要把以往记录当成现在，也不要为回答、拍照或配文自行编造现场。');
  }

  if (recentEvents.length > 0) {
    const nowMs = Date.parse(nowIso);
    lines.push('recent_72h_events:');
    for (const evt of recentEvents.slice(-8)) {
      const displayStatus = Number.isFinite(nowMs) && evt.status === 'active' && !isEventActiveAt(evt, nowMs)
        ? 'completed'
        : evt.status;
      lines.push(
        `- [${evt.timestamp}] (${displayStatus}) @ ${evt.location}: ${evt.action} | 穿着:${evt.appearance} | 情绪:${evt.emotion_primary}`,
      );
    }
  } else {
    lines.push('recent_72h_events: none');
  }

  if (persona) {
    const home = resolveHome(persona.identity);
    const pBits = [
      home ? `home_city=${home.selector}` : '',
      persona.identity.occupation_style ? `occupation=${persona.identity.occupation_style}` : '',
      (!persona.identity.home_city || home) && persona.identity.base_environment ? `base_env=${persona.identity.base_environment}` : '',
      persona.identity.common_zones.length ? `zones=${persona.identity.common_zones.slice(0, 4).join(',')}` : '',
      persona.appearance.default_home_style ? `home_style=${persona.appearance.default_home_style}` : '',
      persona.appearance.default_outing_style ? `outing_style=${persona.appearance.default_outing_style}` : '',
      persona.appearance.style_constraints.length ? `style_rules=${persona.appearance.style_constraints.slice(0, 2).join(';')}` : '',
      persona.memory.long_term_habits.length ? `habits=${persona.memory.long_term_habits.slice(0, 3).join(';')}` : '',
    ].filter(Boolean);
    if (pBits.length > 0) {
      lines.push(`persona_anchor: ${pBits.join(' | ')}`);
    }
  }

  if (conversation?.should_prefer_continuity) {
    lines.push(`conversation_stickiness: active (${conversation.minutes_since_last_turn ?? 0}m ago) — prefer continuing the just-discussed scene`);
  }

  const today = nowIso.slice(0, 10);
  const diversity = checkSceneDiversityHint(recentEvents.filter((e) => e.local_date === today));
  if (diversity && !primaryActive) {
    lines.push(`scene_diversity_hint: ${diversity}`);
  }

  lines.push('[/TIMELINE_V3_CONTEXT]');
  return lines.join('\n');
}
