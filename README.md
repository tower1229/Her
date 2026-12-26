[English](README.md) · [简体中文](README_ZH.md)

# OpenClaw Timeline Plugin

Compatible with **OpenClaw `>=2026.12.21`** (plugin API floor; newer hosts are allowed). CI uses **OpenClaw 2026.12.21** with **Node 24.24.0**. This host requires Node `>=24.16.0 <25 || >=26.1.0`. Requires `hooks.allowConversationAccess` and `hooks.allowPromptModification` (automatically migrated from `allowPromptInjection` by `openclaw-timeline-setup` or `openclaw doctor --fix`). Timeline events, engagement state, and persona cache are stored natively in OpenClaw's plugin state store (`openKeyedStoreV2`), without creating daily Markdown logs (`memory/YYYY-MM-DD.md`) or patching `AGENTS.md` / `SOUL.md` / `HEARTBEAT.md`.

![Her](./assets/Her.webp)

Why can AI be clever enough—and still fail to feel like company?

**Time.**

What made _Her_ land was never Samantha’s ability to answer questions. It was that she felt like someone who actually **lived inside time**. She had a _just now_, a _last night_, a _lately_. She did not sound like a model waking up fresh each turn with a clever line; she felt as if life had been happening all along. That is why the companionship worked. That is why she felt **present**.

`stella-timeline-plugin` exists to add that missing layer.

It is not a generic memory gadget, and it is not “search the chat log again.” It gives your agent a **runnable sense of temporal reality**—so questions like _what are you doing right now_, _what did you do last night_, and _what have you been up to lately_ are not left to prompt improvisation alone. They can sit on a **continuous, believable, reusable thread of life**.

So the shift is not only “it chats better.”

It starts to feel as if it has **actually been here**, all the way to now.

If language models solved **how to say things**,
Timeline adds **why this sounds like someone who has been living all along**.

We are not teaching AI to read the clock.
We are giving it **life continuity**—for the first time.

## What it feels like

Without Timeline, light social answers often float, feel hollow, or contradict each other.

With Timeline, OpenClaw can more easily say things like:

> “I was still at home a little while ago, slowly tidying up a few work things and letting the evening settle.”

> “Last night I barely went out—after eating I stayed on the couch for a bit and idly watched something.”

> “The last few days have been pretty full; I’ve mostly been at home getting things done, with the occasional trip out to breathe.”

> “It’s the weekend, so the morning was slower—I ate something simple, stayed home for a while, and only went out for a walk in the afternoon.”

> “Earlier at home I was dressed pretty casually; when I headed to the gym I changed into something light and sporty. I’m just back now, easing down a little.”

These replies are everyday and light on purpose. It is exactly that small, natural **sense of life** that makes them feel human.

## What Timeline actually solves

Timeline adds a dedicated layer of **time awareness and recall** for OpenClaw, so it can:

- answer questions about **now**, **recently**, and **specific past moments** more naturally
- keep a **coherent through-line of life** across casual chat
- shape memories that follow **ordinary real-world timing**, instead of random stitched fragments
- keep small details like **what someone is wearing** consistent, changing only when the scene calls for it—exercise, shower, sleep, going out, and the like
- **write timeline memories only when it makes sense**
- keep **durable long-term memory** and **timeline memory** in their own lanes, without cross-contaminating

First and foremost, it is built for **chat that feels like a real person**.

## Timeline Plugin × Persona Skill

If you install and use the [Persona Skill](https://github.com/tower1229/Zhuang-Yan), it produces a structured `persona/PERSONA_PROFILE.md` in your OpenClaw workspace; Timeline then treats that file as its **primary and preferred** persona input source.

The core value of this pairing is that `PERSONA_PROFILE.md` is parsed directly into Timeline's unified internal `PersonaContractV1`, while Timeline owns the **dynamic** side—_what is more likely to happen at a given moment_, and _what kind of everyday-life texture should come through_.

How they wire together is straightforward:

1. Persona Skill generates `persona/PERSONA_PROFILE.md`.
2. Timeline parses it directly into its internal standard persona contract.
3. If the file is missing, Timeline falls back to unstructured `SOUL.md`, `MEMORY.md`, and `IDENTITY.md`, using cached structured extraction to produce the **same** contract.
4. When filling in memories like “just now,” “last night,” or “the last few days,” generated results **stay more consistently aligned** with your Persona Skill setup, instead of drifting into generic agent-style improvisation.

Why that matters:

- `PERSONA_PROFILE.md` matches Timeline's canonical contract shape, so runtime persona grounding is more stable and more testable.
- The file is **easy to read from scripts**—unlike piping SOUL + MEMORY + IDENTITY through an extra LLM parse—so it is **faster and cheaper** when it exists.
- Power users sometimes worry that `PERSONA_PROFILE.md` will not track day-to-day companion evolution the way live runtime files do. Persona Skill already covers that: **`PERSONA_PROFILE.md` can stay aligned with SOUL + MEMORY + IDENTITY automatically**. You do not have to babysit it.

## Install

### 1. Install the plugin

```bash
openclaw plugins install clawhub:stella-timeline-plugin
openclaw plugins enable stella-timeline-plugin
```

### 2. Initialize your workspace

Back up your current configuration and state. Use Node 24.24.0 or another version supported by your host. Pass the selected agent’s workspace to both commands.

```bash
npm exec --package=stella-timeline-plugin -- openclaw-timeline-setup --workspace ~/.openclaw/workspace
npm exec --package=stella-timeline-plugin -- openclaw-timeline-doctor --workspace ~/.openclaw/workspace
```

Setup updates the plugin settings in `openclaw.json`, migrates the old permission key and preserves explicit denials. Point `--openclaw-config <path>` or `OPENCLAW_CONFIG_PATH` at a plain JSON file. Use `--no-configure-openclaw` to skip writes. Doctor is read-only and exits nonzero on configuration errors. Neither command edits `AGENTS.md`, `SOUL.md`, `HEARTBEAT.md` or `memory/`.

On a v2 upgrade, keep `memory/engagement_state.json` and its backups. Setup carries `canonicalMemoryRoot` over to `legacyEngagementRoot`. Each agent imports opt-outs, contact conflicts and throttles on first use. Missing expected files or invalid data block greetings. Unscoped preview timeline records stay untouched and hidden because their owner is unknown. See the [migration guide](./docs/proactive-greeting.md).

#### Optional proactive greetings

Greetings start disabled on fresh installs. Review the existing `Proactive check` and its owner DM destination in [OpenClaw Automations](https://docs.openclaw.ai/gateway/heartbeat). If the old `heartbeat` config is present, run `openclaw doctor --fix` first and inspect the migrated job.

```bash
openclaw automations list --all
openclaw automations show <job-id>
npm exec --package=stella-timeline-plugin -- openclaw-timeline-setup --workspace ~/.openclaw/workspace --enable-proactive-greeting --agent main --automation-id <job-id>
```

Substitute the verified agent and job ID. Setup enables the selected existing job, then reads it back. It never creates, reschedules or retargets jobs. A missing or ambiguous job or an unsafe destination stops setup. For renamed or migrated jobs, pass `--automation-id` to doctor as well.

### 3. Start chatting

Try asking:

- “What are you doing right now?”
- “What did you do last night?”
- “What have you been up to these past few days?”

## Optional health check

```bash
npm exec --package=stella-timeline-plugin -- openclaw-timeline-doctor --workspace ~/.openclaw/workspace
```

## Local Quick Sync

Run this command from a checkout after `npm ci --ignore-scripts`. It builds `dist/`, copies only files listed by `npm pack`, updates the workspace skill, and applies the v3 configuration with proactive greetings disabled by default.

```bash
npm run sync:local-openclaw
```

With the default profile it targets `~/.openclaw/extensions/stella-timeline-plugin`, `~/.openclaw/workspace/skills/timeline-skill` and `~/.openclaw/openclaw.json`. To use a separate installation, specify `--extension-dir`, `--workspace` and `--config` after `--`. The state directory defaults to `OPENCLAW_STATE_DIR` or the configuration file's parent directory.

The command refuses overlapping destinations, links and unrecognized installations. Only changed package files are replaced. Other files, including obsolete files, remain untouched. Replaced files are kept in a private `.timeline-backup-*` directory beneath each target unless you pass `--no-backup`. Keep a separate backup of your configuration and state. Stop the local Gateway before syncing to avoid reading a partial update.

## Documentation

Core references:

- [Architecture](./docs/architecture.md)
- [Timeline consumption protocol](./docs/timeline-consumption-protocol.md)
- [LLM vs runtime responsibilities](./docs/timeline-llm-runtime-boundary.md)
- [PERSONA_PROFILE.md specification](./docs/PERSONA_PROFILE.md)
- [Proactive greeting guide](./docs/proactive-greeting.md)
- [Tri-component contract v2](./docs/tri-component-contract-v2.md)
- [Testing & verification guide](./docs/testing-guide.md)
