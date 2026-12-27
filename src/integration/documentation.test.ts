import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import * as path from 'node:path';
import { effectiveCloseness, parseInteractionPreferences } from '../engagement/interaction_preferences';
import type { TimelineEventV3 } from '../lib/types';
import { emptyPersonaContract } from '../persona/persona_contract';
import { buildPersonaContractFromProfile } from '../persona/build_persona_contract_from_profile';
import { validatePersonaContract } from '../persona/persona_contract_validator';
import { computePatchDigest, normalizePersonaPatchV1, PERSONA_EFFECT_PROTOCOL } from '../persona/persona_effect_exchange';
import { parsePersonaProfileMarkdown } from '../persona/read_persona_profile';
import { extractPersonaLifecycleEvent } from '../runtime/persona_lifecycle_hook';
import { TimelineEventStore } from '../storage/timeline_event_store';
import { createInMemoryKeyedStoreV2 } from '../testing/in_memory_keyed_store';
import { timelineResolve } from '../tools/timeline_resolve';
import { timelineTransition } from '../tools/timeline_transition';

const protocol = 'docs/protocols/interaction-preferences/v1/';
const read = (file: string) => readFileSync(path.join(__dirname, '../..', file), 'utf8').replace(/\r\n/g, '\n');

// Parse data examples only. Markdown is never evaluated as executable code.
function examples(file: string, language: string): string[] {
  return [...read(file).matchAll(/^```(\w+)\n([\s\S]*?)^```/gm)]
    .filter(match => match[1] === language)
    .map(match => match[2] ?? '');
}

describe('shipped documentation', () => {
  it('pins the reviewed v1 snapshot and accepts each quick start without a sibling repository', () => {
    const digest = createHash('sha256').update(read(protocol + 'SHA256SUMS.txt')).digest('hex');
    expect(digest).toBe('26448f91a8626630bb8d8483c1ab759a873edbfe4d773ce85eea4593318bf4a7');
    const minimal = read(protocol + 'examples/minimal.md');
    for (const file of ['README.md', 'README_ZH.md', protocol + 'guide.zh-CN.md']) {
      expect(examples(file, 'markdown')).toContain(minimal);
    }
    const block = parseInteractionPreferences(minimal);
    expect(effectiveCloseness(block, 'proactive')).toBe('reserved');
    const [greeting] = examples('docs/proactive-greeting.md', 'markdown');
    expect(parseInteractionPreferences(greeting ?? '').preferences).toEqual({
      expressiveness: 'high', closeness_preference: 'reserved', emotional_intensity_tolerance: 'low',
    });
  });

  it('reads the eight profile sections, including the overnight schedule', () => {
    const [markdown] = examples('docs/PERSONA_PROFILE.md', 'markdown');
    const profile = parsePersonaProfileMarkdown(markdown ?? '');
    expect(Object.keys(profile.sections)).toHaveLength(8);
    const warnings = [...profile.parse_warnings];
    const contract = buildPersonaContractFromProfile(profile, warnings);
    expect(warnings).toEqual([]);
    expect(validatePersonaContract(contract).issues).toEqual([]);
    expect(contract.identity.home_city).toBe('Hangzhou');
    expect(contract.identity.common_zones).toHaveLength(2);
    expect(contract.rich?.display_name).toBe('Lin');
    expect(contract.world_rhythm_constraints?.sleep).toEqual({ start: '23:30', end: '07:00' });
  });

  it('replays the documented walk on an empty timeline without a model', async () => {
    const [input, view] = examples('docs/timeline-consumption-protocol.md', 'json').map(text => JSON.parse(text));
    const store = new TimelineEventStore(createInMemoryKeyedStoreV2<TimelineEventV3>());
    const at = (time: string) => ({
      store,
      workspaceDir: '/ws',
      currentTime: async () => ({ now: '2026-12-25T' + time + ':00+08:00', timezone: 'Asia/Shanghai' }),
      personaContext: async () => ({ contract: emptyPersonaContract(), should_constrain_generation: false }),
    });
    async function inspect(time: string) {
      const response = await timelineResolve({ mode: 'read_only_fast' }, at(time));
      expect(response.ok).toBe(true);
      expect(response.resolution_summary).toMatchObject({ llm_calls: 0, writes_attempted: 0, writes_succeeded: 0 });
      return response.result?.consumption;
    }
    const before = await inspect('14:19');
    expect(before?.fact.status).toBe('empty');
    expect(before?.scene).toBeUndefined();
    const written = await timelineTransition(input, at('14:20'));
    expect(written.ok).toBe(true);
    expect(written.llm_calls).toBe(0);
    expect(written.transition?.event_id).toBeTruthy();
    const active = await inspect('14:35');
    expect(active).toMatchObject(view);
    expect(active?.scene?.event_id).toBe(written.transition?.event_id);
    const after = await inspect('15:05');
    expect(after?.fact.status).toBe('empty');
    expect(after?.scene).toBeUndefined();
  });

  it('accepts the lifecycle example without extra fields and reproduces the published patch digest', () => {
    const file = 'docs/tri-component-contract-v2.md';
    const [result, effect, rhythm] = examples(file, 'json').map(text => JSON.parse(text));
    const lifecycle = extractPersonaLifecycleEvent({ details: result });
    expect(lifecycle?.action).toBe('initialized');
    expect(lifecycle).toStrictEqual(result.lifecycle_event);
    expect(effect.protocol).toBe(PERSONA_EFFECT_PROTOCOL);
    const patch = normalizePersonaPatchV1(effect.patch);
    if (!patch) throw new Error('Invalid relocation example');
    expect(patch).toStrictEqual(effect.patch);
    expect(computePatchDigest(patch)).toBe(effect.patch_digest);
    const [canonical] = examples(file, 'text');
    if (!canonical) throw new Error('Missing canonical patch');
    expect(JSON.parse(canonical)).toStrictEqual(patch);
    expect('sha256:' + createHash('sha256').update(canonical.trimEnd()).digest('hex')).toBe(effect.patch_digest);
    expect(rhythm.type).toBe('durable_rhythm_change');
    expect(normalizePersonaPatchV1(rhythm)).toStrictEqual(rhythm);
  });
});
