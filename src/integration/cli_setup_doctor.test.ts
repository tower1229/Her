import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { execFileSync, spawnSync } from 'child_process';

const job = {
  id: 'proactive-1', name: 'Proactive check (main)', agentId: 'main', enabled: true,
  payload: { kind: 'agentTurn' }, delivery: { mode: 'announce', target: 'owner' },
};

function mockCli(dir: string, jobs: object[] = [job]) {
  const entry = path.join(dir, 'openclaw.mjs');
  fs.writeFileSync(path.join(dir, 'jobs.json'), JSON.stringify(jobs));
  fs.writeFileSync(entry, `
    import fs from 'node:fs';
    const file = new URL('./jobs.json', import.meta.url);
    const jobs = JSON.parse(fs.readFileSync(file, 'utf8'));
    const [group, verb, id, ...args] = process.argv.slice(2);
    if (group !== 'automations' || !args.includes('--json')) throw Error('invalid command');
    if (verb === 'list' && (id !== '--all' || !args.includes('--agent'))) throw Error('missing filters');
    fs.appendFileSync(new URL('./calls', import.meta.url), verb + '\\n');
    const job = jobs.find(j => j.id === id);
    if (verb === 'enable') {
      job.enabled = true;
      fs.writeFileSync(file, JSON.stringify(jobs));
    }
    console.log(JSON.stringify(verb === 'list' ? { jobs } : job));
  `);
  return { ...process.env, OPENCLAW_CLI_PATH: entry };
}

describe('CLI setup & doctor v3 — zero legacy workspace writes (TC-11.6 / TC-12.4)', () => {
  it('runs both public bin entrypoints and keeps fresh setup free of retired heartbeat keys', () => {
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'her-bin-'));
    try {
      const config = path.join(ws, 'openclaw.json');
      const run = (name: string) => JSON.parse(execFileSync(process.execPath, [
        path.resolve(__dirname, '../../bin/openclaw-timeline-' + name + '.mjs'),
        '--workspace', ws, '--openclaw-config', config,
      ], { encoding: 'utf8' }));
      expect(run('setup').ok).toBe(true);
      expect(JSON.parse(fs.readFileSync(config, 'utf8')).agents).toBeUndefined();
      expect(run('doctor').ok).toBe(true);
    } finally {
      fs.rmSync(ws, { recursive: true, force: true });
    }
  });

  it('migrates openclaw.json without creating HEARTBEAT.md, AGENTS.md, SOUL.md, or memory/', () => {
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'her-cli-v3-'));
    const workspace = path.join(temp, 'workspace');
    const configPath = path.join(temp, 'openclaw.json');
    try {
      const env = mockCli(temp);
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
        { encoding: 'utf8', env },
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
      expect(entry.config.legacyEngagementRoot).toBe('memory');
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

      // Doctor identifies the missing required v2 state before first use.
      const doctorOut = spawnSync(
        process.execPath,
        [path.join(repoRoot, 'scripts/doctor-openclaw-workspace.mjs'), '--workspace', workspace, '--openclaw-config', configPath],
        { encoding: 'utf8', env },
      );
      expect(doctorOut.status).toBe(1);
      const doctorJson = JSON.parse(doctorOut.stdout);
      expect(doctorJson.ok).toBe(false);
      expect(doctorJson.info.legacyEngagement).toBe('blocked');
      expect(doctorJson.info.hasManagedPersonaProfile).toBe(true);
      expect(doctorJson.info.hasIdentityAvatar).toBe(true);
      expect(doctorJson.info.heartbeatMdRequired).toBe(false);
      expect(doctorJson.info.dailyLogRequired).toBe(false);
      expect(doctorJson.info.automation).toEqual({ id: job.id, agentId: 'main', delivery: 'owner', enabled: true });
      expect(doctorJson.issues).toEqual([expect.stringContaining('engagement_state.json is missing')]);

      // Doctor warns when legacy v2 workspace remnants exist
      fs.writeFileSync(path.join(workspace, 'AGENTS.md'), '# AGENTS\n\n## Timeline Daily Log Contract\nlegacy\n', 'utf8');
      fs.mkdirSync(path.join(workspace, 'memory'), { recursive: true });
      fs.writeFileSync(path.join(workspace, 'memory', 'engagement_state.json'), JSON.stringify({
        schema_version: '1.0', proactive_opt_out: true,
        primary_contact_fingerprint: null, contact_scope_status: 'unknown',
        last_user_message_at: null, last_proactive_checkin_at: null,
        unanswered_proactive_count: 0, pending_proactive_send: false,
      }), 'utf8');
      const legacyDoctorOut = execFileSync(
        process.execPath,
        [path.join(repoRoot, 'scripts/doctor-openclaw-workspace.mjs'), '--workspace', workspace, '--openclaw-config', configPath],
        { encoding: 'utf8', env },
      );
      const legacyDoctorJson = JSON.parse(legacyDoctorOut);
      expect(legacyDoctorJson.ok).toBe(true);
      expect(legacyDoctorJson.info.legacyEngagement).toBe('valid');
      expect(legacyDoctorJson.warnings.join(' ')).not.toContain('can be removed');
      expect(legacyDoctorJson.warnings.some((w: string) => w.includes('Timeline Daily Log Contract'))).toBe(true);
      expect(legacyDoctorJson.warnings.some((w: string) => w.includes('engagement_state.json'))).toBe(true);
    } finally {
      fs.rmSync(temp, { recursive: true, force: true });
    }
  });

  it('enables only the existing owner automation on --enable-proactive-greeting while preserving overrides, respects --no-configure-openclaw, and reports doctor errors/warnings', () => {
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'her-cli-hb-'));
    const workspace = path.join(temp, 'workspace');
    const configPath = path.join(temp, 'openclaw.json');
    const repoRoot = path.resolve(__dirname, '../..');
    try {
      const env = mockCli(temp, [{ ...job, enabled: false }]);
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

      // Retired settings belong to OpenClaw Doctor and must never be rewritten.
      const setupArgs = [path.join(repoRoot, 'bin/openclaw-timeline-setup.mjs'), '--workspace', workspace,
        '--openclaw-config', configPath, '--enable-proactive-greeting'];
      const retired = spawnSync(process.execPath, setupArgs, { encoding: 'utf8', env });
      expect(retired.status).toBe(1);
      expect(JSON.parse(retired.stdout).issues.join(' ')).toContain('openclaw doctor --fix');
      expect(JSON.parse(fs.readFileSync(configPath, 'utf8')).agents.defaults.heartbeat).toEqual({ every: '45m' });
      expect(fs.existsSync(path.join(temp, 'calls'))).toBe(false);
      fs.writeFileSync(configPath, '{}');
      const setupOut = execFileSync(
        process.execPath,
        [path.join(repoRoot, 'scripts/setup-openclaw-workspace.mjs'), '--workspace', workspace, '--openclaw-config', configPath, '--enable-proactive-greeting'],
        { encoding: 'utf8', env },
      );
      const setupJson = JSON.parse(setupOut);
      expect(setupJson.proactiveGreetingEnabled).toBe(true);
      expect(setupJson.warnings.join(' ')).toContain('commands.ownerAllowFrom');
      expect(setupJson.automation).toEqual({ id: job.id, agentId: 'main', delivery: 'owner', enabled: true });
      expect(JSON.parse(fs.readFileSync(path.join(temp, 'jobs.json'), 'utf8'))[0].enabled).toBe(true);
      const patched = JSON.parse(fs.readFileSync(configPath, 'utf8'));
      expect(patched.agents).toBeUndefined();
      expect(patched.plugins.entries['stella-timeline-plugin'].config.proactiveGreeting.agentId).toBe('main');
      execFileSync(process.execPath, setupArgs, { encoding: 'utf8', env });
      expect(fs.readFileSync(path.join(temp, 'calls'), 'utf8')).toBe('list\nenable\nget\nlist\n');

      // Doctor warns on .timeline-cache and legacy HEARTBEAT.md
      fs.mkdirSync(path.join(workspace, '.timeline-cache'), { recursive: true });
      fs.writeFileSync(path.join(workspace, 'HEARTBEAT.md'), 'check stella-timeline proactive_greeting\n', 'utf8');
      const warnOut = execFileSync(
        process.execPath,
        [path.join(repoRoot, 'scripts/doctor-openclaw-workspace.mjs'), '--workspace', workspace, '--openclaw-config', configPath],
        { encoding: 'utf8', env },
      );
      const warnJson = JSON.parse(warnOut);
      expect(warnJson.warnings.join(' ')).toContain('commands.ownerAllowFrom');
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
          { encoding: 'utf8', env },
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
  it('checks agent workspace ownership and supports an explicitly selected renamed job', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'her-agent-'));
    try {
      const env = mockCli(dir, [job, { ...job, name: 'Renamed check', agentId: 'alice', id: 'renamed', enabled: false }]);
      const configPath = path.join(dir, 'openclaw.json');
      const other = path.join(dir, 'other');
      const cfg = { agents: { entries: { main: { workspace: other }, alice: { workspace: dir } } } };
      fs.writeFileSync(configPath, JSON.stringify(cfg));
      const command = (name: string, agent: string, workspace: string) => spawnSync(process.execPath, [
        path.resolve(__dirname, '../../bin/openclaw-timeline-' + name + '.mjs'),
        '--openclaw-config', configPath, '--workspace', workspace, '--agent', agent, '--automation-id', 'renamed',
        ...(name === 'setup' ? ['--enable-proactive-greeting'] : []),
      ], { encoding: 'utf8', env });
      expect(command('setup', 'alice', other).status).toBe(1);
      expect(fs.existsSync(path.join(dir, 'calls'))).toBe(false);
      const enabled = command('setup', 'alice', dir);
      expect(enabled.status).toBe(0);
      expect(JSON.parse(enabled.stdout).automation.agentId).toBe('alice');
      expect(command('doctor', 'main', other).status).toBe(1);
      expect(command('doctor', 'alice', dir).status).toBe(0);
      expect(fs.readFileSync(path.join(dir, 'calls'), 'utf8').trimEnd().split('\n'))
        .toEqual(['list', 'enable', 'get', 'list']);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it.each(['missing', 'backup', 'invalid', 'escape'])('checks %s v2 state before contacting the Gateway', (kind) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'her-consent-'));
    try {
      const env = mockCli(dir, [{ ...job, enabled: false }]);
      const configPath = path.join(dir, 'openclaw.json');
      const config = JSON.stringify({ plugins: { entries: {
        'stella-timeline-plugin': { config: { canonicalMemoryRoot: kind === 'escape' ? '../escape' : 'old' } },
      } } });
      fs.writeFileSync(configPath, config);
      fs.mkdirSync(path.join(dir, 'old'));
      const target = path.join(dir, 'old', 'engagement_state.json');
      if (kind === 'backup') fs.writeFileSync(target + '.bak', '{}');
      if (kind === 'invalid') fs.writeFileSync(target, '{"content":"private-text"}');
      const result = spawnSync(process.execPath, [
        path.resolve(__dirname, '../../bin/openclaw-timeline-setup.mjs'),
        '--workspace', dir, '--openclaw-config', configPath, '--enable-proactive-greeting',
      ], { encoding: 'utf8', env });
      expect(result.status).toBe(1);
      expect(JSON.parse(result.stdout).issues.join(' ')).toContain('blocked');
      expect(result.stdout + result.stderr).not.toContain('private-text');
      expect(fs.readFileSync(configPath, 'utf8')).toBe(config);
      expect(fs.existsSync(path.join(dir, 'calls'))).toBe(false);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it.each([
    ['missing', []],
    ['ambiguous', [job, { ...job, id: 'another' }]],
    ['wrong owner', [{ ...job, agentId: 'bob' }]],
    ['no delivery', [{ ...job, delivery: { mode: 'none' } }]],
    ['unsafe target', [{ ...job, delivery: { mode: 'announce', channel: 'last' } }]],
  ] as const)('refuses %s without enabling a job or overwriting the config', (_, jobs) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'her-routing-'));
    try {
      const env = mockCli(dir, [...jobs]);
      const configPath = path.join(dir, 'openclaw.json');
      fs.writeFileSync(configPath, '{}');
      const result = spawnSync(process.execPath, [
        path.resolve(__dirname, '../../bin/openclaw-timeline-setup.mjs'),
        '--openclaw-config', configPath, '--workspace', dir, '--enable-proactive-greeting',
      ], { encoding: 'utf8', env });
      expect(result.status).toBe(1);
      expect(JSON.parse(result.stdout).ok).toBe(false);
      expect(fs.readFileSync(configPath, 'utf8')).toBe('{}');
      expect(fs.readFileSync(path.join(dir, 'calls'), 'utf8')).toBe('list\n');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('strips legacy config.selfie in setup and warns to migrate camera config in doctor', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'her-selfie-migrate-'));
    try {
      const configPath = path.join(dir, 'openclaw.json');
      const repoRoot = path.resolve(__dirname, '../..');
      fs.writeFileSync(configPath, JSON.stringify({
        plugins: {
          entries: {
            'stella-timeline-plugin': {
              enabled: true,
              config: { selfie: { enabled: true, model: 'google/test' } },
            },
          },
        },
      }));

      const doctorOut = JSON.parse(execFileSync(
        process.execPath,
        [path.join(repoRoot, 'scripts/doctor-openclaw-workspace.mjs'), '--workspace', dir, '--openclaw-config', configPath],
        { encoding: 'utf8' },
      ));
      expect(doctorOut.warnings.some((w: string) => w.includes('plugins.entries.stella-selfie.config'))).toBe(true);

      const setupOut = JSON.parse(execFileSync(
        process.execPath,
        [path.join(repoRoot, 'scripts/setup-openclaw-workspace.mjs'), '--workspace', dir, '--openclaw-config', configPath],
        { encoding: 'utf8' },
      ));
      expect(setupOut.warnings.some((w: string) => w.includes('plugins.entries.stella-selfie.config'))).toBe(true);
      const patched = JSON.parse(fs.readFileSync(configPath, 'utf8'));
      expect(patched.plugins.entries['stella-timeline-plugin'].config.selfie).toBeUndefined();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
