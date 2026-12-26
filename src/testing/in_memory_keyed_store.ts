import { executeTimelineCommit, type TimelineRow } from '../../timeline-operation-api';
import type { KeyedStoreEntry, KeyedStoreV2Like } from '../storage/keyed_store_adapter';

/**
 * Deterministic in-memory KeyedStoreV2 implementation for unit and contract tests.
 * Supports lexical entriesInKeyRange and atomic observe + compareAndApply CAS semantics.
 */
export function createInMemoryKeyedStoreV2<T>(): KeyedStoreV2Like<T> {
  const rows = new Map<string, { value: T; createdAt: number; version: number; expiresAt?: number }>();

  function isExpired(row: { expiresAt?: number }): boolean {
    return typeof row.expiresAt === 'number' && row.expiresAt <= Date.now();
  }

  function liveRow(key: string) {
    const row = rows.get(key);
    if (!row) return undefined;
    if (isExpired(row)) {
      rows.delete(key);
      return undefined;
    }
    return row;
  }

  function clone<V>(value: V): V {
    return structuredClone(value);
  }

  return {
    createOperation(stores, handler) {
      if (stores.length !== 1 || stores[0] !== this || handler.exportName !== 'executeTimelineCommit') {
        throw new Error('Unsupported test operation');
      }
      return {
        async execute(command) {
          // Apply only after the real worker handler returns successfully.
          const writes = new Map<string, TimelineRow>();
          const value = executeTimelineCommit(command, {
            lookup: (_, key) => writes.get(key) ?? liveRow(key)?.value,
            set: (_, key, row) => writes.set(key, clone(row)),
          });
          for (const [key, row] of writes) {
            rows.set(key, { value: row as T, version: (liveRow(key)?.version ?? 0) + 1, createdAt: Date.now() });
          }
          return { value };
        },
      };
    },

    async register(key, value, opts) {
      const existing = liveRow(key);
      const now = Date.now();
      rows.set(key, {
        value: clone(value),
        createdAt: existing?.createdAt ?? now,
        version: (existing?.version ?? 0) + 1,
        expiresAt: typeof opts?.ttlMs === 'number' ? now + opts.ttlMs : undefined,
      });
    },

    async lookup(key) {
      const row = liveRow(key);
      return row ? clone(row.value) : undefined;
    },

    async delete(key) {
      return rows.delete(key);
    },

    async entries() {
      const result: KeyedStoreEntry<T>[] = [];
      for (const [key] of rows) {
        const row = liveRow(key);
        if (row) {
          result.push({
            key,
            value: clone(row.value),
            createdAt: row.createdAt,
            expiresAt: row.expiresAt,
          });
        }
      }
      return result.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
    },

    async entriesInKeyRange(range) {
      const keys = [...rows.keys()].filter((key) =>
        key >= range.keyStartInclusive && key < range.keyEndExclusive && liveRow(key),
      ).sort();
      if (range.order === 'desc') keys.reverse();
      return keys.slice(0, range.limit).map((key) => {
        const row = rows.get(key)!;
        return { key, value: clone(row.value), createdAt: row.createdAt };
      });
    },

    async observe(key) {
      const row = liveRow(key);
      return {
        value: row ? clone(row.value) : undefined,
        comparison: row ? `v:${row.version}` : 'missing',
      };
    },

    async compareAndApply(key, comparison, intent) {
      const row = liveRow(key);
      const currentComparison = row ? `v:${row.version}` : 'missing';
      if (currentComparison !== comparison) {
        return {
          status: 'conflict',
          current: {
            value: row ? clone(row.value) : undefined,
            comparison: currentComparison,
          },
        };
      }
      if (intent.action === 'keep') {
        return { status: 'unchanged' };
      }
      if (intent.action === 'delete') {
        rows.delete(key);
        return { status: 'applied' };
      }
      const now = Date.now();
      rows.set(key, {
        value: clone(intent.value),
        createdAt: row?.createdAt ?? now,
        version: (row?.version ?? 0) + 1,
        expiresAt: typeof intent.ttlMs === 'number' ? now + intent.ttlMs : undefined,
      });
      return { status: 'applied' };
    },

    async clear() {
      rows.clear();
    },
  };
}
