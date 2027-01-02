import { isRhythmSchedule } from './rhythm_windows';
import { normalizePersonaSections, PERSONA_FIELDS, PROFILE_ITEM_LIMIT, type PersonaContractV1 } from './persona_contract';

export interface PersonaContractValidationResult {
  ok: boolean;
  issues: string[];
}

const TOP_LEVEL_KEYS = new Set(['schema_version', 'request_id', ...Object.keys(PERSONA_FIELDS)]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function checkText(label: string, value: unknown, issues: string[]): void {
  if (value === undefined) return;
  if (typeof value !== 'string') {
    issues.push(`${label} must be a string when present.`);
    return;
  }
  const trimmed = value.trim();
  if (!trimmed) {
    issues.push(`${label} must not be blank when present.`);
    return;
  }
}

function checkList(label: string, value: unknown, issues: string[]): void {
  if (!Array.isArray(value)) {
    issues.push(`${label} must be an array.`);
    return;
  }
  const seen = new Set<string>();
  for (const entry of value) {
    if (typeof entry !== 'string') {
      issues.push(`${label} must contain strings only.`);
      continue;
    }
    const normalized = entry.trim();
    if (!normalized) {
      issues.push(`${label} must not contain blank items.`);
      continue;
    }

    if (normalized.length > PROFILE_ITEM_LIMIT) {
      issues.push(`${label} contains an item that is too long for a stable persona field.`);
    }
    if (seen.has(normalized.toLowerCase())) {
      issues.push(`${label} contains duplicate items.`);
    }
    seen.add(normalized.toLowerCase());
  }
}

// Extractors may omit sections or fields. The stored contract is complete
// and must have every section and list before any consumer iterates it.
function checkSections(value: Record<string, unknown>, complete: boolean, issues: string[]): void {
  for (const [name, fields] of Object.entries(PERSONA_FIELDS)) {
    const section = value[name];
    if (!complete && section === undefined) continue;
    if (!isRecord(section)) {
      issues.push('Expected an object for persona section "' + name + '".');
      continue;
    }
    for (const key of Object.keys(section)) {
      if (!Object.hasOwn(fields, key)) issues.push('Extractor output contains unknown field "' + name + '.' + key + '".');
    }
    for (const [key, kind] of Object.entries(fields)) {
      const label = name + '.' + key;
      const field = section[key];
      if (field === undefined && !complete) continue;
      if (kind === 'list') {
        if (complete) {
          checkList(label, field, issues);
        } else if (!Array.isArray(field)) issues.push(label + ' must be an array.');
        else if (field.some(entry => typeof entry !== 'string')) issues.push(label + ' must contain strings only.');
        else if (field.some(entry => entry.trim().length > 220)) issues.push(label + ' exceeds the legacy extractor limit.');
      } else if (complete) checkText(label, field, issues);
      else if (typeof field !== 'string') issues.push(label + ' must be a string.');
    }
  }
}

export function validateCandidatePersonaContractPayload(
  value: unknown,
  contractVersion = '1.0',
): PersonaContractValidationResult {
  const issues: string[] = [];
  if (!isRecord(value)) {
    return {
      ok: false,
      issues: ['Extractor output must be a JSON object.'],
    };
  }

  const topLevelKeys = Object.keys(value);
  for (const key of topLevelKeys) {
    if (!TOP_LEVEL_KEYS.has(key)) {
      issues.push(`Extractor output contains unknown top-level field "${key}".`);
    }
  }

  if (value.schema_version !== contractVersion) {
    issues.push(`Extractor output must include schema_version "${contractVersion}".`);
  }

  if (Object.hasOwn(value, 'request_id')) {
    if (typeof value.request_id !== 'string' || !value.request_id.trim()) {
      issues.push('Extractor output field "request_id" must be a non-empty string when present.');
    }
  }

  checkSections(value, false, issues);
  return { ok: issues.length === 0, issues };
}

export function normalizeCandidatePersonaContract(value: unknown): PersonaContractV1 {
  return normalizePersonaSections(isRecord(value) ? value : {}, 'model');
}

export function validatePersonaContract(contract: unknown): PersonaContractValidationResult {
  const issues: string[] = [];
  if (!isRecord(contract) || contract.schema_version !== '1.0') {
    return { ok: false, issues: ['Expected a PersonaContractV1 object with schema_version 1.0.'] };
  }
  checkSections(contract, true, issues);
  if (contract.world_rhythm_constraints !== undefined && !isRhythmSchedule(contract.world_rhythm_constraints)) {
    issues.push('Invalid world_rhythm_constraints schedule.');
  }
  return { ok: issues.length === 0, issues };
}
