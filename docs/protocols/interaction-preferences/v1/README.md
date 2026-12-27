# Interaction Preferences v1

**Specification 1.0.0** · 2026-12-26 · [MIT-0](LICENSE) · [中文接入指南](guide.zh-CN.md)

A user can tell any application how they prefer to receive support. A questionnaire, editor or person supplies the data. Each consumer chooses the fields it understands and documents what they control. A chat assistant might use all five. A greeting service might use just three. Neither needs the other's code, account, storage or tools.

| I want to… | Start here |
| --- | --- |
| Set a preference in OpenClaw | [Edit a USER.md block](openclaw.md) |
| Build a producer | [JSON Schema](schema.json) · [Smallest input](examples/minimal.json) · [Complete input](examples/complete.json) |
| Build a consumer | [Reading rules](#reading-rules) · [Standalone adapter](examples/portable.mjs) |
| Check interoperability | [Run the examples](#try-it-offline) · [Conformance cases](conformance/cases.json) |

## A single preference

A person who wants space when they hesitate can set just one field.

```json
{"version":1,"closeness_preference":"reserved"}
```

An assistant could reply “Take your time.” A greeting service may use a longer quiet period **if contact is already permitted**. Neither action requires a personality profile. The data conveys no identity, consent, contact address, schedule, tool authority or approval to change a profile.

## Fields

Each field describes one aspect of the interaction. All values are exact lower-case strings. The middle value in a row is an option, never an implicit protocol default.

| Field | Options and meaning |
| --- | --- |
| `expressiveness` | `low` show care through a concrete detail · `medium` balance words and actions · `high` express appreciation directly |
| `pacing` | `slow` let the person finish · `medium` acknowledge and advance one point at a time · `fast` reach an actionable next step early |
| `closeness_preference` | `reserved` give space · `respectful` check for receptivity · `proactive` offer a low-pressure invitation and stop on refusal |
| `emotional_intensity_tolerance` | `low` stay calm · `medium` allow moderate emphasis · `high` allow strong resonance |
| `first_need_when_distressed` | `emotion_first` acknowledge feelings · `clarity_first` distinguish facts from interpretation · `mixed` briefly do both |

**Apply constraints together.** A high level of expression with low intensity allows direct, quiet appreciation. Fast pacing with `emotion_first` calls for a brief acknowledgment before a next step. Intensity sets a ceiling. Pacing describes conversational progress, independent of speaking speed or contact frequency. The first need applies when a new difficulty arises. Continue from the latest request on later turns.

Respect host policy, audience, opt-outs, temporary pauses and explicit boundaries first. The person's current request overrides the relevant defaults for this interaction. A single request does not rewrite durable preferences. Keep the dimensions separate.

## Writing rules

1. Send one UTF-8 JSON object. Include numeric `version: 1` and at least one known field. Validate against the [2020-12 schema](schema.json).
2. Reject duplicate member names before a parser can erase them. A schema validator alone cannot detect overwritten keys. Reject invalid known values. Unknown extension keys are allowed.
3. Write preferences only. Keep history, free-form instructions, names, routing and permissions out of this record. Select one authorized writer when several providers are present.

## Reading rules

Resolve one trusted source for the current user. If the audience or permission cannot be verified, stop before reading. Never merge providers, users or versions automatically.

| Input | Consumer behavior |
| --- | --- |
| Malformed JSON, non-object, missing, repeated or unsupported version | Discard the document |
| Repeated known field | Discard every occurrence of that field |
| Invalid value or unknown key | Ignore it and retain independent valid fields |
| Missing or unusable option | Keep the consumer's local behavior |
| Missing source, invalid content or read failure | Keep these outcomes distinct. Apply the host binding's fallback and safety rules |

Map validated enums to actions you control. Do not interpolate unvalidated values into prompts. Diagnostics may identify categories and known field names. Omit raw text, values, unknown keys and paths.

A host may store this object in its own user-scoped settings. [OpenClaw](openclaw.md) maps it to one existing list in `USER.md`. That binding alone permits the version to be omitted.

## Try it offline

Use Node.js 24+ in this directory. The examples require no plugin, package installation, workspace, model or network.

```sh
node examples/verify.mjs
```

The [check](examples/verify.mjs) reads the nine JSON cases and round-trips the [minimal](examples/minimal.md), [partial](examples/partial.md) and [complete](examples/complete.md) blocks. It also checks the pinned files. Run this second example to print a block without editing a workspace.

```sh
node --input-type=module -e "import { toBlock } from './examples/portable.mjs'; import { readFileSync } from 'node:fs'; console.log(toBlock(readFileSync('examples/minimal.json','utf8')))"
```

```markdown
- Support reception mode:
  - closeness_preference: reserved
```

Use [`readJson(text)`](examples/portable.mjs) for the usable field map and a separate `writable` flag. `toBlock(text)` accepts strict producer input and omits extensions. `fromBlock(text)` reverses only an isolated canonical block emitted by the example, in any field order. A full workspace reader must additionally implement [discovery and safety checks](openclaw.md).

## Conformance and versioning

The [31 cases](conformance/cases.json) preserve input as text so duplicate names remain visible. Compare `expected` with the decoded map restricted to your supported fields. That map excludes `version`. `writeValid` indicates producer validity before local requirements. `diagnostic` describes the expected category. Tolerant readers accept `noncanonical`.

| Cases | What to verify |
| --- | --- |
| C01–C02 | Complete and partial data, Markdown line endings, version and permitted variations |
| C03–C05 | Bad values, duplicates, unsupported versions, empty or unknown-only input |
| C06 | Ignore examples and stop at the end of a real block |
| C07–C08 | Host fallback, untrusted audience, access failures and untrusted text |

Test every format you implement. For `workspace` cases, `input: null` represents a host condition. Contact outcomes apply only to the OpenClaw greeting binding. The portable check does not exercise the host.

[Zhuang-Yan](https://github.com/tower1229/Zhuang-Yan) maintains `docs/protocols/interaction-preferences/v1/`. Her ships a fixed offline copy. **1.0.0** defines the five dimensions, OpenClaw mapping and C01–C08. Pin the [file checksums](SHA256SUMS.txt) and examples together. Checksums cover UTF-8 text with LF line endings. They detect drift and do not establish authorship. Compatible additions must be ignorable. Changing a meaning or replacing the format requires a new major version.
