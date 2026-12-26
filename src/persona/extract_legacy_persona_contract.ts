import * as crypto from 'crypto';
import {
  LoadedPersonaContract,
  PersonaAvailableSource,
  PersonaContractV1,
  emptyPersonaContract,
  hasPersonaConstraints,
} from './persona_contract';
import { LegacyCoreFiles } from './persona_source_types';
import {
  normalizeCandidatePersonaContract,
  validateCandidatePersonaContractPayload,
  validatePersonaContract,
} from './persona_contract_validator';
import { KeyedStoreV2Like } from '../storage/keyed_store_adapter';
import { LlmJsonClient } from '../runtime/llm_json_client';

export const PERSONA_CACHE_NAMESPACE = 'timeline-persona-cache-v3';
const CONTRACT_VERSION = '1.0';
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
    extractorVersion: 'persona-v3-llm-complete',
    modelId: 'host-default',
    run: async (input) => {
      const systemPrompt = [
        'You are the Timeline persona contract extractor.',
        'Convert legacy persona files (SOUL.md, MEMORY.md, IDENTITY.md) into a strict PersonaContractV1 JSON object.',
        'Output raw JSON only with schema_version="1.0" and only grounded fields.',
      ].join('\n');
      const userPrompt = JSON.stringify({
        contract_version: input.contractVersion,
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

export async function extractLegacyPersonaContract(
  options: ExtractLegacyPersonaContractOptions,
): Promise<LoadedPersonaContract> {
  const filesFound = [
    options.legacy.found.soul ? 'SOUL.md' : '',
    options.legacy.found.memory ? 'MEMORY.md|memory.md' : '',
    options.legacy.found.identity ? 'IDENTITY.md|IDENTITY' : '',
  ].filter(Boolean);
  const availableSources = deriveLegacyAvailableSources(options.legacy);
  const sourceHash = computeLegacySourceHash(options.legacy);

  if (!options.extractor) {
    const contract = emptyPersonaContract();
    return {
      contract,
      available_sources: [],
      should_constrain_generation: hasPersonaConstraints(contract),
      trace: {
        source_kind: 'defaults_only',
        files_found: filesFound,
        parse_warnings: [],
        cache_status: 'not_applicable',
        extraction_attempts: 0,
        validation_failures: [],
      },
    };
  }

  const cacheKey = `legacy:${sourceHash}:${CONTRACT_VERSION}:${options.extractor.extractorVersion}:${VALIDATOR_VERSION}`;
  if (options.cacheStore) {
    try {
      const cached = await options.cacheStore.lookup(cacheKey);
      if (cached && cached.source_hash === sourceHash && validatePersonaContract(cached.contract).ok) {
        return {
          contract: cached.contract,
          available_sources: availableSources,
          should_constrain_generation: hasPersonaConstraints(cached.contract),
          trace: {
            source_kind: 'legacy_core_files',
            files_found: filesFound,
            parse_warnings: [],
            cache_status: 'hit',
            extraction_attempts: 0,
            validation_failures: [],
          },
        };
      }
    } catch {
      // Cache lookup failure is non-fatal.
    }
  }

  const validationFailures: string[] = [];
  const maxAttempts = Math.max(1, options.maxAttempts || 2);
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    let candidate: PersonaContractV1 | Record<string, unknown>;
    try {
      candidate = await options.extractor.run({
        soul: options.legacy.soul,
        memory: options.legacy.memory,
        identity: options.legacy.identity,
        contractVersion: CONTRACT_VERSION,
        validationFeedback: validationFailures,
      });
    } catch (error) {
      validationFailures.push(error instanceof Error ? error.message : String(error));
      continue;
    }

    const payloadValidation = validateCandidatePersonaContractPayload(candidate, CONTRACT_VERSION);
    if (!payloadValidation.ok) {
      validationFailures.push(...payloadValidation.issues);
      continue;
    }
    const normalized = normalizeCandidatePersonaContract(candidate);
    const validation = validatePersonaContract(normalized);
    if (validation.ok) {
      if (options.cacheStore) {
        try {
          await options.cacheStore.register(cacheKey, {
            schema_version: '3.0',
            source_hash: sourceHash,
            contract_version: CONTRACT_VERSION,
            extractor_version: options.extractor.extractorVersion,
            validator_version: VALIDATOR_VERSION,
            contract: normalized,
            cached_at: new Date().toISOString(),
          });
        } catch {
          // Best-effort cache write.
        }
      }
      return {
        contract: normalized,
        available_sources: availableSources,
        should_constrain_generation: hasPersonaConstraints(normalized),
        trace: {
          source_kind: 'legacy_core_files',
          files_found: filesFound,
          parse_warnings: [],
          cache_status: options.cacheStore ? 'written' : 'miss',
          extraction_attempts: attempt,
          validation_failures: validationFailures,
        },
      };
    }
    validationFailures.push(...validation.issues);
  }

  const contract = emptyPersonaContract();
  return {
    contract,
    available_sources: [],
    should_constrain_generation: hasPersonaConstraints(contract),
    trace: {
      source_kind: 'defaults_only',
      files_found: filesFound,
      parse_warnings: [],
      cache_status: 'miss',
      extraction_attempts: maxAttempts,
      validation_failures: validationFailures,
    },
  };
}
