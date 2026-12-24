/**
 * Editor mode: the edit log of each open board, undo / redo, persistence,
 * KiCad export — the one place every edit goes through, whether it comes
 * from the Edit panel, a drag on the board or an MCP tool.
 *
 * The board a tab shows while edited is `applyEdits(base, log)`, where `base`
 * is the board the file parsed to (`editor/board-edit.ts`). The log is kept in
 * IndexedDB per file (`name:size` — survives a re-download, unlike
 * lastModified) and replayed when that file is opened again, so edits are not
 * lost between sessions even before anything is exported.
 */
import { Emitter } from './emitter';
import { boardStore } from './board-store';
import { log } from './log-store';
import { applyEdits, ensureEditKeys, describeOp, EditError, findPinIndex, type EditOp, type LoggedOp, type NewPin } from '../editor/board-edit';
import { exportToKiCad } from '../editor/export-kicad';
import { footprintPins, presetById, type FootprintSpec } from '../editor/part-presets';
import type { BoardData, Part, Point } from '../parsers/types';

export type EditTool = 'select' | 'move' | 'place';

export interface PlaceDraft {
  name: string;
  side: 'top' | 'bottom';
  /** The pin pattern (editor/part-presets.ts). */
  spec: FootprintSpec;
  /** The preset the spec came from, '' once edited by hand. */
  presetId: string;
  value: string;
  package: string;
  /** Turn on screen, clockwise, in degrees (0/90/180/270). */
  rotation: number;
}

interface Session {
  tabId: number;
  fileKey: string;
  fileName: string;
  base: BoardData;
  ops: LoggedOp[];
  redo: LoggedOp[];
  /** ops.length at the last export, -1 never exported. */
  exportedAt: number;
}

const DB_NAME = 'boardripper-board-edits';
const STORE = 'logs';
let dbp: Promise<IDBDatabase> | null = null;
function db(): Promise<IDBDatabase> {
  if (!dbp) {
    dbp = new Promise((res, rej) => {
      const r = indexedDB.open(DB_NAME, 1);
      r.onupgradeneeded = () => r.result.createObjectStore(STORE, { keyPath: 'fileKey' });
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    });
  }
  return dbp;
}
interface StoredLog { fileKey: string; fileName: string; ops: LoggedOp[]; updatedAt: number }
async function loadLog(fileKey: string): Promise<StoredLog | null> {
  try {
    const d = await db();
    return await new Promise((res, rej) => {
      const r = d.transaction(STORE).objectStore(STORE).get(fileKey);
      r.onsuccess = () => res((r.result as StoredLog) ?? null);
      r.onerror = () => rej(r.error);
    });
  } catch (e) { log.ui.warn('edit log read failed', e); return null; }
}
async function saveLog(rec: StoredLog): Promise<void> {
  try {
    const d = await db();
    await new Promise<void>((res, rej) => {
      const tx = d.transaction(STORE, 'readwrite');
      if (rec.ops.length === 0) tx.objectStore(STORE).delete(rec.fileKey);
      else tx.objectStore(STORE).put(rec);
      tx.oncomplete = () => res();
      tx.onerror = () => rej(tx.error);
    });
  } catch (e) { log.ui.warn('edit log write failed', e); }
}

const DEFAULT_DRAFT: PlaceDraft = { name: '', side: 'top', spec: { ...presetById('C-0402')!.spec }, presetId: 'C-0402', value: '', package: '0402', rotation: 0 };

export interface ApplyResult {
  applied: number;
  /** ops refused, with the reason — a batch applies what it can. */
  errors: { index: number; error: string }[];
}

class BoardEditStore extends Emitter {
  private _enabled = false;
  private _tool: EditTool = 'select';
  private _draft: PlaceDraft = { ...DEFAULT_DRAFT };
  private sessions = new Map<number, Session>();
  /** Boards already checked for a saved log (by identity). */
  private checked = new WeakSet<BoardData>();
  private _version = 0;
  private _snap: { version: number } = { version: 0 };

  constructor() {
    super();
    boardStore.subscribe(() => this.onBoards());
  }

  /** Stable snapshot for useSyncExternalStore. */
  get snapshot() { return this._snap; }
  private bump() { this._version++; this._snap = { version: this._version }; this.notify(); }

  get enabled() { return this._enabled; }
  /** Editing fields always works; `enabled` only says a tool other than
   *  Select takes the board's clicks (Move, Add part). */
  setEnabled(on: boolean) {
    if (this._enabled === on) return;
    this._enabled = on;
    if (!on) this._tool = 'select';
    this.bump();
  }
  get tool() { return this._tool; }
  setTool(t: EditTool) { this._tool = t; this._enabled = t !== 'select'; this.bump(); }
  get draft(): PlaceDraft { return this._draft; }
  setDraft(d: Partial<PlaceDraft>) { this._draft = { ...this._draft, ...d }; this.bump(); }
  setDraftSpec(d: Partial<FootprintSpec>) { this._draft = { ...this._draft, spec: { ...this._draft.spec, ...d }, presetId: '' }; this.bump(); }
  /** Take a preset: its pattern, package and the next free refdes with its prefix. */
  usePreset(id: string) {
    const p = presetById(id);
    if (!p) return;
    const id0 = boardStore.activeTabId;
    const raw = id0 != null ? boardStore.getTab(id0)?.board : null;
    const name = raw ? nextFreeName(raw, `${p.prefix}9000`) : `${p.prefix}9001`;
    this._draft = { ...this._draft, spec: { ...p.spec }, presetId: id, package: p.package, name };
    this.bump();
  }
  /** The draft's pins, offsets from its centre — what the preview draws. */
  draftPins(): NewPin[] {
    const d = this._draft, rr = (d.rotation || 0) * Math.PI / 180, c = Math.cos(rr), sn = Math.sin(rr);
    if (!d.rotation) return footprintPins(d.spec);
    return footprintPins(d.spec).map(p => ({ ...p, dx: p.dx * c - p.dy * sn, dy: p.dx * sn + p.dy * c, ...(d.rotation % 180 ? { w: p.h, h: p.w } : {}) }));
  }

  // ── sessions ──────────────────────────────────────────────────────────

  private fileKeyFor(tabId: number): { key: string; name: string } | null {
    const t = boardStore.getTab(tabId);
    if (!t) return null;
    const entry = boardStore.openBoardEntries().find((_e, i) => boardStore.tabs[i]?.id === tabId);
    const size = entry?.fileSize ?? 0;
    return { key: `${t.fileName}:${size}`, name: t.fileName };
  }

  private session(tabId: number): Session | null {
    const s = this.sessions.get(tabId);
    const tab = boardStore.getTab(tabId);
    if (!tab?.board) return null;
    if (s) return s;
    const fk = this.fileKeyFor(tabId);
    if (!fk) return null;
    ensureEditKeys(tab.board);
    const ns: Session = { tabId, fileKey: fk.key, fileName: fk.name, base: tab.board, ops: [], redo: [], exportedAt: -1 };
    this.sessions.set(tabId, ns);
    return ns;
  }

  /** A newly opened board: replay its saved log, if it has one. */
  private onBoards() {
    for (const [id] of this.sessions) if (!boardStore.getTab(id)) this.sessions.delete(id);
    for (const tab of boardStore.tabs) {
      const b = tab.board;
      if (!b || this.checked.has(b)) continue;
      this.checked.add(b);
      if (this.sessions.has(tab.id)) continue; // our own replacement
      const fk = this.fileKeyFor(tab.id);
      if (!fk) continue;
      void loadLog(fk.key).then(rec => {
        if (!rec || rec.ops.length === 0) return;
        const cur = boardStore.getTab(tab.id);
        if (!cur || cur.board !== b || this.sessions.has(tab.id)) return;
        const s = this.session(tab.id);
        if (!s) return;
        try {
          const edited = applyEdits(s.base, rec.ops);
          s.ops = rec.ops.slice();
          this.checked.add(edited);
          boardStore.replaceTabBoard(tab.id, edited, { keepSelection: false });
          boardStore.addToast(`Restored ${rec.ops.length} edit${rec.ops.length === 1 ? '' : 's'} to ${fk.name} (Edit panel)`, 'info');
          this.bump();
        } catch (e) {
          log.ui.warn(`saved edits for ${fk.name} do not apply`, e);
          boardStore.addToast(`Saved edits for ${fk.name} no longer apply to this file: ${(e as Error).message}`);
        }
      });
    }
  }

  private persist(s: Session) {
    void saveLog({ fileKey: s.fileKey, fileName: s.fileName, ops: s.ops, updatedAt: Date.now() });
  }

  /** The tab to act on: the given one, else the active board tab. */
  private tabIdOr(tabId?: number): number {
    const id = tabId ?? boardStore.activeTabId;
    if (id == null || !boardStore.getTab(id)?.board) throw new EditError('no board open');
    return id;
  }

  /**
   * Apply ops to a tab's board, log them, show the result. Each op is tried
   * on its own, so one bad row in a batch does not throw the rest away; the
   * refused ones come back in `errors`.
   */
  apply(ops: EditOp[], opts: { tabId?: number; by?: 'user' | 'mcp' } = {}): ApplyResult {
    const tabId = this.tabIdOr(opts.tabId);
    const s = this.session(tabId)!;
    const tab = boardStore.getTab(tabId)!;
    let board = tab.board!;
    // Record the name a rename replaced (the log reads "N11221 → Q7108"), and
    // drop edits that change nothing — a field committed twice, a rename to
    // the name it has.
    {
      const names = new Map(board.parts.map(p => [p.editKey, p.name]));
      ops = ops.filter(op => {
        if (op.op === 'renamePart') {
          const cur = names.get(op.part);
          if (cur === op.to.trim()) return false;
          if (cur !== undefined) { op = Object.assign(op, { was: cur }); names.set(op.part, op.to.trim()); }
        }
        if (op.op === 'renameNet' && op.from === op.to.trim()) return false;
        if (op.op === 'setPartMeta') {
          const part = board.parts.find(p => p.editKey === op.part);
          if (part) {
            const same = (['value', 'package', 'description', 'note', 'partType', 'serial'] as const)
              .every(f => op[f] === undefined || (op[f] || undefined) === (part.meta?.[f] || undefined));
            if (same) return false;
          }
        }
        return true;
      });
      if (ops.length === 0) return { applied: 0, errors: [] };
    }
    const ok: LoggedOp[] = [];
    const errors: ApplyResult['errors'] = [];
    // A large batch is tried whole first (one pass); only a failing batch is
    // walked op by op to find the bad rows.
    try {
      board = applyEdits(board, ops);
      for (const op of ops) ok.push({ ...op, at: Date.now(), by: opts.by ?? 'user' });
    } catch {
      board = tab.board!;
      ops.forEach((op, index) => {
        try {
          board = applyEdits(board, [op]);
          ok.push({ ...op, at: Date.now(), by: opts.by ?? 'user' });
        } catch (e) {
          errors.push({ index, error: (e as Error).message });
        }
      });
    }
    if (ok.length) {
      s.ops.push(...ok);
      s.redo = [];
      this.checked.add(board);
      const keep = !ok.some(o => o.op === 'deletePart');
      const prevNet = tab.selection.highlightedNet;
      boardStore.replaceTabBoard(tabId, board, { keepSelection: keep });
      if (prevNet && !board.nets.has(prevNet)) {
        let n = prevNet;
        for (const o of ok) if (o.op === 'renameNet' && o.from === n) n = o.to;
        if (n !== prevNet && board.nets.has(n) && boardStore.activeTabId === tabId) boardStore.highlightNet(n);
      }
      this.persist(s);
      this.bump();
    }
    return { applied: ok.length, errors };
  }

  /** Apply one op, throwing its error — for the panel's fields. */
  applyOne(op: EditOp, tabId?: number) {
    const r = this.apply([op], { tabId });
    if (r.errors.length) throw new EditError(r.errors[0].error);
  }

  private rebuild(s: Session, keepSelection: boolean) {
    const board = applyEdits(s.base, s.ops);
    this.checked.add(board);
    boardStore.replaceTabBoard(s.tabId, board, { keepSelection });
    this.persist(s);
    this.bump();
  }

  undo(tabId?: number, n = 1): number {
    const s = this.sessions.get(this.tabIdOr(tabId));
    if (!s || s.ops.length === 0) return 0;
    const k = Math.min(n, s.ops.length);
    const undone = s.ops.splice(s.ops.length - k, k);
    s.redo.push(...undone.reverse());
    this.rebuild(s, !undone.some(o => o.op === 'addPart' || o.op === 'deletePart'));
    return k;
  }

  /** Undo back to (and including) the edit at `index` in the log. */
  undoTo(index: number, tabId?: number): number {
    const s = this.sessions.get(this.tabIdOr(tabId));
    if (!s || index < 0 || index >= s.ops.length) return 0;
    return this.undo(tabId, s.ops.length - index);
  }

  redo(tabId?: number, n = 1): number {
    const s = this.sessions.get(this.tabIdOr(tabId));
    if (!s || s.redo.length === 0) return 0;
    const k = Math.min(n, s.redo.length);
    for (let i = 0; i < k; i++) s.ops.push(s.redo.pop()!);
    this.rebuild(s, !s.ops.slice(-k).some(o => o.op === 'addPart' || o.op === 'deletePart'));
    return k;
  }

  /** Throw every edit away and show the file as it parsed. */
  discardAll(tabId?: number) {
    const s = this.sessions.get(this.tabIdOr(tabId));
    if (!s) return;
    s.ops = [];
    s.redo = [];
    this.rebuild(s, false);
  }

  history(tabId?: number): { ops: LoggedOp[]; redo: LoggedOp[]; exportedAt: number; fileName: string } {
    const id = tabId ?? boardStore.activeTabId;
    const s = id != null ? this.sessions.get(id) : undefined;
    return { ops: s?.ops ?? [], redo: s?.redo ?? [], exportedAt: s?.exportedAt ?? -1, fileName: s?.fileName ?? '' };
  }

  /** Human line for an op, with part names as they are now. */
  describe(op: EditOp, tabId?: number): string {
    const id = tabId ?? boardStore.activeTabId;
    const raw = id != null ? boardStore.getTab(id)?.board : null;
    const base = id != null ? this.sessions.get(id)?.base : null;
    const nameOf = (k: string) => raw?.parts.find(p => p.editKey === k)?.name ?? base?.parts.find(p => p.editKey === k)?.name ?? k;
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
    if (!p) throw new EditError(`part not found: ${ref}`);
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
   * differ for XZZ packs by a per-board slide and, for the bottom half, a
   * mirror along one axis. Both are axis-aligned, so per axis: raw = s·view + c.
   * Fitted from the pins of parts near `at` on that side.
   */
  viewToRaw(tabId: number, at: Point, side: 'top' | 'bottom'): { sx: number; sy: number; cx: number; cy: number; boardIndex?: number } {
    const tab = boardStore.getTab(tabId);
    const raw = tab?.board;
    const view = boardStore.viewBoardFor(tabId);
    if (!raw || !view || raw === view) return { sx: 1, sy: 1, cx: 0, cy: 0 };
    let best: { d: number; i: number } | null = null;
    for (let i = 0; i < view.parts.length && i < raw.parts.length; i++) {
      const vp = view.parts[i];
      if (vp.hidden || vp.side !== side || vp.pins.length < 2) continue;
      const d = Math.hypot(vp.origin.x - at.x, vp.origin.y - at.y);
      if (!best || d < best.d) best = { d, i };
    }
    if (!best) return { sx: 1, sy: 1, cx: 0, cy: 0 };
    const vp = view.parts[best.i], rp = raw.parts[best.i];
    const sgn = (v: number, r: number) => (Math.abs(v) < 1e-6 || Math.abs(r) < 1e-6 ? 0 : Math.sign(v) * Math.sign(r));
    let sx = 0, sy = 0;
    for (let k = 1; k < vp.pins.length && (!sx || !sy); k++) {
      if (!sx) sx = sgn(vp.pins[k].position.x - vp.pins[0].position.x, rp.pins[k].position.x - rp.pins[0].position.x);
      if (!sy) sy = sgn(vp.pins[k].position.y - vp.pins[0].position.y, rp.pins[k].position.y - rp.pins[0].position.y);
    }
    sx = sx || 1; sy = sy || 1;
    const p0v = vp.pins[0].position, p0r = rp.pins[0].position;
    return { sx, sy, cx: p0r.x - sx * p0v.x, cy: p0r.y - sy * p0v.y, boardIndex: rp.boardIndex };
  }

  private turnSense = new Map<number, (side: 'top' | 'bottom') => number>();
  /** The board renderer tells which way a turn shows on screen. */
  setTurnSenseProvider(tabId: number, fn: ((side: 'top' | 'bottom') => number) | null) {
    if (fn) this.turnSense.set(tabId, fn); else this.turnSense.delete(tabId);
  }
  /** Degrees to put in a rotatePart op so the part turns `cwDeg` clockwise
   *  as the user sees it (negative = counter-clockwise). */
  rawTurnFor(cwDeg: number, side: 'top' | 'bottom', at: Point, tabId?: number): number {
    const id = this.tabIdOr(tabId);
    const m = this.viewToRaw(id, at, side);
    const sense = (this.turnSense.get(id)?.(side) ?? 1) * m.sx * m.sy;
    return cwDeg * sense;
  }
  /** Turn a part clockwise on screen by `cwDeg` (negative turns the other way). */
  turnOnScreen(partIndex: number, cwDeg: number, tabId?: number) {
    const id = this.tabIdOr(tabId);
    const raw = boardStore.getTab(id)!.board!;
    ensureEditKeys(raw);
    const part = raw.parts[partIndex];
    if (!part) return;
    const view = boardStore.viewBoardFor(id);
    const at = view?.parts[partIndex]?.origin ?? part.origin;
    const side = part.side === 'bottom' ? 'bottom' : 'top';
    this.applyOne({ op: 'rotatePart', part: part.editKey!, deg: this.rawTurnFor(cwDeg, side, at, id) }, id);
  }
  /** Angle as the user sees it: the file's angle in screen sense, 0–359. */
  shownAngle(partIndex: number, tabId?: number): number {
    const id = this.tabIdOr(tabId);
    const raw = boardStore.getTab(id)?.board;
    const part = raw?.parts[partIndex];
    if (!part) return 0;
    const view = boardStore.viewBoardFor(id);
    const at = view?.parts[partIndex]?.origin ?? part.origin;
    const s = this.rawTurnFor(1, part.side === 'bottom' ? 'bottom' : 'top', at, id);
    // the file counts counter-clockwise in its own frame; shown counter-clockwise on screen
    return ((Math.round(-(part.angleDeg ?? 0) * s) % 360) + 360) % 360;
  }

  /** Move a part by a delta seen in the view. */
  moveInView(partIndex: number, dxView: number, dyView: number, tabId?: number) {
    const id = this.tabIdOr(tabId);
    const raw = boardStore.getTab(id)!.board!;
    ensureEditKeys(raw);
    const part = raw.parts[partIndex];
    if (!part) throw new EditError('no such part');
    const view = boardStore.viewBoardFor(id);
    const at = view?.parts[partIndex]?.origin ?? part.origin;
    const m = this.viewToRaw(id, at, part.side === 'bottom' ? 'bottom' : 'top');
    this.applyOne({ op: 'movePart', part: part.editKey!, dx: m.sx * dxView, dy: m.sy * dyView }, id);
  }

  /** Place the draft part with its centre at a view point. Returns its name. */
  placeAt(viewPoint: Point, tabId?: number): string {
    const id = this.tabIdOr(tabId);
    const raw = boardStore.getTab(id)!.board!;
    const d = this._draft;
    const m = this.viewToRaw(id, viewPoint, d.side);
    const origin = { x: m.sx * viewPoint.x + m.cx, y: m.sy * viewPoint.y + m.cy };
    let name = d.name.trim();
    if (!name || raw.parts.some(p => p.name === name)) name = nextFreeName(raw, name || 'NEW');
    // footprintPins is drawn y-down like the preview; turn it as the
    // preview shows, then into the raw frame
    const rr = (d.rotation || 0) * Math.PI / 180, c = Math.cos(rr), sn = Math.sin(rr);
    const shown = footprintPins(d.spec).map(p => ({ ...p, dx: Math.round((p.dx * c - p.dy * sn) * 1000) / 1000, dy: Math.round((p.dx * sn + p.dy * c) * 1000) / 1000, ...(d.rotation % 180 ? { w: p.h, h: p.w } : {}) }));
    const sense = this.turnSense.get(id)?.(d.side) ?? 1;
    // a y-down footprint shows as drawn when the layer keeps the sense;
    // otherwise mirror it vertically so pin 1 stays where the preview has it
    const pins: NewPin[] = shown
      .map(p => ({ ...p, dx: p.dx * m.sx, dy: p.dy * sense * m.sy }));
    this.applyOne({
      op: 'addPart', id: `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
      name, side: d.side, origin, pins, boardIndex: m.boardIndex,
      ...(d.value ? { value: d.value } : {}), ...(d.package ? { package: d.package } : {}),
    }, id);
    this._tool = 'select';
    // Suggest the next refdes for the next placement.
    this._draft = { ...this._draft, name: nextFreeName(boardStore.getTab(id)!.board!, name) };
    this.bump();
    const b = boardStore.getTab(id)!.board!;
    const idx = b.parts.findIndex(p => p.name === name);
    if (idx >= 0 && boardStore.activeTabId === id) boardStore.selectPart(idx);
    return name;
  }

  // ── export ───────────────────────────────────────────────────────────

  exportKiCad(tabId?: number): { fileName: string; text: string } {
    const id = this.tabIdOr(tabId);
    const tab = boardStore.getTab(id)!;
    const text = exportToKiCad(tab.board!, { title: tab.fileName });
    const s = this.session(id);
    if (s) { s.exportedAt = s.ops.length; this.bump(); }
    const stem = tab.fileName.replace(/\.[^.]+$/, '');
    return { fileName: `${stem}.edited.kicad_pcb`, text };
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
