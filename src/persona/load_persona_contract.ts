import { workspaceFile } from './workspace_text';
import * as path from 'path';
import { buildPersonaContractFromProfile } from './build_persona_contract_from_profile';
import {
  readImportedPersona, type PersonaCacheRecord,
} from './extract_legacy_persona_contract';
import { LoadedPersonaContract, emptyPersonaContract, hasPersonaConstraints } from './persona_contract';
import { parsePersonaProfileMarkdown, PROFILE_RELATIVE_PATH } from './read_persona_profile';
import { validatePersonaContract } from './persona_contract_validator';
import { KeyedStoreV2Like } from '../storage/keyed_store_adapter';

export interface LoadPersonaContractOptions {
  source?: 'none' | 'profile' | 'legacy';
  assertCurrent?: () => void;
  cachePartition?: string;
  cacheStore?: KeyedStoreV2Like<PersonaCacheRecord>;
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
  const file = workspaceFile(workspaceDir, PROFILE_RELATIVE_PATH);
  if (!file) {
    profileMemo.delete(profilePath);
    return;
  }
  const { signature } = file;
  const memo = profileMemo.get(profilePath);
  if (memo?.signature === signature) return memo.loaded;
  const profile = parsePersonaProfileMarkdown(file.read());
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
  if (profileMemo.size >= 32) profileMemo.delete(profileMemo.keys().next().value!);
  profileMemo.set(profilePath, { signature, loaded });
  return loaded;
}

export async function loadTimelinePersonaContractFromWorkspace(
  workspaceDir: string,
  options: LoadPersonaContractOptions = {},
): Promise<LoadedPersonaContract> {
  options.assertCurrent?.();
  const source = options.source ?? 'profile';
  if (source === 'profile') {
    try {
      return loadManagedProfile(workspaceDir) ?? defaults();
    } catch {
      return defaults('Expected a regular, readable, unambiguous managed persona profile.');
    }
  }
  if (source !== 'legacy') return defaults();
  const { cacheStore, cachePartition } = options;
  if (cacheStore && cachePartition) {
    try {
      const snapshot = await readImportedPersona(cacheStore, cachePartition);
      if (snapshot) return snapshot;
    } catch {
      // A corrupt or inaccessible snapshot has no implicit fallback.
    }
  }
  const unavailable = defaults();
  unavailable.trace.cache_status = 'miss';
  unavailable.trace.validation_failures.push('No valid snapshot. Use /timeline import-legacy to refresh.');
  return unavailable;
}
