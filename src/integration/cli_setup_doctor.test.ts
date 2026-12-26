import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { execFileSync } from 'child_process';

describe('CLI setup & doctor v3 — zero legacy workspace writes (TC-11.6 / TC-12.4)', () => {
  it('migrates openclaw.json without creating HEARTBEAT.md, AGENTS.md, SOUL.md, or memory/', () => {
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'her-cli-v3-'));
    const workspace = path.join(temp, 'workspace');
    const configPath = path.join(temp, 'openclaw.json');
    try {
      fs.mkdirSync(path.join(workspace, 'persona'), { recursive: true });
      fs.writeFileSync(path.join(workspace, 'persona', 'PERSONA_PROFILE.md'), '# PERSONA_PROFILE\n## Meta\n- schema_version: 1.0\n', 'utf8');
      fs.writeFileSync(path.join(workspace, 'IDENTITY.md'), 'Avatar: ./assets/a.png\n', 'utf8');
      fs.writeFileSync(
        configPath,
        JSON.stringify({
          plugins: {
            entries: {
              'stella-timeline-plugin': {
                enabled: true,
                hooks: { allowPromptInjection: true },
                config: {
                  enableTrace: true,
                  canonicalMemoryRoot: 'memory',
                  legacyLogTimezone: 'Asia/Shanghai',
                  promptTimelineLookbackDays: 7,
                  promptTimelineMacroThresholdMinutes: 120,
                  promptTimelineDirectCurrentStateAnswers: true,
                  reasonerTimeoutMs: 90000,
                  reasonerSessionPrefix: 'timeline-reasoner',
                  reasonerMessageLimit: 24,
                  sessionHistoryLimit: 12,
                  memorySearchMaxResults: 6,
                  proactiveGreeting: { enabled: true, singleUserGuard: true, legacyFlag: true },
                },
              },
            },
          },
        }),
        'utf8',
      );

      const repoRoot = path.resolve(__dirname, '../..');
      const setupOut = execFileSync(
        process.execPath,
        [path.join(repoRoot, 'scripts/setup-openclaw-workspace.mjs'), '--workspace', workspace, '--openclaw-config', configPath],
        { encoding: 'utf8' },
      );
      const setupJson = JSON.parse(setupOut);
      expect(setupJson.ok).toBe(true);
      expect(setupJson.workspaceFilesModified).toEqual([]);

      // Zero legacy workspace files created
      expect(fs.existsSync(path.join(workspace, 'HEARTBEAT.md'))).toBe(false);
      expect(fs.existsSync(path.join(workspace, 'AGENTS.md'))).toBe(false);
      expect(fs.existsSync(path.join(workspace, 'SOUL.md'))).toBe(false);
      expect(fs.existsSync(path.join(workspace, 'memory'))).toBe(false);

      const patched = JSON.parse(fs.readFileSync(configPath, 'utf8'));
      const entry = patched.plugins.entries['stella-timeline-plugin'];
      expect(entry.hooks.allowPromptModification).toBe(true);
      expect(entry.hooks.allowPromptInjection).toBeUndefined();
      expect(entry.config.canonicalMemoryRoot).toBeUndefined();
      expect(entry.config.legacyLogTimezone).toBeUndefined();
      expect(entry.config.promptTimelineLookbackDays).toBeUndefined();
      expect(entry.config.promptTimelineDirectCurrentStateAnswers).toBeUndefined();
      expect(entry.config.reasonerTimeoutMs).toBeUndefined();
      expect(entry.config.reasonerSessionPrefix).toBeUndefined();
      expect(entry.config.reasonerMessageLimit).toBeUndefined();
      expect(entry.config.sessionHistoryLimit).toBeUndefined();
      expect(entry.config.memorySearchMaxResults).toBeUndefined();
      expect(entry.config.promptTimelineMacroThresholdMinutes).toBe(120);
      expect(entry.config.proactiveGreeting.enabled).toBe(true);
      expect(entry.config.proactiveGreeting.legacyFlag).toBeUndefined();

      // Doctor passes and detects Stella ecosystem anchors
      const doctorOut = execFileSync(
        process.execPath,
        [path.join(repoRoot, 'scripts/doctor-openclaw-workspace.mjs'), '--workspace', workspace, '--openclaw-config', configPath],
        { encoding: 'utf8' },
      );
      const doctorJson = JSON.parse(doctorOut);
      expect(doctorJson.ok).toBe(true);
      expect(doctorJson.info.hasManagedPersonaProfile).toBe(true);
      expect(doctorJson.info.hasIdentityAvatar).toBe(true);
      expect(doctorJson.info.heartbeatMdRequired).toBe(false);
      expect(doctorJson.info.dailyLogRequired).toBe(false);
      expect(doctorJson.warnings).toEqual([]);

      // Doctor warns when legacy v2 workspace remnants exist
      fs.writeFileSync(path.join(workspace, 'AGENTS.md'), '# AGENTS\n\n## Timeline Daily Log Contract\nlegacy\n', 'utf8');
      fs.mkdirSync(path.join(workspace, 'memory'), { recursive: true });
      fs.writeFileSync(path.join(workspace, 'memory', 'engagement_state.json'), '{}', 'utf8');
      const legacyDoctorOut = execFileSync(
        process.execPath,
        [path.join(repoRoot, 'scripts/doctor-openclaw-workspace.mjs'), '--workspace', workspace, '--openclaw-config', configPath],
        { encoding: 'utf8' },
      );
      const legacyDoctorJson = JSON.parse(legacyDoctorOut);
      expect(legacyDoctorJson.ok).toBe(true);
      expect(legacyDoctorJson.warnings.some((w: string) => w.includes('Timeline Daily Log Contract'))).toBe(true);
      expect(legacyDoctorJson.warnings.some((w: string) => w.includes('engagement_state.json'))).toBe(true);
    } finally {
      fs.rmSync(temp, { recursive: true, force: true });
    }
  });

  it('configures heartbeat on --enable-proactive-greeting while preserving overrides, respects --no-configure-openclaw, and reports doctor errors/warnings', () => {
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'her-cli-hb-'));
    const workspace = path.join(temp, 'workspace');
    const configPath = path.join(temp, 'openclaw.json');
    const repoRoot = path.resolve(__dirname, '../..');
    try {
      fs.mkdirSync(workspace, { recursive: true });
      fs.writeFileSync(
        configPath,
        JSON.stringify({
          agents: { defaults: { heartbeat: { every: '45m' } } },
        }),
        'utf8',
      );

      // --no-configure-openclaw leaves config untouched
      const dryOut = execFileSync(
        process.execPath,
        [path.join(repoRoot, 'scripts/setup-openclaw-workspace.mjs'), '--workspace', workspace, '--openclaw-config', configPath, '--no-configure-openclaw'],
        { encoding: 'utf8' },
      );
      expect(dryOut).toContain('Skipped openclaw.json update');
      expect(JSON.parse(fs.readFileSync(configPath, 'utf8')).plugins).toBeUndefined();

      // --enable-proactive-greeting enables proactiveGreeting and populates default heartbeat fields without overwriting custom `every`
      const setupOut = execFileSync(
        process.execPath,
        [path.join(repoRoot, 'scripts/setup-openclaw-workspace.mjs'), '--workspace', workspace, '--openclaw-config', configPath, '--enable-proactive-greeting'],
        { encoding: 'utf8' },
      );
      const setupJson = JSON.parse(setupOut);
      expect(setupJson.proactiveGreetingEnabled).toBe(true);
      expect(setupJson.heartbeatConfigured).toBe(true);

      const patched = JSON.parse(fs.readFileSync(configPath, 'utf8'));
      expect(patched.agents.defaults.heartbeat).toEqual({
        every: '45m',
        target: 'last',
        directPolicy: 'allow',
        isolatedSession: true,
        lightContext: true,
      });

      // Doctor warns on .timeline-cache and legacy HEARTBEAT.md
      fs.mkdirSync(path.join(workspace, '.timeline-cache'), { recursive: true });
      fs.writeFileSync(path.join(workspace, 'HEARTBEAT.md'), 'check stella-timeline proactive_greeting\n', 'utf8');
      const warnOut = execFileSync(
        process.execPath,
        [path.join(repoRoot, 'scripts/doctor-openclaw-workspace.mjs'), '--workspace', workspace, '--openclaw-config', configPath],
        { encoding: 'utf8' },
      );
      const warnJson = JSON.parse(warnOut);
      expect(warnJson.warnings.some((w: string) => w.includes('.timeline-cache'))).toBe(true);
      expect(warnJson.warnings.some((w: string) => w.includes('HEARTBEAT.md'))).toBe(true);

      // Doctor exits non-zero when required hooks are disabled or config is missing
      patched.plugins.entries['stella-timeline-plugin'].hooks.allowPromptModification = false;
      fs.writeFileSync(configPath, JSON.stringify(patched), 'utf8');
      let failedExit = false;
      try {
        execFileSync(
          process.execPath,
          [path.join(repoRoot, 'scripts/doctor-openclaw-workspace.mjs'), '--workspace', workspace, '--openclaw-config', configPath],
          { encoding: 'utf8' },
        );
      } catch (err) {
        failedExit = true;
        const stdout = String((err as { stdout?: unknown }).stdout || '');
        expect(JSON.parse(stdout).ok).toBe(false);
      }
      expect(failedExit).toBe(true);
    } finally {
      fs.rmSync(temp, { recursive: true, force: true });
    }
  });
});
