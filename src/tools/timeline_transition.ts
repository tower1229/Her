import { createHash } from 'node:crypto';
import { catalogCities } from '../geography';
import { formatTimestampInTimeZone } from '../lib/time-utils';
import type { TimelineEvent } from '../lib/types';
import { MAX_DURATION_MINUTES, type TimelineEventStore } from '../storage/timeline_event_store';

export const timelineTransitionToolSpec = {
  name: 'timeline_transition',
  description: 'Record a new, present snapshot of your own fictional life. Use baseRevision from current context or timeline_resolve. Describe what actually happened, in any language. Keep known continuing details explicitly. Missing details stay unknown. No real-world actions, future execution or profile updates. Never record a quotation, hypothetical, interview, or imagined picture as lived. Wait for success before claiming a change.',
  inputSchema: {
    type: 'object', additionalProperties: false, required: ['baseRevision', 'action'],
    properties: {
      baseRevision: { type: 'integer', minimum: 0 },
      action: { type: 'string', minLength: 1, maxLength: 1500 },
      location: { type: 'string', maxLength: 300 },
      appearance: { type: 'string', maxLength: 700 },
      city_id: { type: 'string', maxLength: 80, description: 'Only a known catalog ID. Freeform places belong in location.' },
      estimated_duration_minutes: { type: 'integer', minimum: 1, maximum: MAX_DURATION_MINUTES },
      location_props: { type: 'array', items: { type: 'string', maxLength: 120 }, maxItems: 12 },
      mirror: { type: 'string', enum: ['available', 'unavailable'] },
    },
  },
};

function text(value: unknown, limit: number): value is string {
  return typeof value === 'string' && !!value.trim() && value.length <= limit && !value.includes('\0');
}

function snapshot(args: Record<string, unknown>, now: number, operation: string): TimelineEvent | undefined {
  const { baseRevision, action, location, appearance, city_id, location_props, mirror, estimated_duration_minutes: minutes = 30 } = args;
  if (Object.keys(args).some(key => !Object.hasOwn(timelineTransitionToolSpec.inputSchema.properties, key)) ||
      typeof baseRevision !== 'number' || !Number.isSafeInteger(baseRevision) || baseRevision < 0 ||
      baseRevision >= Number.MAX_SAFE_INTEGER || !text(action, 1500) ||
      (location !== undefined && !text(location, 300)) || (appearance !== undefined && !text(appearance, 700)) ||
      (city_id !== undefined && !text(city_id, 80)) ||
      (location_props !== undefined && (!Array.isArray(location_props) || location_props.length > 12 ||
        !location_props.every(item => text(item, 120)))) ||
      (mirror !== undefined && mirror !== 'available' && mirror !== 'unavailable') ||
      typeof minutes !== 'number' || !Number.isInteger(minutes) || minutes < 1 || minutes > MAX_DURATION_MINUTES) return;
  const city = city_id ? catalogCities().find(item => item.id === city_id) : undefined;
  if (city_id && !city) return;
  const clock = formatTimestampInTimeZone(new Date(now), city?.timezone);
  const revision = baseRevision + 1;
  // The operation ID is supplied by the host adapter.
  const id = createHash('sha256').update(operation).digest('hex');
  return {
    schema_version: '4.0', event_id: 'v4-' + id,
    commit_revision: revision, timestamp: new Date(now).toISOString(), timezone: clock.timezone,
    local_date: clock.now.slice(0, 10), estimated_duration_minutes: minutes, status: 'active',
    action: action.trim(),
    ...(location && { location: location.trim() }),
    ...(appearance && { appearance: appearance.trim() }),
    ...(city && { city: city.city, city_id: city.id }),
    ...(mirror && { mirror }),
    ...(location_props?.length && { location_props: location_props.map(item => item.trim()) }),
  };
}

export async function timelineTransition(
  args: Record<string, unknown>, store: TimelineEventStore,
  ctx: { operation: string; run?: string; now: number; assertCurrent(): void },
) {
  const event = snapshot(args, ctx.now, ctx.operation);
  if (!event) return { ok: false as const, code: 'invalid_snapshot', message: 'Supply a current snapshot with baseRevision and action. Use location for an unverified city. Legacy operations are retired.' };
  if (ctx.run) event.origin_run = createHash('sha256').update(ctx.run).digest('hex');
  ctx.assertCurrent();
  const result = await store.commit(event, Number(args.baseRevision), ctx.assertCurrent);
  ctx.assertCurrent();
  if (!result.ok) return result;
  return {
    ok: true as const, eventId: result.event.event_id, timestamp: result.event.timestamp,
    committedRevision: result.event.commit_revision, replay: result.replay,
  };
}
