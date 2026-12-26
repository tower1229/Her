#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { packPlugin, repoRoot, runNpm } from './plugin-package.mjs';

function gitOutput(args) {
  return execFileSync('git', args, { cwd: repoRoot, encoding: 'utf8', windowsHide: true }).trim();
}

// Reuse an installed CLI without invoking .cmd via a shell. Pin the fallback
// so both validation and publication use the same package version.
function runClawHub(args) {
  const options = { cwd: repoRoot, stdio: 'inherit', windowsHide: true };
  if (process.platform !== 'win32') {
    try {
      return execFileSync('clawhub', args, options);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  } else {
    for (const dir of (process.env.PATH ?? '').split(path.delimiter).filter(Boolean)) {
      const cli = path.join(dir, 'node_modules/clawhub/bin/clawdhub.js');
      if (fs.existsSync(cli)) return execFileSync(process.execPath, [cli, ...args], options);
    }
  }
  runNpm(['exec', '--yes', '--ignore-scripts', '--package=clawhub@0.28.3', '--', 'clawhub', ...args]);
}

function normalizedRepositoryUrl() {
  const remote = gitOutput(['config', '--get', 'remote.origin.url']);
  const value = remote.replace(/^git@github\.com:/, 'https://github.com/').replace(/^git\+/, '');
  const url = URL.parse(value);
  if (!url?.hostname) throw new Error('Expected a repository URL for ClawHub source attribution.');
  return 'https://' + url.host + url.pathname.replace(/\.git$/, '');
}

function parseArgs(argv) {
  const options = { publish: false, owner: process.env.CLAWHUB_OWNER || '' };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--publish') {
      options.publish = true;
      continue;
    }
    if (arg === '--owner') {
      const owner = argv[++index];
      if (!owner?.trim() || owner.startsWith('-')) throw new Error('Missing value for --owner');
      options.owner = owner;
      continue;
    }
    if (arg === '--help' || arg === '-h') {
      options.help = true;
      continue;
    }
    throw new Error(`Unknown argument: ${arg}`);
  }
  return options;
}

function printHelp() {
  console.log([
    'Usage: npm run release:clawhub -- [--owner <handle>] [--publish]',
    '',
    'Default behavior is a safe dry-run. Pass --publish for a live release.',
    'The live path requires a clean Git worktree so source attribution is exact.',
  ].join('\n'));
}

function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    printHelp();
    return;
  }

  if (options.publish && gitOutput(['status', '--porcelain'])) {
    throw new Error('Live ClawHub publishing requires a clean Git worktree. Commit the release first.');
  }

  const pkg = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8'));
  runNpm(['run', 'generate:holidays']);
  runNpm(['run', 'verify']);
  runNpm(['run', 'test:smoke']);

  if (options.publish && gitOutput(['status', '--porcelain'])) {
    throw new Error('Release preparation changed tracked files. Commit the generated output before publishing.');
  }

  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'stella-clawhub-validation-'));
  try {
    runClawHub(['package', 'validate', '--out', temp, '.']);
    const artifactPath = path.join(temp, packPlugin(temp).filename);
    const publishArgs = [
      'package', 'publish', artifactPath, '--family', 'code-plugin',
      '--source-repo', normalizedRepositoryUrl(),
      '--source-commit', gitOutput(['rev-parse', 'HEAD']),
      '--source-ref', gitOutput(['branch', '--show-current']),
      '--json',
    ];
    if (options.owner) publishArgs.push('--owner', options.owner);
    if (!options.publish) publishArgs.push('--dry-run');

    console.log(`${options.publish ? 'Publishing' : 'Dry-running'} ${pkg.name}@${pkg.version} on ClawHub.`);
    runClawHub(publishArgs);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
}

try {
  main();
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
}
