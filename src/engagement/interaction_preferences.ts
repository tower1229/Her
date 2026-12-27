import * as fs from 'node:fs';
import * as path from 'node:path';
import { closenessPreference, type PersonaClosenessPreference } from '../persona/persona_contract';

type Level = 'low' | 'medium' | 'high';
interface GreetingPreferences {
  expressiveness?: Level;
  emotional_intensity_tolerance?: Level;
  closeness_preference?: PersonaClosenessPreference;
}

export interface PreferenceBlock {
  kind: 'absent' | 'present' | 'invalid';
  preferences: GreetingPreferences;
}

const HEADER = /^-[ \t]+Support reception mode[ \t]*:[ \t]*$/i;
const CHILD = /^[ \t]+-[ \t]+([^ \t:][^:]*):(.*)$/;
const MAX_BYTES = 256 * 1024;

// Interaction Preferences v1.0.0, OpenClaw Markdown binding. Only a top-level
// list item can start a block. Never pass through prose, notes or extensions.
export function parseInteractionPreferences(text: string): PreferenceBlock {
  const values = new Map<string, string>();
  let found = false;
  let collecting = false;
  let comment = false;
  let fence = '';
  for (const line of text.replace(/^\uFEFF/, '').split(/\r?\n/)) {
    if (fence) {
      const trimmed = line.trim();
      if (trimmed.startsWith(fence) && /^(?:\x60+|~+)$/.test(trimmed)) fence = '';
      continue;
    }
    const opening = !comment && /^[ \t]*(\x60{3,}|~{3,})/.exec(line);
    if (opening) {
      fence = opening[1]!;
      collecting = false;
      continue;
    }
    if (comment || line.includes('<!--')) {
      const hidden = comment || line.trimStart().startsWith('<!--');
      for (const match of line.matchAll(/<!--|-->/g)) comment = match[0] === '<!--';
      if (hidden) {
        collecting = false;
        continue;
      }
    }
    if (HEADER.test(line)) {
      if (found) return { kind: 'invalid', preferences: {} };
      found = collecting = true;
      continue;
    }
    if (!collecting) continue;
    const child = CHILD.exec(line);
    if (!child) {
      collecting = false;
      continue;
    }
    if (!/^[\t\x20-\x7e]+$/.test(child[1]!)) continue;
    const key = child[1]!.trim().toLowerCase();
    if (!['version', 'expressiveness', 'closeness_preference', 'emotional_intensity_tolerance'].includes(key)) continue;
    const raw = child[2]!;
    values.set(key, !values.has(key) && /^[\t\x20-\x7e]+$/.test(raw) ? raw.trim().toLowerCase() : '');
  }
  if (!found) return { kind: 'absent', preferences: {} };
  if (values.has('version') && values.get('version') !== '1') return { kind: 'invalid', preferences: {} };
  const preferences: GreetingPreferences = {};
  const closeness = closenessPreference(values.get('closeness_preference'));
  if (closeness) preferences.closeness_preference = closeness;
  for (const key of ['expressiveness', 'emotional_intensity_tolerance'] as const) {
    const value = values.get(key);
    if (value === 'low' || value === 'medium' || value === 'high') preferences[key] = value;
  }
  return { kind: 'present', preferences };
}

export function effectiveCloseness(block?: PreferenceBlock, legacy?: PersonaClosenessPreference): PersonaClosenessPreference {
  const value = !block || block.kind === 'absent' ? legacy : block.preferences.closeness_preference;
  return closenessPreference(value) ?? 'respectful';
}

// Resolve only the fixed workspace child. A race, non-regular file, broken link,
// invalid UTF-8 or permission failure is unreadable, never an absent preference.
export function readInteractionPreferences(workspaceDir: string): PreferenceBlock {
  if (!fs.lstatSync(workspaceDir).isDirectory()) throw new Error('Unsafe workspace');
  const root = fs.realpathSync.native(workspaceDir);
  const file = path.join(root, 'USER.md');
  const before = fs.lstatSync(file, { bigint: true, throwIfNoEntry: false });
  if (!before) return { kind: 'absent', preferences: {} };
  if (!before.isFile() || before.nlink !== 1n || before.size > MAX_BYTES ||
      path.relative(root, fs.realpathSync.native(file)) !== 'USER.md') {
    throw new Error('Unsafe interaction preference source');
  }
  const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
  try {
    const current = fs.fstatSync(fd, { bigint: true });
    if (!current.isFile() || current.ino !== before.ino || current.dev !== before.dev ||
        current.ctimeNs !== before.ctimeNs || current.size !== before.size) {
      throw new Error('Interaction preference source changed');
    }
    const data = Buffer.alloc(Number(current.size) + 1);
    let bytes = 0;
    while (bytes < data.length) {
      const n = fs.readSync(fd, data, bytes, data.length - bytes, null);
      if (n === 0) break;
      bytes += n;
    }
    if (bytes !== Number(current.size) || fs.fstatSync(fd, { bigint: true }).ctimeNs !== current.ctimeNs) {
      throw new Error('Incomplete interaction preference read');
    }
    return parseInteractionPreferences(new TextDecoder('utf-8', { fatal: true }).decode(data.subarray(0, bytes)));
  } finally {
    fs.closeSync(fd);
  }
}
