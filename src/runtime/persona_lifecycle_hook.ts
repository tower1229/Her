import { createHash, randomUUID } from 'node:crypto';
import { resolveHome } from '../geography';
import * as path from 'node:path';
import { buildWorldRhythmSlot } from '../core/world_rhythm';
import { chooseStyle } from '../lib/inherit-appearance';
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
  home_city_id?: string;
  home_area?: string;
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
  if (payload?.ok !== true) return null;
  const lifecycle = payload.lifecycle_event;
  if (!isPlainRecord(lifecycle)) return null;
  if (lifecycle.protocol !== PERSONA_LIFECYCLE_PROTOCOL) return null;
  if (lifecycle.action !== 'initialized' && lifecycle.action !== 'rebuilt') return null;
  if (lifecycle.revision !== undefined && (typeof lifecycle.revision !== 'number' ||
      !Number.isSafeInteger(lifecycle.revision) || lifecycle.revision < 1)) return null;
  for (const key of ['home_city', 'home_city_id', 'home_area', 'home_country', 'home_timezone']) {
    if (lifecycle[key] !== undefined && !readStr(lifecycle[key])) return null;
  }

  return {
    protocol: PERSONA_LIFECYCLE_PROTOCOL,
    action: lifecycle.action,
    revision: typeof lifecycle.revision === 'number' ? lifecycle.revision : undefined,
    workspace_dir: readStr(lifecycle.workspace_dir),
    agent_id: readStr(lifecycle.agent_id),
    home_city: readStr(lifecycle.home_city),
    ...(lifecycle.home_city_id !== undefined ? { home_city_id: readStr(lifecycle.home_city_id) } : {}),
    ...(lifecycle.home_area !== undefined ? { home_area: readStr(lifecycle.home_area) } : {}),
    home_country: readStr(lifecycle.home_country),
    home_timezone: readStr(lifecycle.home_timezone),
    base_environment: readStr(lifecycle.base_environment),
    default_home_style: readStr(lifecycle.default_home_style),
  };
}

const OUTDOOR_OR_OUTING_HABIT_RE = /(?:出门|外出|去[^\s，。]*?(?:运河|河边|江边|湖边|海边|公园|街|市场|店|咖啡馆|展|市集|商场|散步|慢走|跑步|快走|外勤)|沿[着]?[^\s，。]*?(?:散步|慢走|吹风)|户外|街边|室外|通勤|外勤|逛街|买菜|老街面馆|约熟人|碰面)|\b(?:go\s+out|head\s+out|walk\s+along|stroll|jog|run\s+outside|outdoor|park|canal|riverside|beach|street|cafe|coffee\s+shop|market|commute|errands|shopping|noodle\s+shop|meet\s+friends)\b/i;

function pickIndoorRhythmAction(candidates: readonly string[] | undefined, fallback: string): string {
  if (!Array.isArray(candidates)) return fallback;
  const indoor = candidates.find((item) => {
    const trimmed = item?.trim();
    return Boolean(trimmed) && !OUTDOOR_OR_OUTING_HABIT_RE.test(trimmed);
  });
  return indoor?.trim() || fallback;
}

function sanitizeInitialLocationForTime(location: string, isNight: boolean): string {
  if (!isNight) return location;
  const cleaned = location
    .replace(/[，,]?\s*白天[^，。；;]*?(?=[，。；;]|$)/g, '')
    .replace(/,?\s*\b(?:during\s+the\s+day|in\s+the\s+daytime|by\s+day|daytime\s+sunlight|sunlight\s+pours?\s+in)\b[^,.;]*/gi, '')
    .replace(/[，,]{2,}/g, '，')
    .replace(/^[\s，,]+/, '')
    .replace(/[，,]\s*([。；;.]|$)/g, '$1')
    .trim();
  return cleaned || location;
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
      action: pickIndoorRhythmAction(rhythm?.late_night_bias, '在安静的夜色里歇着、准备休息'),
      activityMode: 'rest',
      emotion: '安静',
      durationMinutes: 90,
    };
  }
  if (hour >= 6 && hour < 12) {
    return {
      action: pickIndoorRhythmAction(rhythm?.morning_bias, '刚整理好早上的节奏，慢慢开启新的一天'),
      activityMode: 'leisure',
      emotion: '清醒',
      durationMinutes: 75,
    };
  }
  if (hour >= 12 && hour < 18) {
    return {
      action: pickIndoorRhythmAction(rhythm?.afternoon_bias, '在熟悉的空间里处理手头的事、顺便透透气'),
      activityMode: 'leisure',
      emotion: '平静',
      durationMinutes: 90,
    };
  }
  return {
    action: pickIndoorRhythmAction(rhythm?.evening_bias, '在暖灯下放松下来，享受晚间的个人时间'),
    activityMode: 'leisure',
    emotion: '放松',
    durationMinutes: 75,
  };
}

export async function handlePersonaLifecycleAfterToolCall(deps: {
  event: { toolName: string; result?: unknown; error?: string; toolCallId?: string };
  workspaceDir: string;
  agentId?: string;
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

  const [initialize, rebuild] = PERSONA_LIFECYCLE_TOOL_NAMES;
  if (deps.event.toolName !== (lifecycle.action === 'initialized' ? initialize : rebuild)) {
    return { handled: false, reason: 'tool_mismatch' };
  }
  if ((lifecycle.workspace_dir && path.resolve(lifecycle.workspace_dir) !== path.resolve(deps.workspaceDir)) ||
      (lifecycle.agent_id && lifecycle.agent_id !== (deps.agentId ?? 'main'))) {
    return { handled: false, reason: 'scope_mismatch' };
  }
  clearPersonaProfileMemo();
  const loaded = await loadTimelinePersonaContractFromWorkspace(deps.workspaceDir);
  const contract = loaded.contract;

  const home = lifecycle.home_city ? lifecycle : {
    ...contract.identity, home_city_id: lifecycle.home_city_id ?? contract.identity.home_city_id,
    home_area: lifecycle.home_area ?? contract.identity.home_area,
    home_country: lifecycle.home_country ?? contract.identity.home_country,
    home_timezone: lifecycle.home_timezone ?? contract.identity.home_timezone,
  };
  const city = resolveHome(home);
  const tz = city?.timezone ?? home.home_timezone;
  const { now, timezone } = formatTimestampInTimeZone(deps.now ? deps.now() : new Date(), tz);
  const parts = parseTimestampParts(now);
  const localDate = parts ? formatDate(parts) : now.slice(0, 10);
  const hour = parts ? parts.hour : 12;

  const previousCity = resolveHome(contract.identity);
  const compatible = !contract.identity.home_city || previousCity?.id === city?.id;
  const environment = lifecycle.base_environment || (compatible && contract.identity.base_environment);
  const slot = buildWorldRhythmSlot(now, city?.country_code ?? home.home_country, timezone, city?.latitude);
  const isNight = slot?.daylight_phase === 'dark';
  const rawLocation = home.home_city && !city ? '家中' : environment || '家中';
  const location = sanitizeInitialLocationForTime(rawLocation, isNight);
  const appearance = chooseStyle(lifecycle.default_home_style || contract.appearance.default_home_style || '舒适日常居家服', slot?.season);
  const scene = chooseInitialSceneForHour(hour, contract.rhythm);
  // A retried hook may run after reload or at another local time. Reuse the
  // durable event index, including the action and revision within this scope.
  const identity = lifecycle.revision ?? readStr(deps.event.toolCallId);
  const eventId = 'evt-init-' + (identity === undefined ? randomUUID() : createHash('sha256')
    .update(JSON.stringify([deps.agentId ?? 'main', path.resolve(deps.workspaceDir), lifecycle.action, identity]))
    .digest('hex').slice(0, 32));

  const initialEvent: TimelineEventV3 = {
    schema_version: '3.0',
    event_id: eventId,
    timestamp: now,
    local_date: localDate,
    timezone,
    location,
    capture: { view: 'interior', mirror: 'unknown' },
    ...(city ? { city: city.city, city_id: city.id } : {}),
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

  const { written, truncatedEventId } = await deps.eventStore.commitScene(
    initialEvent, lifecycle.action === 'rebuilt' ? 'rebuild' : 'initialize', now,
  );
  if (!written) return { handled: false, reason: 'duplicate_lifecycle_event', eventId };
  return {
    handled: true,
    reason: `seeded_initial_scene_${lifecycle.action}`,
    eventId,
    truncatedEventId: truncatedEventId ?? null,
  };
}
