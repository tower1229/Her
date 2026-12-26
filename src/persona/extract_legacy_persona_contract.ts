import * as crypto from 'node:crypto';
import {
  type LoadedPersonaContract,
  type PersonaAvailableSource,
  type PersonaContractV1,
  PERSONA_FIELDS,
  emptyPersonaContract,
  hasPersonaConstraints,
} from './persona_contract';
import type { LegacyCoreFiles } from './persona_source_types';
import {
  normalizeCandidatePersonaContract,
  validateCandidatePersonaContractPayload,
  validatePersonaContract,
} from './persona_contract_validator';
import type { KeyedStoreV2Like } from '../storage/keyed_store_adapter';
import type { LlmJsonClient } from '../runtime/llm_json_client';

export const PERSONA_CACHE_NAMESPACE = 'timeline-persona-cache-v3';
const CONTRACT_VERSION = '1.0';
const EXTRACTOR_VERSION = 'persona-v3-llm-complete';
const VALIDATOR_VERSION = '3';

export interface LegacyPersonaContractExtractor {
  extractorVersion: string;
  modelId: string;
  run: (input: {
    soul: string;
    memory: string;
    identity: string;
    contractVersion: string;
    validationFeedback?: string[];
  }) => Promise<PersonaContractV1 | Record<string, unknown>>;
}

export interface PersonaCacheRecord {
  schema_version: '3.0';
  source_hash: string;
  contract_version: string;
  extractor_version: string;
  validator_version: string;
  contract: PersonaContractV1;
  cached_at: string;
}

export function computeLegacySourceHash(legacy: LegacyCoreFiles): string {
  return crypto
    .createHash('sha256')
    .update(JSON.stringify({ soul: legacy.soul, memory: legacy.memory, identity: legacy.identity }))
    .digest('hex');
}

export function createLegacyPersonaExtractor(llmClient: LlmJsonClient, agentId = 'main'): LegacyPersonaContractExtractor {
  return {
    extractorVersion: EXTRACTOR_VERSION,
    modelId: 'host-default',
    run: async (input) => {
      const systemPrompt = [
        'You are the Timeline persona contract extractor.',
        'Convert legacy persona files (SOUL.md, MEMORY.md, IDENTITY.md) into a strict PersonaContractV1 JSON object.',
        'Use the supplied allowed_sections field types: text is a string, list is an array of strings, and closeness is reserved, respectful or proactive.',
        'Output raw JSON only with schema_version="1.0" and only grounded fields.',
      ].join('\n');
      const userPrompt = JSON.stringify({
        contract_version: input.contractVersion,
        allowed_sections: PERSONA_FIELDS,
        validation_feedback: input.validationFeedback || [],
        legacy_files: {
          soul: input.soul,
          memory: input.memory,
          identity: input.identity,
        },
      });
      const res = await llmClient.completeJson<Record<string, unknown>>({
        agentId,
        systemPrompt,
        userPrompt,
        purpose: 'timeline-legacy-persona-extract',
      });
      return res.data;
    },
  };
}

interface ExtractLegacyPersonaContractOptions {
  workspaceDir: string;
  legacy: LegacyCoreFiles;
  extractor?: LegacyPersonaContractExtractor;
  cachePartition?: string;
  cacheStore?: KeyedStoreV2Like<PersonaCacheRecord>;
  maxAttempts?: number;
}

function deriveLegacyAvailableSources(legacy: LegacyCoreFiles): PersonaAvailableSource[] {
  return [
    legacy.found.soul ? 'legacy_soul' : null,
    legacy.found.memory ? 'legacy_memory' : null,
    legacy.found.identity ? 'legacy_identity' : null,
  ].filter(Boolean) as PersonaAvailableSource[];
}

function matchingContract(
  cached: PersonaCacheRecord | undefined, sourceHash: string, version: string,
): PersonaContractV1 | undefined {
  if (cached?.schema_version !== '3.0' || cached.source_hash !== sourceHash ||
      cached.contract_version !== CONTRACT_VERSION || cached.extractor_version !== version ||
      cached.validator_version !== VALIDATOR_VERSION) return;
  if (!validateCandidatePersonaContractPayload(cached.contract, CONTRACT_VERSION).ok) return;
  return validatePersonaContract(cached.contract).ok ? normalizeCandidatePersonaContract(cached.contract) : undefined;
}

interface ExtractionOutcome {
  contract?: PersonaContractV1;
  attempts: number;
  failures: string[];
}

async function extractValidated(
  legacy: LegacyCoreFiles, extractor: LegacyPersonaContractExtractor, attempts: number,
): Promise<ExtractionOutcome> {
  const failures: string[] = [];
  for (let attempt = 1; attempt <= attempts; attempt++) {
    let candidate: PersonaContractV1 | Record<string, unknown>;
    try {
      candidate = await extractor.run({
        soul: legacy.soul, memory: legacy.memory, identity: legacy.identity,
        contractVersion: CONTRACT_VERSION, validationFeedback: [...failures],
      });
    } catch {
      // Validation feedback goes back to the model. Never include raw provider errors.
      failures.push('Legacy persona extraction unavailable.');
      continue;
    }
    const payload = validateCandidatePersonaContractPayload(candidate, CONTRACT_VERSION);
    if (!payload.ok) {
      failures.push(...payload.issues);
      continue;
    }
    const contract = normalizeCandidatePersonaContract(candidate);
    const validation = validatePersonaContract(contract);
    if (validation.ok) return { contract, attempts: attempt, failures };
    failures.push(...validation.issues);
  }
  return { attempts, failures };
}

export async function extractLegacyPersonaContract(
  options: ExtractLegacyPersonaContractOptions,
): Promise<LoadedPersonaContract> {
  const { legacy, cacheStore, extractor } = options;
  const files = [
    legacy.found.soul ? 'SOUL.md' : '',
    legacy.found.memory ? 'MEMORY.md|memory.md' : '',
    legacy.found.identity ? 'IDENTITY.md|IDENTITY' : '',
  ].filter(Boolean);
  const sourceHash = computeLegacySourceHash(legacy);
  const version = extractor?.extractorVersion ?? EXTRACTOR_VERSION;
  const cacheKey = (options.cachePartition ?? '') + `legacy:${sourceHash}:${CONTRACT_VERSION}:${version}:${VALIDATOR_VERSION}`;
  const warnings: string[] = [];
  let status: LoadedPersonaContract['trace']['cache_status'] = cacheStore ? 'miss' : 'not_applicable';
  let outcome: ExtractionOutcome = { attempts: 0, failures: [] };

  if (cacheStore) {
    try {
      outcome.contract = matchingContract(await cacheStore.lookup(cacheKey), sourceHash, version);
      if (outcome.contract) status = 'hit';
    } catch {
      warnings.push('persona_cache_read_failed');
    }
  }

  if (!outcome.contract && extractor) {
    const attempts = options.maxAttempts;
    const limit = attempts !== undefined && Number.isSafeInteger(attempts) ? Math.max(1, Math.min(2, attempts)) : 2;
    outcome = await extractValidated(legacy, extractor, limit);
    if (outcome.contract && cacheStore) {
      try {
        await cacheStore.register(cacheKey, {
          schema_version: '3.0', source_hash: sourceHash, contract_version: CONTRACT_VERSION,
          extractor_version: version, validator_version: VALIDATOR_VERSION,
          contract: outcome.contract, cached_at: new Date().toISOString(),
        });
        status = 'written';
      } catch {
        status = 'write_failed';
        warnings.push('persona_cache_write_failed');
      }
    }
  }

  const contract = outcome.contract ?? emptyPersonaContract();
  return {
    contract,
    available_sources: outcome.contract ? deriveLegacyAvailableSources(legacy) : [],
    should_constrain_generation: hasPersonaConstraints(contract),
    trace: {
      source_kind: outcome.contract ? 'legacy_core_files' : 'defaults_only',
      files_found: files, parse_warnings: warnings, cache_status: status,
      extraction_attempts: outcome.attempts, validation_failures: outcome.failures,
    },
  };
}
