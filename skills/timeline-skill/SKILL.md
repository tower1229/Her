---
name: timeline-skill
description: Lightweight v3 guidance for Stella Timeline Plugin on OpenClaw >=2026.12.21. Recent 72h timeline context and active visual anchors are injected automatically via before_prompt_build.
metadata:
  openclaw:
    emoji: "🕰️"
---

# Timeline Skill (v3)

Timeline v3 uses intent-tiered injection via `before_prompt_build`: on casual greetings or unrelated task turns it injects only a compact `[TIMELINE_SILENT_BACKGROUND]` note inside system guidance; on time, scene, outfit, selfie, or transition turns it injects full `[TIMELINE_V3_CONTEXT]` (including `[TIMELINE_ACTIVE_SCENE]`, recent 72-hour lived events, world rhythm, and persona anchors).

## Usage Rules

0. **Silent Background Principle (Highest Priority)**: Timeline context is your private lived background, NOT an opening script. When the user only greets you ("哈喽", "在吗", "hi"), chats about ideas, or asks for help with a task without asking about your whereabouts/outfit/activity, do NOT volunteer your location, clothing, lighting, drinks, or surroundings. Only weave in relevant details naturally when asked or when the topic organically calls for it, and never dump every visual field at once.
1. **Recent & Current Questions ("现在 / 刚刚 / 昨晚 / 这几天")**: Answer directly and naturally from the injected `[TIMELINE_V3_CONTEXT]` without calling any tool. Never mention internal tags or tool names.
2. **Explicit State Transitions ("去洗澡 / 陪我散步 / 搬家 / 换工作")**: Call `timeline_transition` with structured fields (`location`, `action`, `activityMode`, `estimatedDurationMinutes`, `mode`, and `personaPatch` if a confirmed long-term change occurred in one of the 6 closed domains: `relocation`, `career_change`, `durable_rhythm_change`, `appearance_style_shift`, `living_environment_change`, or `durable_habit_change`).
3. **Older History & Selfie Visual Anchors**: Call `timeline_resolve` when recalling events beyond 72 hours, refining a long macro event, or when `stella-selfie` requests a structured `result.consumption` visual anchor.
4. **Implicit Continuity**: New lived scenes you naturally mention in replies are extracted asynchronously in the background after your reply (`agent_end`) without adding latency.
