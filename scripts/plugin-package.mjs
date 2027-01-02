import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const repoRoot = fileURLToPath(new URL('../', import.meta.url));

// Invoke npm through Node on every platform. No .cmd shell or argument interpolation.
export function npmCliPath() {
  const cli = process.env.npm_execpath;
  if (cli && path.basename(cli) === 'npm-cli.js' && fs.existsSync(cli)) return cli;
  const bundled = path.join(path.dirname(process.execPath), 'node_modules/npm/bin/npm-cli.js');
  if (fs.existsSync(bundled)) return bundled;
  return path.join(path.dirname(createRequire(import.meta.url).resolve('npm/package.json')), 'bin/npm-cli.js');
}

export function runNpm(args, { capture = false } = {}) {
  const result = spawnSync(process.execPath, [npmCliPath(), ...args], {
    cwd: repoRoot,
    stdio: capture ? 'pipe' : 'inherit',
    encoding: 'utf8',
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error('npm ' + args[0] + ' failed. ' + (result.stderr || ''));
  return result.stdout;
}

export function packPlugin(destination) {
  const mode = destination ? ['--pack-destination', destination] : ['--dry-run'];
  const output = runNpm(['pack', '--offline', '--json', '--ignore-scripts', ...mode], { capture: true });
  // npm 11 returns an array, npm 12 an object keyed by package name.
  const data = JSON.parse(output);
  const [entry] = data?.filename ? [data] : Object.values(data);
  if (!entry?.filename?.endsWith('.tgz') || !Array.isArray(entry.files) || path.basename(entry.filename) !== entry.filename) {
    throw new Error('Invalid npm pack result.');
  }
  return entry;
}

export function installArchives(hostRoot, nodeBin, env, archives) {
  const cwd = env.OPENCLAW_HOME;
  if (!cwd || !path.isAbsolute(cwd) || path.dirname(env.OPENCLAW_CONFIG_PATH) !== cwd ||
      env.OPENCLAW_STATE_DIR !== path.join(cwd, 'state')) throw new Error('Isolated installation required');
  fs.mkdirSync(env.OPENCLAW_STATE_DIR, { recursive: true });
  for (const archive of archives) {
    if (!path.isAbsolute(archive) || !archive.endsWith('.tgz') || !fs.statSync(archive).isFile()) {
      throw new Error('Expected a local package');
    }
    const install = spawnSync(nodeBin, [
      path.join(hostRoot, 'openclaw.mjs'), 'plugins', 'install', archive, '--accept-capabilities', '--force',
    ], { cwd, encoding: 'utf8', timeout: 180_000, windowsHide: true, env });
    if (install.error) throw install.error;
    if (install.status !== 0) throw new Error('Isolated package install failed. ' + install.stderr.slice(-1000));
  }
  const installed = JSON.parse(fs.readFileSync(env.OPENCLAW_CONFIG_PATH, 'utf8')).plugins.entries;
  const entries = {};
  for (const dir of fs.readdirSync(path.join(env.OPENCLAW_STATE_DIR, 'extensions'))) {
    const file = path.join(env.OPENCLAW_STATE_DIR, 'extensions', dir, 'openclaw.plugin.json');
    if (!fs.existsSync(file)) continue;
    const { id } = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (dir !== id || !installed[id]?.enabled) throw new Error('Package was not enabled');
    entries[id] = installed[id];
  }
  if (Object.keys(entries).length !== archives.length) throw new Error('Incomplete isolated installation');
  return entries;
}
