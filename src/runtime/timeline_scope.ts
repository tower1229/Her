import { resolve } from 'node:path';
import type { OpenClawPluginApi } from 'openclaw/plugin-sdk/core';
import type { TimelineRow } from '../../timeline-operation-api';
import { readLegacyCoreFiles } from '../persona/read_legacy_core_files';
import { extractLegacyPersonaContract, createLegacyPersonaExtractor, PERSONA_CACHE_NAMESPACE, type PersonaCacheRecord } from '../persona/extract_legacy_persona_contract';
import { loadTimelinePersonaContractFromWorkspace } from '../persona/load_persona_contract';
import type { KeyedStoreV2Like } from '../storage/keyed_store_adapter';
import { workspacePartition } from '../storage/workspace_partition';
import { TIMELINE_EVENTS_NAMESPACE, TimelineEventStore } from '../storage/timeline_event_store';
import { createLlmJsonClient } from './llm_json_client';
import { normalizeWorkspace } from './scene_provider_protocol';

function openRetainedStore<T>(api: OpenClawPluginApi, namespace: string): KeyedStoreV2Like<T> {
  if (!api.runtime?.state?.openKeyedStoreV2) throw new Error('OpenClaw retained state unavailable');
  return api.runtime.state.openKeyedStoreV2<T>({ namespace, retention: 'retained' }) as KeyedStoreV2Like<T>;
}

export function createTimelineRuntime(api: OpenClawPluginApi) {
  const config = api.pluginConfig ?? {};
  let events: KeyedStoreV2Like<TimelineRow> | undefined;
  let legacy: KeyedStoreV2Like<PersonaCacheRecord> | undefined;
  let active = true;
  function assertActive() {
    if (!active || (api.pluginConfig && api.pluginConfig !== config)) throw new Error('Timeline unloaded');
  }
  const retire = () => { active = false; };
  api.lifecycle?.registerRuntimeLifecycle?.({ id: 'timeline-runtime', dispose: retire });
  api.on('gateway_stop', retire);

  function binding(agentId: string, workspace?: string) {
    assertActive();
    if (!agentId) throw new Error('Missing agent');
    const configured = resolve(api.runtime.agent.resolveAgentWorkspaceDir(api.config, agentId));
    const dir = normalizeWorkspace(configured);
    if (workspace && dir !== normalizeWorkspace(workspace)) throw new Error('Workspace mismatch');
    return { configured, dir };
  }

  async function scope(agentId: string, workspace: string | undefined, assertCurrent: () => void, persist = false) {
    assertCurrent();
    const { configured, dir } = binding(agentId, workspace);
    function checkBinding() {
      if (binding(agentId).dir !== dir) throw new Error('Workspace changed');
    }
    const selected = config.personaSource ?? 'profile';
    const check = () => {
      assertCurrent();
      checkBinding();
      if ((config.personaSource ?? 'profile') !== selected) throw new Error('Persona source changed');
    };
    const backend = events ??= openRetainedStore<TimelineRow>(api, TIMELINE_EVENTS_NAMESPACE);
    const partition = await workspacePartition(backend, agentId, configured, dir, check, persist, reason => api.logger.warn(reason));
    const store = new TimelineEventStore(backend, partition);
    const snapshotStore = () => legacy ??= openRetainedStore<PersonaCacheRecord>(api, PERSONA_CACHE_NAMESPACE);

    async function importLegacy() {
      check();
      if (selected !== 'legacy') return;
      const originals = readLegacyCoreFiles(dir);
      if (!Object.values(originals.found).some(Boolean)) return;
      return extractLegacyPersonaContract({
        workspaceDir: dir, legacy: originals, assertCurrent: check, maxAttempts: 1,
        cachePartition: partition, cacheStore: snapshotStore(),
        extractor: createLegacyPersonaExtractor(createLlmJsonClient(api.runtime.llm), agentId),
      });
    }

    async function persona() {
      check();
      if (selected !== 'legacy' && selected !== 'profile') return;
      try {
        const loaded = await loadTimelinePersonaContractFromWorkspace(dir, {
          source: selected, assertCurrent: check,
          ...(selected === 'legacy' && { cachePartition: partition, cacheStore: snapshotStore() }),
        });
        check();
        return loaded;
      } catch {
        check();
        api.logger.warn('Optional character source unavailable. Continuing without profile details.');
        return;
      }
    }
    return { store, persona, importLegacy, partition, check, checkBinding };
  }
  return { scope, config, assertActive, binding };
}
