import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

const project = path.resolve(__dirname, '../..');
const invoke = (cwd: string, args: string[], env = process.env) =>
  spawnSync(process.execPath, args, { cwd, env, encoding: 'utf8', timeout: 10_000 });

describe('release preparation without network or registry writes', () => {
  let temp: string, generated: string;
  beforeEach(() => {
    temp = fs.mkdtempSync(path.join(os.tmpdir(), 'her-release-'));
    fs.mkdirSync(path.join(temp, 'scripts'));
    fs.mkdirSync(path.join(temp, 'src/lib'), { recursive: true });
    generated = path.join(temp, 'src/lib/holidays.generated.ts');
    fs.writeFileSync(generated, 'preserve this file');
    for (const script of ['generate-holidays.mjs', 'release.mjs', 'release-clawhub.mjs', 'plugin-package.mjs']) {
      fs.copyFileSync(path.join(project, 'scripts', script), path.join(temp, 'scripts', script));
    }
  });
  afterEach(() => fs.rmSync(temp, { recursive: true, force: true }));

  const generate = (response: string) => invoke(temp, ['--input-type=module', '-e', `
    globalThis.fetch = async (url, { signal }) => {
      if (!(signal instanceof AbortSignal)) throw new Error('Missing request deadline');
      const [year, countryCode] = url.split('/').slice(-2);
      ${response}
    };
    await import('./scripts/generate-holidays.mjs');
  `]);

  it.each(['null', '[]', '[{}]', '[{date: year + "-02-30", name:"invalid"}]',
    '[{date: year + "-01-01", name: " "}]', '[{date:"bad input", name: "test"}]'])(
    'rejects malformed holiday responses %s before replacing data', value => {
      const result = generate('return Response.json(' + value + ');');
      expect(result.stderr).toMatch(/Unexpected payload|Invalid holiday/);
      expect(result.status).toBe(1);
      expect(fs.readFileSync(generated, 'utf8')).toBe('preserve this file');
    },
  );

  it('leaves prior data intact on a late service failure', () => {
    const result = generate(`
      if (countryCode === 'US') return new Response(null, { status: 503 });
      return Response.json([{ date: year + '-01-01', name: 'New year' }]);
    `);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('503');
    expect(fs.readFileSync(generated, 'utf8')).toBe('preserve this file');
  });

  it('sorts, deduplicates and safely encodes holiday text', () => {
    const result = generate(`
      const first = { date: year + '-01-01', name: 'Day "one"' };
      return Response.json([{ date: year + '-12-31', name: 'Last day' }, first, first]);
    `);
    expect(result.status).toBe(0);
    const data = fs.readFileSync(generated, 'utf8');
    expect(data.match(/Day \\"one\\"/g)).toHaveLength(24);
    expect(data.indexOf('Day ')).toBeLessThan(data.indexOf('Last day'));
    expect(fs.readdirSync(path.dirname(generated))).toEqual(['holidays.generated.ts']);
  });

  it('packs into the requested directory without overwriting a same-named local tarball', () => {
    const filename = 'stella-timeline-plugin-1.0.0.tgz';
    fs.writeFileSync(path.join(temp, 'package.json'), JSON.stringify({
      name: 'stella-timeline-plugin', version: '1.0.0', files: ['src'],
    }));
    fs.writeFileSync(path.join(temp, filename), 'operator artifact');
    fs.mkdirSync(path.join(temp, 'staging'));
    const result = invoke(temp, ['--input-type=module', '-e', `
      import { packPlugin } from './scripts/plugin-package.mjs';
      console.log(packPlugin('staging').filename);
    `]);
    expect(result.status).toBe(0);
    expect(result.stdout.trim()).toBe(filename);
    expect(fs.readFileSync(path.join(temp, filename), 'utf8')).toBe('operator artifact');
    expect(fs.readFileSync(path.join(temp, 'staging', filename)).subarray(0, 2)).toEqual(Buffer.from([31, 139]));
  }, 15_000);

  it('rejects a missing ClawHub owner before running preparation or publication', () => {
    const result = invoke(temp, ['scripts/release-clawhub.mjs', '--owner', '--publish']);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('Missing value for --owner');
    expect(fs.readdirSync(temp).sort()).toEqual(['scripts', 'src']);
  });

  it.each(['release.mjs', 'release-clawhub.mjs'])('can print help for %s before any release steps', script => {
    const result = invoke(temp, ['scripts/' + script, '--help']);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('Usage: npm run release');
    expect(fs.readdirSync(temp).sort()).toEqual(['scripts', 'src']);
  });
});
