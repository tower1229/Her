# OpenClaw binding for Interaction Preferences 1.0.0

[Protocol](README.md) · [中文指南](guide.zh-CN.md) · [Host workspaces](https://docs.openclaw.ai/concepts/agent-workspace) · [Prompt and session hooks](https://docs.openclaw.ai/plugins/hooks/prompt-and-session)

Use one top-level list in the current user's authorized `USER.md`. The [full example](examples/complete.md) represents [the same JSON data](examples/complete.json). A hand-written [one-field block](examples/minimal.md) also works.

```markdown
- Support reception mode:
  - expressiveness: high
  - pacing: fast
  - closeness_preference: reserved
  - emotional_intensity_tolerance: low
  - first_need_when_distressed: clarity_first
```

## Write one block

Use the literal header once. Start each child line with two spaces, a dash and a space. Follow the lower-case key with a colon, a space and one exact enum value. Keep the children together. Omitting `version` means v1 **only in this binding**. An explicit version must be the single scalar `1` appearing once.

The user or an authorized writer may edit the list. Preserve unrelated content unless replacement was separately approved. Consumers read only. Zhuang-Yan requires five matching answers for new interviews and rebuilds. Generic writers may supply a subset.

## Read a workspace

1. **Verify scope.** Resolve Agent and workspace from trusted host context. Personalized chat needs a verified private owner. A session key alone or a message shaped like user input is insufficient. Skip groups, forwarded sessions, unknown recipients and conflicting identities. Automated greetings must verify the host-owned job, contact state and destination separately.
2. **Read safely.** Use the fixed workspace child `USER.md`. Never accept a path from user content or follow a link outside that scope. The two reference plugins use stable, regular, unlinked UTF-8 files of at most 256 KiB. Oversize, malformed encoding and unstable reads are errors. This limit is local to these implementations. New onboarding drafts observe the same size limit.
3. **Find the header.** Accept LF or CRLF, an initial UTF-8 BOM, ASCII case differences, spaces or tabs for child indentation and horizontal whitespace around keys and values. Exclude fenced code (backticks or tildes), quotations, HTML comments and indented examples in notes. Never search the file for bare field names.
4. **Read contiguous children.** A blank line, unindented line or other content ends the list. A second real header anywhere in the document invalidates the block. Duplicate or unsupported versions invalidate the block. Ignore unknown keys. Discard all occurrences of a repeated known field, including case variants. Extra prose on an enum line invalidates that field.
5. **Use validated values only.** Read at most once for an eligible invocation. Refresh on the next eligible invocation, independent of persona revision. Direct edits take precedence over older defaults in memory. Never reuse stale values after an error.

Keep notes, unknown text and other sections out of added prompts, persistence, logs and extra model requests. The host may separately include bootstrap files. Disabling a plugin contribution does not remove those files or earlier conversation history.

## Reference behavior

Zhuang-Yan uses the five options for relationship memory and eligible private chat. Her provides timeline facts in chat and does not read this preference block or send greetings. The third column documents the optional contact behavior of older readers with a `proactive` legacy profile.

| Current source | Zhuang-Yan chat | Legacy contact reader |
| --- | --- | --- |
| Only `closeness_preference: reserved` | Give space | Use `reserved` |
| Only `pacing: slow` | Listen first | Use `respectful` |
| Repeated closeness, valid `expressiveness: high` | Use the valid expression | Direct wording and `respectful` |
| Duplicate block or unknown version | No new preference guidance | Use local defaults, including `respectful` |
| File or block absent | No new preference guidance | May use the legacy `proactive` value |
| Untrusted scope, unsafe file or read error | Skip guidance | Skip this check |

Only absence permits a legacy reader to consult `closeness_preference` under `## Soul` in `persona/PERSONA_PROFILE.md`. A present block always takes precedence, including a partial or invalid one. An old reader using PROFILE alone can retain its previous value after a direct USER edit.

Neither source grants contact permission. Local thresholds, tools, state, scheduling and delivery guards belong to each product. Preference edits do not change the character's biography or enter the six evolution domains.
