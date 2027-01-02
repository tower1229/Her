import * as fs from 'fs';
import * as path from 'path';
import { parsePersonaProfileMarkdown, readPersonaProfile } from './read_persona_profile';

describe('parsePersonaProfileMarkdown', () => {
  const tmpDir = path.join(__dirname, '__persona_profile_tmp__');

  beforeEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
    fs.mkdirSync(tmpDir, { recursive: true });
  });

  afterAll(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('parses known sections, inline lists, and nested lists', () => {
    const parsed = parsePersonaProfileMarkdown(`
# PERSONA_PROFILE

## Meta
- schema_version: 1.0
- home_city: Shanghai
- home_timezone: Asia/Shanghai

## Soul
- temperament: quiet
- values: [continuity, authenticity]

## Stable Memory
- long_term_habits:
  - often works quietly from home
  - likes short reflective outings
`);

    expect(parsed.found).toBe(true);
    expect(parsed.sections.meta?.home_city).toBe('Shanghai');
    expect(parsed.sections.meta?.home_timezone).toBe('Asia/Shanghai');
    expect(parsed.sections.soul?.values).toEqual(['continuity', 'authenticity']);
    expect(parsed.sections.stable_memory?.long_term_habits).toEqual([
      'often works quietly from home',
      'likes short reflective outings',
    ]);
  });

  it('parses fenced YAML blocks alongside bullet sections', () => {
    const parsed = parsePersonaProfileMarkdown([
      '# PERSONA_PROFILE',
      '',
      '## Meta',
      '```yaml',
      'home_city: Shanghai',
      'home_timezone: Asia/Shanghai',
      '```',
      '',
      '## Identity',
      '- life_stage: young adult',
    ].join('\n'));

    expect(parsed.found).toBe(true);
    expect(parsed.sections.meta?.home_city).toBe('Shanghai');
    expect(parsed.sections.meta?.home_timezone).toBe('Asia/Shanghai');
    expect(parsed.sections.identity?.life_stage).toBe('young adult');
    expect(parsed.parse_warnings).toEqual([]);
  });

  it('parses nested YAML lists, rejects reserved keys and discards unfinished blocks', () => {
    const parsed = parsePersonaProfileMarkdown([
      '## constructor', '- ignored: text',
      '## Meta', '- __proto__: [bad]', '- home_city: Shanghai',
      '## Soul', '```yaml', 'values:', '  - kindness', '  - quiet', '```',
      '```yaml', 'temperament: partial',
    ].join('\n'));
    expect(Object.keys(parsed.sections)).toEqual(['meta', 'soul']);
    expect(parsed.sections.meta).toEqual({ home_city: 'Shanghai' });
    expect(parsed.sections.soul).toEqual({ values: ['kindness', 'quiet'] });
    expect(parsed.parse_warnings).toHaveLength(2);
    expect(parsed.parse_warnings).toContainEqual(expect.stringContaining('unclosed YAML block'));
  });

  it('reports malformed non-empty lines as parse warnings', () => {
    const parsed = parsePersonaProfileMarkdown([
      '# PERSONA_PROFILE',
      '',
      '## Soul',
      'This prose line should not be silently swallowed.',
      '- temperament: quiet',
    ].join('\n'));

    expect(parsed.sections.soul?.temperament).toBe('quiet');
    expect(parsed.parse_warnings).toContain(
      'Ignored malformed line in section "soul"',
    );
    expect(JSON.stringify(parsed.parse_warnings)).not.toContain('This prose line');
  });

  it('reads from persona/PERSONA_PROFILE.md under the workspace root', () => {
    fs.mkdirSync(path.join(tmpDir, 'persona'), { recursive: true });
    fs.writeFileSync(
      path.join(tmpDir, 'persona', 'PERSONA_PROFILE.md'),
      [
        '# PERSONA_PROFILE',
        '',
        '## Meta',
        '- home_city: Shanghai',
        '',
        '## Identity',
        '- life_stage: young adult',
      ].join('\n'),
      'utf8',
    );

    const parsed = readPersonaProfile(tmpDir);

    expect(parsed.found).toBe(true);
    expect(parsed.sections.meta?.home_city).toBe('Shanghai');
    expect(parsed.sections.identity?.life_stage).toBe('young adult');
  });

  it('returns found=false when persona/PERSONA_PROFILE.md is missing', () => {
    const parsed = readPersonaProfile(tmpDir);

    expect(parsed.found).toBe(false);
    expect(parsed.raw_text).toBe('');
    expect(parsed.parse_warnings).toEqual([]);
  });

  it.each([
    '<!-- unclosed\n- occupation_style: HIDDEN',
    '<!-- outer\n<!-- inner -->\n- occupation_style: HIDDEN\n-->',
    '- occupation_<!-- split -->style: HIDDEN',
    '-->\n- occupation_style: HIDDEN',
  ])('rejects ambiguous comments without publishing partial fields or diagnostics (%#)', suffix => {
    const parsed = parsePersonaProfileMarkdown('## Identity\r\n- display_name: Lin\r\n' + suffix);
    expect(parsed.found).toBe(false);
    expect(parsed.sections).toEqual({});
    expect(parsed.parse_warnings).toEqual(['Ambiguous profile comment']);
  });

  it('does not promote orphaned child bullets to profile facts', () => {
    const parsed = parsePersonaProfileMarkdown([
      '## Identity', '<!-- - routine_context: -->', '  - occupation_style: HIDDEN', '- display_name: Lin',
    ].join('\n'));
    expect(parsed.sections.identity).toEqual({ display_name: 'Lin' });
    expect(parsed.parse_warnings).toEqual(['Ignored malformed line in section "identity"']);
  });

  it('skips a long malformed bullet without losing a spaced bold field or the colon in its value', () => {
    const spaces = ' '.repeat(384 * 1024);
    const parsed = parsePersonaProfileMarkdown([
      '## Identity', '-' + spaces + 'malformed', '*' + spaces + '**occupation_style:** Studio: 画师',
    ].join('\n'));
    expect(parsed.sections.identity?.occupation_style).toBe('Studio: 画师');
    expect(parsed.parse_warnings).toEqual(['Ignored malformed line in section "identity"']);
  });

  it('matches the shared PERSONA_PROFILE.md golden conformance fixture', () => {
    const golden = JSON.parse(
      fs.readFileSync(path.join(__dirname, 'fixtures', 'persona-profile-golden.json'), 'utf8'),
    );
    const parsed = parsePersonaProfileMarkdown(golden.markdown);
    expect(parsed.found).toBe(true);
    expect(parsed.parse_warnings).toEqual([]);
    expect(parsed.sections.meta?.home_city).toBe(golden.expected.home_city);
    expect(parsed.sections.meta?.home_city_id).toBe(golden.expected.home_city_id);
    expect(parsed.sections.meta?.home_timezone).toBe(golden.expected.home_timezone);
    expect(parsed.sections.identity?.display_name).toBe(golden.expected.display_name);
    expect(parsed.sections.identity?.occupation_style).toBe(golden.expected.occupation_style);
    expect(JSON.stringify(parsed.sections)).not.toContain('HIDDEN');
    expect(parsed.sections.identity?.base_environment).toBe(golden.expected.base_environment);
    expect(parsed.sections.identity?.common_zones).toEqual(golden.expected.common_zones);
    expect(parsed.sections.soul?.aesthetic_bias).toBe(golden.expected.aesthetic_bias);
    expect(parsed.sections.soul?.closeness_preference).toBe(golden.expected.closeness_preference);
    expect(parsed.sections.stable_memory?.long_term_habits).toEqual(golden.expected.long_term_habits);
    expect(parsed.sections.daily_rhythm_tendencies?.evening_bias).toEqual(golden.expected.evening_bias);
    expect(parsed.sections.appearance_tendencies?.default_home_style).toBe(golden.expected.default_home_style);
    expect(parsed.sections.appearance_tendencies?.style_constraints).toEqual(golden.expected.style_constraints);
    expect(parsed.sections.scene_anchors?.plausible_locations).toEqual(golden.expected.plausible_locations);
  });
});
