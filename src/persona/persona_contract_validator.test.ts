import { emptyPersonaContract, hasPersonaConstraints } from './persona_contract';
import {
  normalizeCandidatePersonaContract,
  validateCandidatePersonaContractPayload,
  validatePersonaContract,
} from './persona_contract_validator';

describe('persona_contract_validator', () => {
  it.each([
    { schema_version: '0.1' }, { identity: null }, { soul: { values: 'quiet' } },
    { memory: { ...emptyPersonaContract().memory, long_term_habits: [false, { text: 'coffee' }] } },
    { scene: { ...emptyPersonaContract().scene, plausible_locations: [123] } },
  ])('rejects incomplete or damaged stored contracts %j without throwing', patch => {
    expect(validatePersonaContract({ ...emptyPersonaContract(), ...patch }).ok).toBe(false);
  });

  it('rejects out-of-domain model values and never coerces objects into persona text', () => {
    const payload = { schema_version: '1.0', soul: { closeness_preference: 'unknown' } };
    expect(validateCandidatePersonaContractPayload(payload).ok).toBe(false);
    const contract = normalizeCandidatePersonaContract({
      soul: { values: [false, 123, { text: 'x' }, ' thoughtful '] },
    });
    expect(contract.soul.values).toEqual(['thoughtful']);
    expect(validateCandidatePersonaContractPayload({ schema_version: '1.0', soul: { values: 'one' } }).ok).toBe(false);
  });

  it('recognizes every list section independently and never counts metadata as a constraint', () => {
    const empty = emptyPersonaContract();
    empty.rich = { display_name: 'Test' };
    expect(hasPersonaConstraints(empty)).toBe(false);
    for (const [section, fields] of Object.entries(empty)) {
      if (!fields || typeof fields !== 'object') continue;
      for (const [key, value] of Object.entries(fields)) {
        if (!Array.isArray(value)) continue;
        const payload = { schema_version: '1.0', [section]: { [key]: [' green tea '] } };
        expect(validateCandidatePersonaContractPayload(payload).ok).toBe(true);
        const normalized = normalizeCandidatePersonaContract(payload);
        expect(normalized).toMatchObject({ [section]: { [key]: ['green tea'] } });
        expect(hasPersonaConstraints(normalized)).toBe(true);
        expect(validatePersonaContract(normalized).ok).toBe(true);
      }
    }
  });

  it('accepts a minimal well-formed contract', () => {
    const contract = {
      ...emptyPersonaContract(),
      identity: {
        ...emptyPersonaContract().identity,
        home_city: 'Shanghai',
      },
      soul: {
        ...emptyPersonaContract().soul,
        temperament: 'reflective',
      },
    };

    const result = validatePersonaContract(contract);
    expect(result.ok).toBe(true);
    expect(result.issues).toEqual([]);
  });

  it('rejects temporal phrasing in stable persona fields', () => {
    const contract = normalizeCandidatePersonaContract({
      identity: { home_city: 'Shanghai' },
      memory: {
        long_term_preferences: ['she is currently at home'],
      },
    });

    const result = validatePersonaContract(contract);
    expect(result.ok).toBe(false);
    expect(result.issues.join(' ')).toContain('temporal wording');
  });

  it('rejects extractor payloads with missing schema_version or unknown fields', () => {
    const result = validateCandidatePersonaContractPayload({
      identity: { home_city: 'Shanghai', unsupported_field: 'x' },
    });

    expect(result.ok).toBe(false);
    expect(result.issues.join(' ')).toContain('schema_version');
    expect(result.issues.join(' ')).toContain('unknown field "identity.unsupported_field"');
  });

  it('accepts extractor payloads with optional request_id matching subagent correlation', () => {
    const result = validateCandidatePersonaContractPayload({
      schema_version: '1.0',
      request_id: 'timeline-persona-extract-1-1',
      identity: { home_city: 'Shanghai' },
    });

    expect(result.ok).toBe(true);
    expect(result.issues).toEqual([]);
  });

  it('rejects non-string or blank request_id when present', () => {
    const blank = validateCandidatePersonaContractPayload({
      schema_version: '1.0',
      request_id: '   ',
      identity: { home_city: 'Shanghai' },
    });
    expect(blank.ok).toBe(false);
    expect(blank.issues.join(' ')).toContain('request_id');

    const numeric = validateCandidatePersonaContractPayload({
      schema_version: '1.0',
      request_id: 123 as unknown as string,
      identity: { home_city: 'Shanghai' },
    });
    expect(numeric.ok).toBe(false);
    expect(numeric.issues.join(' ')).toContain('request_id');
  });

  it('preserves and validates v2.0 persona fields and recognizes them in hasPersonaConstraints', () => {
    const payload = {
      schema_version: '1.0',
      identity: { occupation_style: 'Independent editor' },
      soul: { aesthetic_bias: 'warm film photography', closeness_preference: 'proactive' },
      appearance: { appearance_priority: 'comfort-first minimal layers' },
    };
    expect(validateCandidatePersonaContractPayload(payload).ok).toBe(true);

    const normalized = normalizeCandidatePersonaContract(payload);
    expect(normalized.identity.occupation_style).toBe('Independent editor');
    expect(normalized.soul.aesthetic_bias).toBe('warm film photography');
    expect(normalized.soul.closeness_preference).toBe('proactive');
    expect(normalized.appearance.appearance_priority).toBe('comfort-first minimal layers');
    expect(validatePersonaContract(normalized).ok).toBe(true);
    expect(hasPersonaConstraints(normalized)).toBe(true);

    const rhythmOnly = emptyPersonaContract();
    rhythmOnly.world_rhythm_constraints = { sleep: { start: '01:00', end: '09:00' } };
    expect(hasPersonaConstraints(rhythmOnly)).toBe(true);

    const invalidCloseness = {
      ...emptyPersonaContract(),
      soul: { ...emptyPersonaContract().soul, closeness_preference: 'invalid' as unknown as 'proactive' },
    };
    expect(validatePersonaContract(invalidCloseness).ok).toBe(false);
  });
});
