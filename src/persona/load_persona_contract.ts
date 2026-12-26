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
import { readPersonaProfile, PROFILE_RELATIVE_PATH } from './read_persona_profile';
import { validatePersonaContract } from './persona_contract_validator';
import { KeyedStoreV2Like } from '../storage/keyed_store_adapter';

export interface LoadPersonaContractOptions {
  extractLegacyPersonaContract?: LegacyPersonaContractExtractor;
  cachePartition?: string;
  cacheStore?: KeyedStoreV2Like<PersonaCacheRecord>;
  maxAttempts?: number;
}

const profileMemo = new Map<string, { signature: string; loaded: LoadedPersonaContract }>();
const PROFILE_SOURCE = 'persona/PERSONA_PROFILE.md';

export function clearPersonaProfileMemo(): void {
  profileMemo.clear();
}

function defaults(failure?: string): LoadedPersonaContract {
  return {
    contract: emptyPersonaContract(),
    available_sources: [],
    should_constrain_generation: false,
    trace: {
      source_kind: 'defaults_only', files_found: failure ? [PROFILE_SOURCE] : [],
      parse_warnings: [], cache_status: 'not_applicable', extraction_attempts: 0,
      validation_failures: failure ? [failure] : [],
    },
  };
}

function loadManagedProfile(workspaceDir: string): LoadedPersonaContract | undefined {
  const profilePath = path.join(workspaceDir, PROFILE_RELATIVE_PATH);
  const stat = fs.statSync(profilePath, { throwIfNoEntry: false, bigint: true });
  if (!stat) {
    profileMemo.delete(profilePath);
    return;
  }
  if (!stat.isFile()) return defaults('Expected a regular managed persona profile.');

  // Atomic profile replacement can preserve the size and modification time.
  const signature = [stat.ino, stat.mtimeNs, stat.ctimeNs, stat.size].join(':');
  const memo = profileMemo.get(profilePath);
  if (memo?.signature === signature) return memo.loaded;
  const profile = readPersonaProfile(workspaceDir);
  if (!profile.found) return defaults('Managed persona profile is empty or unavailable.');

  const warnings = [...profile.parse_warnings];
  const contract = buildPersonaContractFromProfile(profile, warnings);
  const failures = validatePersonaContract(contract).issues;
  const version = profile.sections.meta?.schema_version;
  if (version !== undefined && version !== '1.0') failures.push('Unsupported persona profile schema version.');
  const valid = failures.length === 0;
  const loaded: LoadedPersonaContract = {
    contract: valid ? contract : emptyPersonaContract(),
    available_sources: valid ? ['persona_profile'] : [],
    should_constrain_generation: valid && hasPersonaConstraints(contract),
    trace: {
      source_kind: valid ? 'persona_profile' : 'defaults_only', files_found: [PROFILE_SOURCE],
      parse_warnings: warnings, cache_status: 'not_applicable', extraction_attempts: 0,
      validation_failures: failures,
    },
  };
  profileMemo.set(profilePath, { signature, loaded });
  return loaded;
}

export async function loadTimelinePersonaContractFromWorkspace(
  workspaceDir: string,
  options: LoadPersonaContractOptions = {},
): Promise<LoadedPersonaContract> {
  // A damaged managed profile must not authorize sending legacy files to a model.
  try {
    const managed = loadManagedProfile(workspaceDir);
    if (managed) return managed;
  } catch {
    return defaults('Managed persona profile could not be read.');
  }
  const legacy = readLegacyCoreFiles(workspaceDir);
  if (!legacy.found.soul && !legacy.found.memory && !legacy.found.identity) return defaults();
  return extractLegacyPersonaContract({
    workspaceDir, legacy, extractor: options.extractLegacyPersonaContract,
    cacheStore: options.cacheStore, cachePartition: options.cachePartition, maxAttempts: options.maxAttempts,
  });
}
