import type { TimelineEventV3 } from './src/lib/types';

export type TimelineRow = TimelineEventV3 | number | string;

export interface TimelineCommit {
  type: 'commit';
  input: {
    partition: string;
    revision: number;
    changes: { key: string; event: TimelineEventV3 }[];
    epochStartIso?: string;
  };
}

interface StateTransaction {
  lookup(store: number, key: string): unknown;
  set(store: number, key: string, value: TimelineRow): void;
}

// OpenClaw runs this synchronous entrypoint in its state worker. Range reads
// happen outside the transaction, so every writer must advance this revision.
export function executeTimelineCommit(command: TimelineCommit, tx: StateTransaction): boolean {
  const { partition, revision, changes, epochStartIso } = command.input;
  const versionKey = partition + 'revision';
  if ((tx.lookup(0, versionKey) ?? 0) !== revision) return false;
  for (const { key, event } of changes) {
    const indexKey = partition + 'id:' + event.event_id;
    const previous = tx.lookup(0, indexKey);
    if (previous !== undefined && previous !== key) throw new Error('Timeline event ID collision');
    if (!key.startsWith(partition + 'evt:')) throw new Error('Invalid timeline partition');
    tx.set(0, key, event);
    if (previous === undefined) tx.set(0, indexKey, key);
  }
  if (typeof epochStartIso === 'string' && epochStartIso) {
    const epochKey = partition + 'epoch_start_iso';
    const prevEpoch = tx.lookup(0, epochKey);
    if (typeof prevEpoch !== 'string' || !prevEpoch || epochStartIso > prevEpoch) {
      tx.set(0, epochKey, epochStartIso);
    }
  }
  tx.set(0, versionKey, revision + 1);
  return true;
}
