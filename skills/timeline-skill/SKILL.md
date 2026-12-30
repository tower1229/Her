---
name: timeline-skill
description: Use the OpenClaw timeline for current scenes, recent activities, older recollections, visual context and explicit changes. Requires stella-timeline-plugin v3 on OpenClaw >=2026.12.21.
metadata:
  openclaw:
    emoji: "🕰️"
---

# Timeline Skill

## Answer the current request

- Keep location, activity, outfit and lighting in the background for greetings and unrelated tasks. Do not volunteer a scene report.
- For questions about now or recent events, use relevant details from `[TIMELINE_V3_CONTEXT]` when present. The lookback defaults to 72 hours and is configurable. An active instant or ongoing activity can include `[TIMELINE_ACTIVE_SCENE]`. Never expose internal tags or tool names.
- Keep the agent's scenes separate from the user's experiences. A likely routine or generated description cannot establish a shared memory.

## Choose a tool only when needed

- Use `timeline_resolve` with `mode: "read_only_fast"` for an existing active scene without a model call. For older records, use `mode: "read_only"` with a nonempty `query`. Only use `allow_generate` when filling a narrative gap or refining a long event is appropriate. Do not invent a record when a lookup is empty.
- When available, use `stella_selfie` alone as the final tool step for an explicit photo request. For a current photo, request the shot directly. Stella checks the avatar and lets Her observe or establish the scene. Reuse that scene in follow-up answers. Do not ask another tool to fill a missing shot. After an explicit change the camera checks the committed event ID. Use `mode: "mirror"` at a fitting mirror, `intent: "previous"` with `composition: "closer"` and the same lens to revisit the last shot, `intent: "history"` with `historyQuery` for a past fitting and `intent: "creative"` with a setting for imagination. No script, second image tool or additional send.
- A photo, crop or imagined outfit alone never triggers a transition. A real fitting or outing does. Wait for a committed change before taking a photo. Report any error directly.
- Keep the immediate setting in `location` and supply a real city separately as `city`. Use `CC/area/city` when ambiguous. Never infer travel destinations from home. Send only verified `scene.city_selector` and `scene.city_id` as structured geography to visual tools. Omit unverifiable automatic cities and dependent landmarks. Clarify explicit unknowns before continuing.
- For a confirmed journey use `timeline_transition` with `operation` set to `go_shopping` (optional known `placeName`), `go_home`, `travel` (verified `city`) or `cancel_trip`. Do not act on the user's own movements or hypothetical plans. A departure is not an arrival. The timeline advances when enough time has passed.
- At a shop use `try_on` with `item`, `return_item`, `leave_shop` or `buy`. Trying on or photographing a garment never implies payment. Supply `priceYuan` only for a known price.
- For other actual changes supply both `location` and `action`, with `activityMode`, `estimatedDurationMinutes` and `mode` when known. A natural-language `directive` requires planning.
- Include `personaPatch` only for confirmed long-term `relocation`, `career_change`, `durable_rhythm_change`, `appearance_style_shift`, `living_environment_change` or `durable_habit_change`. Do not use it to update contact preferences.

## Respect contact boundaries

Ordinary replies need no manual logging. Background extraction skips interview and initialization turns. Never infer permission to contact someone from a scene, persona or preference. For an authorized greeting task, follow the current preflight instruction, including `NO_REPLY` when declined. Never add a follow-up.
