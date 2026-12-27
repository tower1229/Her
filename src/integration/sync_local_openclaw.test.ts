import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

const pluginId = 'stella-timeline-plugin';
const project = path.resolve(__dirname, '../..');
const script = 'scripts/sync-local-openclaw.mjs';
const entry = 'dist/index.js';
const skillName = 'skills/timeline-skill/SKILL.md';
const marker = 'openclaw.plugin.json';

function write(file: string, content: string) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
}

describe('local sync uses the packed allowlist and preserves operator files', () => {
  let temp: string, repo: string, state: string, config: string, extension: string, skill: string;
  const invoke = (...args: string[]) => spawnSync(process.execPath, [script, '--no-build', ...args], {
    cwd: repo, encoding: 'utf8', timeout: 15_000,
    env: { ...process.env, OPENCLAW_STATE_DIR: state, OPENCLAW_CONFIG_PATH: config },
  });

  beforeEach(() => {
    temp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'her-sync-')));
    repo = path.join(temp, 'repo');
    state = path.join(temp, 'state');
    config = path.join(state, 'openclaw.json');
    extension = path.join(state, 'extensions', pluginId);
    skill = path.join(state, 'workspace', skillName);
    fs.mkdirSync(path.join(repo, 'scripts'), { recursive: true });
    for (const name of [
      marker, script, 'scripts/local-sync-files.mjs', 'scripts/plugin-package.mjs', 'scripts/workspace-config.mjs',
      'scripts/setup-openclaw-workspace.mjs', 'scripts/proactive-automation.mjs', 'scripts/legacy-engagement.cjs',
      'scripts/proactive-target.cjs',
    ]) fs.copyFileSync(path.join(project, name), path.join(repo, name));
    const { version } = JSON.parse(fs.readFileSync(path.join(repo, marker), 'utf8'));
    write(path.join(repo, 'package.json'), JSON.stringify({ name: pluginId, version, files: ['dist', marker, 'skills'] }));
    write(path.join(repo, entry), 'new');
    write(path.join(repo, 'dist/timeline-operation-api.js'), 'api');
    write(path.join(repo, skillName), '---\nname: timeline-skill\n---\nUpdated\n');
    write(path.join(repo, 'private.txt'), 'excluded');
  });

  afterEach(() => fs.rmSync(temp, { recursive: true, force: true }));

  it('rejects missing values, directory overlap, and other installations before setup', () => {
    for (const args of [
      ['--extension-dir'], ['--config', '--no-build'], ['--workspace', ' '],
      ['--extension-dir', repo], ['--extension-dir', path.dirname(repo)],
      ['--workspace', path.parse(temp).root], ['--workspace', extension], ['--config', path.join(extension, 'config.json')],
    ]) {
      expect(invoke(...args).status).toBe(1);
      expect(fs.existsSync(state)).toBe(false);
    }
    write(path.join(extension, marker), '{"id":"unrelated"}');
    expect(invoke('--no-backup').stderr).toContain('unrelated directory');
    expect(fs.readFileSync(path.join(extension, marker), 'utf8')).toBe('{"id":"unrelated"}');
    write(path.join(extension, marker), JSON.stringify({ id: pluginId }));
    write(path.join(extension, 'package.json'), '{"name":"unrelated"}');
    expect(invoke().stderr).toContain('Installed package name');
    expect(fs.readFileSync(path.join(extension, 'package.json'), 'utf8')).toBe('{"name":"unrelated"}');
    expect(fs.existsSync(config)).toBe(false);
  });

  it('refuses to replace an unrelated skill or non-directory extension target', () => {
    write(skill, 'user content\nname: timeline-skill');
    expect(invoke().stderr).toContain('unrelated directory');
    expect(fs.readFileSync(skill, 'utf8')).toBe('user content\nname: timeline-skill');
    fs.mkdirSync(path.dirname(extension), { recursive: true });
    write(extension, 'another file');
    expect(invoke().stderr).toContain('file type or link');
    expect(fs.existsSync(config)).toBe(false);
  });

  it('copies only package files, preserves custom files, and backs up only replaced files', () => {
    const local = path.join(extension, 'memory', 'private.txt');
    write(local, 'keep me');
    write(path.join(extension, marker), fs.readFileSync(path.join(repo, marker), 'utf8'));
    write(path.join(extension, entry), 'previous');
    write(config, '{"unrelated":true}');
    const result = invoke();
    expect(result.stderr).toBe('');
    expect(result.status).toBe(0);
    const { backups } = JSON.parse(result.stdout);
    expect(backups).toHaveLength(1);
    expect(fs.readFileSync(path.join(backups[0], entry), 'utf8')).toBe('previous');
    expect(fs.readdirSync(backups[0])).toEqual(['dist']);
    expect(fs.readFileSync(path.join(extension, entry), 'utf8')).toBe('new');
    expect(fs.readFileSync(local, 'utf8')).toBe('keep me');
    expect(fs.existsSync(path.join(extension, 'private.txt'))).toBe(false);
    expect(fs.readFileSync(skill, 'utf8')).toContain('Updated');
    const updated = JSON.parse(fs.readFileSync(config, 'utf8'));
    expect(updated.unrelated).toBe(true);
    expect(updated.plugins.entries[pluginId].config.proactiveGreeting.enabled).toBe(false);
    write(path.join(repo, entry), 'latest');
    const again = invoke('--no-backup');
    expect(JSON.parse(again.stdout)).toMatchObject({ changedFiles: 1, backups: [] });
    expect(fs.readFileSync(local, 'utf8')).toBe('keep me');
    expect(fs.readFileSync(path.join(extension, entry), 'utf8')).toBe('latest');
  }, 35_000);

  it('refuses invalid config and incomplete builds before replacing files', () => {
    write(config, '{"key":"secret",}');
    const result = invoke();
    expect(result.status).toBe(1);
    expect(result.stderr).not.toContain('secret');
    write(config, '{}');
    fs.unlinkSync(path.join(repo, entry));
    expect(invoke().stderr).toContain('Missing package file');
    expect(fs.readFileSync(config, 'utf8')).toBe('{}');
    expect(fs.existsSync(extension)).toBe(false);
  }, 20_000);

  it('rolls back a new file and a replacement on a concurrent config update', () => {
    write(config, '{}');
    write(path.join(extension, entry), 'previous');
    const result = spawnSync(process.execPath, ['--input-type=module', '-e', `
      import fs from 'node:fs';
      import path from 'node:path';
      import { installChanges } from './scripts/local-sync-files.mjs';
      import { saveConfig } from './scripts/workspace-config.mjs';
      const [root, config] = process.argv.slice(1);
      const changes = ['dist/index.js', 'openclaw.plugin.json'].map(relative => ({
        source: relative, root, relative, file: path.join(root, relative),
      }));
      installChanges(changes, false, apply => saveConfig(config, '{}', { changed: true }, () => {
        apply();
        fs.writeFileSync(config, '{"concurrent":true}');
      }));
    `, extension, config], { cwd: repo, encoding: 'utf8', timeout: 5000 });
    expect(result.stderr).toContain('configuration changed');
    expect(fs.readFileSync(config, 'utf8')).toBe('{"concurrent":true}');
    expect(fs.readFileSync(path.join(extension, entry), 'utf8')).toBe('previous');
    expect(fs.readdirSync(extension)).toEqual(['dist']);
  });
});
