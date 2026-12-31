/**
 * Caching a parsed board must not cost the page anything (2026-12-31).
 *
 * The page used to clone the whole board into IndexedDB (1.5 s for a 22-layer
 * TVW), and once 20 boards were cached every open read all of them back to find
 * the oldest: 6 s frozen for a 52-part board. The parse worker writes the entry
 * now, and eviction works from a small record of write times.
 */
import { test, expect, type Page } from '@playwright/test';
import * as path from 'path';
import { fileURLToPath } from 'url';

const BOARD = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../samples/kicad/tomu-fpga.kicad_pcb');
const STAMPS_KEY = '\u0000stamps';

/** Counts what the PAGE does to the cached boards (the worklist database has a
 *  store of the same name); init scripts do not run in workers. */
async function start(page: Page) {
  const lines: string[] = [];
  page.on('console', m => lines.push(m.text()));
  await page.addInitScript(() => {
    const w = window as unknown as { __idb: { puts: number; readAll: number } };
    w.__idb = { puts: 0, readAll: 0 };
    const { put, getAll } = IDBObjectStore.prototype;
    const cached = (s: IDBObjectStore) => s.name === 'boards' && s.transaction.db.name === 'boardripper-cache';
    IDBObjectStore.prototype.put = function (...a: Parameters<typeof put>) { if (cached(this)) w.__idb.puts++; return put.apply(this, a); };
    IDBObjectStore.prototype.getAll = function (...a: Parameters<typeof getAll>) { if (cached(this)) w.__idb.readAll++; return getAll.apply(this, a); };
  });
  await page.goto('/');
  await expect(page.getByTestId('toolbar')).toBeVisible({ timeout: 20000 });
  return lines;
}
async function openBoard(page: Page) {
  await page.getByTestId('file-input').setInputFiles(BOARD);
  await expect(page.getByTestId('statusbar')).toContainText('Components', { timeout: 30000 });
}
const cachedKeys = (page: Page) => page.evaluate((stamps) => new Promise<string[]>((res, rej) => {
  const r = indexedDB.open('boardripper-cache');
  r.onerror = () => rej(r.error);
  r.onsuccess = () => {
    const db = r.result, q = db.transaction('boards').objectStore('boards').getAllKeys();
    q.onsuccess = () => { db.close(); res((q.result as string[]).filter(k => k !== stamps)); };
  };
}), STAMPS_KEY);
const pageIdb = (page: Page) => page.evaluate(() => (window as unknown as { __idb: { puts: number; readAll: number } }).__idb);
const hasBoard = async (page: Page) => (await cachedKeys(page)).some(k => k.startsWith('tomu-fpga.kicad_pcb:'));

test('the parse worker writes the cache entry, and the next visit opens from it', async ({ page }) => {
  const lines = await start(page);
  await openBoard(page);
  await expect.poll(() => hasBoard(page)).toBe(true);
  expect(await pageIdb(page)).toEqual({ puts: 0, readAll: 0 });
  await page.reload();
  await expect(page.getByTestId('toolbar')).toBeVisible({ timeout: 20000 });
  await openBoard(page);
  expect(lines.some(l => l.includes('Loaded from cache: tomu-fpga.kicad_pcb'))).toBe(true);
});

test('a full cache is trimmed without reading the cached boards', async ({ page }) => {
  await start(page);
  // Opening the app creates the stores; the entries below are from before the write-time record.
  await openBoard(page);
  await expect.poll(() => hasBoard(page)).toBe(true);
  await page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>(r => { const q = indexedDB.open('boardripper-cache'); q.onsuccess = () => r(q.result); });
    const tx = db.transaction('boards', 'readwrite'), s = tx.objectStore('boards');
    s.clear();
    for (let i = 0; i < 25; i++) s.put({ key: `old${i}.brd:1:1`, timestamp: 1000 + i, data: {} });
    await new Promise(r => { tx.oncomplete = r; });
    db.close();
  });
  await page.reload();
  await expect(page.getByTestId('toolbar')).toBeVisible({ timeout: 20000 });
  await openBoard(page);
  await expect.poll(() => hasBoard(page)).toBe(true);
  expect(await cachedKeys(page)).toHaveLength(20);
  expect(await pageIdb(page)).toEqual({ puts: 0, readAll: 0 });
});

test('a worker without storage hands the write back to the page', async ({ page }) => {
  // A browser that denies workers IndexedDB.
  await page.route('**/parse-worker*', async route => {
    const res = await route.fetch();
    await route.fulfill({ response: res, body: `Object.defineProperty(self, 'indexedDB', { get() { throw new DOMException('denied', 'SecurityError'); } });\n${await res.text()}` });
  });
  const lines = await start(page);
  await openBoard(page);
  await expect.poll(() => hasBoard(page)).toBe(true);
  expect(lines.some(l => /cache put: \d+ms \(page\)/.test(l))).toBe(true);
});
