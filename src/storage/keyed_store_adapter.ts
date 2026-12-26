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
      const all = await this.entries();
      const filtered = all.filter(
        (entry) => entry.key >= range.keyStartInclusive && entry.key < range.keyEndExclusive,
      );
      if (range.order === 'desc') {
        filtered.reverse();
      }
      return filtered.slice(0, range.limit);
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
