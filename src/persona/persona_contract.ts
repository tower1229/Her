import type { RhythmWindow } from './rhythm_windows';

export type PersonaSourceKind = 'persona_profile' | 'legacy_core_files' | 'defaults_only';
export type PersonaAvailableSource = 'persona_profile' | 'legacy_soul' | 'legacy_memory' | 'legacy_identity';


export interface PersonaRichMetadata {
  persona_id?: string;
  primary_language?: string;
  display_name?: string;
  age?: string;
  gender?: string;
  mbti?: string;
  life_stage?: string;
  mobility_radius?: string;
  aesthetic_bias?: string;
  appearance_priority?: string;
}

export interface PersonaContractV1 {
  schema_version: '1.0';
  identity: {
    home_city?: string;
    home_city_id?: string;
    home_area?: string;
    home_country?: string;
    home_timezone?: string;
    living_style?: string;
    occupation_style?: string;
    base_environment?: string;
    common_zones: string[];
    routine_context: string[];
  };
  soul: {
    temperament?: string;
    emotional_style?: string;
    social_style?: string;
    cognitive_style?: string;
    aesthetic_bias?: string;
    values: string[];
  };
  memory: {
    long_term_habits: string[];
    long_term_preferences: string[];
    durable_commitments: string[];
    recurring_patterns: string[];
    important_non_temporal_facts: string[];
  };
  rhythm: {
    weekday_bias: string[];
    weekend_bias: string[];
    morning_bias: string[];
    afternoon_bias: string[];
    evening_bias: string[];
    late_night_bias: string[];
  };
  appearance: {
    default_home_style?: string;
    default_outing_style?: string;
    default_exercise_style?: string;
    appearance_priority?: string;
    change_triggers: string[];
    non_triggers: string[];
    style_constraints: string[];
  };
  scene: {
    plausible_locations: string[];
    plausible_activities: string[];
    rare_but_possible_scenes: string[];
    implausible_or_rare_locations: string[];
    implausible_or_rare_activities: string[];
  };
  constraints: {
    must: string[];
    should: string[];
    avoid: string[];
  };
  /** Custom worldly rhythm constraints that override the system defaults for this persona. */
  world_rhythm_constraints?: Record<string, RhythmWindow>;
  /** Optional rich persona metadata exported by Zhuang-Yan v2.0. */
  rich?: PersonaRichMetadata;
}

export interface LoadedPersonaContract {
  contract: PersonaContractV1;
  available_sources: PersonaAvailableSource[];
  should_constrain_generation: boolean;
  trace: {
    source_kind: PersonaSourceKind;
    files_found: string[];
    parse_warnings: string[];
    cache_status: 'not_applicable' | 'hit' | 'miss' | 'written' | 'write_failed';
    extraction_attempts: number;
    validation_failures: string[];
  };
}

export function emptyPersonaContract(): PersonaContractV1 {
  return {
    schema_version: '1.0',
    identity: {
      common_zones: [],
      routine_context: [],
    },
    soul: {
      values: [],
    },
    memory: {
      long_term_habits: [],
      long_term_preferences: [],
      durable_commitments: [],
      recurring_patterns: [],
      important_non_temporal_facts: [],
    },
    rhythm: {
      weekday_bias: [],
      weekend_bias: [],
      morning_bias: [],
      afternoon_bias: [],
      evening_bias: [],
      late_night_bias: [],
    },
    appearance: {
      change_triggers: [],
      non_triggers: [],
      style_constraints: [],
    },
    scene: {
      plausible_locations: [],
      plausible_activities: [],
      rare_but_possible_scenes: [],
      implausible_or_rare_locations: [],
      implausible_or_rare_activities: [],
    },
    constraints: {
      must: [],
      should: [],
      avoid: [],
    },
  };
}

// This inventory is shared by the canonical contract, model payloads and
// managed profiles. A new field cannot compile without a corresponding kind.
type Section = Exclude<keyof PersonaContractV1, 'schema_version' | 'rich' | 'world_rhythm_constraints'>;
type SectionKinds = {
  [S in Section]: { [K in keyof PersonaContractV1[S]]-?:
    PersonaContractV1[S][K] extends string[] ? 'list' : 'text' };
};

export const PERSONA_FIELDS = {
  identity: {
    home_city: 'text', home_city_id: 'text', home_area: 'text', home_country: 'text', home_timezone: 'text', living_style: 'text',
    occupation_style: 'text', base_environment: 'text', common_zones: 'list', routine_context: 'list',
  },
  soul: {
    temperament: 'text', emotional_style: 'text', social_style: 'text', cognitive_style: 'text',
    aesthetic_bias: 'text', values: 'list',
  },
  memory: {
    long_term_habits: 'list', long_term_preferences: 'list', durable_commitments: 'list',
    recurring_patterns: 'list', important_non_temporal_facts: 'list',
  },
  rhythm: {
    weekday_bias: 'list', weekend_bias: 'list', morning_bias: 'list', afternoon_bias: 'list',
    evening_bias: 'list', late_night_bias: 'list',
  },
  appearance: {
    default_home_style: 'text', default_outing_style: 'text', default_exercise_style: 'text',
    appearance_priority: 'text', change_triggers: 'list', non_triggers: 'list', style_constraints: 'list',
  },
  scene: {
    plausible_locations: 'list', plausible_activities: 'list', rare_but_possible_scenes: 'list',
    implausible_or_rare_locations: 'list', implausible_or_rare_activities: 'list',
  },
  constraints: { must: 'list', should: 'list', avoid: 'list' },
} satisfies SectionKinds;

export const PROFILE_ITEM_LIMIT = 1024;
const sections = Object.keys(PERSONA_FIELDS) as Section[];


export function normalizePersonaSections(
  source: Partial<Record<Section, unknown>>, format: 'profile' | 'model', warnings?: string[],
): PersonaContractV1 {
  const contract = emptyPersonaContract();
  for (const section of sections) {
    const raw = source[section];
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
    const target: Record<string, unknown> = contract[section];
    for (const [key, kind] of Object.entries(PERSONA_FIELDS[section])) {
      if (!Object.hasOwn(raw, key)) continue;
      const value = (raw as Record<string, unknown>)[key];
      if (kind === 'list') {
        const list = Array.isArray(value) ? value : format === 'profile' ? [value] : [];
        const items = list.filter((v): v is string => typeof v === 'string').map(v => v.trim()).filter(Boolean);
        const seen = new Set<string>();
        if (format === 'model') {
          target[key] = items;
          continue;
        }
        const accepted = items.filter(item => {
          const folded = item.toLowerCase();
          if (item.length > PROFILE_ITEM_LIMIT || seen.has(folded)) return false;
          seen.add(folded);
          return true;
        });
        if (accepted.length !== items.length) warnings?.push('Omitted oversized or duplicate items in ' + section + '.' + key);
        target[key] = accepted;
      } else if (typeof value === 'string' && (format === 'model' || value.trim())) {
        target[key] = value.trim();
      }
    }
  }
  return contract;
}

export function hasPersonaConstraints(contract: PersonaContractV1): boolean {
  if (contract.world_rhythm_constraints && Object.keys(contract.world_rhythm_constraints).length) return true;
  return sections.some(section => Object.values(contract[section]).some(
    value => Array.isArray(value) ? value.length > 0 : typeof value === 'string' && Boolean(value.trim()),
  ));
}
