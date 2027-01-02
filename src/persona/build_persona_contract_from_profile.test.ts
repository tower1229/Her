import { buildPersonaContractFromProfile } from './build_persona_contract_from_profile';
import { validatePersonaContract } from './persona_contract_validator';
import { parsePersonaProfileMarkdown } from './read_persona_profile';

describe('buildPersonaContractFromProfile', () => {
  it('accepts v1 list entries through 1024 UTF-16 units and diagnoses omissions without quoting data', () => {
    const items = [220, 221, 480, 1024, 1025].map(length => '隐'.repeat(length));
    const profile = parsePersonaProfileMarkdown([
      '## Meta', '- schema_version: 1.0', '## Stable Memory', '- long_term_habits:', ...items.map(item => '  - ' + item),
    ].join('\n'));
    const warnings: string[] = [];
    const contract = buildPersonaContractFromProfile(profile, warnings);
    expect(contract.memory.long_term_habits).toEqual(items.slice(0, 4));
    expect(validatePersonaContract(contract).issues).toEqual([]);
    expect(warnings.join(' ')).toContain('long_term_habits');
    expect(warnings.join(' ')).not.toContain('隐');
    contract.memory.long_term_habits.push(items[4]!);
    expect(validatePersonaContract(contract).ok).toBe(false);
  });

  it('maps supported PERSONA_PROFILE fields into PersonaContractV1', () => {
    const parsed = parsePersonaProfileMarkdown([
      '# PERSONA_PROFILE',
      '',
      '## Meta',
      '- home_city: Shanghai',
      '- home_country: China',
      '- home_timezone: Asia/Shanghai',
      '',
      '## Identity',
      '- living_style: urban independent',
      '- base_environment: apartment home base',
      '- common_zones: [home study, neighborhood cafe]',
      '- routine_context: [often works from home]',
      '',
      '## Soul',
      '- temperament: reflective',
      '- values: [continuity, honesty]',
      '',
      '## Stable Memory',
      '- long_term_habits: [quiet desk work]',
      '',
      '## Appearance Tendencies',
      '- change_triggers: [exercise]',
      '',
      '## Scene Anchors',
      '- plausible_locations: [Home, Neighborhood cafe]',
      '',
      '## Constraint Rules',
      '- avoid: [inventing time facts]',
    ].join('\n'));

    const contract = buildPersonaContractFromProfile(parsed);

    expect(contract.identity.home_city).toBe('Shanghai');
    expect(contract.identity.common_zones).toEqual(['home study', 'neighborhood cafe']);
    expect(contract.soul.temperament).toBe('reflective');
    expect(contract.soul.values).toEqual(['continuity', 'honesty']);
    expect(contract.memory.long_term_habits).toEqual(['quiet desk work']);
    expect(contract.appearance.change_triggers).toEqual(['exercise']);
    expect(contract.scene.plausible_locations).toEqual(['Home', 'Neighborhood cafe']);
    expect(contract.constraints.avoid).toEqual(['inventing time facts']);
  });
});
