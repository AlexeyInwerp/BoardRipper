/**
 * Editor mode: the edit log of each open board, undo / redo, persistence,
 * KiCad export — the one place every edit goes through, whether it comes
 * from the Edit panel, a key or menu on the board or an MCP tool.
 *
 * The board a tab shows while edited is `replayLog(base, log)`, where `base`
 * is the board the file parsed to. The log is written to IndexedDB with every
 * edit (key: file name, size and revision) and replayed when that file is
 * opened again. A FILE is written only by Download or Save to Incoming; the
 * tab keeps showing the original plus its log.
 *
 * What may never happen here is an edit getting lost or landing on another
 * part (review 2026-12-24):
 *  - entries carry the identity of their part (`editor/edit-log.ts`); one that
 *    does not fit is held back and listed, never dropped;
 *  - a log is never written before the stored one was read, and a write that
 *    finds another window's entries merges with them;
 *  - whatever swaps the board under the log (re-parse, revision, filters)
 *    replays the log on the new base;
 *  - a write that fails is shown, and closing the page then asks.
 */
import { Emitter } from './emitter';
import { boardStore } from './board-store';
import { log } from './log-store';
import { t } from '../i18n';
import { applyEdits, assignEditKeys, ensureEditKeys, describeOp, EditError, findPinIndex, normDeg, padCorners, partAngle, type EditOp, type NewPin } from '../editor/board-edit';
import { mergeLogs, newOpId, refOf, replayLog, withIds, type LoggedOp } from '../editor/edit-log';
import { writeKiCad, type ExportLeft } from '../editor/export-kicad';
import { verifyExport, type ExportCheck } from '../editor/verify-export';
import { footprintPins, presetById, type FootprintSpec } from '../editor/part-presets';
import type { BoardData, Part, Point } from '../parsers/types';

/** `carry`: a part is on the pointer and the next click puts it down. */
export type EditTool = 'select' | 'move' | 'place' | 'carry';
type Side = 'top' | 'bottom';

export interface PlaceDraft {
  name: string;
  /** `shown`: the side the user is looking at when it is placed. */
  side: Side | 'shown';
  /** The pin pattern (editor/part-presets.ts). */
  spec: FootprintSpec;
  /** The preset the spec came from, '' once edited by hand. */
  presetId: string;
  value: string;
  package: string;
  /** Turn on screen, counter-clockwise, degrees — the same sense as the
   *  Rotation field of a part. Any angle. */
  rotation: number;
  /** A copied part: its own pins instead of the pattern. */
  copy?: { of: string; pins: NewPin[] };
}

/** Where the last file came from, and which log entries it holds. */
export interface SavedMark { id: string; n: number; at: number; file: string; where: 'download' | 'library'; fileId?: number }

interface Session {
  tabId: number;
  fileKey: string;
  fileName: string;
  base: BoardData;
  /** The board this store last put in the tab (base when nothing applies). */
  shown: BoardData;
  ops: LoggedOp[];
  redo: LoggedOp[];
  saved: SavedMark | null;
  /** The stored log has been read; before that nothing may be written. */
  ready: boolean;
  store: 'ok' | 'failed';
  /** The stored record's revision and content this window last saw. */
  rev: number;
  synced: LoggedOp[];
  dirty: boolean;
  writing: boolean;
}

// ── IndexedDB ───────────────────────────────────────────────────────────

const DB_NAME = 'boardripper-board-edits';
const STORE = 'logs';
interface StoredLog { fileKey: string; fileName: string; ops: LoggedOp[]; updatedAt: number; rev?: number; saved?: SavedMark | null }

let dbp: Promise<IDBDatabase> | null = null;
function db(): Promise<IDBDatabase> {
  dbp ??= new Promise<IDBDatabase>((res, rej) => {
    const r = indexedDB.open(DB_NAME, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(STORE, { keyPath: 'fileKey' });
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
    r.onblocked = () => rej(new Error('blocked'));
  }).catch(e => { dbp = null; throw e; });   // a failed open is tried again, not kept
  return dbp;
}
async function readLog(fileKey: string): Promise<StoredLog | null> {
  const d = await db();
  return new Promise((res, rej) => {
    const r = d.transaction(STORE).objectStore(STORE).get(fileKey);
    r.onsuccess = () => res((r.result as StoredLog) ?? null);
    r.onerror = () => rej(r.error);
  });
}
/** Write when the record is still the one we know; else hand back the other. */
async function writeLog(rec: StoredLog, expect: number): Promise<StoredLog | null> {
  const d = await db();
  return new Promise((res, rej) => {
    const tx = d.transaction(STORE, 'readwrite');
    let other: StoredLog | null = null;
    const os = tx.objectStore(STORE);
    const g = os.get(rec.fileKey);
    g.onsuccess = () => {
      const cur = g.result as StoredLog | undefined;
      if (cur && (cur.rev ?? 0) !== expect) { other = cur; return; }
      os.put(rec);
    };
    tx.oncomplete = () => res(other);
    tx.onerror = () => rej(tx.error);
    tx.onabort = () => rej(tx.error ?? new Error('aborted'));
  });
}

const DEFAULT_DRAFT: PlaceDraft = { name: '', side: 'shown', spec: { ...presetById('C-0402')!.spec }, presetId: 'C-0402', value: '', package: '0402', rotation: 0 };

export interface ApplyResult {
  applied: number;
  /** ops refused, with the reason — a batch applies what it can. */
  errors: { index: number; error: string }[];
}

/** What the board renderer of a tab tells the editor. */
export interface EditEye {
  /** +1 when a positive raw turn shows clockwise on screen, −1 otherwise. */
  turnSense: (side: Side) => number;
  /** Where the pointer is over the board (view coordinates), null when not. */
  pointer: () => { at: Point; side: Side | 'both'; clientX: number; clientY: number } | null;
  /** Open the editor's menu where the pointer is. */
  menu: () => void;
}

/** The menu a right-click opens while editing. */
export interface EditMenu {
  x: number; y: number;
  tabId: number;
  partIndex: number | null;
  /** Where the click landed, and the side a new part goes on. */
  at: Point; side: Side;
  /** Open the ordinary board menu instead. */
  other: () => void;
}

const STEP_KEY = 'boardripper-edit-turn-step';
export const TURN_STEPS = [90, 45, 30, 15, 5, 1] as const;
function loadStep(): number {
  try { const v = Number(localStorage.getItem(STEP_KEY)); return (TURN_STEPS as readonly number[]).includes(v) ? v : 90; } catch { return 90; }
}

class BoardEditStore extends Emitter {
  private _tool: EditTool = 'select';
  private _active = false;
  private _step = loadStep();
  private _draft: PlaceDraft = { ...DEFAULT_DRAFT };
  private _carry: { tabId: number; partIndex: number; grab: Point } | null = null;
  private _menu: EditMenu | null = null;
  private sessions = new Map<number, Session>();
  private eyes = new Map<number, EditEye>();
  private channel: BroadcastChannel | null = null;
  private _version = 0;
  private _snap: { version: number } = { version: 0 };
  private askedPersist = false;

  constructor() {
    super();
    boardStore.subscribe(() => this.onBoards());
    if (typeof BroadcastChannel !== 'undefined') {
      this.channel = new BroadcastChannel('boardripper-board-edits');
      this.channel.onmessage = e => { for (const s of this.sessions.values()) if (s.fileKey === e.data?.fileKey && s.rev !== e.data.rev) void this.pull(s); };
      // under vitest an open channel keeps Node alive
      (this.channel as unknown as { unref?: () => void }).unref?.();
    }
    if (typeof window !== 'undefined') {
      window.addEventListener('beforeunload', e => {
        if ([...this.sessions.values()].some(s => s.ops.length > 0 && (s.dirty || s.writing || (s.store === 'failed' && this.unsavedOf(s).n > 0)))) e.preventDefault();
      });
    }
  }

  /** Stable snapshot for useSyncExternalStore. */
  get snapshot() { return this._snap; }
  private bump() { this._version++; this._snap = { version: this._version }; this.notify(); }

  // ── mode, tool, draft ────────────────────────────────────────────────

  /** Edit mode is on: the Edit panel is up. Keys and the right-click menu
   *  belong to the editor then. */
  get active() { return this._active; }
  setActive(on: boolean) {
    if (this._active === on) return;
    this._active = on;
    if (!on) { this._tool = 'select'; this._carry = null; this._menu = null; }
    this.bump();
  }
  /** A tool other than Select takes the board's clicks. */
  get enabled() { return this._tool !== 'select'; }
  get tool() { return this._tool; }
  setTool(tool: EditTool) {
    if (tool === 'carry') return;                 // only with a part: pickUp()
    if (tool === 'place') this.freshName();
    this._tool = tool; this._carry = null; this.bump();
  }
  /** Leave whatever is under way. True when there was something to leave. */
  cancel(): boolean {
    if (this._menu) { this._menu = null; this.bump(); return true; }
    if (this._tool === 'select') return false;
    this._tool = 'select'; this._carry = null; this.bump();
    return true;
  }

  get step() { return this._step; }
  setStep(v: number) { this._step = v; try { localStorage.setItem(STEP_KEY, String(v)); } catch { /* private mode */ } this.bump(); }

  get draft(): PlaceDraft { return this._draft; }
  setDraft(d: Partial<PlaceDraft>) { this._draft = { ...this._draft, ...d }; this.bump(); }
  setDraftSpec(d: Partial<FootprintSpec>) { this._draft = { ...this._draft, spec: { ...this._draft.spec, ...d }, presetId: '', copy: undefined }; this.bump(); }
  turnDraft(ccw: number) { this.setDraft({ rotation: normDeg(this._draft.rotation + ccw) }); }
  /** Take a preset: its pattern, package and the next free refdes with its prefix. */
  usePreset(id: string) {
    const p = presetById(id);
    if (!p) return;
    this._draft = { ...this._draft, spec: { ...p.spec }, presetId: id, package: p.package, name: this.freeName(`${p.prefix}9000`), copy: undefined };
    this.bump();
  }
  private freeName(from: string, tabId?: number): string {
    const id = tabId ?? boardStore.activeTabId;
    const raw = id != null ? boardStore.getTab(id)?.board : null;
    return raw ? nextFreeName(raw, from) : `${from.replace(/\d+$/, '')}9001`;
  }
  /** The draft's name, moved on when the board has it by now. */
  private freshName() {
    const id = boardStore.activeTabId;
    const raw = id != null ? boardStore.getTab(id)?.board : null;
    const d = this._draft;
    if (!raw) return;
    if (!d.name) { this._draft = { ...d, name: this.freeName(`${presetById(d.presetId)?.prefix ?? 'X'}9000`) }; return; }
    if (raw.parts.some(p => p.name === d.name)) this._draft = { ...d, name: nextFreeName(raw, d.name) };
  }
  /** The draft's pins before its turn, y down, offsets from its centre — what
   *  the preview draws (it turns them by `draft.rotation`). */
  draftPins(d: PlaceDraft = this._draft): NewPin[] { return d.copy?.pins ?? footprintPins(d.spec); }

  get menu() { return this._menu; }
  openMenu(m: EditMenu) { this._menu = m; this.bump(); }
  closeMenu() { if (this._menu) { this._menu = null; this.bump(); } }

  // ── sessions ──────────────────────────────────────────────────────────

  private fileKeyFor(tabId: number): { key: string; name: string } | null {
    const tab = boardStore.getTab(tabId);
    if (!tab) return null;
    const i = boardStore.tabs.findIndex(x => x.id === tabId);
    const size = boardStore.openBoardEntries()[i]?.fileSize ?? 0;
    const revs = (tab.unedited ?? tab.board)?.revisions;
    const rev = revs && revs.length > 1 ? `@r${(tab.unedited ?? tab.board)!.activeRevision ?? 0}` : '';
    return { key: `${tab.fileName}:${size}${rev}`, name: tab.fileName };
  }

  /** Follow the open boards: a session for each, its stored log read once, and
   *  the log replayed whenever something else put another board in the tab. */
  private onBoards() {
    for (const [id] of this.sessions) if (!boardStore.getTab(id)) this.sessions.delete(id);
    for (const [id] of this.eyes) if (!boardStore.getTab(id)) this.eyes.delete(id);
    for (const tab of boardStore.tabs) {
      if (!tab.board) continue;
      const s = this.sessions.get(tab.id);
      if (s && s.shown === tab.board) continue;
      const fk = this.fileKeyFor(tab.id);
      if (!fk) continue;
      if (s && s.fileKey === fk.key) {           // re-parsed or filtered: same file, new base
        s.base = tab.board;
        assignEditKeys(s.base);
        s.shown = tab.board;
        if (s.ops.length) this.show(s, false);
        continue;
      }
      assignEditKeys(tab.board);
      const ns: Session = { tabId: tab.id, fileKey: fk.key, fileName: fk.name, base: tab.board, shown: tab.board, ops: [], redo: [], saved: null, ready: false, store: 'ok', rev: 0, synced: [], dirty: false, writing: false };
      this.sessions.set(tab.id, ns);
      void this.load(ns);
    }
  }

  private async load(s: Session) {
    let rec: StoredLog | null = null;
    try { rec = await readLog(s.fileKey); }
    catch (e) { log.ui.warn('edit log read failed', e); s.store = 'failed'; }
    if (this.sessions.get(s.tabId) !== s) return;
    s.ready = true;
    if (rec) {
      s.rev = rec.rev ?? 0;
      s.saved = rec.saved ?? null;
      s.ops = withIds(rec.ops);
      s.synced = s.ops;
      if (s.ops.length) {
        const held = this.show(s, false);
        const n = s.ops.length - held;
        if (n) boardStore.addToast(t('toast.edit.restored', 'Restored {n, plural, one {# edit} other {# edits}} to {file} (Edit panel)', { n, file: s.fileName }), 'info');
      }
    }
    this.bump();
  }

  /** Another window wrote this file's log: take its version, keep our own new entries. */
  private async pull(s: Session) {
    if (!s.ready || s.writing || s.dirty) return;   // our own write meets it and merges
    try {
      const rec = await readLog(s.fileKey);
      if (!rec || this.sessions.get(s.tabId) !== s || s.dirty || (rec.rev ?? 0) === s.rev) return;
      this.adopt(s, rec);
    } catch (e) { log.ui.warn('edit log read failed', e); }
  }
  private adopt(s: Session, rec: StoredLog) {
    const before = s.ops.map(o => o.id).join();
    s.ops = mergeLogs(rec.ops, s.synced, s.ops);
    s.rev = rec.rev ?? 0;
    s.synced = rec.ops;
    if (rec.saved && (!s.saved || rec.saved.at > s.saved.at)) s.saved = rec.saved;
    if (s.ops.map(o => o.id).join() !== before) { s.redo = []; this.show(s, true); }
    this.bump();
  }

  /** Replay the log on the base and show the result. Returns how many held. */
  private show(s: Session, keepSelection: boolean): number {
    const were = new Set(s.ops.filter(o => o.held).map(o => o.id));
    const { board, ops, held } = replayLog(s.base, s.ops);
    s.ops = ops;
    s.shown = board;
    boardStore.replaceTabBoard(s.tabId, board, { keepSelection: keepSelection && board.parts.length === boardStore.getTab(s.tabId)?.board?.parts.length, unedited: s.base });
    const fresh = ops.filter(o => o.held && !were.has(o.id)).length;
    if (fresh) boardStore.addToast(t('toast.edit.held', '{n, plural, one {# edit does} other {# edits do}} not fit {file} as it is now. Nothing is lost: see the Log in the Edit panel.', { n: fresh, file: s.fileName }), 'error', undefined, 12000);
    this.bump();
    return held;
  }

  private persist(s: Session) {
    s.dirty = true;
    if (!this.askedPersist) { this.askedPersist = true; void navigator.storage?.persist?.().catch(() => undefined); }
    if (s.writing) return;
    s.writing = true;
    void (async () => {
      try {
        while (s.dirty) {
          s.dirty = false;
          const ops = s.ops, rev = s.rev + 1;
          const other = await writeLog({ fileKey: s.fileKey, fileName: s.fileName, ops, updatedAt: Date.now(), rev, saved: s.saved }, s.rev);
          if (other) {
            this.adopt(s, other);
            s.dirty = true;
            boardStore.addToast(t('toast.edit.merged', '{file} was also edited in another window. Both windows now hold all edits.', { file: s.fileName }), 'info');
            continue;
          }
          s.rev = rev; s.synced = ops;
          this.channel?.postMessage({ fileKey: s.fileKey, rev });
        }
        if (s.store !== 'ok') { s.store = 'ok'; this.bump(); }
      } catch (e) {
        log.ui.warn('edit log write failed', e);
        s.dirty = false;
        if (s.store !== 'failed') {
          s.store = 'failed';
          boardStore.addToast(t('toast.edit.storeFailed', 'This browser cannot keep your edits ({error}). Save them to a file before you close the page.', { error: (e as Error)?.message ?? String(e) }), 'error', undefined, 15000);
          this.bump();
        }
      } finally { s.writing = false; }
    })();
  }

  /** The tab to act on: the given one, else the active board tab. */
  private tabIdOr(tabId?: number): number {
    const id = tabId ?? boardStore.activeTabId;
    if (id == null || !boardStore.getTab(id)?.board) throw new EditError(t('edit.err.noBoard', 'no board open'));
    return id;
  }
  private sessionOr(tabId?: number): Session {
    const id = this.tabIdOr(tabId);
    if (!this.sessions.has(id)) this.onBoards();
    return this.sessions.get(id)!;
  }

  // ── applying ─────────────────────────────────────────────────────────

  /**
   * Apply ops to a tab's board, log them, show the result. One pass; a
   * refused op comes back in `errors` by its place in `ops`, the rest apply.
   */
  apply(input: EditOp[], opts: { tabId?: number; by?: 'user' | 'mcp' } = {}): ApplyResult {
    const s = this.sessionOr(opts.tabId);
    if (!s.ready) throw new EditError(t('edit.err.loading', 'the saved edits of this file are still being read, try again in a moment'));
    const tab = boardStore.getTab(s.tabId)!;
    const cur = tab.board!;
    ensureEditKeys(cur);
    const partAt = new Map(cur.parts.map(p => [p.editKey!, p]));
    // Drop what changes nothing — a field committed twice, a rename to the name
    // it has — judged against the batch so far, and note the name a rename
    // replaced so the log reads "N11221 → Q7108".
    const names = new Map(cur.parts.map(p => [p.editKey!, p.name]));
    const metas = new Map<string, Record<string, unknown>>();
    const ops: LoggedOp[] = [], from: number[] = [];
    input.forEach((op, i) => {
      let o: EditOp = op;
      if (op.op === 'renamePart') {
        const was = names.get(op.part), to = op.to.trim();
        if (was === to) return;
        if (was !== undefined) { o = { ...op, was }; names.set(op.part, to); }
      } else if (op.op === 'renameNet') { if (op.from === op.to.trim()) return; }
      else if (op.op === 'setPartMeta') {
        const meta = metas.get(op.part) ?? { ...(partAt.get(op.part)?.meta ?? {}) };
        const f = (['value', 'package', 'description', 'note', 'partType', 'serial'] as const).filter(k => op[k] !== undefined && (op[k] || undefined) !== (meta[k] || undefined));
        if (!f.length && partAt.has(op.part)) return;
        for (const k of f) meta[k] = op[k] || undefined;
        metas.set(op.part, meta);
      }
      const key = 'part' in o ? /^o:(\d+)$/.exec(o.part) : null;
      const basePart = key ? s.base.parts[Number(key[1])] : undefined;
      ops.push({ ...o, at: Date.now(), by: opts.by ?? 'user', id: newOpId(), ...(basePart ? { ref: refOf(basePart) } : {}) });
      from.push(i);
    });
    if (!ops.length) return { applied: 0, errors: [] };
    const errors: ApplyResult['errors'] = [], bad = new Set<number>();
    const board = applyEdits(cur, ops, (k, e) => { bad.add(k); errors.push({ index: from[k], error: e.message }); });
    const ok = ops.filter((_, k) => !bad.has(k));
    if (ok.length) {
      s.ops = [...s.ops, ...ok];
      s.redo = [];
      s.shown = board;
      const keep = !ok.some(o => o.op === 'deletePart');
      const prevNet = tab.selection.highlightedNet;
      boardStore.replaceTabBoard(s.tabId, board, { keepSelection: keep, unedited: s.base });
      if (prevNet && !board.nets.has(prevNet)) {
        let n = prevNet;
        for (const o of ok) if (o.op === 'renameNet' && o.from === n) n = o.to;
        if (n !== prevNet && board.nets.has(n) && boardStore.activeTabId === s.tabId) boardStore.highlightNet(n);
      }
      this.persist(s);
      this.bump();
    }
    return { applied: ok.length, errors };
  }

  /** Apply one op, throwing its error — for the panel's fields. */
  applyOne(op: EditOp, tabId?: number, by: 'user' | 'mcp' = 'user') {
    const r = this.apply([op], { tabId, by });
    if (r.errors.length) throw new EditError(r.errors[0].error);
  }

  private reshapes = (o: LoggedOp) => o.op === 'addPart' || o.op === 'deletePart';

  /** Undo the last `n` edits. `by: 'mcp'` stops at the user's own: an agent
   *  takes back only what it did. */
  undo(tabId?: number, n = 1, by?: 'mcp'): number {
    const s = this.sessionOr(tabId);
    let k = Math.min(n, s.ops.length);
    if (by) { let m = 0; while (m < k && s.ops[s.ops.length - 1 - m].by === by) m++; k = m; }
    if (!k) return 0;
    const undone = s.ops.slice(s.ops.length - k);
    s.ops = s.ops.slice(0, s.ops.length - k);
    s.redo = [...s.redo, ...undone.slice().reverse()];
    this.show(s, !undone.some(this.reshapes));
    this.persist(s);
    return k;
  }

  /** Undo back to (and including) the edit at `index` in the log. */
  undoTo(index: number, tabId?: number): number {
    const s = this.sessionOr(tabId);
    if (index < 0 || index >= s.ops.length) return 0;
    return this.undo(tabId, s.ops.length - index);
  }

  redo(tabId?: number, n = 1): number {
    const s = this.sessionOr(tabId);
    const k = Math.min(n, s.redo.length);
    if (!k) return 0;
    const back = s.redo.slice(s.redo.length - k).reverse();
    s.redo = s.redo.slice(0, s.redo.length - k);
    s.ops = [...s.ops, ...back];
    this.show(s, !back.some(this.reshapes));
    this.persist(s);
    return k;
  }

  /** Throw every edit away and show the file as it parsed. */
  discardAll(tabId?: number) {
    const s = this.sessionOr(tabId);
    s.ops = [];
    s.redo = [];
    this.show(s, false);
    this.persist(s);
  }

  history(tabId?: number): { ops: LoggedOp[]; redo: LoggedOp[]; fileName: string } {
    const id = tabId ?? boardStore.activeTabId;
    const s = id != null ? this.sessions.get(id) : undefined;
    return { ops: s?.ops ?? [], redo: s?.redo ?? [], fileName: s?.fileName ?? '' };
  }

  /** Edits no file holds. `diverged`: the last file has edits undone since. */
  private unsavedOf(s: Session): { n: number; diverged: boolean } {
    const m = s.saved;
    if (!m) return { n: s.ops.length, diverged: false };
    if (m.n === 0 ? true : s.ops[m.n - 1]?.id === m.id) return { n: s.ops.length - m.n, diverged: false };
    return { n: Math.max(1, s.ops.length - m.n), diverged: true };
  }
  /** What the save bar says: edits not in a file, the last file, and whether
   *  this browser keeps the log at all. */
  saveState(tabId?: number): { unsaved: number; diverged: boolean; saved: SavedMark | null; kept: boolean; held: number } {
    const id = tabId ?? boardStore.activeTabId;
    const s = id != null ? this.sessions.get(id) : undefined;
    if (!s) return { unsaved: 0, diverged: false, saved: null, kept: true, held: 0 };
    const u = this.unsavedOf(s);
    return { unsaved: u.n, diverged: u.diverged, saved: s.saved, kept: s.store === 'ok', held: s.ops.filter(o => o.held).length };
  }

  /** Human line for an op, with part names as they are now. */
  describe(op: EditOp, tabId?: number): string {
    const id = tabId ?? boardStore.activeTabId;
    const raw = id != null ? boardStore.getTab(id)?.board : null;
    const base = id != null ? this.sessions.get(id)?.base : null;
    const ref = (op as LoggedOp).ref;
    const nameOf = (k: string) => raw?.parts.find(p => p.editKey === k)?.name ?? ref?.n ?? base?.parts.find(p => p.editKey === k)?.name ?? k;
    return describeOp(op, nameOf);
  }

  // ── lookups the panel and MCP share ──────────────────────────────────

  /** Raw part (tab.board) by refdes or edit key. */
  findPart(ref: string, tabId?: number): Part | null {
    const id = this.tabIdOr(tabId);
    const b = boardStore.getTab(id)!.board!;
    ensureEditKeys(b);
    const want = String(ref);
    return b.parts.find(p => p.editKey === want) ?? b.parts.find(p => p.name === want)
      ?? b.parts.find(p => p.name.toLowerCase() === want.toLowerCase()) ?? null;
  }

  keyOf(ref: string, tabId?: number): string {
    const p = this.findPart(ref, tabId);
    if (!p) throw new EditError(t('edit.err.noPart', 'part not found: {part}', { part: ref }));
    return p.editKey!;
  }

  /** Net names on the tab's board that start with / contain `q`, nets
   *  with more pins first. */
  suggestNets(q: string, limit = 12, tabId?: number): { name: string; pins: number }[] {
    const id = tabId ?? boardStore.activeTabId;
    const b = id != null ? boardStore.getTab(id)?.board : null;
    if (!b) return [];
    const lq = q.trim().toLowerCase();
    const rows: { name: string; pins: number; rank: number }[] = [];
    for (const n of b.nets.values()) {
      const ln = n.name.toLowerCase();
      const rank = !lq ? 2 : ln === lq ? 0 : ln.startsWith(lq) ? 1 : ln.includes(lq) ? 2 : -1;
      if (rank >= 0) rows.push({ name: n.name, pins: n.pinIndices.length, rank });
    }
    rows.sort((a, b) => a.rank - b.rank || b.pins - a.pins || a.name.localeCompare(b.name));
    return rows.slice(0, limit).map(({ name, pins }) => ({ name, pins }));
  }

  // ── view ↔ raw ───────────────────────────────────────────────────────

  /**
   * The view (`boardStore.board`, deriveBoardView's output) and the raw board
   * differ for XZZ packs by a per-board slide and a mirror along one axis, and
   * after "Swap sides" by the side. Both maps are axis-aligned: raw = s·view + c.
   * The slide comes from the part nearest to `at`; the mirror from another
   * part of the same board and side far away from it — never from the pins of
   * one part, whose two pins mostly share an x or a y and say nothing.
   */
  viewToRaw(tabId: number, at: Point, side: Side): { sx: number; sy: number; cx: number; cy: number; side: Side; boardIndex?: number } {
    const raw = boardStore.getTab(tabId)?.board;
    const view = boardStore.viewBoardFor(tabId);
    const n = raw && view ? Math.min(raw.parts.length, view.parts.length) : 0;
    let a = -1, bd = Infinity;
    for (let i = 0; i < n; i++) {
      const vp = view!.parts[i];
      if (vp.hidden || vp.side !== side) continue;
      const d = Math.hypot(vp.origin.x - at.x, vp.origin.y - at.y);
      if (d < bd) { bd = d; a = i; }
    }
    if (a < 0) return { sx: 1, sy: 1, cx: 0, cy: 0, side };
    const va = view!.parts[a], ra = raw!.parts[a];
    const rawSide: Side = ra.side === 'both' ? side : ra.side;
    if (raw === view) return { sx: 1, sy: 1, cx: 0, cy: 0, side, boardIndex: ra.boardIndex };
    let sx = 1, sy = 1, fx = 1, fy = 1;
    for (let i = 0; i < n; i++) {
      const vp = view!.parts[i], rp = raw!.parts[i];
      if (vp.hidden || vp.side !== va.side || rp.side !== ra.side || rp.boardIndex !== ra.boardIndex) continue;
      const dx = vp.origin.x - va.origin.x, dy = vp.origin.y - va.origin.y;
      const ex = rp.origin.x - ra.origin.x, ey = rp.origin.y - ra.origin.y;
      if (Math.abs(Math.abs(dx) - Math.abs(ex)) > 1 || Math.abs(Math.abs(dy) - Math.abs(ey)) > 1) continue;
      if (Math.abs(dx) > fx) { fx = Math.abs(dx); sx = Math.sign(dx) * Math.sign(ex); }
      if (Math.abs(dy) > fy) { fy = Math.abs(dy); sy = Math.sign(dy) * Math.sign(ey); }
    }
    return { sx, sy, cx: ra.origin.x - sx * va.origin.x, cy: ra.origin.y - sy * va.origin.y, side: rawSide, boardIndex: ra.boardIndex };
  }

  /** The side the user calls Top — the file's bottom on a primary-bottom board. */
  userTop(tabId?: number): Side {
    const id = tabId ?? boardStore.activeTabId;
    return id != null && boardStore.getTab(id)?.board?.primarySide === 'bottom' ? 'bottom' : 'top';
  }

  setEye(tabId: number, eye: EditEye | null) { if (eye) this.eyes.set(tabId, eye); else this.eyes.delete(tabId); }
  pointer(tabId?: number) { const id = tabId ?? boardStore.activeTabId; return id != null ? this.eyes.get(id)?.pointer() ?? null : null; }
  menuAtPointer(tabId?: number) { const id = tabId ?? boardStore.activeTabId; if (id != null) this.eyes.get(id)?.menu(); }
  /** +1 when a layer shows y down as drawn, −1 when it shows it mirrored. */
  sense(tabId: number, side: Side) { return this.eyes.get(tabId)?.turnSense(side) ?? 1; }

  /** Raw and shown part at an index, and the way between their frames. */
  private look(partIndex: number, tabId?: number) {
    const id = this.tabIdOr(tabId);
    const raw = boardStore.getTab(id)!.board!;
    ensureEditKeys(raw);
    const part = raw.parts[partIndex];
    if (!part) throw new EditError(t('edit.err.noSuchPart', 'no such part'));
    const view = boardStore.viewBoardFor(id)?.parts[partIndex] ?? part;
    const side: Side = view.side === 'bottom' ? 'bottom' : 'top';
    const m = this.viewToRaw(id, view.origin, side);
    /** Raw degrees per degree clockwise on screen: +1 or −1. */
    return { id, part, view, side, m, turn: this.sense(id, side) * m.sx * m.sy };
  }

  /** Turn a part on screen, counter-clockwise by `ccw` degrees (any number). */
  turnOnScreen(partIndex: number, ccw: number, tabId?: number) {
    const { id, part, turn } = this.look(partIndex, tabId);
    this.applyOne({ op: 'rotatePart', part: part.editKey!, deg: -ccw * turn }, id);
  }
  /** The raw degrees of a counter-clockwise turn on screen, for a batch.
   *  `rawSide` is the side the part is on by then: an earlier flip in the same
   *  batch moves it to one that may be shown mirrored. */
  rawTurn(key: string, ccw: number, tabId: number, rawSide?: string): number {
    const i = boardStore.getTab(this.tabIdOr(tabId))!.board!.parts.findIndex(p => p.editKey === key);
    if (i < 0) return ccw;
    const { part, view, side, turn } = this.look(i, tabId);
    if (rawSide === undefined || rawSide === part.side) return -ccw * turn;
    const then: Side = side === 'bottom' ? 'top' : 'bottom';
    const m = this.viewToRaw(tabId, view.origin, then);
    return -ccw * this.sense(tabId, then) * m.sx * m.sy;
  }
  /** The angle a part sits at as the user sees it, counter-clockwise, 0–360. */
  shownAngle(partIndex: number, tabId?: number): number {
    try {
      const { part, turn } = this.look(partIndex, tabId);
      return Math.round(normDeg(-partAngle(part) * turn) * 10) / 10 % 360;
    } catch { return 0; }
  }
  setAngle(partIndex: number, want: number, tabId?: number) {
    const { part, turn } = this.look(partIndex, tabId);
    let d = normDeg(want + partAngle(part) * turn);
    if (d > 180) d -= 360;
    if (Math.abs(d) > 1e-6) this.turnOnScreen(partIndex, d, tabId);
  }
  /** Turn a part over onto the other side, pads mirrored. */
  flip(partIndex: number, tabId?: number) {
    const { id, part } = this.look(partIndex, tabId);
    this.applyOne({ op: 'setPartSide', part: part.editKey!, side: part.side === 'bottom' ? 'top' : 'bottom', mirror: true }, id);
  }
  /** Delete a part, with a way back in the toast. */
  remove(partIndex: number, tabId?: number) {
    const { id, part } = this.look(partIndex, tabId);
    this.applyOne({ op: 'deletePart', part: part.editKey! }, id);
    const mine = this.sessions.get(id)!.ops.at(-1)?.id;
    boardStore.addToast(t('toast.edit.deleted', 'Deleted {part}', { part: part.name }), 'info', {
      label: t('edit.undoShort', 'Undo'),
      run: () => {
        const last = this.sessions.get(id)?.ops.at(-1);
        if (last && last.id === mine) this.undo(id);
        else boardStore.addToast(t('toast.edit.undoLater', 'Other edits came after it. Use Undo to here in the Log.'), 'info');
      },
    }, 8000);
  }

  /** Move a part by a delta seen in the view. */
  moveInView(partIndex: number, dxView: number, dyView: number, tabId?: number, by: 'user' | 'mcp' = 'user') {
    const { id, part, m } = this.look(partIndex, tabId);
    this.applyOne({ op: 'movePart', part: part.editKey!, dx: m.sx * dxView, dy: m.sy * dyView }, id, by);
  }

  /** Put a part on the pointer; the next click on the board sets it down. */
  pickUp(partIndex: number, tabId?: number) {
    const { id, view } = this.look(partIndex, tabId);
    this._carry = { tabId: id, partIndex, grab: this.pointer(id)?.at ?? view.origin };
    this._tool = 'carry';
    this.bump();
  }
  get carry() { return this._carry; }
  dropAt(at: Point) {
    const c = this._carry;
    this._carry = null;
    this._tool = 'select';
    this.bump();
    if (c) this.moveInView(c.partIndex, at.x - c.grab.x, at.y - c.grab.y, c.tabId);
  }

  /** Copy a part into the draft: its pads, nets, value and angle. Placing
   *  goes on from there. */
  duplicate(partIndex: number, tabId?: number) {
    const { id, part, side, m, turn } = this.look(partIndex, tabId);
    const s = this.sense(id, side), angle = partAngle(part), r = -angle * Math.PI / 180, c = Math.cos(r), sn = Math.sin(r);
    // raw offsets, turned back straight, then into the draft's own y-down frame
    const pins: NewPin[] = part.pins.map((p, i) => {
      const x = p.position.x - part.origin.x, y = p.position.y - part.origin.y;
      const b = p.padBounds;
      const w = p.padWidth || (b ? b.maxX - b.minX : p.radius * 2), h = p.padHeight || (b ? b.maxY - b.minY : p.radius * 2);
      return {
        number: p.number || String(i + 1), ...(p.name ? { name: p.name } : {}), ...(p.net ? { net: p.net } : {}),
        dx: (x * c - y * sn) * m.sx, dy: (x * sn + y * c) * m.sy * s, w, h,
        shape: p.padShape ?? (b ? 'rect' : 'round'), angle: normDeg(((p.padAngleDeg ?? 0) - angle) * turn),
      };
    });
    this._draft = {
      ...this._draft, name: this.freeName(part.name, id), side, presetId: '', value: part.meta?.value ?? '', package: part.meta?.package ?? '',
      rotation: normDeg(-angle * turn), copy: { of: part.name, pins },
    };
    this._tool = 'place'; this._carry = null;
    this.bump();
  }

  /** The draft as it would land at a view point: raw frame, ready for an op. */
  private landing(id: number, at: Point, d: PlaceDraft) {
    const under = this.eyes.get(id)?.pointer()?.side;
    const side: Side = d.side !== 'shown' ? d.side : under === 'top' || under === 'bottom' ? under : this.userTop(id);
    const m = this.viewToRaw(id, at, side);
    const s = this.sense(id, side), det = s * m.sx * m.sy;
    // The draft is drawn y down like the preview. A layer that shows mirrored
    // gets it mirrored first, so pin 1 stays where the preview has it.
    const pins = this.draftPins(d).map(p => ({ ...p, dx: p.dx * m.sx, dy: p.dy * s * m.sy, ...(p.angle ? { angle: p.angle * det } : {}) }));
    return { m, pins, angleDeg: normDeg(-d.rotation * det), origin: { x: m.sx * at.x + m.cx, y: m.sy * at.y + m.cy } };
  }

  /** What hangs on the pointer: pad outlines in view coordinates relative to
   *  it (`round`: centre and radius), or null with the Select tool. */
  ghost(tabId: number, at: Point): { polys: Point[][]; rounds: { x: number; y: number; r: number }[]; key: string } | null {
    const polys: Point[][] = [], rounds: { x: number; y: number; r: number }[] = [];
    const add = (x: number, y: number, w: number, h: number, deg: number, round: boolean, sx: number, sy: number) => {
      if (round && Math.abs(w - h) < 0.01) rounds.push({ x: x * sx, y: y * sy, r: w / 2 });
      else polys.push(padCorners({ x, y }, w, h, deg).map(p => ({ x: p.x * sx, y: p.y * sy })));
    };
    if (this._tool === 'place') {
      const l = this.landing(tabId, at, this._draft);
      const r = l.angleDeg * Math.PI / 180, c = Math.cos(r), sn = Math.sin(r);
      for (const p of l.pins) add(p.dx * c - p.dy * sn, p.dx * sn + p.dy * c, p.w ?? 20, p.h ?? 20, l.angleDeg + (p.angle ?? 0), p.shape === 'round', l.m.sx, l.m.sy);
      return { polys, rounds, key: `p${this._version}:${l.m.sx}${l.m.sy}` };
    }
    if (this._tool === 'carry' && this._carry?.tabId === tabId) {
      const { grab, partIndex } = this._carry;
      const part = boardStore.viewBoardFor(tabId)?.parts[partIndex];
      if (!part) return null;
      for (const p of part.pins) {
        const x = p.position.x - grab.x, y = p.position.y - grab.y, b = p.padBounds;
        if (p.padWidth && p.padHeight) add(x, y, p.padWidth, p.padHeight, p.padAngleDeg ?? 0, p.padShape === 'round', 1, 1);
        else if (b) add(x, y, b.maxX - b.minX, b.maxY - b.minY, 0, false, 1, 1);
        else rounds.push({ x, y, r: p.radius });
      }
      return { polys, rounds, key: `c${this._version}` };
    }
    return null;
  }

  /** Place a draft with its centre at a view point. Returns its name. With
   *  the Add part tool the next one is ready on the pointer; `select` shows
   *  the new part in the panel. */
  placeAt(at: Point, opts: { tabId?: number; draft?: PlaceDraft; by?: 'user' | 'mcp'; select?: boolean } = {}): string {
    const id = this.tabIdOr(opts.tabId);
    const raw = boardStore.getTab(id)!.board!;
    const d = opts.draft ?? this._draft;
    const l = this.landing(id, at, d);
    let name = d.name.trim();
    if (!opts.draft && (!name || raw.parts.some(p => p.name === name))) name = nextFreeName(raw, name || `${presetById(d.presetId)?.prefix ?? 'X'}9000`);
    this.applyOne({
      op: 'addPart', id: newOpId(), name, side: l.m.side, origin: l.origin, pins: l.pins, boardIndex: l.m.boardIndex,
      ...(l.angleDeg ? { angleDeg: l.angleDeg } : {}), ...(d.value ? { value: d.value } : {}), ...(d.package ? { package: d.package } : {}),
    }, id, opts.by);
    const b = boardStore.getTab(id)!.board!;
    if (!opts.draft) { this._draft = { ...this._draft, name: nextFreeName(b, name) }; this.bump(); }
    if (opts.select !== false && boardStore.activeTabId === id) {
      const idx = b.parts.findIndex(p => p.name === name);
      if (idx >= 0) boardStore.selectPart(idx);
    }
    return name;
  }

  /** One click in the right-click menu: this preset, here, now. It is also
   *  what the Add part tool holds next. */
  addHere(presetId: string, m: EditMenu): string {
    this.usePreset(presetId);
    this._draft = { ...this._draft, rotation: 0, value: '' };
    const name = this.placeAt(m.at, { tabId: m.tabId, draft: { ...this._draft, side: m.side } });
    this.freshName();
    this.bump();
    return name;
  }

  // ── files ────────────────────────────────────────────────────────────

  /** The edited board as KiCad text, read back and compared. Nothing is
   *  marked saved here: that is `markSaved`, once the file is really out. */
  exportKiCad(tabId?: number): { fileName: string; text: string; left: ExportLeft[]; check: ExportCheck; mark: Omit<SavedMark, 'file' | 'where'> } {
    const s = this.sessionOr(tabId);
    const board = boardStore.getTab(s.tabId)!.board!;
    const { text, left } = writeKiCad(board, { title: s.fileName });
    const check = verifyExport(board, text);
    if (!check.ok) log.ui.warn(`saved file does not match the board (${s.fileName})`, check.problems);
    const now = new Date(), two = (n: number) => String(n).padStart(2, '0');
    const stamp = `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())} ${two(now.getHours())}${two(now.getMinutes())}`;
    const stem = s.fileName.replace(/\.[^.]+$/, '').replace(/\.edited(?: \d{4}-\d\d-\d\d \d{4})?(?: \(\d+\))?$/, '');
    return { fileName: `${stem}.edited ${stamp}.kicad_pcb`, text, left, check, mark: { id: s.ops.at(-1)?.id ?? '', n: s.ops.length, at: Date.now() } };
  }
  markSaved(mark: SavedMark, tabId?: number) {
    const s = this.sessionOr(tabId);
    s.saved = mark;
    this.persist(s);
    this.bump();
  }

  /** Edits on a pin by its number, from the raw part — for the panel. */
  pinIndex(part: Part, pin: string) { return findPinIndex(part, pin); }
}

/** `C12` → `C13`, first free; a name without a number gets `_2`, `_3`… */
export function nextFreeName(board: BoardData, from: string): string {
  const taken = new Set(board.parts.map(p => p.name));
  const m = /^(.*?)(\d+)$/.exec(from);
  if (m) {
    for (let n = Number(m[2]) + 1; n < Number(m[2]) + 100000; n++) {
      const c = `${m[1]}${n}`;
      if (!taken.has(c)) return c;
    }
  }
  for (let n = 1; ; n++) {
    const c = `${from}${n}`;
    if (!taken.has(c)) return c;
  }
}

export const boardEditStore = new BoardEditStore();
if (import.meta.env.DEV) (window as unknown as { __boardEditStore?: unknown }).__boardEditStore = boardEditStore;
