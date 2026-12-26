import { createInMemoryKeyedStoreV2 } from '../storage/keyed_store_adapter';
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
