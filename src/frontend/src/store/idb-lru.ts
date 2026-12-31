/**
 * Bounded IndexedDB stores that evict their oldest entries without reading them.
 *
 * The caches used to find the oldest entry with `getAll()` and a sort by the
 * `timestamp` inside each entry. That deserialises every cached board: with 20
 * boards cached, opening a 52-part board froze the page for 6 s (2026-12-31).
 * The write times now live in one small record per store, under a key no file
 * can have, and eviction works from that record and the store's keys alone.
 * It is written in the same transaction as the entry, so two writers (the page
 * and the parse worker) cannot lose each other's stamps.
 *
 * Entries from before the record existed have no stamp and count as oldest.
 */

/** Holds `{ key, stamps }` in every bounded store. Not an entry: skip it when counting. */
export const STAMPS_KEY = '\u0000stamps';

interface StampsRecord { key: string; stamps: Record<string, number> }

export interface StoreLimits { entries: number; /** Total file bytes, taken from the keys. */ bytes?: number }

/** Cache keys are `<name>:<size>:<mtime>`; a name may itself contain colons. */
export function sizeFromKey(key: string): number {
  const n = Number(key.split(':').at(-2));
  return Number.isFinite(n) && n > 0 ? n : 0;
}

/** Which entries to delete, oldest first, until the limits hold. `justWritten` is never one of them. */
export function planEviction(keys: string[], stamps: Record<string, number>, justWritten: string, limits: StoreLimits): string[] {
  let count = keys.length;
  let total = limits.bytes === undefined ? 0 : keys.reduce((n, k) => n + sizeFromKey(k), 0);
  const over = () => count > limits.entries || (limits.bytes !== undefined && total > limits.bytes);
  if (!over()) return [];
  const doomed: string[] = [];
  const oldestFirst = keys.filter(k => k !== justWritten).sort((a, b) => (stamps[a] ?? 0) - (stamps[b] ?? 0));
  for (const k of oldestFirst) {
    if (!over()) break;
    doomed.push(k);
    count--;
    if (limits.bytes !== undefined) total -= sizeFromKey(k);
  }
  return doomed;
}

/** Write one entry and evict down to the limits, in one transaction. Rejects when the write fails. */
export function putBounded(db: IDBDatabase, storeName: string, entry: { key: string }, limits: StoreLimits): Promise<void> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error ?? new Error(`write to ${storeName} aborted`));
    const store = tx.objectStore(storeName);
    store.put(entry);
    const stampsReq = store.get(STAMPS_KEY);
    const keysReq = store.getAllKeys();
    // Requests of one transaction finish in the order they were made.
    keysReq.onsuccess = () => {
      const keys = (keysReq.result as string[]).filter(k => k !== STAMPS_KEY);
      const old = (stampsReq.result as StampsRecord | undefined)?.stamps ?? {};
      const doomed = planEviction(keys, old, entry.key, limits);
      for (const k of doomed) store.delete(k);
      const gone = new Set(doomed);
      const stamps: Record<string, number> = {};
      for (const k of keys) if (!gone.has(k) && old[k] !== undefined) stamps[k] = old[k];
      stamps[entry.key] = Date.now();
      store.put({ key: STAMPS_KEY, stamps } satisfies StampsRecord);
    };
  });
}
