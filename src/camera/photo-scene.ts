import { InputError } from "./errors";
import { repeatsCity, resolveCity } from "./geography";
import type { PhotoCity } from "./photo-city";

type Fields = Record<string, unknown>;

function fields(value: unknown): Fields {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Fields : {};
}

function text(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() && value.length <= 1024 && !/[\p{Cc}\p{Cf}]/u.test(value)
    ? value.trim() : undefined;
}

// Only callers can establish host provenance and turn freshness. Never parse
// arbitrary conversation history or a block supplied in the user's message.
function activeFields(value: unknown): Fields {
  if (typeof value !== "string" || value.length > 8192) return {};
  const block = /^\[TIMELINE_ACTIVE_SCENE\] ([^\r\n]+) \[\/TIMELINE_ACTIVE_SCENE\]$/.exec(value.trim());
  if (!block?.[1] || block[1].includes("[TIMELINE_") || block[1].includes("[/TIMELINE_")) return {};
  const result: Fields = Object.create(null);
  for (const part of block[1].split(" | ")) {
    const item = /^([a-z_]+)=(.*)$/.exec(part);
    if (!item?.[1] || Object.hasOwn(result, item[1])) return {};
    result[item[1]] = item[2];
  }
  if (typeof result.props === "string") result.location_props = result.props.split(",");
  if (text(result.parent_event_progress)) result.parent_event_progress = Number(result.parent_event_progress);
  return result;
}

function sceneCity(scene: Fields): PhotoCity | undefined {
  const name = scene.city_selector ?? scene.city;
  if (typeof name !== "string" || (scene.city_id !== undefined && typeof scene.city_id !== "string") ||
      (scene.timezone !== undefined && typeof scene.timezone !== "string")) return;
  const city = resolveCity({ city: name, id: scene.city_id, timezone: scene.timezone });
  if (!city) return;
  if (scene.city !== undefined && (typeof scene.city !== "string" ||
      !resolveCity({ city: scene.city, id: city.id }))) return;
  return { source: "timeline", city: city.selector, id: city.id };
}

function visuals(scene: Fields, ready: Fields) {
  // Older selfie_ready.location sometimes included a city prefix. Only a
  // structured city can travel through to the resolver, never that prefix.
  let location = text(scene.location);
  if (!location) {
    const parts = text(ready.location)?.split(" · ");
    // Older ready-only projections lack a verifiable prefix. Do not trust it.
    location = parts && parts.length > 1 ? parts.slice(1).join(" · ") : parts?.[0];
  } else {
    const [prefix, ...rest] = location.split(" · ");
    if (rest.length && (prefix === scene.city || prefix === scene.city_selector)) location = rest.join(" · ");
  }
  const activity = text(scene.activity) ?? text(ready.activity);
  const appearance = text(scene.appearance) ?? text(ready.appearance);
  if (!location || !activity || !appearance) return;
  const props = Array.isArray(scene.location_props) ? scene.location_props.map(text).filter(Boolean).slice(0, 8) : [];
  const progress = scene.parent_event_progress;
  const parent = text(scene.parent_event_tag);
  return {
    location, activity, appearance,
    emotion: text(ready.emotion) ?? text(scene.emotion) ?? text(scene.emotion_primary),
    timeOfDay: text(scene.time_of_day) ?? text(ready.time_of_day),
    localTime: text(scene.local_timestamp), lighting: text(scene.lighting_hint) ?? text(scene.lighting),
    framing: text(scene.framing_hint) ?? text(scene.framing), props,
    activityMode: text(scene.activity_mode), mood: text(scene.environment_mood), social: text(scene.social_context),
    ...(parent ? {
      phase: text(scene.parent_event_phase),
      progress: typeof progress === "number" && progress >= 0 && progress <= 1 ? progress : undefined,
    } : {}),
  };
}

// Plan one read-only lookup or project an already available fact. No tool
// execution, storage, reference preparation, caption or prompt composition.
export function photoScene(input: Fields) {
  const { intent, resolved } = input;
  const expected = text(input.expectedEventId);
  const previous = text(input.previousEventId);
  if ((intent !== "current" && intent !== "history" && intent !== "standalone") ||
      (input.expectedEventId !== undefined && !expected)) {
    throw new InputError("INPUT_INVALID", "Specify the scene intent and a valid event ID when applicable.");
  }
  const empty = { status: "unavailable" as const };
  if (intent === "standalone") return empty;
  let scene: Fields;
  let ready: Fields = {};
  if (resolved !== undefined) {
    const response = fields(resolved);
    const consumption = fields(fields(response.result).consumption);
    if (response.ok !== true || fields(consumption.fact).status !== "present") return empty;
    const preset = fields(consumption.query).preset;
    if (intent === "current" && preset !== undefined && preset !== "now") return empty;
    if (intent === "history" && preset === "now" && !expected) return empty;
    scene = fields(consumption.scene);
    ready = fields(consumption.selfie_ready);
  } else {
    scene = intent === "current" && !expected ? activeFields(input.active) : {};
  }
  const eventId = text(scene.event_id);
  const view = visuals(scene, ready);
  if (view && (!expected || eventId === expected)) {
    const geography = sceneCity(scene);
    const capture = fields(scene.capture);
    const place = fields(scene.place);
    const publicPlace = geography?.id && place.city_id === geography.id && text(place.id) && text(place.name)
      ? { id: text(place.id)!, name: text(place.name)!, category: text(place.category) } : undefined;
    // An older producer may have repeated a rejected city in the visual
    // description. Fall back to a neutral composition for that shot.
    if (!geography && [scene.city, scene.city_selector].some(name =>
      typeof name === "string" && Object.values(view).flat().some(value =>
        typeof value === "string" && repeatsCity(value, name)))) return empty;
    return {
      status: "ready" as const, eventId, sameEvent: !!previous && previous === eventId,
      visual: view, ...(geography ? { geography } : {}),
      ...(publicPlace && { place: publicPlace }),
      capture: { mirror: text(capture.mirror) ?? "unknown", view: text(capture.view) ?? "unknown" },
    };
  }
  if (resolved !== undefined) return empty;
  if (intent === "current") return { status: "lookup" as const, lookup: { query: "现在", mode: "read_only_fast" } };
  const query = text(input.query);
  if (!query) return empty;
  return { status: "lookup" as const, lookup: { query, mode: "read_only" } };
}
