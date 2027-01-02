import { emptyPersonaContract } from '../persona/persona_contract';
import type { TimelineEventStore } from '../storage/timeline_event_store';
import { timelineContext } from './prompt_context';

const empty = {
  readRevision: async () => 0, current: async () => undefined, async *events() {},
} as unknown as TimelineEventStore;

it('keeps high-priority facts and whole entries at the exact serialized prompt boundary', async () => {
  const persona = emptyPersonaContract();
  const read = async () => JSON.parse((await timelineContext(empty, Date.now(), persona))!.split('\n').at(-1)!);
  persona.identity.occupation_style = 'typesetter';
  persona.rhythm.weekday_bias = ['quiet mornings'];
  persona.memory.long_term_habits = ['a', 'b', 'c', 'd'].map(c => c.repeat(1000));
  persona.constraints.should = ['甲'];
  const padding = 4501 - JSON.stringify((await read()).tendencies).length;
  persona.constraints.should = ['甲'.repeat(padding)];
  const exact = await read();
  expect(JSON.stringify(exact.tendencies)).toHaveLength(4500);
  expect(exact.tendenciesLimited).toBeUndefined();

  persona.constraints.should[0] += '乙';
  const over = await read();
  expect(over.tendenciesLimited).toBe(true);
  expect(JSON.stringify(over.tendencies).length).toBeLessThanOrEqual(4500);
  expect(over.tendencies.occupation).toBe('typesetter');
  expect(over.tendencies.rhythm.weekday_bias).toEqual(['quiet mornings']);
  for (const item of over.tendencies.interests) expect(persona.memory.long_term_habits).toContain(item);
  for (const item of over.tendencies.constraints?.should ?? []) expect(persona.constraints.should).toContain(item);
});

it('prioritizes the four latest habits, keeps chronology and spends a tight budget on new items first', async () => {
  const persona = emptyPersonaContract();
  const read = async () => JSON.parse((await timelineContext(empty, Date.now(), persona))!.split('\n').at(-1)!);
  const habits = ['a', 'b', 'c', 'd', 'e'].map(letter => letter.repeat(995));
  persona.memory.long_term_habits = [...habits];
  persona.identity.routine_context = ['1', '2', '3', '4', '5'];
  const ordinary = await read();
  expect(ordinary.tendencies.interests).toEqual(habits.slice(1));
  expect(ordinary.tendencies.routine).toEqual(['1', '2', '3', '4']);
  expect(ordinary.tendenciesLimited).toBe(true);

  persona.rhythm.weekday_bias = ['早'.repeat(1000)];
  persona.constraints.should = ['晚'.repeat(1000)];
  const tight = await read();
  expect(tight.tendencies.interests).toEqual(habits.slice(-2));
  expect(JSON.stringify(tight.tendencies).length).toBeLessThanOrEqual(4500);
  expect(persona.memory.long_term_habits).toEqual(habits);
  persona.memory.long_term_habits.pop();
  expect((await read()).tendencies.interests).toEqual(habits.slice(2, 4));
});
