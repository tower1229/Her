import { createHash } from 'node:crypto';
import type { TimelineCommit } from '../../timeline-operation-api';

// Shared by event, persona and engagement namespaces. Keep the on-disk key format stable.
export function timelinePartitionId(agentId: string, workspaceDir: string): string {
  return createHash('sha256').update(JSON.stringify([agentId, workspaceDir])).digest('hex');
}

export interface KeyedStoreEntry<T> {
  key: string;
  value: T;
  createdAt: number;
  expiresAt?: number;
}

export interface KeyedStoreObservation<T> {
  value: T | undefined;
  comparison: string;
}

export type KeyedStoreCompareIntent<T> =
  | { operation: 'update'; action: 'set'; value: T; ttlMs?: number }
  | { operation: 'update' | 'delete'; action: 'keep' }
  | { operation: 'delete'; action: 'delete' };

export type KeyedStoreCompareResult<T> =
  | { status: 'applied' | 'unchanged' }
  | { status: 'conflict'; current: KeyedStoreObservation<T> };

export interface KeyedStoreRange {
  keyStartInclusive: string;
  keyEndExclusive: string;
  limit: number;
  order?: 'asc' | 'desc';
}

export interface KeyedStoreV2Like<T> {
  createOperation?(
    stores: readonly Pick<KeyedStoreV2Like<unknown>, 'lookup' | 'entries'>[],
    handler: { moduleName: string; exportName: string },
  ): {
    execute(command: TimelineCommit, options: { writeStores: number[] }): Promise<{ value: boolean }>;
  };
  register(key: string, value: T, opts?: { ttlMs?: number }): Promise<void>;
  lookup(key: string): Promise<T | undefined>;
  delete(key: string): Promise<boolean>;
  entries(): Promise<KeyedStoreEntry<T>[]>;
  entriesInKeyRange?(range: KeyedStoreRange): Promise<KeyedStoreEntry<T>[]>;
  observe?(key: string): Promise<KeyedStoreObservation<T>>;
  compareAndApply?(
    key: string,
    comparison: string,
    intent: KeyedStoreCompareIntent<T>,
  ): Promise<KeyedStoreCompareResult<T>>;
  clear(): Promise<void>;
}
