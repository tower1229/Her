import { resolveCity, resolveHome, type City } from '../geography';
import { timestampMillis } from '../lib/timeline-time';
import type { CaptureConditions, Journey, PublicPlace, SceneFacts, TimelineEventV3 } from '../lib/types';
import type { PersonaContractV1 } from '../persona/persona_contract';
import type { RecentWindowSnapshot } from '../storage/timeline_event_store';
import type { SceneDraft } from './event_candidate';
import { eventCity } from './scene_city';

export const OPERATIONS = ['go_shopping', 'go_home', 'travel', 'cancel_trip', 'try_on', 'return_item', 'leave_shop', 'buy'] as const;
export type LifeOperation = typeof OPERATIONS[number];
export interface LifeRequest {
  operation?: LifeOperation;
  placeName?: string;
  city?: string;
  departAt?: string;
  item?: string;
  priceYuan?: number;
}
export interface LifeScene {
  draft: SceneDraft;
  facts: SceneFacts;
}

// Source and scope in docs/tri-component-contract-v2.md. No store names or stock claims.
const places: readonly PublicPlace[] = [
  { id: 'taikoo-li-qiantan', city_id: 'CN-310000', name: '前滩太古里', category: 'shopping_mall' },
];
const interior: CaptureConditions = { mirror: 'unknown', view: 'interior' };
const street: CaptureConditions = { mirror: 'unavailable', view: 'outdoor' };
const fittingRoom: CaptureConditions = { mirror: 'available', view: 'interior' };
const MINUTE = 60_000;

export function latestScene(window: RecentWindowSnapshot) {
  return window.activeInstant ?? window.activeMacro ?? window.recentEvents.at(-1);
}

export function pendingJourney(event?: TimelineEventV3) {
  const trip = event?.journey;
  return trip && (trip.phase === 'scheduled' || trip.phase === 'transit') ? trip : undefined;
}

export function verifiedPlace(name: string, city?: City) {
  return places.find(place => place.city_id === city?.id && (place.name === name || place.id === name));
}

export function captureAt(location: string): CaptureConditions {
  if (/试衣镜前|全身镜前|穿衣镜前|镜子前|in front of (?:a |the )?mirror/i.test(location)) return fittingRoom;
  if (/街边|户外|室外|步行区|公园|海边|操场|outdoors?|street|\bpark\b|beach/i.test(location)) return street;
  if (/家中|家里|客厅|书房|室内|卧室|试衣间|店内|健身房|瑜伽室|球馆|工作室|画室|阁楼|工作区|室内球场|健身中心|厨房|书店|咖啡馆|办公室|indoors?|bedroom|living room|at home|\bgym\b|studio/i.test(location)) return interior;
  return { mirror: 'unknown', view: 'unknown' };
}

function outfit(persona: PersonaContractV1, previous: TimelineEventV3, home = false) {
  const usual = home ? persona.appearance.default_home_style : persona.appearance.default_outing_style;
  if (usual) return usual;
  if (home) return '舒适棉质家居服';
  return previous.fitting?.original || previous.appearance;
}

function tripRequest(input: LifeRequest, previous: TimelineEventV3, now: number, persona: PersonaContractV1): Journey | string {
  const origin = eventCity(previous);
  if (!origin) return 'Confirm the current city before travelling. Ask the user and wait. Do not infer it from the home address. After confirmation, record the current location and city before retrying departure.';
  const purpose = input.operation === 'travel' ? 'travel' : input.operation === 'go_home' ? 'home' : 'shopping';
  const destination = purpose === 'home' ? resolveHome(persona.identity)
    : input.city ? resolveCity({ city: input.city }) : purpose === 'shopping' ? origin : undefined;
  if (!destination) return 'Unknown or ambiguous destination. Confirm a catalog city.';
  const place = input.placeName ? verifiedPlace(input.placeName, destination) : undefined;
  if (input.placeName && (!place || purpose !== 'shopping')) return 'Confirm the requested public place and city.';
  const local = origin.id === destination.id;
  // Simulation estimates for the two supported routes. Never invent a live flight.
  const intercity = origin.id === 'GN-5809844' && destination.id === 'GN-1857910';
  if ((purpose === 'travel' && !intercity) || (purpose !== 'travel' && !local)) {
    return 'No supported itinerary for this route. Keep the last known scene.';
  }
  const depart = input.departAt ? timestampMillis(input.departAt, origin.timezone) : now;
  if (!Number.isFinite(depart) || depart < now) return 'Choose a valid upcoming departure time, or omit departAt for now.';
  return {
    origin: origin.selector, destination: destination.selector, purpose,
    transport: local ? 'local' : 'air_rail',
    depart_at: new Date(depart).toISOString(),
    arrive_at: new Date(depart + (local ? 30 : 15 * 60) * MINUTE).toISOString(),
    ...(place && { place_id: place.id }),
    phase: depart > now ? 'scheduled' : 'transit',
  };
}

function journeyScene(trip: Journey, previous: TimelineEventV3, now: number, persona: PersonaContractV1): LifeScene {
  const journey = { ...trip };
  const facts: SceneFacts = { journey };
  const remaining = (until: string) => Math.max(1, Math.ceil((Date.parse(until) - now) / MINUTE));
  if (journey.phase === 'scheduled' || journey.phase === 'cancelled') {
    return { facts: { ...facts, capture: previous.capture ?? captureAt(previous.location), ...(previous.place && { place: previous.place }) },
      draft: { city: eventCity(previous)?.selector, location: previous.location,
        action: journey.phase === 'scheduled' ? '安排行程，尚未出发' : '取消行程，留在原处',
        activity_mode: 'transition', appearance: previous.appearance,
        estimated_duration_minutes: journey.phase === 'scheduled' ? remaining(journey.depart_at) : 30 } };
  }
  const appearance = outfit(persona, previous);
  if (journey.phase === 'transit') {
    const local = journey.transport === 'local';
    return { facts: { ...facts, capture: interior }, draft: {
      ...(local && { city: journey.origin }), location: local ? '市内交通车厢' : '旅途中的座位旁',
      action: '正在途中，尚未抵达', activity_mode: 'commute', appearance,
      estimated_duration_minutes: remaining(journey.arrive_at),
    } };
  }
  const city = journey.destination;
  if (journey.purpose === 'shopping') {
    const place = journey.place_id && verifiedPlace(journey.place_id, resolveCity({ city }));
    return { facts: { ...facts, ...(place && { place }), capture: interior },
      draft: { city, location: '商场女装店内', action: '逛店看衣服', activity_mode: 'shopping',
        appearance, location_props: ['衣架', '橱窗'], lighting_hint: '暖白顶灯', estimated_duration_minutes: 90 } };
  }
  if (journey.purpose === 'home') {
    return { facts: { ...facts, capture: interior }, draft: { city, location: '家中客厅',
      action: '回到家中休息', appearance: outfit(persona, previous, true), activity_mode: 'domestic', estimated_duration_minutes: 90 } };
  }
  return { facts: { ...facts, capture: street }, draft: { city, location: '市区街边',
    action: '抵达目的地，稍作休整', appearance, activity_mode: 'transition', estimated_duration_minutes: 90 } };
}

// Only normal life preparation advances a clock. A read-only photo never calls this.
export function dueScene(previous: TimelineEventV3, now: number, persona: PersonaContractV1) {
  const trip = pendingJourney(previous);
  if (!trip) return;
  const phase = now >= Date.parse(trip.arrive_at) ? 'arrived' : now >= Date.parse(trip.depart_at) ? 'transit' : 'scheduled';
  return phase === trip.phase ? undefined : journeyScene({ ...trip, phase }, previous, now, persona);
}

function wearingForFitting(item: string, original: string): string {
  const outer = /风衣|外套|夹克|大衣|羽绒服|棉服|\b(?:coat|jacket|parka)\b/i;
  const dress = /连衣裙|连身裙|套装|\b(?:dress|suit)\b/i;
  const bottom = /裤|裙|\b(?:pants|skirt|jeans|shorts)\b/i;
  const pieces = original.split(/[，,、和与配+]|(?:\s+and\s+)/i).map(s => s.trim().replace(/^内搭/, '')).filter(Boolean);
  const layers = pieces.filter(piece => !outer.test(piece));
  if (outer.test(item)) {
    if (!layers[0]) return item;
    return item + (bottom.test(layers[0]) ? '和' : '，内搭') + layers.join('和');
  }
  if (dress.test(item)) return item;
  const rest = layers.filter(piece => !dress.test(piece) && bottom.test(piece) !== bottom.test(item));
  return [item, ...rest].join('和');
}

function shopping(input: LifeRequest, previous: TimelineEventV3): LifeScene | string {
  const city = eventCity(previous);
  if (!city || previous.activity_mode !== 'shopping' || previous.capture?.view === 'outdoor') return 'Reach a store first.';
  const original = previous.fitting?.original ?? previous.appearance;
  const facts: SceneFacts = { ...(previous.place && { place: previous.place }), capture: interior };
  const draft: SceneDraft = { city: city.selector, activity_mode: 'shopping', location: '女装店内',
    lighting_hint: '暖白顶灯', appearance: original, estimated_duration_minutes: 45 };
  const item = input.item?.trim() || previous.fitting?.item;
  switch (input.operation) {
    case 'try_on': {
      if (!item || item.length > 50 || /[\p{Cc}\p{Cf}]/u.test(item)) return 'Specify the garment to try on.';
      facts.fitting = { item, original };
      facts.capture = fittingRoom;
      draft.location = '女装店的全身镜前';
      draft.action = '试穿' + item;
      draft.appearance = wearingForFitting(item, original);
      draft.location_props = ['衣架', '试衣凳'];
      break;
    }
    case 'return_item':
      if (!previous.fitting) return 'No fitting in progress.';
      draft.action = '把' + previous.fitting.item + '还给店员';
      break;
    case 'leave_shop':
      facts.capture = street;
      draft.location = '购物中心室外步行区';
      draft.action = previous.fitting ? '把试穿的衣服还给店员，走到室外' : '走到室外';
      delete draft.lighting_hint;
      break;
    case 'buy': {
      if (!item) return 'Specify the purchased item.';
      if (input.priceYuan !== undefined && (!Number.isFinite(input.priceYuan) || input.priceYuan < 0)) return 'Invalid price.';
      facts.purchase = { item, ...(input.priceYuan !== undefined && { price_yuan: input.priceYuan }) };
      const receipt = previous.purchase?.item === item && previous.purchase.price_yuan === undefined && input.priceYuan !== undefined;
      draft.action = (receipt ? '核对小票，' : '结账购买') + item +
        (input.priceYuan !== undefined ? '，实付 ' + input.priceYuan + ' 元' : '，价格未记录');
      break;
    }
    default: return 'Unknown shopping operation.';
  }
  return { draft, facts };
}

export function lifeScene(input: LifeRequest, previous: TimelineEventV3 | undefined, now: number, persona: PersonaContractV1): LifeScene | string {
  if (!previous) return 'Missing initial scene. Confirm the current location first.';
  const pending = pendingJourney(previous);
  if (input.operation === 'cancel_trip') {
    if (!pending) return 'No confirmed trip to cancel.';
    return journeyScene({ ...pending, phase: 'cancelled' }, previous, now, persona);
  }
  if (pending) return 'The journey is not complete. Check the current scene before changing location.';
  if (input.operation === 'go_shopping' || input.operation === 'go_home' || input.operation === 'travel') {
    const trip = tripRequest(input, previous, now, persona);
    return typeof trip === 'string' ? trip : journeyScene(trip, previous, now, persona);
  }
  return shopping(input, previous);
}
