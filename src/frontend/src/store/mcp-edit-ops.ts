/**
 * MCP bridge ops of the board editor (`store/board-edit-store.ts`).
 *
 * Reads answer from the active board; writes go through the same
 * `boardEditStore.apply` the Edit panel uses, so an agent's edit is logged,
 * undoable, persisted and shown exactly like a click. Parts are named by
 * refdes in every op (the edit key is resolved here); coordinates are the
 * board as shown (`part_geometry` reports the same frame).
 */
import { boardStore } from './board-store';
import { boardEditStore, type PlaceDraft } from './board-edit-store';
import { pdfStore } from './pdf-store';
import { ensureEditKeys, META_FIELDS, type EditOp, type NewPin } from '../editor/board-edit';
import { NO_REASON } from '../editor/suggested';
import { footprintPins, presetById, type FootprintSpec } from '../editor/part-presets';
import { checkSaveTarget, uploadEdited } from './board-edit-save';
import { editedCopies } from './edited-copies';
import { splitName } from '../editor/edit-trail';
import { openLibraryFileById } from './file-actions';
import { leaveEditMode, showSidebarTab } from '../components/Sidebar.utils';
import type { Part } from '../parsers/types';

type P = Record<string, any>;

function requireTab(): number {
  const id = boardStore.activeTabId;
  if (id == null || !boardStore.getTab(id)?.board) throw new Error('no board open in BoardRipper');
  return id;
}

/** `suggested` of an agent's op: a reason, or just true; false or null takes the mark off. */
const why = (v: unknown): string | null => (v === true ? NO_REASON : v ? String(v) : null);

/** refdes → edit key as a batch runs: a later op may name a part by the
 *  name an earlier op in the same batch gave it. */
type NameMap = Map<string, string>;

function nameMap(tabId: number): NameMap {
  const m: NameMap = new Map();
  const b = boardStore.getTab(tabId)!.board!;
  ensureEditKeys(b);
  for (const pt of b.parts) if (pt.editKey) m.set(pt.name, pt.editKey);
  return m;
}

/** An op from an agent, refdes → edit key, field aliases accepted. `sides`
 *  follows flips through the batch. */
function resolveOp(raw: P, names: NameMap, sides: Map<string, string>, tabId: number): EditOp {
  const op = String(raw.op ?? raw.type ?? '');
  const key = (r: unknown) => {
    const s = String(r);
    if (names.has(s)) return names.get(s)!;
    if (/^[on]:/.test(s)) return s;
    for (const [n, k] of names) if (n.toLowerCase() === s.toLowerCase()) return k;
    throw new Error(`part not found: ${s}`);
  };
  const partRef = raw.part ?? raw.refdes;
  switch (op) {
    case 'renamePart': case 'rename_part': {
      const k = key(partRef);
      const to = String(raw.to ?? raw.name);
      for (const [n, kk] of names) if (kk === k) { names.delete(n); break; }
      names.set(to, k);
      return { op: 'renamePart', part: k, to };
    }
    case 'renameNet': case 'rename_net':
      return { op: 'renameNet', from: String(raw.from ?? raw.net), to: String(raw.to ?? raw.name), merge: !!raw.merge, ...(why(raw.suggested) ? { suggested: why(raw.suggested)! } : {}) };
    case 'markNet': case 'mark_net':
      return { op: 'markNet', net: String(raw.net ?? raw.from), suggested: why(raw.suggested ?? true) };
    case 'setPartMeta': case 'set_part_info': {
      const o: EditOp = { op: 'setPartMeta', part: key(partRef) };
      for (const f of META_FIELDS) {
        const v = raw[f] ?? (f === 'partType' ? raw.part_type : undefined);
        if (v !== undefined) (o as P)[f] = f === 'suggested' ? why(v) : v === null ? null : String(v);
      }
      return o;
    }
    case 'setPinNet': case 'set_pin_net':
      return { op: 'setPinNet', part: key(partRef), pin: String(raw.pin), net: String(raw.net ?? '') };
    case 'setPinName': case 'set_pin_name':
      return { op: 'setPinName', part: key(partRef), pin: String(raw.pin), name: String(raw.name ?? '') };
    case 'deletePart': case 'delete_part':
      return { op: 'deletePart', part: key(partRef) };
    case 'rotatePart': case 'rotate_part':
      // counter-clockwise as shown, like the Rotation field
      { const k = key(partRef); return { op: 'rotatePart', part: k, deg: boardEditStore.rawTurn(k, Number(raw.deg ?? 90), tabId, sides.get(k)) }; }
    case 'flipPart': case 'flip_part': {
      const k = key(partRef), cur = sides.get(k);
      const side = cur === 'bottom' ? 'top' : 'bottom';
      sides.set(k, side);
      return { op: 'setPartSide', part: k, side, mirror: true };
    }
    case 'setPartSide': case 'set_part_side': {
      const k = key(partRef), side = raw.side === 'bottom' ? 'bottom' : 'top';
      sides.set(k, side);
      return { op: 'setPartSide', part: k, side };
    }
    default:
      throw new Error(`unknown or unsupported op in batch: ${op} (use renamePart, renameNet, markNet, setPartMeta, setPinNet, setPinName, rotatePart, flipPart, setPartSide, deletePart; move_part and add_part are their own tools)`);
  }
}

function partGeom(view: Part, i: number) {
  const r = (v: number) => Math.round(v * 10) / 10;
  return {
    i,
    refdes: view.name,
    side: view.side,
    x: r(view.origin.x), y: r(view.origin.y),
    w: r(view.bounds.maxX - view.bounds.minX), h: r(view.bounds.maxY - view.bounds.minY),
    pins: view.pins.length,
    value: view.meta?.value ?? undefined,
    board: view.boardIndex,
  };
}

/** Read ops; undefined when `op` is not one of them. */
export async function editReadOp(op: string, p: P): Promise<unknown> {
  switch (op) {
    case 'edit_status': {
      const h = boardEditStore.history(), s = boardEditStore.saveState();
      const target = await checkSaveTarget();
      return {
        edit_mode: boardEditStore.active, tool: boardEditStore.tool,
        file: boardStore.fileName || null,
        edited_copy: s.live || s.fromCopy ? { title: s.title, original: s.original, version: s.version ?? null, next_version: s.next } : null,
        edits: h.ops.length, edits_from_file: h.past.length, redo: h.redo.length,
        not_saved: s.unsaved, not_applied: s.held,
        last_file: s.saved?.file ?? s.downloaded?.file ?? null,
        save_to_library: target.incoming,
        copies: editedCopies.list.slice(0, 100).map(e => ({
          title: e.title, original: e.original || null, not_saved: e.unsaved, in_browser: !!e.draft, library_path: e.row?.path ?? null,
        })),
      };
    }
    case 'edit_history': {
      const h = boardEditStore.history();
      const limit = Math.min(1000, Math.max(1, Number(p.limit) || 100));
      const own = h.ops.slice(-limit).map(o => ({ text: boardEditStore.describe(o), by: o.by ?? 'user', at: o.at }));
      const room = limit - own.length, lines = room ? boardEditStore.pastLines() : [];
      const past = room ? h.past.map((o, i) => ({ text: lines[i], by: o.by ?? 'user', at: o.at, from_file: true })).slice(-room) : [];
      return { total: h.past.length + h.ops.length, edits: [...past, ...own] };
    }
    case 'part_geometry': {
      const b = boardStore.board;
      if (!b) throw new Error('no board open in BoardRipper');
      const limit = Math.min(2000, Math.max(1, Number(p.limit) || 500));
      const offset = Math.max(0, Number(p.offset) || 0);
      const side = p.side === 'top' || p.side === 'bottom' ? p.side : null;
      const minPins = Number(p.min_pins) || 0, maxPins = Number(p.max_pins) || Infinity;
      const f = typeof p.filter === 'string' && p.filter ? p.filter.toLowerCase() : null;
      const rows = b.parts.map((pt, i) => ({ pt, i }))
        .filter(({ pt }) => !pt.hidden && (!side || pt.side === side) && pt.pins.length >= minPins && pt.pins.length <= maxPins && (!f || pt.name.toLowerCase().includes(f)));
      return {
        total: rows.length, offset, has_more: offset + limit < rows.length,
        bounds: b.bounds, units: 'mils, y down, the board as shown',
        parts: rows.slice(offset, offset + limit).map(({ pt, i }) => partGeom(pt, i)),
      };
    }
    case 'board_netlist': {
      // every part with every pin's net, compact, for tools that match a
      // schematic against the board (scripts/mcp/)
      const b = boardStore.board;
      if (!b) throw new Error('no board open in BoardRipper');
      const limit = Math.min(20000, Math.max(1, Number(p.limit) || 20000));
      const offset = Math.max(0, Number(p.offset) || 0);
      const rows = b.parts.filter(pt => !pt.hidden);
      return {
        total: rows.length, offset, has_more: offset + limit < rows.length,
        format: 'parts: [refdes, side, value, [[pin number, net], …]]',
        parts: rows.slice(offset, offset + limit).map(pt => [pt.name, pt.side, (pt.meta?.value as string | undefined) ?? '', pt.pins.map(q => [q.number, q.net])]),
      };
    }
    case 'pdf_page_words': {
      const d = (() => {
        const want = typeof p.file === 'string' ? p.file.toLowerCase() : '';
        if (!want) return pdfStore.activeDoc;
        const n = pdfStore.loadedFileNames.find(x => x.toLowerCase().includes(want));
        return n ? pdfStore.documentByName(n) : null;
      })();
      if (!d) throw new Error('no PDF open in BoardRipper');
      const page = Number(p.page) > 0 ? Number(p.page) : d.currentPage;
      const proxy = pdfStore.getDocProxy(d.fileName) ?? d.doc;
      const pg = await proxy.getPage(page);
      const vp = pg.getViewport({ scale: 1 });
      let items = d.textPages[page - 1];
      if (!items) {
        const tc = await pg.getTextContent();
        items = tc.items.filter((it: any) => 'str' in it) as typeof items;
      }
      const re = typeof p.match === 'string' && p.match ? new RegExp(p.match, 'i') : null;
      const limit = Math.min(10000, Math.max(1, Number(p.limit) || 3000));
      const words: { s: string; x: number; y: number; h: number; w: number; cx: number; cy: number; rot: number }[] = [];
      for (const it of items) {
        const s = it.str.trim();
        if (!s || (re && !re.test(s))) continue;
        const [vx, vy] = vp.convertToViewportPoint(it.transform[4], it.transform[5]);
        const h = Math.hypot(it.transform[2], it.transform[3]);
        // Centre of the word's box: half the run along the baseline, half the
        // height across it (text may be turned; the direction is the matrix's).
        const ang = Math.atan2(it.transform[1], it.transform[0]);
        const [ex, ey] = vp.convertToViewportPoint(
          it.transform[4] + Math.cos(ang) * it.width / 2 - Math.sin(ang) * h / 2,
          it.transform[5] + Math.sin(ang) * it.width / 2 + Math.cos(ang) * h / 2);
        const r1 = (v: number) => Math.round(v * 10) / 10;
        words.push({ s, x: r1(vx), y: r1(vy), h: r1(h), w: r1(it.width), cx: r1(ex), cy: r1(ey), rot: Math.round(ang * 180 / Math.PI) });
        if (words.length >= limit) break;
      }
      return { file: d.fileName, page, width: Math.round(vp.width), height: Math.round(vp.height), units: 'PDF points, origin top-left, y down; x,y = start of the baseline, cx,cy = centre of the word, rot = degrees CCW', words };
    }
    default:
      return undefined;
  }
}

/** Write ops (gated on drive permission by the server); undefined when not ours. */
export async function editWriteOp(op: string, p: P, toast: (m: string) => void): Promise<unknown> {
  switch (op) {
    case 'edit_mode': {
      if (p.on === false) { boardEditStore.cancel(); leaveEditMode(); }
      else {
        showSidebarTab('edit');
        if (p.tool === 'select' || p.tool === 'move' || p.tool === 'place') boardEditStore.setTool(p.tool);
      }
      return { ok: true, edit_mode: p.on !== false, tool: boardEditStore.tool };
    }
    case 'edit_open': {
      if (p.what === 'original') {
        if (!(await boardEditStore.openOriginal(requireTab()))) throw new Error('the original is not in the library');
      } else {
        const want = String(p.copy ?? '').trim().replace(/\.kicad_pcb$/i, '').toLowerCase();
        const e = editedCopies.list.find(x => x.title.toLowerCase() === want) ?? editedCopies.list.find(x => splitName(x.title).title.toLowerCase() === want);
        if (!e) throw new Error(`no edited copy "${p.copy ?? ''}" (edit_status lists them)`);
        const file = e.draft ? !e.unsaved && await boardEditStore.newerFile(e.draft) : e.row;
        if (file) await openLibraryFileById(file.id);
        else if (!(await boardEditStore.openDraft(e.draft!.id))) throw new Error(`the file "${e.title}" was made from is not at hand`);
      }
      const s = boardEditStore.saveState();
      toast(`Agent opened ${s.title || boardStore.fileName}`);
      return { ok: true, file: boardStore.fileName, edited_copy: s.live || s.fromCopy ? s.title : null, not_saved: s.unsaved };
    }
    case 'edit_batch': {
      const tabId = requireTab();
      const list: P[] = Array.isArray(p.ops) ? p.ops : [];
      if (!list.length) throw new Error('edit_batch: ops is empty');
      if (list.length > 20000) throw new Error('edit_batch: at most 20000 ops per call');
      const ops: EditOp[] = [];
      const errors: { index: number; error: string }[] = [];
      const idx: number[] = [];
      const names = nameMap(tabId);
      const sides = new Map<string, string>(boardStore.getTab(tabId)!.board!.parts.map(q => [q.editKey!, q.side]));
      list.forEach((raw, i) => {
        try { ops.push(resolveOp(raw, names, sides, tabId)); idx.push(i); } catch (e) { errors.push({ index: i, error: (e as Error).message }); }
      });
      const r = ops.length ? boardEditStore.apply(ops, { tabId, by: 'mcp' }) : { applied: 0, errors: [] };
      for (const e of r.errors) errors.push({ index: idx[e.index], error: e.error });
      errors.sort((a, b) => a.index - b.index);
      if (r.applied) toast(`Agent made ${r.applied} edit${r.applied === 1 ? '' : 's'} (Edit panel)`);
      return { applied: r.applied, failed: errors.length, errors: errors.slice(0, 200), total_edits: boardEditStore.history(tabId).ops.length };
    }
    case 'move_part': {
      const tabId = requireTab();
      const view = boardStore.board!;
      const raw = boardStore.getTab(tabId)!.board!;
      const part = boardEditStore.findPart(String(p.refdes), tabId);
      if (!part) throw new Error(`part not found: ${p.refdes}`);
      const i = raw.parts.indexOf(part);
      let dx = Number(p.dx ?? 0), dy = Number(p.dy ?? 0);
      if (p.x !== undefined) dx = Number(p.x) - view.parts[i].origin.x;
      if (p.y !== undefined) dy = Number(p.y) - view.parts[i].origin.y;
      if (!isFinite(dx) || !isFinite(dy) || (dx === 0 && dy === 0)) throw new Error('move_part: give dx and/or dy, or x and/or y');
      boardEditStore.moveInView(i, dx, dy, tabId, 'mcp');
      const now = boardStore.board!.parts[i];
      toast(`Agent moved ${part.name}`);
      return { ok: true, refdes: part.name, x: now.origin.x, y: now.origin.y };
    }
    case 'add_part': {
      const tabId = requireTab();
      const side = p.side === 'bottom' ? 'bottom' : 'top';
      const name = String(p.name ?? '').trim();
      const x = Number(p.x), y = Number(p.y);
      if (!name) throw new Error('add_part: name is required');
      if (!isFinite(x) || !isFinite(y)) throw new Error('add_part: x and y (mils, as shown) are required');
      const pre = typeof p.preset === 'string' ? presetById(p.preset) : undefined;
      if (p.preset && !pre) throw new Error(`add_part: no preset ${p.preset}`);
      // A draft of its own: the one in the user's Add part form stays as it is.
      const draft: PlaceDraft = { name, side, presetId: '', value: String(p.value ?? ''), package: String(p.package ?? pre?.package ?? ''), rotation: Number(p.rotation) || 0, spec: { layout: 'row', count: 2, pitch: 40, padW: 24, padH: 24 } };
      let n: number;
      if (Array.isArray(p.pins) && p.pins.length) {
        // Offsets are in the frame part_geometry reports; a draft is y down on screen.
        const s = boardEditStore.sense(tabId, side);
        const pins: NewPin[] = p.pins.map((q: P, k: number) => ({
          number: String(q.number ?? k + 1), name: q.name ? String(q.name) : undefined,
          dx: Number(q.dx ?? 0), dy: Number(q.dy ?? 0) * s, net: q.net ? String(q.net) : undefined,
          w: q.w ? Number(q.w) : undefined, h: q.h ? Number(q.h) : undefined,
        }));
        draft.copy = { of: '', pins };
        n = pins.length;
      } else {
        const layout = (['row', 'dual', 'quad', 'grid', 'sot23'].includes(p.layout) ? p.layout : (pre?.spec.layout ?? 'row')) as FootprintSpec['layout'];
        draft.spec = {
          ...(pre?.spec ?? {}), layout,
          count: Number(p.count) || pre?.spec.count || 2, pitch: Number(p.pitch) || pre?.spec.pitch || 40,
          padW: Number(p.pad_w) || pre?.spec.padW || 24, padH: Number(p.pad_h) || pre?.spec.padH || 24,
          ...(p.span ? { span: Number(p.span) } : {}), ...(p.rows ? { rows: Number(p.rows) } : {}),
          ...(p.cols ? { cols: Number(p.cols) } : {}), ...(p.hole ? { hole: Number(p.hole) } : {}),
        };
        const pins = footprintPins(draft.spec);
        n = pins.length;
        if (Array.isArray(p.nets)) { pins.forEach((q, k) => { if (p.nets[k]) q.net = String(p.nets[k]); }); draft.copy = { of: '', pins }; }
      }
      boardEditStore.placeAt({ x, y }, { tabId, draft, by: 'mcp' });
      toast(`Agent added ${name}`);
      return { ok: true, refdes: name, pins: n, parts: boardStore.getTab(tabId)!.board!.parts.length };
    }
    case 'edit_undo': {
      const n = boardEditStore.undo(undefined, Math.max(1, Number(p.steps) || 1), 'mcp');
      if (!n) return { ok: false, undone: 0, reason: "nothing to undo: the last edit is the user's own, or there is none", total_edits: boardEditStore.history().ops.length };
      toast(`Agent undid ${n} edit${n === 1 ? '' : 's'}`);
      return { ok: true, undone: n, total_edits: boardEditStore.history().ops.length };
    }
    case 'edit_redo': {
      const n = boardEditStore.redo(undefined, Math.max(1, Number(p.steps) || 1));
      return { ok: true, redone: n, total_edits: boardEditStore.history().ops.length };
    }
    case 'edit_export_kicad': {
      if (p.save_to_library) {
        const { file, text, ok, note } = await uploadEdited();
        toast(`Agent saved ${file.name} to the library`);
        return { ok, file_name: file.name, version: boardEditStore.saveState().version, bytes: text.length, library: file, ...(note ? { note: note.trim() } : {}) };
      }
      // Without a place to put it nothing is saved; this is a look at what would be.
      const { fileName, text, check, left, mark } = boardEditStore.exportKiCad();
      return { ok: check.ok, saved: false, file_name: fileName, version: mark.v, bytes: text.length, problems: check.problems, not_in_file: left, head: text.slice(0, 400) };
    }
    default:
      return undefined;
  }
}
