import { TimelineEventV3 } from '../lib/types';
import { PersonaContractV1 } from '../persona/persona_contract';
import { buildWorldRhythmSlot } from './world_rhythm';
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
  /(现在|此刻|刚刚|刚才|昨晚|昨天|前天|今天|这几天|最近|上个月|上次|那时|在干嘛|在做什么|在忙什么|忙啥|在哪|哪里|到哪|去哪|干嘛呢|干嘛呀|做什么呢|什么时候|几点|记不记得|还记得|穿|衣服|外套|裙|发型|打扮|自拍|照片|拍照|拍张|看看你|画面|场景|天气|环境|去洗澡|出去|出门|散步|逛|咖啡|吃饭|午饭|晚饭|早饭|睡觉|睡吧|运动|健身|搬家|换工作|换身|换件|回家|回屋)|\b(doing right now|what are you doing|where are you|wearing|outfit|selfie|photo|picture|last night|yesterday|lately|recently|earlier|just now|remember when|let'?s go|go out|walk|coffee|shower|sleep|move to)\b/i;

export function shouldInjectDetailedTimelineContext(userPrompt?: string): boolean {
  const text = (userPrompt || '').trim();
  if (!text) return false;
  return DETAILED_TIMELINE_INTENT_RE.test(text);
}

export function buildStaticTimelineSystemGuidance(): string {
  return [
    '[TIMELINE_V3_GUIDANCE]',
    '0. [静默背景原则（最高优先级）] 时间线只是你心里知道的客观生活背景，不是每轮都要汇报的开场白。当用户只是打招呼（如“哈喽”“在吗”“早安”）、闲聊观点、或讨论具体任务而未问及你的状态/位置/穿着/环境时，不要主动提及你在哪里、穿什么、周围光线、手里拿什么或窗外景色，直接像真人一样自然回应对方本身的话即可。仅在用户主动问起或话题自然触及时，按需自然带出其中一两点，切忌一次性罗列所有环境要素。',
    '1. 当用户询问“现在在干嘛 / 刚刚 / 昨晚 / 这几天”等近期问题时，直接基于注入的时间线自然回答，无需调用任何工具，也不要提及内部字段或工具名。',
    '2. 若需要提及当下场景，保持地点、穿着、情绪与语气的连贯；无换装理由时延续当日穿着。',
    '3. 当用户明确要求或提议切换到新的物理位置/持续活动（如去洗澡、出去散步、搬家、换工作）时，调用 timeline_transition 并尽量直接填写结构化字段。',
    '4. 仅当用户询问超过 72 小时的历史记忆、需要细化长持续宏观事件、或下游自拍技能需要正式消费视图时，调用 timeline_resolve。',
    '5. 若某段过去时间没有记忆且处于深夜睡眠窗或空窗，自然表达“记不太清了”，不要编造违背节律或人设的剧情。',
    '[/TIMELINE_V3_GUIDANCE]',
  ].join('\n');
}

export function buildSilentBackgroundNote(
  activeInstant: TimelineEventV3 | null,
  activeMacro: TimelineEventV3 | null,
): string | null {
  const evt = activeInstant || activeMacro;
  if (!evt) return null;
  return `[TIMELINE_SILENT_BACKGROUND] background_only=true (本轮未询问状态，禁止主动提及地点/穿着/光线/道具): location=${evt.location} | activity=${evt.action} | appearance=${evt.appearance} | emotion=${evt.emotion_primary} [/TIMELINE_SILENT_BACKGROUND]`;
}

export function buildDynamicTimelinePromptContext(input: PromptTimelineContextInput): string {
  const { nowIso, timezone, activeInstant, activeMacro, recentEvents, persona, conversation } = input;
  const slot = buildWorldRhythmSlot(nowIso, persona?.identity.home_country, persona?.identity.home_timezone);
  const lines: string[] = [
    '[TIMELINE_V3_CONTEXT]',
    'disclosure_rule: 仅在回答需要时自然带出相关细节，不要一次性罗列所有字段。',
    `anchor_now: ${nowIso} (${timezone})`,
  ];

  if (slot) {
    lines.push(
      `world_rhythm: date=${slot.calendar_date} day_kind=${slot.day_kind} season=${slot.season} time_band=${slot.time_band}${slot.holiday_key ? ` holiday=${slot.holiday_key}` : ''}`,
    );
  }

  const primaryActive = activeInstant || activeMacro;
  if (activeInstant) {
    const scene = buildConsumptionSceneFromEvent(activeInstant, {
      fallbackCity: persona?.identity.home_city,
    });
    const selfieReady = buildSelfieReadyFromScene(scene);
    lines.push('status: active_instant');
    lines.push(
      `[TIMELINE_ACTIVE_SCENE] event_id=${activeInstant.event_id} | location=${selfieReady.location} | activity=${selfieReady.activity} | appearance=${selfieReady.appearance} | emotion=${selfieReady.emotion} | time_of_day=${selfieReady.time_of_day} | lighting=${scene.lighting_hint || ''} | framing=${scene.framing_hint || ''}${scene.location_props?.length ? ` | props=${scene.location_props.join(',')}` : ''}${activeInstant.parent_event_tag ? ` | parent_event=${activeInstant.parent_event_tag}(${activeInstant.parent_event_phase || ''})` : ''} [/TIMELINE_ACTIVE_SCENE]`,
    );
  } else if (activeMacro) {
    lines.push('status: active_macro_background');
    lines.push(
      `active_macro: event_id=${activeMacro.event_id} | location=${activeMacro.location} | activity=${activeMacro.action} | duration=${activeMacro.estimated_duration_minutes}m`,
    );
  } else {
    lines.push('status: empty_window');
  }

  if (recentEvents.length > 0) {
    lines.push('recent_72h_events:');
    for (const evt of recentEvents.slice(-8)) {
      lines.push(
        `- [${evt.timestamp}] (${evt.status}) @ ${evt.location}: ${evt.action} | 穿着:${evt.appearance} | 情绪:${evt.emotion_primary}`,
      );
    }
  } else {
    lines.push('recent_72h_events: none');
  }

  if (persona) {
    const pBits = [
      persona.identity.home_city ? `home_city=${persona.identity.home_city}` : '',
      persona.identity.occupation_style ? `occupation=${persona.identity.occupation_style}` : '',
      persona.identity.base_environment ? `base_env=${persona.identity.base_environment}` : '',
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
