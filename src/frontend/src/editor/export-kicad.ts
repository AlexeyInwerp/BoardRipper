/**
 * Write any BoardData as a KiCad `.kicad_pcb` (S-expression, KiCad 8 syntax).
 *
 * Chosen as the editor's save format because it is the one openly specified
 * format with a real layer stack, and because BoardRipper reads it back
 * (`parsers/kicad-parser.ts`): what is written here opens as the same board —
 * parts, pins with their nets and names, copper layers with their names,
 * traces, vias, outline and silkscreen. Traces are written through
 * unchanged; the editor does not edit them.
 *
 * Frames: BoardData is mils; KiCad is millimetres with Y down. A board drawn
 * Y up is written with Y negated, so the KiCad file shows the board the way
 * the viewer did. Whether it is comes from `drawsYUp` — the board's own flag,
 * else its FORMAT's: most formats declare it there and leave the board's
 * undefined, and reading only the board wrote GenCAD, Allegro, TVW, XZZ, FZ,
 * Mentor and EAGLE boards as their mirror image (2026-12-24).
 * Angles follow the parser's rule in reverse (`toBoardAngle`: KiCad's angle
 * is CCW as displayed over Y down).
 *
 * On a board whose user-facing Top is the file's bottom (`primarySide`), the
 * sides and the copper stack are written the way the viewer names them.
 *
 * The file says `(generator "boardripper")`; the parser then keeps net names
 * verbatim (a leading `/` is Sony's active-low mark, not a KiCad sheet path),
 * reads `pinfunction` as the pin name, user layer names as layer names and
 * silkscreen lines as silkscreen, the `Diode` property as the pins' readings
 * and the footprints `BoardRipper:FreePads` as copper that belongs to no part
 * — things a KiCad-made file means differently. Names that are a suggestion
 * are marked as such, for KiCad and for us (`suggested.ts`).
 *
 * What a `.kicad_pcb` has no place for is returned in `left` and shown to the
 * user; nothing is dropped in silence.
 */
import type { BoardData, Pad, Part, Pin, Point } from '../parsers/types';
import { getFormat } from '../parsers/registry';
import { isCopperLayerName, isPrintedArt } from '../store/copper-layers';
import { encodeTrail, type EditTrail } from './edit-trail';
import { READINGS_FIELD, writeReadings } from './diode-readings';
import { encodeSuggested, suggestedClass, SUGGESTED_FIELD } from './suggested';

const MM = 0.0254;
const f = (v: number) => {
  const r = Math.round(v * MM * 10000) / 10000;
  return Object.is(r, -0) ? '0' : String(r);
};
/** `2026-12-24`, the day where the file was written. */
const isoDay = (at: number) => { const d = new Date(at); return [d.getFullYear(), d.getMonth() + 1, d.getDate()].map(n => String(n).padStart(2, '0')).join('-'); };
const q = (s: string) => `"${String(s).replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n').replace(/\r/g, '\\r')}"`;
const norm = (deg: number) => {
  const d = ((deg % 360) + 360) % 360;
  return Math.round(d * 1000) / 1000;
};

/** Stands in for the missing layer of a board with an odd number of copper
 *  layers, which KiCad refuses to open. Left out again when read back. */
export const FILLER_LAYER = 'Not used';

/** KiCad copper layer name for layer `i` of `n`. */
export function kicadCopperName(i: number, n: number): string {
  if (n <= 1 || i <= 0) return 'F.Cu';
  if (i >= n - 1) return 'B.Cu';
  return `In${i}.Cu`;
}

export interface KiCadExportOptions {
  /** Free text written as the board's title. */
  title?: string;
  /** Write silkscreen and body outlines (default true). */
  silkscreen?: boolean;
  /** The edit log to carry in the file (`edit-trail.ts`). */
  trail?: EditTrail;
}

/** Does the viewer draw this board Y up? One rule with the 2D and 3D views. */
export function drawsYUp(board: BoardData): boolean {
  return board.flipY ?? getFormat(board.format)?.flipY ?? false;
}

/** Things on the board the file does not carry. */
export interface ExportLeft {
  kind: 'nails' | 'pack' | 'notes' | 'layers' | 'alternates';
  n: number;
}

/** Footprint name that marks copper belonging to no part, read back as free pads. */
export const FREE_PADS = 'FreePads';

export function exportToKiCad(board: BoardData, opts: KiCadExportOptions = {}): string {
  return writeKiCad(board, opts).text;
}

export function writeKiCad(board: BoardData, opts: KiCadExportOptions = {}): { text: string; left: ExportLeft[] } {
  const flip = drawsYUp(board);
  const swap = board.primarySide === 'bottom';
  const isBottom = (side: string | undefined) => (side === 'bottom') !== swap && (side === 'bottom' || side === 'top');
  const X = (x: number) => f(x);
  const Y = (y: number) => f(flip ? -y : y);
  // Board angle → KiCad's as-displayed angle (see the header).
  const kAngle = (boardDeg: number | undefined) => norm(flip ? (boardDeg ?? 0) : -(boardDeg ?? 0));

  // The copper stack: the file's layer list without silkscreen, mask, drill …
  // (a TVW lists 22 "layers", 12 of them copper), top as the user sees it first.
  const used = Math.max(-1, ...uniq((board.traces ?? []).map(t => t.layer ?? 0)));
  const fileLayers = Array.from({ length: Math.max(board.layerNames?.length ?? 0, used + 1, 2) },
    (_, i, ) => board.layerNames?.[i] ?? '');
  let copper = fileLayers.map((n, i) => (isCopperLayerName(n) ? i : -1)).filter(i => i >= 0);
  if (copper.length < 2) copper = fileLayers.map((_, i) => i);
  if (swap) copper.reverse();
  const nL = copper.length;
  const names = copper.map((fi, k) => fileLayers[fi] || (k === 0 ? 'Top' : k === nL - 1 ? 'Bottom' : `Inner ${k}`));
  const kn = (k: number) => (k === nL - 1 ? 'B.Cu' : kicadCopperName(k, nL + 1));
  const rank = new Map(copper.map((fi, k) => [fi, k]));
  /** KiCad copper layer of a file layer, null when that layer is not copper. */
  const cu = (i: number | undefined): string | null => {
    const k = rank.get(i ?? 0);
    return k === undefined ? null : kn(k);
  };
  // What is drawn on a layer that is not copper goes to KiCad's user layers.
  const userLayer = new Map<number, string>();
  for (const i of uniq((board.traces ?? []).map(t => t.layer ?? 0))) {
    if (!rank.has(i) && userLayer.size < 9) userLayer.set(i, `User.${userLayer.size + 1}`);
  }

  // --- net table ---------------------------------------------------------
  const netIds = new Map<string, number>();
  const addNet = (n: string | undefined) => { if (n && !netIds.has(n)) netIds.set(n, netIds.size + 1); };
  for (const p of board.parts) for (const pin of p.pins) addNet(pin.net);
  for (const t of board.traces ?? []) addNet(t.net);
  for (const v of board.vias ?? []) addNet(v.net);
  for (const sf of board.surfaces ?? []) addNet(sf.net);
  // A pad names its net by number and name, a track and a via by number only:
  // KiCad stops at anything after it.
  const net = (n: string | undefined) => (n && netIds.has(n) ? ` (net ${netIds.get(n)} ${q(n)})` : '');
  const netNo = (n: string | undefined) => (n && netIds.has(n) ? ` (net ${netIds.get(n)})` : '');

  const out: string[] = [];
  out.push(`(kicad_pcb (version 20240108) (generator "boardripper") (generator_version "1")`);
  out.push(`  (general (thickness 1.6) (legacy_teardrops no))`);
  out.push(`  (paper "A3")`);
  // The version as KiCad's own revision, shown in the corner of its drawing sheet.
  const block = [opts.title && `(title ${q(opts.title)})`, opts.trail?.version && `(date "${isoDay(opts.trail.savedAt)}") (rev "v${opts.trail.version}")`].filter(Boolean);
  if (block.length) out.push(`  (title_block ${block.join(' ')})`);
  out.push(`  (layers`);
  for (let i = 0; i < nL; i++) {
    if (nL % 2 && i === nL - 1) out.push(`    (${i} "In${i}.Cu" signal ${q(FILLER_LAYER)})`);
    out.push(`    (${i === nL - 1 ? 31 : i} ${q(kn(i))} signal ${q(names[i])})`);
  }
  out.push(`    (34 "B.Paste" user) (35 "F.Paste" user) (36 "B.SilkS" user "B.Silkscreen") (37 "F.SilkS" user "F.Silkscreen")`);
  out.push(`    (38 "B.Mask" user) (39 "F.Mask" user) (44 "Edge.Cuts" user) (46 "B.CrtYd" user "B.Courtyard") (47 "F.CrtYd" user "F.Courtyard") (48 "B.Fab" user) (49 "F.Fab" user)`);
  [...userLayer].forEach(([i, kn], k) => out.push(`    (${50 + k} ${q(kn)} user ${q(fileLayers[i] || kn)})`));
  out.push(`  )`);
  out.push(`  (setup (pad_to_mask_clearance 0))`);
  // Where KiCad itself writes board properties: after the setup, before the nets.
  if (opts.trail) for (const [k, v] of encodeTrail(opts.trail)) out.push(`  (property ${q(k)} ${q(v)})`);
  const hasNet = (n: string) => netIds.has(n);
  for (const [k, v] of encodeSuggested(board.suggestedNets, hasNet)) out.push(`  (property ${q(k)} ${q(v)})`);
  out.push(`  (net 0 "")`);
  for (const [n, id] of netIds) out.push(`  (net ${id} ${q(n)})`);
  const cls = suggestedClass(board.suggestedNets, hasNet, q);
  if (cls) out.push(cls);

  // --- footprints ---------------------------------------------------------
  for (const part of board.parts) out.push(footprint(part));
  freePads();

  function footprint(part: Part): string {
    const bottom = isBottom(part.side);
    const ox = part.origin.x, oy = flip ? -part.origin.y : part.origin.y;
    const frot = kAngle(part.angleDeg);
    const r = (frot * Math.PI) / 180, c = Math.cos(r), s = Math.sin(r);
    const pkg = part.meta?.package || 'Unknown';
    const lines: string[] = [];
    lines.push(`  (footprint ${q('BoardRipper:' + pkg.replace(/:/g, '_'))} (layer ${q(bottom ? 'B.Cu' : 'F.Cu')}) (at ${f(ox)} ${f(oy)}${frot ? ' ' + frot : ''})`);
    const fx = bottom ? 'B' : 'F';
    const prop = (k: string, v: string, hide: boolean) =>
      `    (property ${q(k)} ${q(v)} (at 0 0 ${frot || 0}) (layer "${fx}.SilkS")${hide ? ' (hide yes)' : ''} (effects (font (size 0.8 0.8) (thickness 0.12))${bottom ? ' (justify mirror)' : ''}))`;
    lines.push(prop('Reference', part.name, false));
    lines.push(prop('Value', part.meta?.value ?? '', true));
    if (part.meta?.description) lines.push(prop('Description', part.meta.description, true));
    if (part.meta?.serial) lines.push(prop('MPN', part.meta.serial, true));
    const note = part.meta?.note;
    if (note) lines.push(prop('Note', note, true));
    if (part.meta?.suggested) lines.push(prop(SUGGESTED_FIELD, part.meta.suggested, true));
    if (part.meta?.partType) lines.push(prop('PartType', part.meta.partType, true));
    const readings = writeReadings(
      part.pins.map(p => { const [x, y] = local(p, ox, oy, c, s); return { number: padNumber(p), x: Number(f(x)), y: Number(f(y)) }; }),
      part.pins.map(p => (p.diode && p.diode.kind !== 'none' ? p.diode.raw.trim() : undefined)));
    if (readings) lines.push(prop(READINGS_FIELD, readings, true));
    const th = part.type === 'throughhole' || part.pins.some(p => (p.drill ?? 0) > 0);
    // No attribute when the source never said how the part is mounted.
    if (th || part.type === 'smd') lines.push(`    (attr ${th ? 'through_hole' : 'smd'})`);
    for (const pin of part.pins) lines.push(pad(pin, ox, oy, c, s, bottom));
    lines.push(`  )`);
    return lines.join('\n');
  }

  function padNumber(pin: Pin): string { return pin.number || pin.name || ''; }

  /** Where a pin sits inside its footprint: the inverse of the parser's applyXf, world = o + [c s; -s c]·local. */
  function local(pin: Pin, ox: number, oy: number, c: number, s: number): [number, number] {
    const wx = pin.position.x - ox;
    const wy = (flip ? -pin.position.y : pin.position.y) - oy;
    return [c * wx - s * wy, s * wx + c * wy];
  }

  function pad(pin: Pin, ox: number, oy: number, c: number, s: number, bottom: boolean): string {
    const b = pin.padBounds;
    let w = pin.padWidth, h = pin.padHeight;
    if (!(w && h) && b && !pin.padAngleDeg) { w = b.maxX - b.minX; h = b.maxY - b.minY; }
    // A pin with a pad box is a rectangle unless told otherwise — that is how it is drawn; one with a radius only is round.
    const shape = pin.padShape ?? (b ? 'rect' : 'round');
    if (!(w && h)) w = h = Math.max(2, pin.radius * 2);
    return padText({ number: padNumber(pin), at: local(pin, ox, oy, c, s), c: pin.position, w, h, shape, corner: pin.padCornerRadius, angle: pin.padAngleDeg, polygon: pin.padPolygon,
      drill: pin.drill ?? 0, bottom, net: pin.net, name: pin.name, fn: pin.nameIsFunction });
  }

  function padText(p: { number: string; at: [number, number]; c: Point; w: number; h: number; shape: string; corner?: number; angle?: number; polygon?: Point[]; drill: number; bottom: boolean; both?: boolean; net?: string; name?: string; fn?: boolean }): string {
    let { w, h } = p, kshape = 'rect', extra = '', ang = kAngle(p.angle);
    if (p.shape === 'poly' && p.polygon && p.polygon.length > 2) {
      // Points from the pad centre, unturned: the outline is already in place.
      kshape = 'custom'; ang = 0;
      const pts = p.polygon.map(v => `(xy ${f(v.x - p.c.x)} ${f(flip ? p.c.y - v.y : v.y - p.c.y)})`).join(' ');
      extra = ` (options (clearance outline) (anchor circle)) (primitives (gr_poly (pts ${pts}) (width 0) (fill yes)))`;
      w = h = Math.max(1, Math.min(w, h) / 4);
    } else if (p.shape === 'round') kshape = Math.abs(w - h) < 0.01 ? 'circle' : 'oval';
    else if (p.shape === 'roundrect') {
      const rr = Math.min(0.5, Math.max(0, (p.corner ?? Math.min(w, h) * 0.25) / Math.min(w, h)));
      kshape = 'roundrect';
      extra = ` (roundrect_rratio ${Math.round(rr * 1000) / 1000})`;
    }
    const kind = p.drill > 0 ? 'thru_hole' : 'smd';
    const layers = p.drill > 0 || p.both ? '"*.Cu" "*.Mask"' : p.bottom ? '"B.Cu" "B.Paste" "B.Mask"' : '"F.Cu" "F.Paste" "F.Mask"';
    return `    (pad ${q(p.number)} ${kind} ${kshape} (at ${f(p.at[0])} ${f(p.at[1])}${ang ? ' ' + ang : ''}) (size ${f(w)} ${f(h)})${p.drill > 0 ? ` (drill ${f(p.drill)})` : ''} (layers ${layers})${extra}${net(p.net)}${p.name ? ` (pinfunction ${q(p.name)})${p.fn ? ' (pintype "unspecified")' : ''}` : ''})`;
  }

  /** Copper pads no pin sits on: stitching, tie pads, mounting holes. */
  function freePads() {
    if (!board.pads?.length) return;
    const pinAt = new Set<string>();
    for (const p of board.parts) for (const pin of p.pins) pinAt.add(`${Math.floor(pin.position.x)},${Math.floor(pin.position.y)}`);
    const taken = (x: number, y: number) => {
      for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) if (pinAt.has(`${Math.floor(x) + i},${Math.floor(y) + j}`)) return true;
      return false;
    };
    const free: Pad[] = [];
    for (const p of board.pads) {
      if (p.attached) continue;
      if (!taken((p.bounds.minX + p.bounds.maxX) / 2, (p.bounds.minY + p.bounds.maxY) / 2)) free.push(p);
    }
    for (const bottom of [false, true]) {
      const list = free.filter(p => (p.side === 'both' ? !bottom : isBottom(p.side) === bottom));
      if (!list.length) continue;
      out.push(`  (footprint "BoardRipper:${FREE_PADS}" (layer "${bottom ? 'B' : 'F'}.Cu") (at 0 0) (attr board_only exclude_from_pos_files exclude_from_bom)`);
      for (const p of list) {
        const c = { x: (p.bounds.minX + p.bounds.maxX) / 2, y: (p.bounds.minY + p.bounds.maxY) / 2 };
        out.push(padText({ number: '', at: [c.x, flip ? -c.y : c.y], c, w: p.width || p.bounds.maxX - p.bounds.minX, h: p.height || p.bounds.maxY - p.bounds.minY,
          shape: p.shape ?? 'rect', corner: p.cornerRadius, angle: p.angleDeg, polygon: p.polygon, drill: p.drill ?? 0, both: p.side === 'both', bottom, net: p.net }));
      }
      out.push('  )');
    }
  }

  // --- outline -----------------------------------------------------------
  const line = (a: { x: number; y: number }, b: { x: number; y: number }, layer: string, w: number) =>
    `  (gr_line (start ${X(a.x)} ${Y(a.y)}) (end ${X(b.x)} ${Y(b.y)}) (stroke (width ${f(w)}) (type solid)) (layer ${q(layer)}))`;
  const poly = (pts: { x: number; y: number }[], layer: string, w: number) => {
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1], b = pts[i];
      if (!isFinite(a.x) || !isFinite(b.x) || !isFinite(a.y) || !isFinite(b.y)) continue;
      if (a.x === b.x && a.y === b.y) continue;
      out.push(line(a, b, layer, w));
    }
  };
  poly(board.outline, 'Edge.Cuts', 4);

  if (opts.silkscreen !== false) {
    // A body outline drawn for assembly is not printed on the board: KiCad keeps those on its Fab layers.
    for (const s of board.silkscreen ?? []) poly(s.points, `${isBottom(s.side) ? 'B' : 'F'}.${isPrintedArt(board, s) ? 'SilkS' : 'Fab'}`, 4);
  }

  // --- copper ------------------------------------------------------------
  for (const t of board.traces ?? []) {
    if (!isFinite(t.start.x) || !isFinite(t.end.x)) continue;
    const layer = cu(t.layer);
    if (!layer) { const u = userLayer.get(t.layer ?? 0); if (u) out.push(line(t.start, t.end, u, Math.max(0.5, t.width))); continue; }
    out.push(`  (segment (start ${X(t.start.x)} ${Y(t.start.y)}) (end ${X(t.end.x)} ${Y(t.end.y)}) (width ${f(Math.max(0.5, t.width))}) (layer ${q(layer)})${netNo(t.net)})`);
  }
  for (const v of board.vias ?? []) {
    const ls = (v.layers ?? []).map(i => rank.get(i)).filter((k): k is number => k !== undefined);
    let [l0, l1] = ls.length >= 2 ? [Math.min(...ls), Math.max(...ls)] : [0, nL - 1];
    if (l0 === l1) [l0, l1] = l0 > 0 ? [l0 - 1, l0] : [0, 1];
    // Without the word KiCad takes a via that stops inside the board for one that goes through it.
    const blind = l0 > 0 || l1 < nL - 1 ? ' blind' : '';
    // The board knows one diameter per via. It is written as the size, and our own files are read back from the
    // size — the drill (which KiCad wants smaller) halved the via with every save.
    const size = Math.max(1, v.diameter);
    out.push(`  (via${blind} (at ${X(v.position.x)} ${Y(v.position.y)}) (size ${f(size)}) (drill ${f(size * 0.5)}) (layers ${q(kn(l0))} ${q(kn(l1))})${netNo(v.net)})`);
  }
  // Copper pours as zones with their computed fill (one island each). Holes
  // are stitched into the ring the way KiCad stores a fill (`fracture`).
  for (const sf of board.surfaces ?? []) {
    const ok = (r: Point[]) => r.filter(p => isFinite(p.x) && isFinite(p.y));
    const pts = ok(sf.polygon);
    const cl = cu(sf.layer);
    if (pts.length < 3 || !cl) continue;
    const layer = q(cl);
    // KiCad reads no line of a million characters or more.
    const ring = (r: Point[]) => r.map((p, i) => `(xy ${X(p.x)} ${Y(p.y)})${i % 100 === 99 ? '\n' : ''}`).join(' ');
    const xy = ring(pts), fill = sf.voids?.length ? ring(fracture(pts, sf.voids.map(ok).filter(v => v.length > 2))) : xy;
    const nid = sf.net && netIds.has(sf.net) ? netIds.get(sf.net)! : 0;
    out.push(`  (zone (net ${nid}) (net_name ${q(sf.net ?? '')}) (layer ${layer}) (hatch edge 0.5) (connect_pads (clearance 0)) (min_thickness 0.1) (fill yes) (polygon (pts ${xy})) (filled_polygon (layer ${layer}) (pts ${fill})))`);
  }
  out.push(`)`);

  const left: ExportLeft[] = [];
  const leave = (kind: ExportLeft['kind'], n: number) => { if (n > 0) left.push({ kind, n }); };
  leave('nails', board.nails?.length ?? 0);
  leave('pack', board.boards && board.boards.length > 1 ? board.boards.length : 0);
  leave('notes', (board.annotations ? board.annotations.tables.length + board.annotations.notes.length : 0) + (board.netDescriptions?.size ?? 0));
  leave('layers', fileLayers.length - nL);
  leave('alternates', board.ghosts?.length ?? 0);
  return { text: out.join('\n') + '\n', left };
}

const uniq = <T>(a: T[]): T[] => [...new Set(a)];

/** One ring for a polygon with holes: each hole hangs on the nearest outer
 *  vertex by a zero-width slit. The ring is put together once at the end — a
 *  laptop's ground plane has thousands of holes. */
export function fracture(outer: Point[], holes: Point[][]): Point[] {
  const at = new Map<number, Point[][]>();
  for (const h of holes) {
    const p = h[0];
    let i = 0, best = Infinity;
    for (let k = 0; k < outer.length; k++) {
      const dx = outer[k].x - p.x, dy = outer[k].y - p.y, d = dx * dx + dy * dy;
      if (d < best) { best = d; i = k; }
    }
    const l = at.get(i);
    if (l) l.push(h); else at.set(i, [h]);
  }
  const ring: Point[] = [];
  outer.forEach((v, i) => {
    ring.push(v);
    for (const h of at.get(i) ?? []) { for (const q of h) ring.push(q); ring.push(h[0], v); }
  });
  return ring;
}
