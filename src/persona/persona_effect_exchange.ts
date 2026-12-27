import * as crypto from 'node:crypto';
import { resolveCity } from '../geography';
import * as path from 'node:path';
import { ALLOWED_RHYTHM_ACTIVITY_KEY_SET, isValidRhythmWindowValue, type RhythmWindowPatchValue } from './rhythm_windows';
export { ALLOWED_RHYTHM_ACTIVITY_KEYS, type RhythmWindowPatchValue, type RhythmWindowRange } from './rhythm_windows';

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

export type PersonaPatchType = (typeof ALLOWED_PERSONA_PATCH_TYPES)[number];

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
  const entries = value.map(cleanString).filter(entry => entry !== undefined);
  return entries.length ? [...new Set(entries)] : undefined;
}

// Only fields explicitly picked for the selected domain can reach the effect.
// Omit missing values from the envelope as well as from its canonical digest.
function nonEmptyPatch<T extends PersonaPatchV1>(patch: T): PersonaPatchV1 | null {
  for (const key in patch) {
    if (patch[key] === undefined) delete patch[key];
  }
  return Object.keys(patch).length > 1 ? patch : null;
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

  switch (raw.type) {
    case 'relocation': {
      if (typeof raw.city !== 'string' || (raw.country !== undefined && typeof raw.country !== 'string') ||
          (raw.timezone !== undefined && typeof raw.timezone !== 'string')) return null;
      if (raw.timezone && /[\r\n]/.test(raw.timezone)) return null;
      if (!resolveCity({ city: raw.city, country: raw.country, timezone: raw.timezone?.trim() })) return null;
      return nonEmptyPatch({
        type: raw.type, city: raw.city.trim(), country: cleanString(raw.country), timezone: cleanString(raw.timezone),
      });
    }
    case 'career_change': {
      const occupation = cleanString(raw.occupation_style);
      return occupation ? { type: raw.type, occupation_style: occupation } : null;
    }
    case 'durable_rhythm_change': {
      if (!raw.windows || typeof raw.windows !== 'object' || Array.isArray(raw.windows)) return null;
      const windows: Record<string, RhythmWindowPatchValue> = {};
      for (const [key, value] of Object.entries(raw.windows)) {
        if (!ALLOWED_RHYTHM_ACTIVITY_KEY_SET.has(key) || !isValidRhythmWindowValue(value)) return null;
        windows[key] = value;
      }
      return Object.keys(windows).length ? { type: raw.type, windows } : null;
    }
    case 'appearance_style_shift':
      return nonEmptyPatch({
        type: raw.type,
        default_home_style: cleanString(raw.default_home_style),
        default_outing_style: cleanString(raw.default_outing_style),
        default_exercise_style: cleanString(raw.default_exercise_style),
        aesthetic_bias: cleanString(raw.aesthetic_bias),
        style_constraints_add: cleanStringArray(raw.style_constraints_add),
        style_constraints_remove: cleanStringArray(raw.style_constraints_remove),
      });
    case 'living_environment_change':
      return nonEmptyPatch({
        type: raw.type,
        base_environment: cleanString(raw.base_environment),
        common_zones_add: cleanStringArray(raw.common_zones_add),
        common_zones_remove: cleanStringArray(raw.common_zones_remove),
        plausible_locations_add: cleanStringArray(raw.plausible_locations_add),
      });
    case 'durable_habit_change':
      return nonEmptyPatch({
        type: raw.type,
        long_term_habits_add: cleanStringArray(raw.long_term_habits_add),
        long_term_habits_remove: cleanStringArray(raw.long_term_habits_remove),
        durable_commitments_add: cleanStringArray(raw.durable_commitments_add),
        important_non_temporal_facts_add: cleanStringArray(raw.important_non_temporal_facts_add),
        plausible_activities_add: cleanStringArray(raw.plausible_activities_add),
      });
    default:
      return null;
  }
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
