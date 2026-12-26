import * as fs from 'fs';
import * as path from 'path';
import { buildPersonaContractFromProfile } from './build_persona_contract_from_profile';
import {
  extractLegacyPersonaContract,
  LegacyPersonaContractExtractor,
  PersonaCacheRecord,
} from './extract_legacy_persona_contract';
import { LoadedPersonaContract, emptyPersonaContract, hasPersonaConstraints } from './persona_contract';
import { readLegacyCoreFiles } from './read_legacy_core_files';
import { readPersonaProfile } from './read_persona_profile';
import { validatePersonaContract } from './persona_contract_validator';
import { KeyedStoreV2Like } from '../storage/keyed_store_adapter';

export interface LoadPersonaContractOptions {
  extractLegacyPersonaContract?: LegacyPersonaContractExtractor;
  cacheStore?: KeyedStoreV2Like<PersonaCacheRecord>;
  maxAttempts?: number;
}

const profileMemo = new Map<string, { mtimeMs: number; size: number; loaded: LoadedPersonaContract }>();

export function clearPersonaProfileMemo(): void {
  profileMemo.clear();
}

export async function loadTimelinePersonaContractFromWorkspace(
  workspaceDir: string,
  options: LoadPersonaContractOptions = {},
): Promise<LoadedPersonaContract> {
  // Tier 1: Zero-LLM `persona/PERSONA_PROFILE.md` exported by Zhuang-Yan v2.0 (mtimeMs+size auto-refresh).
  const profilePath = path.join(workspaceDir, 'persona', 'PERSONA_PROFILE.md');
  if (fs.existsSync(profilePath)) {
    try {
      const stat = fs.statSync(profilePath);
      const memo = profileMemo.get(profilePath);
      if (memo && memo.mtimeMs === stat.mtimeMs && memo.size === stat.size) {
        return memo.loaded;
      }
      const parsedProfile = readPersonaProfile(workspaceDir);
      const contract = buildPersonaContractFromProfile(parsedProfile);
      const validationFailures = validatePersonaContract(contract).issues;
      const schemaVersion = parsedProfile.sections.meta?.schema_version;
      if (schemaVersion !== undefined && schemaVersion !== '1.0') {
        validationFailures.push(`profile meta.schema_version must be "1.0" when present; received "${String(schemaVersion)}".`);
      }
      const loaded: LoadedPersonaContract = validationFailures.length > 0
        ? {
            contract: emptyPersonaContract(),
            available_sources: [],
            should_constrain_generation: false,
            trace: {
              source_kind: 'defaults_only',
              files_found: ['persona/PERSONA_PROFILE.md'],
              parse_warnings: parsedProfile.parse_warnings,
              cache_status: 'not_applicable',
              extraction_attempts: 0,
              validation_failures: validationFailures,
            },
          }
        : {
            contract,
            available_sources: ['persona_profile'],
            should_constrain_generation: hasPersonaConstraints(contract),
            trace: {
              source_kind: 'persona_profile',
              files_found: ['persona/PERSONA_PROFILE.md'],
              parse_warnings: parsedProfile.parse_warnings,
              cache_status: 'not_applicable',
              extraction_attempts: 0,
              validation_failures: [],
            },
          };
      profileMemo.set(profilePath, { mtimeMs: stat.mtimeMs, size: stat.size, loaded });
      return loaded;
    } catch {
      // Fall through to legacy path if profile read fails.
    }
  }

  const legacy = readLegacyCoreFiles(workspaceDir);
  if (legacy.found.soul || legacy.found.memory || legacy.found.identity) {
    return extractLegacyPersonaContract({
      workspaceDir,
      legacy,
      extractor: options.extractLegacyPersonaContract,
      cacheStore: options.cacheStore,
      maxAttempts: options.maxAttempts,
    });
  }

  const contract = emptyPersonaContract();
  return {
    contract,
    available_sources: [],
    should_constrain_generation: hasPersonaConstraints(contract),
    trace: {
      source_kind: 'defaults_only',
      files_found: [],
      parse_warnings: [],
      cache_status: 'not_applicable',
      extraction_attempts: 0,
      validation_failures: [],
    },
  };
}
