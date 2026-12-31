/// <reference lib="webworker" />
/**
 * Module worker that runs the full parse pipeline off the main thread.
 *
 * The worker gets its own instances of every store module the parsers
 * import; the two that matter are handled explicitly:
 * - fz-key-store: no localStorage in a worker, so the key is injected per
 *   request (`fzKeyStore.key = …`) from the message payload.
 * - log-store: the worker's logStore is a separate module instance whose
 *   entries would be invisible to the main thread's Debug panel — they are
 *   forwarded via postMessage and re-injected on the main side.
 *
 * It also writes the parsed board to the IndexedDB cache, after the board has
 * been posted: cloning a big board for IndexedDB blocks its thread for over a
 * second, and on the page that was the longest freeze of an open (2026-12-31).
 */
import { parseBoardFile } from './index';
import { FZKeyError } from './fz-parser';
import { fzKeyStore } from '../store/fz-key-store';
import { log, logStore } from '../store/log-store';
import { boardCache } from '../store/board-cache';
import type { LogLevel, LogScope } from '../store/log-store';
import type { BoardData } from './types';

export interface ParseWorkerRequest {
  id: number;
  buffer: ArrayBuffer;
  fileName: string;
  /** FZ decryption key — injected because workers have no localStorage. */
  fzKey: Uint32Array | null;
  caeKey: Uint32Array | null;
  /** Store the result in the board cache under this file identity. */
  cacheAs?: BoardCacheIdentity;
}

/** With the file name, what the board cache is keyed on (`File.size`, `File.lastModified`). */
export interface BoardCacheIdentity { size: number; lastModified: number }

/** Sent after a parse with `cacheAs`: whether this worker could reach the cache
 *  at all. False (a browser that denies workers storage) asks the page to
 *  write the board itself. */
export interface ParseWorkerCacheMsg { cacheId: number; reached: boolean }

export type ParseWorkerResponse =
  | { id: number; ok: true; board: unknown }
  | { id: number; ok: false; errName: string; message: string; fzReason?: 'missing' | 'invalid' };

export interface ParseWorkerLogMsg {
  log: { level: LogLevel; scope: LogScope; message: string };
}

const post = (msg: ParseWorkerResponse | ParseWorkerLogMsg | ParseWorkerCacheMsg) =>
  (self as unknown as { postMessage(m: unknown): void }).postMessage(msg);

let lastForwardedLogId = 0;
logStore.subscribe(() => {
  for (const e of logStore.getSnapshot()) {
    if (e.id <= lastForwardedLogId) continue;
    lastForwardedLogId = e.id;
    post({ log: { level: e.level, scope: e.scope, message: e.message } });
  }
});

/** Never throws: the board has already been delivered. */
async function writeCache(id: number, fileName: string, cacheAs: BoardCacheIdentity, board: BoardData): Promise<void> {
  const t0 = performance.now();
  let reached = true;
  try {
    reached = await boardCache.put(fileName, cacheAs.size, cacheAs.lastModified, board);
    if (reached) log.perf.log(`cache put: ${(performance.now() - t0).toFixed(0)}ms (parse worker)`);
  } catch (e) {
    log.cache.error(`Cache write failed for ${fileName}:`, String(e));
  }
  post({ cacheId: id, reached });
}

self.onmessage = async (ev: MessageEvent<ParseWorkerRequest>) => {
  const { id, buffer, fileName, fzKey, caeKey, cacheAs } = ev.data;
  fzKeyStore.key = fzKey;
  fzKeyStore.caeKey = caeKey;
  try {
    const board = await parseBoardFile(buffer, fileName);
    try {
      post({ id, ok: true, board });
      if (cacheAs) await writeCache(id, fileName, cacheAs, board);
    } catch (cloneErr) {
      // Non-cloneable BoardData (should not happen — it survives the IDB
      // cache) — report so the main side falls back to inline parsing.
      post({ id, ok: false, errName: 'DataCloneError', message: String(cloneErr) });
    }
  } catch (e) {
    post({
      id, ok: false,
      errName: e instanceof Error ? e.name : 'Error',
      message: e instanceof Error ? e.message : String(e),
      ...(e instanceof FZKeyError ? { fzReason: e.reason } : {}),
    });
  }
};
