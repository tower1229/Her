import { prepareTimelineEvent, type TimelineAnchor } from '../core/event_candidate';
import { dueScene, latestScene } from '../core/life_scene';
import { timestampMillis } from '../lib/timeline-time';
import type { PersonaContractV1 } from '../persona/persona_contract';
import type { TimelineEventStore } from '../storage/timeline_event_store';

// Resolve due departures and arrivals once at the normal turn boundary, before any
// tool runs. An expired journey is still a plan until a later event supersedes it.
export async function prepareLifeWindow(store: TimelineEventStore, anchor: TimelineAnchor,
  persona: PersonaContractV1, hours: number, advance: boolean, assertActive?: () => void) {
  const revision = advance ? await store.readRevision() : undefined;
  const window = await store.listRecentWindow(anchor.now, hours);
  if (revision === undefined) return window;
  const previous = latestScene(window) ?? (await store.queryEvents({ toIso: anchor.now, limit: 1 }))[0];
  if (!previous) return window;
  const next = dueScene(previous, timestampMillis(anchor.now), persona);
  if (!next) return window;
  const guard = await prepareTimelineEvent({
    draft: { ...next.draft, appearance_transition: 'change_required', appearance_change_reason: 'journey_progress' },
    facts: next.facts, window, source: 'explicit_transition', anchor, persona, store,
  });
  if (!guard.ok || !guard.event) throw new Error('Unable to advance journey: ' + guard.issues.join(','));
  const result = await store.commitScene(guard.event, 'interrupt', anchor.now, undefined, undefined, { revision, assertActive });
  if (!result.written && result.reason !== 'newer_scene') throw new Error('Journey was not committed');
  return store.listRecentWindow(anchor.now, hours);
}
