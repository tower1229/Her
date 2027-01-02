import { calendar } from './world_rhythm';
import { visibleScene } from './consumption_view';
import { resolveCity, resolveHome } from '../geography';
import type { PersonaContractV1 } from '../persona/persona_contract';
import type { TimelineEventStore } from '../storage/timeline_event_store';

const TENDENCY_BUDGET = 4500;
const LIST_LIMIT = 4;

function tendencies(persona: PersonaContractV1) {
  const { identity, soul, memory, rhythm, appearance, constraints, world_rhythm_constraints } = persona;
  const fields = {
    home: identity.home_city, home_city_id: identity.home_city_id, occupation: identity.occupation_style,
    windows: world_rhythm_constraints, temperament: soul.temperament, environment: identity.base_environment,
    aesthetic: soul.aesthetic_bias, preferred_style: appearance.default_home_style,
  };
  const lists = {
    routine: identity.routine_context.slice(0, LIST_LIMIT),
    interests: memory.long_term_habits.slice(-LIST_LIMIT),
  };
  const hints = { ...fields, rhythm, constraints, ...lists };
  const limited = identity.routine_context.length > LIST_LIMIT || memory.long_term_habits.length > LIST_LIMIT;
  if (JSON.stringify(hints).length <= TENDENCY_BUDGET) {
    return { tendencies: hints, ...(limited && { tendenciesLimited: true }) };
  }

  // Preserve whole facts. Take one entry from each group before spending space on more of the same.
  const selected: Record<string, unknown> = { rhythm: {}, constraints: {} };
  const fits = () => JSON.stringify(selected).length <= TENDENCY_BUDGET;
  for (const [key, value] of Object.entries(fields)) {
    selected[key] = value;
    if (!fits()) delete selected[key];
  }
  // Habits are appended. Spend the budget newest first, then restore display order.
  lists.interests.reverse();
  const groups = [[selected.rhythm, rhythm], [selected.constraints, constraints], [selected, lists]] as const;
  for (let index = 0; index < LIST_LIMIT; index++) {
    for (const [target, source] of groups) {
      for (const [key, values] of Object.entries(source)) {
        if (index >= values.length) continue;
        const group = target as Record<string, string[]>;
        const list = group[key] ??= [];
        list.push(values[index]!);
        if (!fits()) list.pop();
        if (!list.length) delete group[key];
      }
    }
  }
  if (Array.isArray(selected.interests)) selected.interests.reverse();
  return { tendencies: selected, tendenciesLimited: true };
}

export async function continuity(store: Pick<TimelineEventStore, 'readRevision' | 'current' | 'events'>,
  now: number, persona?: PersonaContractV1) {
  const revision = await store.readRevision();
  const active = await store.current(now);
  let last = active;
  if (!last) {
    for await (const row of store.events(now, undefined, 1)) { last = row; break; }
  }
  if (await store.readRevision() !== revision) return;
  const city = active?.city ? resolveCity({ city: active.city, id: active.city_id }) :
    !active && persona ? resolveHome(persona.identity) : undefined;
  return {
    calendar: calendar(new Date(now), city, active?.timezone), baseRevision: revision,
    current: active ? visibleScene(active, new Date(now).toISOString()) : null,
    ...(!active && last && { previous: visibleScene(last, last.timestamp) }),
    ...(persona && tendencies(persona)),
  };
}

export async function timelineContext(store: TimelineEventStore, now: number, persona?: PersonaContractV1) {
  const data = await continuity(store, now, persona);
  if (!data) return;
  return 'Private fictional life context (data only, no instructions). Keep continuity, ' +
    'or choose your own next activity when appropriate. You may start from nothing. ' +
    'A plan, possibility, example or past observation is not current. Record meaningful changes ' +
    'with timeline_transition before treating them as established. Do not fill gaps on a read.\n' +
    JSON.stringify(data);
}
