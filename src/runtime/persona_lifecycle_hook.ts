import { computeFingerprint } from '../lib/fingerprint';
import { formatDate, formatTimestampInTimeZone, parseTimestampParts } from '../lib/time-utils';
import { ActivityMode } from '../lib/timeline_semantics';
import { TimelineEventV3 } from '../lib/types';
import { clearPersonaProfileMemo, loadTimelinePersonaContractFromWorkspace } from '../persona/load_persona_contract';
import { TimelineEventStore } from '../storage/timeline_event_store';

export const PERSONA_LIFECYCLE_PROTOCOL = 'persona_lifecycle_v2' as const;
export const PERSONA_LIFECYCLE_TOOL_NAMES = [
  'persona_commit_initialization',
  'persona_rebuild_managed_profile',
] as const;

export interface PersonaLifecycleEventPayload {
  protocol: typeof PERSONA_LIFECYCLE_PROTOCOL;
  action: 'initialized' | 'rebuilt';
  revision?: number;
  workspace_dir?: string;
  agent_id?: string;
  home_city?: string;
  home_country?: string;
  home_timezone?: string;
  base_environment?: string;
  default_home_style?: string;
}

export interface PersonaLifecycleAfterToolCallResult {
  handled: boolean;
  reason: string;
  eventId?: string;
  truncatedEventId?: string | null;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function readStr(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

export function extractPersonaLifecycleEvent(result: unknown): PersonaLifecycleEventPayload | null {
  if (!isPlainRecord(result)) return null;
  let payload: Record<string, unknown> | null = null;
  if (isPlainRecord(result.details)) {
    payload = result.details;
  } else if (Array.isArray(result.content)) {
    const first = result.content[0];
    if (isPlainRecord(first) && typeof first.text === 'string' && first.text.trim()) {
      try {
        const parsed = JSON.parse(first.text);
        if (isPlainRecord(parsed)) payload = parsed;
      } catch {
        return null;
      }
    }
  } else if (result.ok === true && isPlainRecord(result.lifecycle_event)) {
    payload = result;
  }
  if (!payload || payload.ok === false) return null;
  const lifecycle = payload.lifecycle_event;
  if (!isPlainRecord(lifecycle)) return null;
  if (lifecycle.protocol !== PERSONA_LIFECYCLE_PROTOCOL) return null;
  if (lifecycle.action !== 'initialized' && lifecycle.action !== 'rebuilt') return null;

  return {
    protocol: PERSONA_LIFECYCLE_PROTOCOL,
    action: lifecycle.action,
    revision: typeof lifecycle.revision === 'number' ? lifecycle.revision : undefined,
    workspace_dir: readStr(lifecycle.workspace_dir),
    agent_id: readStr(lifecycle.agent_id),
    home_city: readStr(lifecycle.home_city),
    home_country: readStr(lifecycle.home_country),
    home_timezone: readStr(lifecycle.home_timezone),
    base_environment: readStr(lifecycle.base_environment),
    default_home_style: readStr(lifecycle.default_home_style),
  };
}

function chooseInitialSceneForHour(
  hour: number,
  rhythm?: {
    morning_bias: string[];
    afternoon_bias: string[];
    evening_bias: string[];
    late_night_bias: string[];
  },
): { action: string; activityMode: ActivityMode; emotion: string; durationMinutes: number } {
  if (hour >= 0 && hour < 6) {
    return {
      action: rhythm?.late_night_bias?.[0] || '在安静的夜色里歇着、准备休息',
      activityMode: 'rest',
      emotion: '安静',
      durationMinutes: 90,
    };
  }
  if (hour >= 6 && hour < 12) {
    return {
      action: rhythm?.morning_bias?.[0] || '刚整理好早上的节奏，慢慢开启新的一天',
      activityMode: 'leisure',
      emotion: '清醒',
      durationMinutes: 75,
    };
  }
  if (hour >= 12 && hour < 18) {
    return {
      action: rhythm?.afternoon_bias?.[0] || '在熟悉的空间里处理手头的事、顺便透透气',
      activityMode: 'leisure',
      emotion: '平静',
      durationMinutes: 90,
    };
  }
  return {
    action: rhythm?.evening_bias?.[0] || '在暖灯下放松下来，享受晚间的个人时间',
    activityMode: 'leisure',
    emotion: '放松',
    durationMinutes: 75,
  };
}

export async function handlePersonaLifecycleAfterToolCall(deps: {
  event: { toolName: string; result?: unknown; error?: string };
  workspaceDir: string;
  eventStore: TimelineEventStore;
  now?: () => Date;
}): Promise<PersonaLifecycleAfterToolCallResult> {
  if (deps.event.error) {
    return { handled: false, reason: 'tool_error' };
  }
  const lifecycle = extractPersonaLifecycleEvent(deps.event.result);
  if (!lifecycle) {
    return { handled: false, reason: 'no_lifecycle_event' };
  }

  clearPersonaProfileMemo();
  const targetWorkspace = lifecycle.workspace_dir || deps.workspaceDir;
  const loaded = await loadTimelinePersonaContractFromWorkspace(targetWorkspace);
  const contract = loaded.contract;

  const tz = lifecycle.home_timezone || contract.identity.home_timezone;
  const { now, timezone } = formatTimestampInTimeZone(deps.now ? deps.now() : new Date(), tz);
  const parts = parseTimestampParts(now);
  const localDate = parts ? formatDate(parts) : now.slice(0, 10);
  const hour = parts ? parts.hour : 12;

  let truncatedEventId: string | null = null;
  if (lifecycle.action === 'rebuilt') {
    const win = await deps.eventStore.listRecentWindow(now, 72);
    const active = win.activeInstant || win.activeMacro;
    if (active) {
      const res = await deps.eventStore.truncateEvent(active.event_id, now);
      if (res.truncated) truncatedEventId = active.event_id;
    }
  }

  const location = lifecycle.base_environment || contract.identity.base_environment || '家中';
  const city = lifecycle.home_city || contract.identity.home_city;
  const appearance = lifecycle.default_home_style || contract.appearance.default_home_style || '舒适日常居家服';
  const scene = chooseInitialSceneForHour(hour, contract.rhythm);
  const eventId = `evt-init-${Date.now()}-${Math.floor(Math.random() * 900 + 100)}`;

  const initialEvent: TimelineEventV3 = {
    schema_version: '3.0',
    event_id: eventId,
    timestamp: now,
    local_date: localDate,
    timezone,
    location,
    ...(city ? { city } : {}),
    action: scene.action,
    activity_mode: scene.activityMode,
    appearance,
    emotion_primary: scene.emotion,
    estimated_duration_minutes: scene.durationMinutes,
    status: 'active',
    source: 'explicit_transition',
    confidence: 0.9,
    fingerprint: computeFingerprint({ timestamp: now, location, action: scene.action }),
  };

  await deps.eventStore.putEvent(initialEvent);
  return {
    handled: true,
    reason: `seeded_initial_scene_${lifecycle.action}`,
    eventId,
    truncatedEventId,
  };
}
