# Her · A private timeline for OpenClaw

**English** · [简体中文](README_ZH.md) · [Documentation](docs/README.md) · [Upgrade](docs/install.md)

<img src="assets/icon.png" alt="Her" width="80" height="80" align="right">

> “You were trying out that blue scarf. Did you keep it?”

An Agent can recall trying it on, giving it back, or deciding to return tomorrow. Every activity uses the same two tools. The Agent chooses what happens during a conversation. Her verifies the private session, records a snapshot and lets the Agent retrieve existing observations later. Quiet time creates no new entries, model calls or messages.

## Try it

Start a private owner WebChat. Use `/timeline` to inspect the current entry without generating anything. A new timeline can be empty. Once enabled, the Agent can decide what to record. Say “Try the indigo scarf, then give it back.” Ask later what happened. Ask an unrelated question and check that nothing was added just to fill a gap.

For unusually long entries, `/timeline` omits the duplicate summary first. If the scene alone cannot fit, it reports `display_too_large`. The stored record and the `timeline_resolve` tool retain every field.

| Tool | Contract |
| --- | --- |
| `timeline_resolve` | Read current or historical observations and the version. A short-lived reference can be shared with another trusted local reader in the same run. |
| `timeline_transition` | Provide `baseRevision` and a free-form `action`. Include only known details. An earlier observation stays historical. |

A fictional purchase has no effect on the outside world. The Agent can misread a story or a hypothetical. To keep a conversation read-only, deny `timeline_transition` through OpenClaw. See [model and privacy boundaries](docs/timeline-llm-runtime-boundary.md) and [examples](docs/timeline-consumption-protocol.md).

## Install from this checkout

Use OpenClaw `>=2026.12.21` and Node.js `>=24.22.1 <25 || >=26.12.1`. Back up your configuration, state and workspace before changing an existing installation. Review the source and the requested capabilities, then run from the repository root.

```sh
npm ci --ignore-scripts
npm run verify
npm pack --offline --ignore-scripts
openclaw plugins install ./stella-timeline-plugin-5.0.0.tgz --accept-capabilities
openclaw plugins enable stella-timeline-plugin
node bin/openclaw-timeline-doctor.mjs --workspace "$HOME/.openclaw/workspace"
```

Restart the Gateway and open a fresh private chat. Her works independently. It reads an optional public [profile](docs/PERSONA_PROFILE.md) by default. No per-Agent setup or separate Skill copy is required.

A UTF-8 profile may be up to 1 MiB. Put HTML comments on separate lines or after a complete value. The context considers the four most recently appended habits, keeping them in file order.

## Upgrading

v5 removes per-action prompts and the recording list. The `legacy` source uses the last explicitly imported valid snapshot. Review the [migration and rollback guide](docs/install.md).

v4 retires proactive greetings, automatic transcript extraction and generated reads. Stop old instances, inspect already scheduled deliveries and keep consent records intact. Setup removes only obsolete plugin options. It leaves host automations alone. Read the [migration notes](docs/proactive-greeting.md) before upgrading. The existing package ID preserves storage compatibility.

[Architecture](docs/architecture.md) · [Testing](docs/testing-guide.md) · [Changelog](CHANGELOG.md) · [License](LICENSE)
