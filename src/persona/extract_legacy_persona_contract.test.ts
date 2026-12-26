import { createInMemoryKeyedStoreV2 } from '../testing/in_memory_keyed_store';
import {
  extractLegacyPersonaContract,
  LegacyPersonaContractExtractor,
  PersonaCacheRecord,
} from './extract_legacy_persona_contract';

describe('extractLegacyPersonaContract v3 with openKeyedStoreV2 cache (TC-10.2)', () => {
  const legacy = {
    soul: '温柔、克制、重承诺。',
    memory: '喜欢在安静书房阅读。',
    identity: '名字：小禾，住在上海。',
    found: { soul: true, memory: true, identity: true },
  };

  it('reports cache failures while retaining the validated in-memory contract', async () => {
    const cacheStore = createInMemoryKeyedStoreV2<PersonaCacheRecord>();
    jest.spyOn(cacheStore, 'lookup').mockRejectedValue(new Error('sensitive lookup'));
    jest.spyOn(cacheStore, 'register').mockRejectedValue(new Error('sensitive write'));
    const extractor = {
      extractorVersion: 'v3', modelId: 'host-default',
      run: async () => ({ schema_version: '1.0', identity: { home_city: 'Kyoto' } }),
    };
    const result = await extractLegacyPersonaContract({ workspaceDir: '/ws', legacy, cacheStore, extractor });
    expect(result.contract.identity.home_city).toBe('Kyoto');
    expect(result.trace).toMatchObject({
      cache_status: 'write_failed', extraction_attempts: 1,
      parse_warnings: ['persona_cache_read_failed', 'persona_cache_write_failed'],
    });
    expect(JSON.stringify(result)).not.toContain('sensitive');
  });

  it('bounds attempts and keeps raw provider diagnostics out of model feedback', async () => {
    const run = jest.fn().mockRejectedValue(new Error('private provider exception'));
    const result = await extractLegacyPersonaContract({
      workspaceDir: '/ws', legacy, maxAttempts: Infinity,
      extractor: { extractorVersion: 'v3', modelId: 'host-default', run },
    });
    expect(run).toHaveBeenCalledTimes(2);
    expect(result.trace).toMatchObject({ source_kind: 'defaults_only', extraction_attempts: 2 });
    expect(JSON.stringify([result.trace, run.mock.calls])).not.toContain('private provider exception');
  });

  it('replaces a damaged cached contract and reuses the repaired record', async () => {
    const cacheStore = createInMemoryKeyedStoreV2<PersonaCacheRecord>();
    const run = jest.fn(async () => ({ schema_version: '1.0', identity: { home_city: 'Shanghai' } }));
    const options = { workspaceDir: '/ws', legacy, cacheStore, extractor: { extractorVersion: 'v3', modelId: 'host-default', run } };
    await extractLegacyPersonaContract(options);
    const [entry] = await cacheStore.entries();
    if (!entry) throw new Error('Expected a cached contract');
    const damaged = structuredClone(entry.value);
    Object.assign(damaged.contract.scene, { plausible_locations: [{ text: 'invalid cache value' }] });
    await cacheStore.register(entry.key, damaged);

    const repaired = await extractLegacyPersonaContract(options);
    expect(repaired.trace.cache_status).toBe('written');
    expect(repaired.contract.scene.plausible_locations).toEqual([]);
    expect(JSON.stringify(repaired)).not.toContain('invalid cache value');
    const next = await extractLegacyPersonaContract(options);
    expect(next.trace.cache_status).toBe('hit');
    expect(run).toHaveBeenCalledTimes(2);
  });

  it('caches validated legacy extraction in KeyedStoreV2 and hits cache on second run', async () => {
    const cacheStore = createInMemoryKeyedStoreV2<PersonaCacheRecord>();
    const run = jest.fn(async () => ({
      schema_version: '1.0',
      identity: { home_city: 'Shanghai', common_zones: ['home study'], routine_context: [] },
      soul: { temperament: 'gentle', values: ['sincerity'] },
      memory: { long_term_habits: ['reading'], long_term_preferences: [], durable_commitments: [], recurring_patterns: [], important_non_temporal_facts: [] },
      rhythm: { weekday_bias: [], weekend_bias: [], morning_bias: [], afternoon_bias: [], evening_bias: [], late_night_bias: [] },
      appearance: { default_home_style: 'loose knitwear', change_triggers: [], non_triggers: [], style_constraints: [] },
      scene: { plausible_locations: ['home study'], plausible_activities: ['reading'], rare_but_possible_scenes: [], implausible_or_rare_locations: [], implausible_or_rare_activities: [] },
      constraints: { must: [], should: [], avoid: [] },
    }));
    const extractor: LegacyPersonaContractExtractor = { extractorVersion: 'v3', modelId: 'host-default', run };

    const first = await extractLegacyPersonaContract({ workspaceDir: '/tmp/ws', legacy, extractor, cacheStore });
    expect(first.trace.cache_status).toBe('written');
    expect(first.contract.identity.home_city).toBe('Shanghai');
    expect(run).toHaveBeenCalledTimes(1);

    const second = await extractLegacyPersonaContract({ workspaceDir: '/tmp/ws', legacy, extractor, cacheStore });
    expect(second.trace.cache_status).toBe('hit');
    expect(second.contract.identity.home_city).toBe('Shanghai');
    expect(run).toHaveBeenCalledTimes(1);
  });
});
