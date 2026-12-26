import * as crypto from 'crypto';
import * as path from 'path';

/**
 * Canonical Persona Effect emission contract for Zhuang-Yan v2.0+ (`persona-plugin`).
 * Implements the frozen C-1 6-domain closed patch schema over OpenClaw's `after_tool_call` hook:
 * - relocation
 * - career_change
 * - durable_rhythm_change
 * - appearance_style_shift
 * - living_environment_change
 * - durable_habit_change
 */
export const PERSONA_EFFECT_PROTOCOL = 'after_tool_call_v2' as const;

export const ALLOWED_PERSONA_PATCH_TYPES = [
  'relocation',
  'career_change',
  'durable_rhythm_change',
  'appearance_style_shift',
  'living_environment_change',
  'durable_habit_change',
] as const;

export const ALLOWED_RHYTHM_ACTIVITY_KEYS = [
  'sleep',
  'breakfast',
  'lunch',
  'dinner',
  'work_or_study',
  'exercise',
  'errands',
  'nightlife',
] as const;

const ALLOWED_RHYTHM_ACTIVITY_KEY_SET = new Set<string>(ALLOWED_RHYTHM_ACTIVITY_KEYS);
const LOCAL_TIME_RE = /^(?:[01]\d|2[0-3]):[0-5]\d$/;

function isValidRhythmRange(value: unknown): value is RhythmWindowRange {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const rec = value as Record<string, unknown>;
  const keys = Object.keys(rec);
  if (keys.length !== 2 || !Object.prototype.hasOwnProperty.call(rec, 'start') || !Object.prototype.hasOwnProperty.call(rec, 'end')) {
    return false;
  }
  return (
    typeof rec.start === 'string'
    && typeof rec.end === 'string'
    && LOCAL_TIME_RE.test(rec.start)
    && LOCAL_TIME_RE.test(rec.end)
    && rec.start !== rec.end
  );
}

function isValidRhythmWindowValue(value: unknown): value is RhythmWindowPatchValue {
  if (isValidRhythmRange(value)) return true;
  if (Array.isArray(value)) {
    return value.length >= 1 && value.length <= 3 && value.every(isValidRhythmRange);
  }
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const rec = value as Record<string, unknown>;
    const keys = Object.keys(rec);
    if (keys.length === 1 && keys[0] === 'ranges' && Array.isArray(rec.ranges)) {
      return rec.ranges.length >= 1 && rec.ranges.length <= 3 && rec.ranges.every(isValidRhythmRange);
    }
  }
  return false;
}

export type PersonaPatchType = (typeof ALLOWED_PERSONA_PATCH_TYPES)[number];

export interface RhythmWindowRange {
  start: string;
  end: string;
}

export type RhythmWindowPatchValue =
  | RhythmWindowRange
  | RhythmWindowRange[]
  | { ranges: RhythmWindowRange[] };

export type PersonaPatchV1 =
  | {
      type: 'relocation';
      city: string;
      country?: string;
      timezone?: string;
    }
  | {
      type: 'career_change';
      occupation_style: string;
    }
  | {
      type: 'durable_rhythm_change';
      windows: Record<string, RhythmWindowPatchValue>;
    }
  | {
      type: 'appearance_style_shift';
      default_home_style?: string;
      default_outing_style?: string;
      default_exercise_style?: string;
      aesthetic_bias?: string;
      style_constraints_add?: string[];
      style_constraints_remove?: string[];
    }
  | {
      type: 'living_environment_change';
      base_environment?: string;
      common_zones_add?: string[];
      common_zones_remove?: string[];
      plausible_locations_add?: string[];
    }
  | {
      type: 'durable_habit_change';
      long_term_habits_add?: string[];
      long_term_habits_remove?: string[];
      durable_commitments_add?: string[];
      important_non_temporal_facts_add?: string[];
      plausible_activities_add?: string[];
    };

export interface PersonaEffectEmission {
  protocol: typeof PERSONA_EFFECT_PROTOCOL;
  transition_event_id: string;
  patch: PersonaPatchV1;
  patch_digest: string;
  workspace_dir: string;
  agent_id: string;
}

function cleanString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

function cleanStringArray(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of value) {
    if (typeof item !== 'string') continue;
    const trimmed = item.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out.length > 0 ? out : undefined;
}

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  if (!value || typeof value !== 'object') return JSON.stringify(value);
  const record = value as Record<string, unknown>;
  return `{${Object.keys(record)
    .filter((key) => record[key] !== undefined)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${stableJson(record[key])}`)
    .join(',')}}`;
}

export function computePatchDigest(patch: PersonaPatchV1): string {
  return `sha256:${crypto.createHash('sha256').update(stableJson(patch)).digest('hex')}`;
}

export function normalizePersonaPatchV1(value: unknown): PersonaPatchV1 | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;

  if (raw.type === 'relocation') {
    const city = cleanString(raw.city);
    if (!city) return null;
    const country = cleanString(raw.country);
    const timezone = cleanString(raw.timezone);
    return {
      type: 'relocation',
      city,
      ...(country ? { country } : {}),
      ...(timezone ? { timezone } : {}),
    };
  }

  if (raw.type === 'career_change') {
    const occupationStyle = cleanString(raw.occupation_style);
    if (!occupationStyle) return null;
    return {
      type: 'career_change',
      occupation_style: occupationStyle,
    };
  }

  if (raw.type === 'durable_rhythm_change') {
    if (!raw.windows || typeof raw.windows !== 'object' || Array.isArray(raw.windows)) return null;
    const entries = Object.entries(raw.windows as Record<string, unknown>);
    if (entries.length === 0) return null;
    const normalizedWindows: Record<string, RhythmWindowPatchValue> = {};
    for (const [key, val] of entries) {
      if (!ALLOWED_RHYTHM_ACTIVITY_KEY_SET.has(key)) return null;
      if (!isValidRhythmWindowValue(val)) return null;
      normalizedWindows[key] = val;
    }
    return {
      type: 'durable_rhythm_change',
      windows: normalizedWindows,
    };
  }

  if (raw.type === 'appearance_style_shift') {
    const default_home_style = cleanString(raw.default_home_style);
    const default_outing_style = cleanString(raw.default_outing_style);
    const default_exercise_style = cleanString(raw.default_exercise_style);
    const aesthetic_bias = cleanString(raw.aesthetic_bias);
    const style_constraints_add = cleanStringArray(raw.style_constraints_add);
    const style_constraints_remove = cleanStringArray(raw.style_constraints_remove);
    if (
      !default_home_style
      && !default_outing_style
      && !default_exercise_style
      && !aesthetic_bias
      && !style_constraints_add
      && !style_constraints_remove
    ) {
      return null;
    }
    return {
      type: 'appearance_style_shift',
      ...(default_home_style ? { default_home_style } : {}),
      ...(default_outing_style ? { default_outing_style } : {}),
      ...(default_exercise_style ? { default_exercise_style } : {}),
      ...(aesthetic_bias ? { aesthetic_bias } : {}),
      ...(style_constraints_add ? { style_constraints_add } : {}),
      ...(style_constraints_remove ? { style_constraints_remove } : {}),
    };
  }

  if (raw.type === 'living_environment_change') {
    const base_environment = cleanString(raw.base_environment);
    const common_zones_add = cleanStringArray(raw.common_zones_add);
    const common_zones_remove = cleanStringArray(raw.common_zones_remove);
    const plausible_locations_add = cleanStringArray(raw.plausible_locations_add);
    if (!base_environment && !common_zones_add && !common_zones_remove && !plausible_locations_add) {
      return null;
    }
    return {
      type: 'living_environment_change',
      ...(base_environment ? { base_environment } : {}),
      ...(common_zones_add ? { common_zones_add } : {}),
      ...(common_zones_remove ? { common_zones_remove } : {}),
      ...(plausible_locations_add ? { plausible_locations_add } : {}),
    };
  }

  if (raw.type === 'durable_habit_change') {
    const long_term_habits_add = cleanStringArray(raw.long_term_habits_add);
    const long_term_habits_remove = cleanStringArray(raw.long_term_habits_remove);
    const durable_commitments_add = cleanStringArray(raw.durable_commitments_add);
    const important_non_temporal_facts_add = cleanStringArray(raw.important_non_temporal_facts_add);
    const plausible_activities_add = cleanStringArray(raw.plausible_activities_add);
    if (
      !long_term_habits_add
      && !long_term_habits_remove
      && !durable_commitments_add
      && !important_non_temporal_facts_add
      && !plausible_activities_add
    ) {
      return null;
    }
    return {
      type: 'durable_habit_change',
      ...(long_term_habits_add ? { long_term_habits_add } : {}),
      ...(long_term_habits_remove ? { long_term_habits_remove } : {}),
      ...(durable_commitments_add ? { durable_commitments_add } : {}),
      ...(important_non_temporal_facts_add ? { important_non_temporal_facts_add } : {}),
      ...(plausible_activities_add ? { plausible_activities_add } : {}),
    };
  }

  return null;
}

export function buildPersonaEffectEmission(params: {
  workspaceDir: string;
  agentId?: string;
  transitionEventId: string;
  patch: unknown;
}): PersonaEffectEmission | undefined {
  const normalized = normalizePersonaPatchV1(params.patch);
  if (!normalized) return undefined;
  return {
    protocol: PERSONA_EFFECT_PROTOCOL,
    transition_event_id: params.transitionEventId,
    patch: normalized,
    patch_digest: computePatchDigest(normalized),
    workspace_dir: path.resolve(params.workspaceDir),
    agent_id: params.agentId || 'main',
  };
}
