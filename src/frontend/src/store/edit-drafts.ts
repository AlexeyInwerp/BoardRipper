/**
 * Edited copies as this browser keeps them: every change is here from the
 * moment it is made, a file exists only once the user saves one.
 *
 * A draft is the edit log plus the board it was made on. That board's own file
 * is kept beside it (`bases`), so a copy opens again without the server, the
 * folder or the original — also after a re-export changed or moved it. Edits
 * name parts by their place in that very file and are never replayed on
 * another one.
 *
 * Writes carry a revision: one that finds another window's entry hands it back
 * for merging instead of overwriting it (`board-edit-store.ts`).
 */
import { Emitter } from './emitter';
import { log } from './log-store';
import { withIds, type LoggedOp } from '../editor/edit-log';
import { editedTitle, readStamp, trailStamp, versionedTitle } from '../editor/edit-trail';

/** A file this copy was written to, and the log entries it holds: the first
 *  `n` of the draft's own, the last of them `id`. */
export interface SavedMark {
  id: string; n: number; at: number; file: string;
  /** Version number the file has (none: written before there were numbers). */
  v?: number;
  where: 'download' | 'library' | 'disk';
  /** Library file, and the version of it that was written — saving on goes
   *  into the same file only while it still is that version. */
  fileId?: number; size?: number; modTime?: number;
  /** Desktop app: full path. */
  path?: string;
}

/** The file a draft's edits were made on. */
export interface DraftBase {
  name: string; size: number; lastModified: number;
  /** Revision of a multi-revision file. */
  rev?: number;
  /** Library id, when it came from there. */
  fileId?: number;
}

export interface Draft {
  id: string;
  /** Identity the saved file carries, the same through every save. */
  copy: string;
  /** "820-02652 (edited)" — the tab's and the file's name, without the version. */
  title: string;
  base: DraftBase;
  /** The file at the start of the trail: the base, or what the base was made from. */
  original: { name: string; size: number };
  /** Edits the base file already held when it was opened. Shown, not replayed. */
  past: LoggedOp[];
  ops: LoggedOp[];
  /** The file that Save writes on into. */
  saved: SavedMark | null;
  /** The last download, which nothing follows up. */
  downloaded: SavedMark | null;
  updatedAt: number;
  rev: number;
}

/** The mark of the file with this stamp among those a copy was saved to. */
export function markWith(d: Pick<Draft, 'copy' | 'past' | 'ops' | 'saved' | 'downloaded'>, stamp: string): SavedMark | undefined {
  const { key } = readStamp(stamp);
  return [d.saved, d.downloaded].find(m => m && m.n > 0 && trailStamp({ copy: d.copy, ops: [...d.past, ...d.ops.slice(0, m.n)] }) === key) ?? undefined;
}

/** Changes that are not in the file `m` points to; all of them without one. */
export function unsavedSince(ops: readonly LoggedOp[], m: SavedMark | null): { n: number; diverged: boolean } {
  if (!m) return { n: ops.length, diverged: false };
  if (m.n === 0 || ops[m.n - 1]?.id === m.id) return { n: ops.length - m.n, diverged: false };
  return { n: Math.max(1, ops.length - m.n), diverged: true };
}

/** The number of the newest file written of a copy. */
export const lastVersion = (d: Pick<Draft, 'saved' | 'downloaded'>): number | undefined => Math.max(d.saved?.v ?? 0, d.downloaded?.v ?? 0) || undefined;
/** "820-02652 (edited) v3" — what the copy is called where people see it. */
export const draftName = (d: Pick<Draft, 'title' | 'saved' | 'downloaded'>) => versionedTitle(d.title, lastVersion(d));

/** The number the next file of a copy gets. What is in a file already keeps
 *  that file's number; anything else gets one no version has had, `known`
 *  being the highest seen elsewhere (the opened file, the library). */
export function nextVersion(d: Pick<Draft, 'ops' | 'saved' | 'downloaded'>, known = 0): number {
  for (const m of [d.saved, d.downloaded]) {
    if (!m?.v) continue;
    const u = unsavedSince(d.ops, m);
    if (!u.n && !u.diverged) return m.v;
  }
  return Math.max(known, lastVersion(d) ?? 0) + 1;
}

const DB_NAME = 'boardripper-edited-boards';
const OLD_DB = 'boardripper-board-edits';
const MIGRATED = 'boardripper-edited-boards-migrated';

const done = <T>(r: IDBRequest<T>) => new Promise<T>((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
const finished = (tx: IDBTransaction) => new Promise<void>((res, rej) => {
  tx.oncomplete = () => res();
  tx.onerror = () => rej(tx.error);
  tx.onabort = () => rej(tx.error ?? new Error('aborted'));
});

class EditDrafts extends Emitter {
  private dbp: Promise<IDBDatabase> | null = null;
  private map = new Map<string, Draft>();
  private _list: Draft[] = [];
  private channel: BroadcastChannel | null = null;
  /** Another window wrote (`gone`: deleted) this draft. */
  onRemote: ((id: string, rev: number, gone: boolean) => void) | null = null;
  /** The drafts known at start are in memory. Never rejects. */
  readonly ready: Promise<void>;

  constructor() {
    super();
    if (typeof BroadcastChannel !== 'undefined') {
      this.channel = new BroadcastChannel('boardripper-edited-boards');
      this.channel.onmessage = e => {
        const { id, rev, gone } = e.data as { id: string; rev: number; gone?: boolean };
        void (gone ? Promise.resolve(null) : this.read(id)).then(d => { this.keep(id, d); this.onRemote?.(id, rev, !!gone); }).catch(() => undefined);
      };
      // under vitest an open channel keeps Node alive
      (this.channel as unknown as { unref?: () => void }).unref?.();
    }
    this.ready = typeof indexedDB === 'undefined' ? Promise.resolve() : this.start().catch(e => { log.ui.warn('edited boards could not be read', e); });
  }

  /** Newest first, a stable reference while nothing changes. */
  get list(): readonly Draft[] { return this._list; }
  get(id: string): Draft | undefined { return this.map.get(id); }
  private keep(id: string, d: Draft | null) {
    if (d) this.map.set(id, d); else if (!this.map.delete(id)) return;
    this._list = [...this.map.values()].sort((a, b) => b.updatedAt - a.updatedAt);
    this.notify();
  }

  private db(): Promise<IDBDatabase> {
    this.dbp ??= new Promise<IDBDatabase>((res, rej) => {
      const r = indexedDB.open(DB_NAME, 1);
      r.onupgradeneeded = () => { r.result.createObjectStore('drafts', { keyPath: 'id' }); r.result.createObjectStore('bases'); };
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
      r.onblocked = () => rej(new Error('blocked'));
    }).catch(e => { this.dbp = null; throw e; });   // a failed open is tried again, not kept
    return this.dbp;
  }

  private async start() {
    await this.migrate().catch(e => log.ui.warn('edits of an earlier version could not be taken over', e));
    const d = await this.db();
    for (const x of await done(d.transaction('drafts').objectStore('drafts').getAll()) as Draft[]) if (!this.map.has(x.id)) this.map.set(x.id, x);
    this._list = [...this.map.values()].sort((a, b) => b.updatedAt - a.updatedAt);
    this.notify();
  }

  /** Logs from before copies existed were tied to a file by name and size, and
   *  replayed whenever it was opened. Each becomes a copy; the old store stays. */
  private async migrate() {
    let was: string | null = null;
    try { was = localStorage.getItem(MIGRATED); } catch { /* private mode */ }
    if (was) return;
    const old = await new Promise<IDBDatabase>((res, rej) => {
      const r = indexedDB.open(OLD_DB, 1);
      r.onupgradeneeded = () => r.result.createObjectStore('logs', { keyPath: 'fileKey' });
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    });
    interface OldLog { fileKey: string; fileName: string; ops: LoggedOp[]; updatedAt: number }
    const logs = await done(old.transaction('logs').objectStore('logs').getAll()) as OldLog[];
    old.close();
    const d = await this.db(), tx = d.transaction('drafts', 'readwrite'), taken = new Set<string>();
    for (const l of logs) {
      if (!l.ops?.length) continue;
      const m = /:(\d+)(?:@r(\d+))?$/.exec(l.fileKey);
      const base: DraftBase = { name: l.fileName, size: Number(m?.[1]) || 0, lastModified: 0, ...(m?.[2] ? { rev: Number(m[2]) } : {}) };
      const title = editedTitle(l.fileName, n => taken.has(n));
      taken.add(title);
      // the same id from every window that gets here at once
      let h = 5381;
      for (const c of l.fileKey) h = (h * 33 + c.charCodeAt(0)) >>> 0;
      const id = `log${h.toString(36)}`;
      tx.objectStore('drafts').put({ id, copy: id, title, base, original: { name: base.name, size: base.size }, past: [], ops: withIds(l.ops), saved: null, downloaded: null, updatedAt: l.updatedAt, rev: 1 } satisfies Draft);
    }
    await finished(tx);
    try { localStorage.setItem(MIGRATED, '1'); } catch { /* private mode */ }
  }

  async read(id: string): Promise<Draft | null> {
    return (await done((await this.db()).transaction('drafts').objectStore('drafts').get(id)) as Draft | undefined) ?? null;
  }

  /** Write when the record is still the one the caller knows; else hand back
   *  the other one and write nothing. */
  async write(rec: Draft, expect: number): Promise<Draft | null> {
    const tx = (await this.db()).transaction('drafts', 'readwrite');
    let other: Draft | null = null;
    const os = tx.objectStore('drafts');
    const g = os.get(rec.id);
    g.onsuccess = () => {
      const cur = g.result as Draft | undefined;
      if (cur && cur.rev !== expect) { other = cur; return; }
      os.put(rec);
    };
    await finished(tx);
    this.keep(rec.id, other ?? rec);
    if (!other) this.channel?.postMessage({ id: rec.id, rev: rec.rev });
    return other;
  }

  async remove(id: string) {
    const tx = (await this.db()).transaction(['drafts', 'bases'], 'readwrite');
    tx.objectStore('drafts').delete(id);
    tx.objectStore('bases').delete(id);
    await finished(tx);
    this.keep(id, null);
    this.channel?.postMessage({ id, rev: 0, gone: true });
  }

  /** Keep the file the edits were made on. A copy of its bytes: a File picked
   *  from disk can become unreadable, or be another version, by next week. */
  async putBase(id: string, file: File) {
    const bytes = await file.arrayBuffer();
    const tx = (await this.db()).transaction('bases', 'readwrite');
    tx.objectStore('bases').put(bytes, id);
    await finished(tx);
  }
  async getBase(d: Draft): Promise<File | null> {
    const bytes = await done((await this.db()).transaction('bases').objectStore('bases').get(d.id)) as ArrayBuffer | undefined;
    return bytes ? new File([bytes], d.base.name, { lastModified: d.base.lastModified }) : null;
  }
}

export const editDrafts = new EditDrafts();
