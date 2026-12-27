import { isRhythmSchedule } from './rhythm_windows';
import { resolveHome } from '../geography';
import { emptyPersonaContract, normalizePersonaSections, type PersonaContractV1, type PersonaRichMetadata } from './persona_contract';
import type { ParsedPersonaProfile } from './persona_source_types';

function asString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

function parseSchedule(raw: string, warnings: string[]): PersonaContractV1['world_rhythm_constraints'] {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    warnings.push('Invalid JSON in world_rhythm_constraints.');
    return;
  }
  if (isRhythmSchedule(value)) return value;
  warnings.push('Invalid window in world_rhythm_constraints.');
  return;
}

export function buildPersonaContractFromProfile(parsed: ParsedPersonaProfile, warnings: string[] = []): PersonaContractV1 {
  if (!parsed.found) return emptyPersonaContract();
  const { meta, identity, soul, daily_rhythm_tendencies: rhythm } = parsed.sections;
  const contract = normalizePersonaSections({
    identity: {
      ...identity,
      home_city: meta?.home_city,
      home_city_id: meta?.home_city_id,
      home_area: meta?.home_area,
      home_country: meta?.home_country,
      home_timezone: meta?.home_timezone,
    },
    soul: { ...soul, closeness_preference: soul?.closeness_preference ?? meta?.closeness_preference },
    memory: parsed.sections.stable_memory,
    rhythm,
    appearance: parsed.sections.appearance_tendencies,
    scene: parsed.sections.scene_anchors,
    constraints: parsed.sections.constraint_rules,
  }, 'profile');

  const home = resolveHome(contract.identity);
  const environmentCity = asString(identity?.base_environment_city_id);
  if ((contract.identity.home_city && !home) || (environmentCity && environmentCity !== home?.id)) {
    delete contract.identity.base_environment;
  }
  if (contract.identity.home_city && !home) {
    delete contract.identity.home_city;
    delete contract.identity.home_city_id;
    delete contract.identity.home_area;
    warnings.push('Omitted unverified home city and environment.');
  }

  const rawConstraints = asString(rhythm?.world_rhythm_constraints);
  if (rawConstraints) contract.world_rhythm_constraints = parseSchedule(rawConstraints, warnings);

  const rich: PersonaRichMetadata = {};
  for (const [key, value] of Object.entries({
    persona_id: meta?.persona_id, primary_language: meta?.primary_language,
    display_name: identity?.display_name, age: identity?.age, gender: identity?.gender,
    mbti: identity?.mbti, life_stage: identity?.life_stage, mobility_radius: identity?.mobility_radius,
    aesthetic_bias: contract.soul.aesthetic_bias, appearance_priority: contract.appearance.appearance_priority,
  })) {
    const text = asString(value);
    if (text) rich[key as keyof PersonaRichMetadata] = text;
  }
  if (Object.keys(rich).length) contract.rich = rich;
  return contract;
}
