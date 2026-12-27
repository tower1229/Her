# Reading a persona profile in Her

[文档首页](README.md) · [接收偏好](protocols/interaction-preferences/v1/guide.zh-CN.md) · [Lifecycle and patches](tri-component-contract-v2.md) · [Example](#example-for-a-reader)

**中文速读**　`persona/PERSONA_PROFILE.md` 记录人物稳定事实。Her 优先读取它。文件缺失时才考虑旧资料，文件存在但无法读取或未通过校验时用默认值。用户希望如何被回应，请读 [USER 的公开协议](protocols/interaction-preferences/v1/openclaw.md)。当前场景见[时间线读取指南](timeline-consumption-protocol.md)。

## Which source is used

Her resolves the profile relative to the current agent's workspace. The timeline can run without any persona plugin. The contract below describes **Her's reader**. A managed writer can require more information before accepting a new profile.

| Condition | Result |
| --- | --- |
| A readable profile passes validation | Parse it locally. No legacy model call. Use its stable facts when building scenes. |
| The file exists but is empty, unreadable, the wrong file type, has an unsupported explicit schema version or fails contract validation | Use defaults. The presence of a managed file prevents falling through to legacy text. |
| No profile and some of `SOUL.md`, `MEMORY.md` or `IDENTITY.md` are present | Use a validated cached extraction when available. Only model-enabled paths can perform a new extraction. |
| No usable source | Use an empty contract. Unknown details stay unknown. |

The loader remembers a managed file by its path and `ino`, `mtimeNs`, `ctimeNs` and size. A changed signature triggers a fresh read. A legacy extraction is cached separately by agent, workspace, source content and the contract, extractor and validator versions. An invalid cache entry cannot supply a contract. On a cold cache, `/timeline`, prompt assembly, greeting checks, `read_only_fast` and structured transitions use local data or defaults.

Inspect `source_kind`, `cache_status`, `parse_warnings` and `validation_failures` in loader diagnostics. A malformed line or schedule can yield a warning while other valid fields remain usable. A source marked `persona_profile` alone does not guarantee that enough facts exist to constrain generation.

## File format

Use the eight level-two headings below. Use one `- key: value` per scalar, and indented list items or simple comma-separated bracket lists for collections. The parser also accepts a limited fenced key-value format. It is not a full YAML parser. Keep values stable and leave out relative times such as “today” or “last night”.

| Markdown heading | Text or metadata | Collections |
| --- | --- | --- |
| `Meta` | `schema_version` (use `1.0`), `home_city`, `home_country`, `home_timezone`, `persona_id`, `primary_language` | — |
| `Identity` | `living_style`, `occupation_style`, `base_environment`, `display_name`, `age`, `gender`, `mbti`, `life_stage`, `mobility_radius` | `common_zones`, `routine_context` |
| `Soul` | `temperament`, `emotional_style`, `social_style`, `cognitive_style`, `aesthetic_bias`, optional `closeness_preference` | `values` |
| `Stable Memory` | — | `long_term_habits`, `long_term_preferences`, `durable_commitments`, `recurring_patterns`, `important_non_temporal_facts` |
| `Daily Rhythm Tendencies` | Optional `world_rhythm_constraints` as one line of JSON | `weekday_bias`, `weekend_bias`, `morning_bias`, `afternoon_bias`, `evening_bias`, `late_night_bias` |
| `Appearance Tendencies` | `default_home_style`, `default_outing_style`, `default_exercise_style`, `appearance_priority` | `change_triggers`, `non_triggers`, `style_constraints` |
| `Scene Anchors` | — | `plausible_locations`, `plausible_activities`, `rare_but_possible_scenes`, `implausible_or_rare_locations`, `implausible_or_rare_activities` |
| `Constraint Rules` | — | `must`, `should`, `avoid` |

`PersonaContractV1` contains `schema_version: "1.0"` and seven sections named `identity`, `soul`, `memory`, `rhythm`, `appearance`, `scene` and `constraints`. The three home fields in Meta go into `identity`. Identity details such as the display name and age go into optional `rich` metadata, along with `persona_id`, `primary_language`, `aesthetic_bias` and `appearance_priority`. Missing collections become empty arrays.

Valid custom schedules become top-level `world_rhythm_constraints`. Use one `{start, end}` object or a `ranges` object with 1–3 local-time intervals per activity. Start and end must differ. See [allowed activities](tri-component-contract-v2.md#六类允许的补丁).

## Example for a reader

This small synthetic file exercises Her's parser. Do not replace a managed profile with it. A managed profile may also carry `revision` and `updated_at` under Meta. Those belong to the writer and are separate from the schema version.

```markdown
# PERSONA_PROFILE

## Meta
- schema_version: 1.0
- home_city: Hangzhou
- home_country: CN
- home_timezone: Asia/Shanghai
- primary_language: zh-CN

## Identity
- display_name: Lin
- occupation_style: Independent editor
- base_environment: Apartment with a small study
- common_zones:
  - home study
  - neighborhood bookstore

## Soul
- temperament: reflective
- values: [sincerity, patience]
- closeness_preference: respectful

## Stable Memory
- long_term_habits: [walking by the river]

## Daily Rhythm Tendencies
- weekday_bias: [focused mornings, quiet evenings]
- world_rhythm_constraints: {"sleep":{"start":"23:30","end":"07:00"}}

## Appearance Tendencies
- default_home_style: loose knitwear
- default_outing_style: casual layers
- change_triggers: [exercise, bath]

## Scene Anchors
- plausible_locations: [home study, bookstore, park]
- plausible_activities: [reading, walking]

## Constraint Rules
- avoid: [unsupported claims about shared experiences]
```

A reader should find `identity.home_city = Hangzhou`, two common zones, `rich.display_name = Lin` and a sleep window crossing midnight. The profile suggests that a walk is plausible. The [time-based view](timeline-consumption-protocol.md) tells you whether a walk has been recorded.

## Contact and ownership

The optional `Soul.closeness_preference` is a legacy hint. Her also recognizes an older value in Meta if the Soul key is absent. Only an absent USER file or an absent [preference block](protocols/interaction-preferences/v1/openclaw.md) permits a greeting to use this hint. An existing block without a usable closeness value means `respectful`. Unreadable USER data suppresses that check. Legacy text extraction never supplies contact distance. Consent, recipient checks and pauses remain separate.

Her reads the managed export. Zhuang-Yan owns writes and can project a confirmed change through [six patch domains](tri-component-contract-v2.md#六类允许的补丁). Editing USER changes preferences independently of the persona revision. Editing SOUL or MEMORY does not synchronize a managed profile.
