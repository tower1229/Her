import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, rmSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';

describe('Timeline workspace tools', () => {
  const id = 'stella-timeline-plugin';
  const root = resolve(__dirname, '../..');
  const dir = mkdtempSync(join(tmpdir(), 'her-setup-'));
  const file = join(dir, 'workspace.json');
  const cli = (command: string, ...args: string[]) => spawnSync(process.execPath, [
    join(root, 'bin', 'openclaw-timeline-' + command + '.mjs'),
    '--workspace', dir, '--openclaw-config', file, ...args,
  ], { encoding: 'utf8', timeout: 10000 });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it('keeps unrelated config, consent and workspace text; diagnostics never activate or read a job', () => {
    const value = { cron: { enabled: true }, plugins: { entries: { [id]: {
      enabled: false, hooks: { allowPromptModification: false }, config: {
        proactiveGreeting: { enabled: true }, legacyEngagementRoot: 'consent', enableAsyncExtraction: true,
      },
    }, other: { enabled: true } } } };
    writeFileSync(file, JSON.stringify(value));
    writeFileSync(join(dir, 'consent'), 'preserved');
    writeFileSync(join(dir, 'IDENTITY.md'), 'untouched');
    const report = JSON.parse(cli('doctor').stdout);
    expect(report.info.retiredSettings).toHaveLength(3);
    expect(report.info.hasIdentityAvatar).toBeUndefined();
    expect(readFileSync(file, 'utf8')).toBe(JSON.stringify(value));
    expect(cli('setup').status).toBe(0);
    const next = JSON.parse(readFileSync(file, 'utf8'));
    expect(next.plugins.entries[id]).toEqual({ enabled: false, hooks: { allowPromptModification: false }, config: {} });
    expect(next.cron).toEqual(value.cron);
    expect(next.plugins.entries.other).toEqual(value.plugins.entries.other);
    expect(readFileSync(join(dir, 'consent'), 'utf8')).toBe('preserved');
    expect(readFileSync(join(dir, 'IDENTITY.md'), 'utf8')).toBe('untouched');
    expect(readdirSync(dir)).toHaveLength(3);
  });

  it('reports direct host restrictions for the selected agent without guessing live access', () => {
    const value = { tools: { profile: 'coding', deny: ['timeline_transition'] },
      agents: { entries: { iris: { tools: { deny: ['timeline_resolve'] } } } },
      plugins: { entries: { [id]: { enabled: true } } } };
    writeFileSync(file, JSON.stringify(value));
    expect(JSON.parse(cli('doctor', '--agent', 'iris').stdout).info).toMatchObject({
      automaticContext: 'restricted', queryFallback: 'denied', lastInjection: 'unverified',
      tools: { timeline_transition: 'denied', timeline_resolve: 'denied' },
    });
    expect(JSON.parse(cli('doctor').stdout).info.queryFallback).toBe('unverified');
    expect(readFileSync(file, 'utf8')).toBe(JSON.stringify(value));
  });

  it('removes retired settings and preserves source and host policy for every agent', () => {
    const config = { lifeAgents: ['iris'], enablePromptTimelineContext: false, allowPersonaInPrompt: false,
      allowLegacyImport: false, personaSource: 'legacy', ownerDeviceId: 'device' };
    writeFileSync(file, JSON.stringify({ plugins: { entries: { [id]: { config } } } }));
    expect(cli('setup', '--allow-life', '--agent', 'iris').status).toBe(1);
    expect(cli('setup').status).toBe(0);
    const value = JSON.parse(readFileSync(file, 'utf8'));
    expect(value.plugins.entries[id]).toEqual({ enabled: true, config: { personaSource: 'legacy', ownerDeviceId: 'device' } });
    expect(value.tools).toBeUndefined();
    for (const agent of ['iris', 'main']) {
      const report = JSON.parse(cli('doctor', '--agent', agent).stdout);
      expect(report.info.personaSource).toBe('legacy');
      expect(report.info.lifeAllowed).toBeUndefined();
    }
  });
});
