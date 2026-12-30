import * as fs from 'fs';
import * as path from 'path';
import { ParsedPersonaProfile, PersonaStructuredSection, PersonaStructuredValue } from './persona_source_types';

export const PROFILE_RELATIVE_PATH = path.join('persona', 'PERSONA_PROFILE.md');

type SupportedSectionName =
  | 'meta'
  | 'identity'
  | 'soul'
  | 'stable_memory'
  | 'daily_rhythm_tendencies'
  | 'appearance_tendencies'
  | 'scene_anchors'
  | 'constraint_rules';

const SECTION_NAME_MAP: Record<string, SupportedSectionName | undefined> = {
  meta: 'meta',
  identity: 'identity',
  soul: 'soul',
  'stable memory': 'stable_memory',
  'daily rhythm tendencies': 'daily_rhythm_tendencies',
  'appearance tendencies': 'appearance_tendencies',
  'scene anchors': 'scene_anchors',
  'constraint rules': 'constraint_rules',
};

function readTextFile(filePath: string): string {
  try {
    return fs.readFileSync(filePath, 'utf8');
  } catch {
    return '';
  }
}

function normalizeSectionHeading(raw: string): SupportedSectionName | undefined {
  const name = raw.trim().toLowerCase();
  return Object.hasOwn(SECTION_NAME_MAP, name) ? SECTION_NAME_MAP[name] : undefined;
}

function normalizeEntryKey(raw: string): string {
  return raw.trim().toLowerCase().replace(/\s+/g, '_');
}

function parseInlineValue(raw: string): PersonaStructuredValue {
  const trimmed = raw.trim();
  if (!trimmed.startsWith('[') || !trimmed.endsWith(']')) return trimmed;
  return trimmed.slice(1, -1).split(',').map(item => item.trim()).filter(Boolean);
}

function parseStructuredSection(
  sectionName: SupportedSectionName,
  lines: string[],
  warnings: string[],
): PersonaStructuredSection {
  const entries: PersonaStructuredSection = Object.create(null);
  let yaml: PersonaStructuredSection | undefined;
  let list: string[] | undefined;

  for (const rawLine of lines) {
    const line = yaml ? rawLine.replace(/\t/g, '  ') : rawLine;
    if (!line.trim()) continue;
    if (line.trim().startsWith('```')) {
      if (yaml) {
        Object.assign(entries, yaml);
        yaml = undefined;
      } else {
        yaml = Object.create(null);
      }
      list = undefined;
      continue;
    }
    const nested = line.match(/^\s{2,}[-*]\s+(.+)$/)?.[1];
    if (nested && list) {
      list.push(nested.trim());
      continue;
    }

    list = undefined;
    const match = yaml
      ? line.match(/^([A-Za-z0-9_ -]+):\s*(.*)$/)
      : line.match(/^\s*[-*]\s+(?:\*{1,2})?([^:*]+?)(?:\*{1,2})?:\*{0,2}\s*(.*)$/);
    const key = normalizeEntryKey(match?.[1] ?? '');
    if (!key || key === '__proto__' || key === 'constructor' || key === 'prototype') {
      const kind = yaml ? 'YAML line' : 'line';
      warnings.push(`Ignored malformed ${kind} in section "${sectionName}": ${line.trim()}`);
      continue;
    }
    const target = yaml ?? entries;
    const value = match?.[2]?.trim();
    if (value) {
      target[key] = parseInlineValue(value);
    } else {
      list = [];
      target[key] = list;
    }
  }

  if (yaml) warnings.push(`Ignored unclosed YAML block in section "${sectionName}".`);
  return entries;
}

export function parsePersonaProfileMarkdown(rawText: string): ParsedPersonaProfile {
  const text = rawText.trim();
  if (!text) {
    return {
      found: false,
      raw_text: '',
      sections: {},
      parse_warnings: [],
    };
  }

  const sections: ParsedPersonaProfile['sections'] = {};
  const warnings: string[] = [];
  const lines = rawText.split(/\r?\n/);
  let currentSection: SupportedSectionName | undefined;
  let buffer: string[] = [];

  function flushCurrentSection(): void {
    if (!currentSection) return;
    sections[currentSection] = parseStructuredSection(currentSection, buffer, warnings);
    buffer = [];
  }

  for (const line of lines) {
    const sectionMatch = line.match(/^##\s+(.+)$/)?.[1];
    if (sectionMatch) {
      flushCurrentSection();
      currentSection = normalizeSectionHeading(sectionMatch);
      buffer = [];
      continue;
    }
    if (currentSection) {
      buffer.push(line);
    }
  }
  flushCurrentSection();

  return {
    found: true,
    raw_text: rawText,
    sections,
    parse_warnings: warnings,
  };
}

export function readPersonaProfile(workspaceDir: string): ParsedPersonaProfile {
  const filePath = path.join(workspaceDir, PROFILE_RELATIVE_PATH);
  return parsePersonaProfileMarkdown(readTextFile(filePath));
}
