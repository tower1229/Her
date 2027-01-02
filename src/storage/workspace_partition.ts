import { realpathSync } from 'node:fs';
import type { TimelineRow } from '../../timeline-operation-api';
import { timelinePartitionId, type KeyedStoreV2Like } from './keyed_store_adapter';

type Store = KeyedStoreV2Like<TimelineRow>;

// A single pinned choice per real directory, with a reverse check for a
// configured symlink that may later point at another directory.
async function bind(store: Store, key: string, value: string, check: () => void) {
  if (!store.observe || !store.compareAndApply) throw new Error('Timeline binding unavailable');
  const seen = await store.observe(key);
  if (seen.value !== undefined) return seen.value;
  check();
  const saved = await store.compareAndApply(key, seen.comparison, { operation: 'update', action: 'set', value });
  return saved.status === 'conflict' ? saved.current.value : value;
}

async function hasTimeline(store: Store, partition: string) {
  if (await store.lookup(partition + 'revision') !== undefined ||
      await store.lookup(partition + 'epoch_start_iso') !== undefined) return true;
  if (!store.entriesInKeyRange) throw new Error('Timeline index unavailable');
  return (await store.entriesInKeyRange({
    keyStartInclusive: partition + 'evt:', keyEndExclusive: partition + 'evt;', limit: 1,
  })).length > 0;
}

export async function workspacePartition(store: Store, agent: string, configured: string, canonical: string,
  check: () => void, persist: boolean, warn: (reason: string) => void) {
  const keyFor = (dir: string) => timelinePartitionId(agent.toLowerCase(), dir) + ':';
  const identity = keyFor(canonical);
  const key = 'binding:' + identity;
  let selected = await store.lookup(key);
  if (selected === undefined) {
    const candidates = new Set([configured, realpathSync.native(configured), canonical].map(keyFor));
    const prior = [];
    for (const partition of candidates) {
      const bound = await store.lookup(partition + 'directory');
      if (bound !== undefined && bound !== identity) {
        warn('Timeline workspace changed. Keeping previous events separate.');
      } else if (await hasTimeline(store, partition)) {
        prior.push(partition);
      }
    }
    const ambiguous = prior.length > 1 || (await store.lookup(identity + 'directory') ?? identity) !== identity;
    if (ambiguous) warn('Cannot verify a single previous timeline. Existing partitions remain isolated.');
    const chosen = ambiguous ? keyFor('v5:' + canonical) : prior[0] ?? identity;
    if (!persist && !prior.length) {
      check();
      return chosen;
    }
    if (await bind(store, chosen + 'directory', identity, check) !== identity) throw new Error('Binding conflict');
    selected = await bind(store, key, chosen, check);
  }
  if (typeof selected !== 'string' || !/^[a-f0-9]{64}:$/.test(selected) ||
      await store.lookup(selected + 'directory') !== identity) throw new Error('Invalid timeline binding');
  check();
  return selected;
}
