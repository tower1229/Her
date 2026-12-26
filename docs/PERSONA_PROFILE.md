# PERSONA_PROFILE.md Specification (v3.0)

> Status: current (aligned with `Zhuang-Yan` `persona-plugin` v2.0.0 & `Her` v3.0)
> Goal: define the structured persona source parsed directly into Timeline's canonical `PersonaContractV1`.

---

## 1. Purpose & Discovery Order

`persona/PERSONA_PROFILE.md` is the primary stable persona source for Timeline. It describes durable traits, habits, rhythm, and scene constraints—never timestamped daily events.

Discovery order (exclusive):
1. `persona/PERSONA_PROFILE.md` — parsed deterministically with zero LLM calls, memoized by `(mtimeMs, size)`.
2. Legacy `SOUL.md` / `MEMORY.md` / `IDENTITY.md` — extracted via `api.runtime.llm.complete` (only outside hot prompt hooks) and cached in OpenClaw `openKeyedStoreV2` (`timeline-persona-cache-v3`).
3. Empty default contract.

---

## 2. Canonical `PersonaContractV1`

```ts
interface PersonaContractV1 {
  schema_version: '1.0';
  identity: {
    home_city?: string;
    home_country?: string;
    home_timezone?: string;
    living_style?: string;
    occupation_style?: string;
    base_environment?: string;
    common_zones: string[];
    routine_context: string[];
  };
  soul: {
    temperament?: string;
    emotional_style?: string;
    social_style?: string;
    cognitive_style?: string;
    aesthetic_bias?: string;
    closeness_preference?: 'reserved' | 'respectful' | 'proactive';
    values: string[];
  };
  memory: {
    long_term_habits: string[];
    long_term_preferences: string[];
    durable_commitments: string[];
    recurring_patterns: string[];
    important_non_temporal_facts: string[];
  };
  rhythm: {
    weekday_bias: string[];
    weekend_bias: string[];
    morning_bias: string[];
    afternoon_bias: string[];
    evening_bias: string[];
    late_night_bias: string[];
  };
  appearance: {
    default_home_style?: string;
    default_outing_style?: string;
    default_exercise_style?: string;
    appearance_priority?: string;
    change_triggers: string[];
    non_triggers: string[];
    style_constraints: string[];
  };
  scene: {
    plausible_locations: string[];
    plausible_activities: string[];
    rare_but_possible_scenes: string[];
    implausible_or_rare_locations: string[];
    implausible_or_rare_activities: string[];
  };
  constraints: {
    must: string[];
    should: string[];
    avoid: string[];
  };
  world_rhythm_constraints?: Record<
    string,
    { start: string; end: string } | { ranges: { start: string; end: string }[] }
  >;
  rich?: {
    persona_id?: string;
    primary_language?: string;
    display_name?: string;
    age?: string;
    gender?: string;
    mbti?: string;
    life_stage?: string;
    mobility_radius?: string;
    aesthetic_bias?: string;
    appearance_priority?: string;
  };
}
```

---

## 3. Managed Profile Fields (Zhuang-Yan Integration)

When managed by `Zhuang-Yan` (`persona-plugin`), `PERSONA_PROFILE.md` also includes managed metadata under `## Meta`:
- `revision`: monotonically increasing integer used for optimistic concurrency during Zhuang-Yan v2.0 controlled evolution (`after_tool_call` / `persona.effect.*`).
- `contract_digest` / `profile_digest`: integrity anchors maintained exclusively by `persona-plugin`.

Supported patchable domains updated via `timeline_transition` → `Zhuang-Yan v2.0` `after_tool_call` (`after_tool_call_v2`, see [tri-component-contract-v2.md](./tri-component-contract-v2.md)):
- `relocation`: `## Meta` → `home_city` / `home_country` / `home_timezone` (also projected to `IDENTITY.md`)
- `career_change`: `## Identity` → `occupation_style`
- `durable_rhythm_change`: `## Daily Rhythm Tendencies` → `world_rhythm_constraints` JSON object (overriding default `sleep` / `breakfast` / `lunch` / `dinner` / `work_or_study` / `exercise` / `errands` / `nightlife` windows in `world_rhythm.ts`)
- `appearance_style_shift`: `## Appearance Tendencies` (`default_home_style` / `default_outing_style` / `default_exercise_style` / `style_constraints`) & `## Soul` (`aesthetic_bias`)
- `living_environment_change`: `## Identity` (`base_environment` / `common_zones`) & `## Scene Anchors` (`plausible_locations`)
- `durable_habit_change`: `## Stable Memory` (`long_term_habits` / `durable_commitments` / `important_non_temporal_facts`) & `## Scene Anchors` (`plausible_activities`)

---

## 4. Minimal Example

```md
# PERSONA_PROFILE

## Meta
- schema_version: 1.0
- revision: 1
- home_city: Shanghai
- home_country: China
- home_timezone: Asia/Shanghai

## Identity
- living_style: home-centered
- occupation_style: Independent editor
- common_zones: [home study, nearby bookstore, neighborhood gym]

## Soul
- temperament: reflective
- emotional_style: gentle but steady
- values: [sincerity, calm]

## Daily Rhythm Tendencies
- weekday_bias: [focused mornings, quiet evenings]
- weekend_bias: [slower mornings, afternoon outings]
- world_rhythm_constraints: {"sleep":{"start":"00:30","end":"08:30"}}

## Appearance Tendencies
- default_home_style: loose knitwear
- default_outing_style: clean casual layers
- change_triggers: [exercise, bath, sleep, formal_outing]

## Scene Anchors
- plausible_locations: [home study, cafe, bookstore, park]
- plausible_activities: [reading, walking, organizing notes]

## Constraint Rules
- avoid: [claiming spontaneous late-night party scenes without evidence]
```
