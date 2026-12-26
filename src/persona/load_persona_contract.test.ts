import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { clearPersonaProfileMemo, loadTimelinePersonaContractFromWorkspace } from './load_persona_contract';

describe('loadTimelinePersonaContractFromWorkspace v3 (TC-10.1)', () => {
  beforeEach(() => clearPersonaProfileMemo());

  it('does not fall through to legacy model extraction when the managed path is invalid', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'her-profile-'));
    try {
      fs.mkdirSync(path.join(dir, 'persona', 'PERSONA_PROFILE.md'), { recursive: true });
      fs.writeFileSync(path.join(dir, 'SOUL.md'), 'legacy persona');
      const run = jest.fn();
      const result = await loadTimelinePersonaContractFromWorkspace(dir, {
        extractLegacyPersonaContract: { run, extractorVersion: 'v3', modelId: 'host-default' },
      });
      expect(run).not.toHaveBeenCalled();
      expect(result.trace.source_kind).toBe('defaults_only');
      expect(result.trace.validation_failures).toContainEqual(expect.stringContaining('regular'));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it.each(['{', '{"sleep":{"ranges":"invalid"}}', '{"sleep":{"start":"28:00","end":"09:00"}}'])(
    'keeps valid fields and records malformed schedules %s', async schedule => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'her-profile-'));
      try {
        fs.mkdirSync(path.join(dir, 'persona'));
        fs.writeFileSync(path.join(dir, 'persona', 'PERSONA_PROFILE.md'), [
          '## Meta', '- home_city: Kyoto', '## Daily Rhythm Tendencies', '- world_rhythm_constraints: ' + schedule,
        ].join('\n'));
        const result = await loadTimelinePersonaContractFromWorkspace(dir);
        expect(result.contract.identity.home_city).toBe('Kyoto');
        expect(result.contract.world_rhythm_constraints).toBeUndefined();
        expect(result.trace.parse_warnings).toContainEqual(expect.stringContaining('world_rhythm_constraints'));
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    },
  );

  it('parses PERSONA_PROFILE.md including occupation_style and world_rhythm_constraints with zero LLM and auto-refreshes when Zhuang-Yan updates the file', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'her-persona-load-'));
    try {
      const profilePath = path.join(dir, 'persona', 'PERSONA_PROFILE.md');
      fs.mkdirSync(path.dirname(profilePath), { recursive: true });
      fs.writeFileSync(
        profilePath,
        [
          '# PERSONA_PROFILE',
          '',
          '## Meta',
          '- schema_version: 1.0',
          '- home_city: Shanghai',
          '- home_timezone: Asia/Shanghai',
          '',
          '## Identity',
          '- occupation_style: Independent editor',
          '- living_style: home-centered',
          '',
          '## Daily Rhythm Tendencies',
          '- world_rhythm_constraints: {"sleep":{"start":"01:00","end":"09:00"}}',
          '',
        ].join('\n'),
        'utf8',
      );
      const first = await loadTimelinePersonaContractFromWorkspace(dir);
      expect(first.trace.source_kind).toBe('persona_profile');
      expect(first.contract.identity.home_city).toBe('Shanghai');
      expect(first.contract.identity.occupation_style).toBe('Independent editor');
      expect(first.contract.world_rhythm_constraints?.sleep).toEqual({ start: '01:00', end: '09:00' });

      // Simulate Zhuang-Yan after_tool_call updating PERSONA_PROFILE.md after relocation
      fs.writeFileSync(
        profilePath,
        [
          '# PERSONA_PROFILE',
          '',
          '## Meta',
          '- schema_version: 1.0',
          '- home_city: Hangzhou',
          '- home_timezone: Asia/Shanghai',
          '',
          '## Identity',
          '- occupation_style: Independent editor',
          '- living_style: home-centered',
          '',
          '## Daily Rhythm Tendencies',
          '- world_rhythm_constraints: {"sleep":{"start":"01:00","end":"09:00"}}',
          '',
        ].join('\n'),
        'utf8',
      );
      const future = new Date(Date.now() + 5_000);
      fs.utimesSync(profilePath, future, future);

      const refreshed = await loadTimelinePersonaContractFromWorkspace(dir);
      expect(refreshed.trace.source_kind).toBe('persona_profile');
      expect(refreshed.contract.identity.home_city).toBe('Hangzhou');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
