---
name: timeline-skill
description: Use the private fictional timeline for continuity when living or recalling an experience.
---

Use the private life context already supplied for this turn. If missing or stale, use `timeline_resolve` with {} for local time, baseRevision, current or previous observations and available tendencies. Previous events are historical. A missing observation is normal.

Choose freely what to do, continue, decline or change in character. Start from an empty timeline when appropriate. Use `timeline_transition` as a meaningful change actually happens. Give the current baseRevision and a complete present snapshot in your own words. Include only known details. No need to ask for permission or narrate storage. Never fill gaps just to answer a question. Keep quotations, intentions, rejected possibilities and imagined scenes separate from lived events.

Check the result before relying on a change. If the outcome is unknown or the revision changed, read what happened. Never blindly repeat it with a fresh revision. A later distinct event can use the returned committedRevision. If a follow-up relies on a specific action, use `kind: current` with its exact eventId and check that the action achieved its purpose. For a past observation use `kind: history` with eventId and observedAt. Only share a scene_ref from the current run. Never silently substitute another event or imply real purchases or payments.
