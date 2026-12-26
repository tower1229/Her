import * as path from 'path';
import {
  PERSONA_EFFECT_PROTOCOL,
  buildPersonaEffectEmission,
  computePatchDigest,
  normalizePersonaPatchV1,
} from './persona_effect_exchange';

describe('Zhuang-Yan v2.0 after_tool_call_v2 emission contract (TC-10.3 ~ TC-10.5)', () => {
  it('normalizes relocation, career_change, and durable_rhythm_change patches and computes deterministic digests', () => {
    const reloc = normalizePersonaPatchV1({
      type: 'relocation',
      city: '  Hangzhou  ',
      country: ' CN ',
      timezone: ' Asia/Shanghai ',
      extraIgnored: true,
    });
    expect(reloc).toStrictEqual({
      type: 'relocation',
      city: 'Hangzhou',
      country: 'CN',
      timezone: 'Asia/Shanghai',
    });
    expect(computePatchDigest(reloc!)).toBe(
      computePatchDigest({ timezone: 'Asia/Shanghai', city: 'Hangzhou', type: 'relocation', country: 'CN' }),
    );

    const career = normalizePersonaPatchV1({ type: 'career_change', occupation_style: ' Independent editor ' });
    expect(career).toEqual({ type: 'career_change', occupation_style: 'Independent editor' });

    const rhythm = normalizePersonaPatchV1({
      type: 'durable_rhythm_change',
      windows: { sleep: { start: '01:00', end: '09:00' } },
    });
    expect(rhythm).toEqual({
      type: 'durable_rhythm_change',
      windows: { sleep: { start: '01:00', end: '09:00' } },
    });

    expect(normalizePersonaPatchV1({ type: 'relocation', city: '   ' })).toBeNull();
    expect(normalizePersonaPatchV1({ type: 'unknown_domain', foo: 'bar' })).toBeNull();
    expect(normalizePersonaPatchV1({ type: 'durable_rhythm_change', windows: {} })).toBeNull();

    // New C-1 domains: appearance_style_shift, living_environment_change, durable_habit_change
    const styleShift = normalizePersonaPatchV1({
      type: 'appearance_style_shift',
      default_outing_style: ' 锁骨短发配极简风衣 ',
      aesthetic_bias: ' 清冷胶片感 ',
      style_constraints_add: [' 避免荧光色 ', '避免荧光色', ''],
    });
    expect(styleShift).toStrictEqual({
      type: 'appearance_style_shift',
      default_outing_style: '锁骨短发配极简风衣',
      aesthetic_bias: '清冷胶片感',
      style_constraints_add: ['避免荧光色'],
    });
    expect(normalizePersonaPatchV1({ type: 'appearance_style_shift', style_constraints_add: ['  '] })).toBeNull();

    const envChange = normalizePersonaPatchV1({
      type: 'living_environment_change',
      base_environment: ' 带露台的新公寓 ',
      common_zones_add: ['楼下独立书店'],
    });
    expect(envChange).toStrictEqual({
      type: 'living_environment_change',
      base_environment: '带露台的新公寓',
      common_zones_add: ['楼下独立书店'],
    });

    const habitChange = normalizePersonaPatchV1({
      type: 'durable_habit_change',
      long_term_habits_add: ['每天给橘猫团子梳毛'],
      plausible_activities_add: ['周六去上陶艺课'],
    });
    expect(habitChange).toStrictEqual({
      type: 'durable_habit_change',
      long_term_habits_add: ['每天给橘猫团子梳毛'],
      plausible_activities_add: ['周六去上陶艺课'],
    });
  });

  it.each(['appearance_style_shift', 'living_environment_change', 'durable_habit_change'])(
    'ignores fields from other patch domains and rejects an empty %s', type => {
      expect(normalizePersonaPatchV1({ type, city: 'Tokyo', unsupported: 'not part of the effect' })).toBeNull();
    },
  );

  it('builds a standardized after_tool_call_v2 emission envelope with resolved workspace path and patch_digest', () => {
    const emission = buildPersonaEffectEmission({
      workspaceDir: '/ws/demo/.',
      agentId: 'main',
      transitionEventId: 'trans-179820999999901',
      patch: { type: 'relocation', city: 'Hangzhou' },
    });
    expect(emission).toEqual({
      protocol: PERSONA_EFFECT_PROTOCOL,
      transition_event_id: 'trans-179820999999901',
      patch: { type: 'relocation', city: 'Hangzhou' },
      patch_digest: computePatchDigest({ type: 'relocation', city: 'Hangzhou' }),
      workspace_dir: path.resolve('/ws/demo/.'),
      agent_id: 'main',
    });

    expect(
      buildPersonaEffectEmission({
        workspaceDir: '/ws/demo',
        transitionEventId: 'trans-1',
        patch: { type: 'invalid' },
      }),
    ).toBeUndefined();
  });

  it('validates durable_rhythm_change against 8 allowed keys and HH:MM ranges and strips undefined in stableJson', () => {
    // Accepts nightlife, array of ranges, and { ranges } form
    expect(
      normalizePersonaPatchV1({
        type: 'durable_rhythm_change',
        windows: {
          nightlife: { start: '20:00', end: '02:00' },
          exercise: [{ start: '07:00', end: '08:30' }, { start: '18:00', end: '20:00' }],
          work_or_study: { ranges: [{ start: '09:30', end: '12:00' }, { start: '14:00', end: '18:30' }] },
        },
      }),
    ).not.toBeNull();

    // Rejects unknown rhythm key, invalid HH:MM, start === end, empty/oversized ranges, and extra range fields
    expect(
      normalizePersonaPatchV1({
        type: 'durable_rhythm_change',
        windows: { midnight: { start: '00:00', end: '03:00' } },
      }),
    ).toBeNull();
    expect(
      normalizePersonaPatchV1({
        type: 'durable_rhythm_change',
        windows: { sleep: { start: '25:00', end: '08:00' } },
      }),
    ).toBeNull();
    expect(
      normalizePersonaPatchV1({
        type: 'durable_rhythm_change',
        windows: { sleep: { start: '08:00', end: '08:00' } },
      }),
    ).toBeNull();
    expect(
      normalizePersonaPatchV1({
        type: 'durable_rhythm_change',
        windows: { sleep: [] },
      }),
    ).toBeNull();
    expect(
      normalizePersonaPatchV1({
        type: 'durable_rhythm_change',
        windows: {
          sleep: [
            { start: '00:00', end: '01:00' },
            { start: '02:00', end: '03:00' },
            { start: '04:00', end: '05:00' },
            { start: '06:00', end: '07:00' },
          ],
        },
      }),
    ).toBeNull();
    expect(
      normalizePersonaPatchV1({
        type: 'durable_rhythm_change',
        windows: { sleep: { start: '00:00', end: '08:00', extra: true } },
      }),
    ).toBeNull();

    // computePatchDigest ignores undefined keys to stay byte-identical with Zhuang-Yan
    expect(
      computePatchDigest({ type: 'relocation', city: 'Hangzhou', country: undefined }),
    ).toBe(computePatchDigest({ type: 'relocation', city: 'Hangzhou' }));
  });
});
