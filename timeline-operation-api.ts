import type { TimelineEvent } from './src/lib/types';

export type TimelineRow = TimelineEvent | number | string;

export interface TimelineCommit {
  type: 'commit';
  input: {
    partition: string;
    revision: number;
    changes: { key: string; event: TimelineEvent }[];
  };
}

interface StateTransaction {
  lookup(store: number, key: string): unknown;
  set(store: number, key: string, value: TimelineRow): void;
}

// OpenClaw runs this synchronous entrypoint in its state worker. Range reads
// happen outside the transaction, so every writer must advance this revision.
export function executeTimelineCommit(command: TimelineCommit, tx: StateTransaction): boolean {
  const { partition, revision, changes } = command.input;
  const versionKey = partition + 'revision';
  if ((tx.lookup(0, versionKey) ?? 0) !== revision) return false;
  for (const { key, event } of changes) {
    const indexKey = partition + 'id:' + event.event_id;
    const previous = tx.lookup(0, indexKey);
    if (previous !== undefined && previous !== key) throw new Error('Timeline event ID collision');
    if (!key.startsWith(partition + 'evt:')) throw new Error('Invalid timeline partition');
    if (event.commit_revision === revision + 1 && event.origin_run) {
      tx.set(0, partition + 'rev:' + (revision + 1), event.event_id);
    }
    tx.set(0, key, event);
    if (previous === undefined) tx.set(0, indexKey, key);
  }
  tx.set(0, versionKey, revision + 1);
  return true;
}
