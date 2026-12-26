import fs from 'node:fs';
import path from 'node:path';

const stat = file => fs.lstatSync(file, { throwIfNoEntry: false });

function checkPath(file, directory = false) {
  const found = stat(file);
  if (found && !(directory ? found.isDirectory() : found.isFile())) {
    throw new Error('Unexpected file type or link at ' + file);
  }
  const parent = path.dirname(file);
  if (parent !== file) checkPath(parent, true);
  return found;
}

function contains(root, file) {
  const relative = path.relative(root, file);
  return !path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep);
}

export function checkTargets({ extension, skill, workspace, config, repo }, id) {
  if (workspace && workspace === path.parse(workspace).root) throw new Error('Invalid workspace root.');
  const roots = [repo, extension, skill, config];
  for (const [i, root] of roots.entries()) {
    if (root === path.parse(root).root || roots.some((other, j) => i !== j && contains(root, other))) {
      throw new Error('Sync paths overlap or refer to a filesystem root.');
    }
    checkPath(root, root !== config);
  }
  for (const [root, marker, matches] of [
    [extension, 'openclaw.plugin.json', text => JSON.parse(text).id === id],
    [skill, 'SKILL.md', text => {
      const header = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text)?.[1];
      return header && /^name:[ \t]*timeline-skill[ \t]*\r?$/m.test(header);
    }],
  ]) {
    if (!fs.existsSync(root) || fs.readdirSync(root).length === 0) continue;
    const file = path.join(root, marker);
    if (!checkPath(file) || !matches(fs.readFileSync(file, 'utf8'))) {
      throw new Error('Refusing to replace an unrelated directory: ' + root);
    }
  }
  const pkg = path.join(extension, 'package.json');
  if (checkPath(pkg) && JSON.parse(fs.readFileSync(pkg, 'utf8')).name !== id) {
    throw new Error('Installed package name does not match the plugin.');
  }
}

function managedFile(root, name) {
  const file = path.resolve(root, name);
  if (!name || name.includes('\\') || name.includes(':') || name.split('/').some(part => !part || part.startsWith('.'))
      || path.isAbsolute(name) || !contains(root, file)) {
    throw new Error('Invalid package path: ' + name);
  }
  checkPath(file);
  return file;
}

export function planSync({ repo, extension, skill }, files) {
  const prefix = 'skills/timeline-skill/';
  const required = ['package.json', 'openclaw.plugin.json', 'dist/index.js', 'dist/timeline-operation-api.js', prefix + 'SKILL.md'];
  const names = new Set(files.map(file => file.path));
  for (const name of required) {
    if (!names.has(name)) throw new Error('Missing package file: ' + name);
  }
  const changes = [];
  for (const name of names) {
    const source = managedFile(repo, name);
    const targets = [[extension, name]];
    if (name.startsWith(prefix)) targets.push([skill, name.slice(prefix.length)]);
    for (const [root, relative] of targets) {
      const file = managedFile(root, relative);
      if (fs.existsSync(file) && fs.readFileSync(file).equals(fs.readFileSync(source))) continue;
      changes.push({ source, root, relative, file });
    }
  }
  return changes;
}

// Only touch files named by npm pack. Each replacement is an atomic sibling
// rename. Keep previous bytes until the config compare-and-swap has succeeded.
export function installChanges(changes, keepBackup, saveConfig) {
  const staged = new Map();
  const applied = [];
  function apply() {
    for (const { source, root, relative, file } of changes) {
      const existing = checkPath(file);
      fs.mkdirSync(root, { recursive: true, mode: 0o700 });
      if (!staged.has(root)) staged.set(root, fs.mkdtempSync(path.join(root, '.timeline-backup-')));
      const dir = staged.get(root);
      const previous = existing && path.join(dir, relative);
      if (previous) {
        fs.mkdirSync(path.dirname(previous), { recursive: true, mode: 0o700 });
        fs.copyFileSync(file, previous, fs.constants.COPYFILE_EXCL);
      }
      const next = path.join(dir, '.next');
      fs.copyFileSync(source, next, fs.constants.COPYFILE_EXCL);
      fs.chmodSync(next, relative.startsWith('bin/') ? 0o755 : 0o644);
      fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o755 });
      fs.renameSync(next, file);
      applied.push({ file, previous });
    }
  }

  try {
    saveConfig(apply);
  } catch (error) {
    for (const { file, previous } of applied.reverse()) {
      if (previous) fs.renameSync(previous, file);
      else fs.unlinkSync(file);
    }
    for (const dir of staged.values()) fs.rmSync(dir, { recursive: true });
    throw error;
  }

  const backups = [];
  for (const dir of staged.values()) {
    if (keepBackup && fs.readdirSync(dir).length) backups.push(dir);
    else fs.rmSync(dir, { recursive: true });
  }
  return backups;
}
