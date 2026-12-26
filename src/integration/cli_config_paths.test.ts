import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

describe('published workspace commands and config safety', () => {
  let temp: string;
  let env: NodeJS.ProcessEnv;
  const invoke = (command: string, ...args: string[]) => spawnSync(process.execPath, [
    path.resolve(__dirname, '../../bin/openclaw-timeline-' + command + '.mjs'), '--workspace', temp, ...args,
  ], { cwd: temp, env, encoding: 'utf8', timeout: 10_000 });

  beforeEach(() => {
    temp = fs.mkdtempSync(path.join(os.tmpdir(), 'her-cli-config-'));
    env = { ...process.env, OPENCLAW_HOME: temp, OPENCLAW_PROFILE: 'example' };
    delete env.OPENCLAW_STATE_DIR;
    delete env.OPENCLAW_CONFIG_PATH;
  });

  afterEach(() => fs.rmSync(temp, { recursive: true, force: true }));

  it('shares named profile defaults and respects state, config and explicit flag precedence', () => {
    function check(expected: string, ...args: string[]) {
      const setup = invoke('setup', ...args);
      expect(setup.status).toBe(0);
      expect(JSON.parse(setup.stdout).configPath).toBe(expected);
      const doctor = invoke('doctor', ...args);
      expect(doctor.status).toBe(0);
      expect(JSON.parse(doctor.stdout).info.configPath).toBe(expected);
    }
    check(path.join(temp, '.openclaw-example', 'openclaw.json'));
    env.OPENCLAW_STATE_DIR = path.join(temp, 'custom-state');
    check(path.join(temp, 'custom-state', 'openclaw.json'));
    env.OPENCLAW_CONFIG_PATH = path.join(temp, 'env.json');
    check(path.join(temp, 'env.json'));
    const config = path.join(temp, 'flag override.json');
    check(config, '--openclaw-config', config);
    if (process.platform !== 'win32') expect(fs.statSync(config).mode & 0o077).toBe(0);
  });

  it.each(['setup', 'doctor'])('%s handles help, bad flags and invalid JSON without disclosure or writes', (command) => {
    const config = path.join(temp, 'private.json');
    env.OPENCLAW_CONFIG_PATH = config;
    const source = '{"private-field":"do-not-print",}';
    fs.writeFileSync(config, source);
    expect(invoke(command, '--help').stdout).toContain('Usage:');
    for (const args of [[], ['--workspace'], ['--unknown'], ['--openclaw-config', '--help']]) {
      const result = invoke(command, ...args);
      expect(result.status).toBe(1);
      expect(JSON.parse(result.stdout).ok).toBe(false);
      expect(result.stdout + result.stderr).not.toContain('do-not-print');
    }
    expect(fs.readFileSync(config, 'utf8')).toBe(source);
    expect(fs.readdirSync(temp)).toEqual(['private.json']);
  });

  it.each([
    { plugins: [] },
    { plugins: { entries: [] } },
    ...[
      { enabled: 'false' },
      { hooks: { allowConversationAccess: 'false' } },
      { config: 'do-not-print' },
      { config: { proactiveGreeting: [] } },
      { config: { proactiveGreeting: { enabled: 'false' } } },
      { config: { llmTimeoutMs: 'slow' } },
      { config: { llmTimeoutMs: 0 } },
      { config: { legacyEngagementRoot: '  ' } },
      { config: { proactiveGreeting: { activeHoursStart: '24:00' } } },
      { config: { proactiveGreeting: { activeHoursEnd: '08:75' } } },
      { config: { proactiveGreeting: { userTimezone: 'Missing/Zone' } } },
      { config: { proactiveGreeting: { agentId: '../alice' } } },
      { config: { proactiveGreeting: { idleThresholdHours: -5 } } },
    ].map(entry => ({ plugins: { entries: { 'stella-timeline-plugin': entry } } })),
  ])('leaves malformed Timeline settings untouched for setup and doctor %#', config => {
    const source = JSON.stringify({ ...config, unrelated: 'do-not-print' });
    const file = path.join(temp, 'openclaw.json');
    fs.writeFileSync(file, source);
    for (const command of ['setup', 'doctor']) {
      const result = invoke(command, '--openclaw-config', file);
      expect(result.status).toBe(1);
      expect(JSON.parse(result.stdout)).toMatchObject({ ok: false, configUpdated: false });
      expect(result.stdout + result.stderr).not.toContain('do-not-print');
      expect(fs.readFileSync(file, 'utf8')).toBe(source);
    }
    expect(fs.readdirSync(temp)).toEqual(['openclaw.json']);
  });

  it('keeps concurrent config edits, cleans staging and reports a possibly enabled job', () => {
    env.OPENCLAW_CONFIG_PATH = path.join(temp, 'openclaw.json');
    env.OPENCLAW_CLI_PATH = path.join(temp, 'mock-cli.mjs');
    fs.writeFileSync(env.OPENCLAW_CONFIG_PATH, '{}');
    fs.writeFileSync(env.OPENCLAW_CLI_PATH, `
      import fs from 'node:fs';
      const verb = process.argv[3];
      const job = {
        id: 'verified', name: 'Proactive check (main)', agentId: 'main', enabled: verb !== 'list',
        payload: { kind: 'agentTurn' }, delivery: { mode: 'announce', target: 'owner' },
      };
      if (verb === 'enable') fs.writeFileSync(process.env.OPENCLAW_CONFIG_PATH, '{"other":true}');
      console.log(JSON.stringify(verb === 'list' ? { jobs: [job] } : job));
    `);
    const result = invoke('setup', '--enable-proactive-greeting');
    expect(result.status).toBe(1);
    expect(JSON.parse(result.stdout).issues[0]).toContain('Automation is enabled');
    expect(JSON.parse(fs.readFileSync(env.OPENCLAW_CONFIG_PATH, 'utf8'))).toEqual({ other: true });
    expect(fs.readdirSync(temp).filter(name => name.endsWith('.tmp'))).toEqual([]);
  });
});
