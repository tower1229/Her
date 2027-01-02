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
      { config: { lifeAgents: 1 } },
      { config: { lifeAgents: ['main','main'] } },
      { config: { ownerDeviceId: '' } },
      { config: { personaSource: 'everything' } },
      { config: { allowLegacyImport: 1 } },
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

  it('rejects retired flags without starting any automation or writing configuration', () => {
    env.OPENCLAW_CONFIG_PATH = path.join(temp, 'openclaw.json');
    fs.writeFileSync(env.OPENCLAW_CONFIG_PATH, '{}');
    for (const option of ['--automation-id', '--enable-proactive-greeting']) {
      const result = invoke('setup', option);
      expect(result.status).toBe(1);
      expect(JSON.parse(result.stdout).issues[0]).toContain('retired');
    }
    expect(fs.readFileSync(env.OPENCLAW_CONFIG_PATH, 'utf8')).toBe('{}');
  });
});
