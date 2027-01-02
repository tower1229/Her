import { PROFILE_RELATIVE_PATH, workspaceFile } from './workspace_text';
import { ParsedPersonaProfile, PersonaStructuredSection, PersonaStructuredValue } from './persona_source_types';

export { PROFILE_RELATIVE_PATH };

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
  const duplicates = new Set<string>();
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
    // Parse indentation and the list marker before the field so long spacing is consumed once.
    const item = line.match(/^\s*[-*]\s+(\S.*)$/)?.[1];
    if (item && /^\s{2,}/.test(line)) {
      if (list) list.push(item.trim());
      else warnings.push(`Ignored malformed line in section "${sectionName}"`);
      continue;
    }

    list = undefined;
    const match = yaml
      ? line.match(/^([A-Za-z0-9_ -]+):(.*)$/)
      : item?.match(/^\*{0,2}([^:*]+?)\*{0,2}:\*{0,2}(.*)$/);
    const key = normalizeEntryKey(match?.[1] ?? '');
    if (!key || key === '__proto__' || key === 'constructor' || key === 'prototype') {
      const kind = yaml ? 'YAML line' : 'line';
      warnings.push(`Ignored malformed ${kind} in section "${sectionName}"`);
      continue;
    }
    const target = yaml ?? entries;
    if (Object.hasOwn(entries, key) || Object.hasOwn(target, key) || duplicates.has(key)) {
      if (sectionName === 'meta' && key === 'schema_version') throw new Error('Ambiguous profile version');
      warnings.push('Ignored duplicate field in ' + sectionName);
      duplicates.add(key);
      delete entries[key];
      delete target[key];
      continue;
    }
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

// Comments can disable whole declarations or follow a value. Never join fragments
// across a comment: that could manufacture a key, heading or value the author hid.
function activeProfileLines(text: string): string[] | undefined {
  const lines = text.split(/\r\n?|\n/);
  let hidden = false;
  for (const [index, line] of lines.entries()) {
    if (!hidden && !line.includes('<!--') && !line.includes('-->')) continue;
    const parts = line.split(/(<!--|-->)/);
    lines[index] = hidden ? '' : parts[0]!;
    for (let i = 1; i < parts.length; i += 2) {
      const opening = parts[i] === '<!--';
      if (opening === hidden || (!opening && parts[i + 1]!.trim())) return;
      hidden = opening;
    }
  }
  return hidden ? undefined : lines;
}

export function parsePersonaProfileMarkdown(rawText: string): ParsedPersonaProfile {
  const lines = activeProfileLines(rawText.trim());
  if (!lines?.some(line => line.trim())) {
    return {
      found: false,
      raw_text: '',
      sections: {},
      parse_warnings: lines ? [] : ['Ambiguous profile comment'],
    };
  }

  const sections: ParsedPersonaProfile['sections'] = {};
  const warnings: string[] = [];
  let currentSection: SupportedSectionName | undefined;
  let buffer: string[] = [];

  function flushCurrentSection(): void {
    if (!currentSection) return;
    if (Object.hasOwn(sections, currentSection)) throw new Error('Ambiguous profile sections');
    sections[currentSection] = parseStructuredSection(currentSection, buffer, warnings);
    buffer = [];
  }

  for (const line of lines) {
    const sectionMatch = line.match(/^##\s+(\S.*)$/)?.[1];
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
  return parsePersonaProfileMarkdown(workspaceFile(workspaceDir, PROFILE_RELATIVE_PATH)?.read() ?? '');
}
