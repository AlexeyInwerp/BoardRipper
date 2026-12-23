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
 * Frames: BoardData is mils; KiCad is millimetres with Y down. A board whose
 * format draws Y up (`flipY`) is written with Y negated, so the KiCad file
 * shows the board the way the viewer did. Angles follow the parser's rule in
 * reverse (`toBoardAngle`: KiCad's angle is CCW as displayed over Y down).
 *
 * The file says `(generator "boardripper")`; the parser then keeps net names
 * verbatim (a leading `/` is Sony's active-low mark, not a KiCad sheet path),
 * reads `pinfunction` as the pin name, user layer names as layer names and
 * silkscreen lines as silkscreen — things a KiCad-made file means differently.
 */
import type { BoardData, Part, Pin } from '../parsers/types';

const MM = 0.0254;
const f = (v: number) => {
  const r = Math.round(v * MM * 10000) / 10000;
  return Object.is(r, -0) ? '0' : String(r);
};
const q = (s: string) => `"${String(s).replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n')}"`;
const norm = (deg: number) => {
  const d = ((deg % 360) + 360) % 360;
  return Math.round(d * 1000) / 1000;
};

/** KiCad copper layer name for layer `i` of `n`. */
export function kicadCopperName(i: number, n: number): string {
  if (n <= 1 || i <= 0) return 'F.Cu';
  if (i >= n - 1) return 'B.Cu';
  return `In${i}.Cu`;
}

export interface KiCadExportOptions {
  /** Free text written as the board's title. */
  title?: string;
  /** Write silkscreen lines (default true). */
  silkscreen?: boolean;
}

export function exportToKiCad(board: BoardData, opts: KiCadExportOptions = {}): string {
  const flip = !!board.flipY;
  const X = (x: number) => f(x);
  const Y = (y: number) => f(flip ? -y : y);
  // Board angle → KiCad's as-displayed angle (see the header).
  const kAngle = (boardDeg: number | undefined) => norm(flip ? (boardDeg ?? 0) : -(boardDeg ?? 0));

  const names = board.layerNames && board.layerNames.length >= 2 ? board.layerNames : ['Top', 'Bottom'];
  const nL = names.length;
  const cu = (i: number | undefined) => kicadCopperName(i ?? 0, nL);

  // --- net table ---------------------------------------------------------
  const netIds = new Map<string, number>();
  const addNet = (n: string | undefined) => { if (n && !netIds.has(n)) netIds.set(n, netIds.size + 1); };
  for (const p of board.parts) for (const pin of p.pins) addNet(pin.net);
  for (const t of board.traces ?? []) addNet(t.net);
  for (const v of board.vias ?? []) addNet(v.net);
  for (const sf of board.surfaces ?? []) addNet(sf.net);
  const net = (n: string | undefined) => (n && netIds.has(n) ? ` (net ${netIds.get(n)} ${q(n)})` : '');

  const out: string[] = [];
  out.push(`(kicad_pcb (version 20240108) (generator "boardripper") (generator_version "1")`);
  out.push(`  (general (thickness 1.6) (legacy_teardrops no))`);
  out.push(`  (paper "A3")`);
  if (opts.title) out.push(`  (title_block (title ${q(opts.title)}))`);
  out.push(`  (layers`);
  for (let i = 0; i < nL; i++) {
    const kn = cu(i);
    const num = kn === 'F.Cu' ? 0 : kn === 'B.Cu' ? 31 : i;
    out.push(`    (${num} ${q(kn)} signal ${q(names[i])})`);
  }
  out.push(`    (34 "B.Paste" user) (35 "F.Paste" user) (36 "B.SilkS" user "B.Silkscreen") (37 "F.SilkS" user "F.Silkscreen")`);
  out.push(`    (38 "B.Mask" user) (39 "F.Mask" user) (44 "Edge.Cuts" user) (46 "B.CrtYd" user "B.Courtyard") (47 "F.CrtYd" user "F.Courtyard")`);
  out.push(`  )`);
  out.push(`  (setup (pad_to_mask_clearance 0))`);
  out.push(`  (net 0 "")`);
  for (const [n, id] of netIds) out.push(`  (net ${id} ${q(n)})`);

  // --- footprints ---------------------------------------------------------
  for (const part of board.parts) out.push(footprint(part));

  function footprint(part: Part): string {
    const bottom = part.side === 'bottom';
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
    if (part.meta?.partType) lines.push(prop('PartType', part.meta.partType, true));
    const th = part.type === 'throughhole' || part.pins.some(p => (p.drill ?? 0) > 0);
    lines.push(`    (attr ${th ? 'through_hole' : 'smd'})`);
    for (const pin of part.pins) lines.push(pad(pin, ox, oy, c, s, bottom));
    lines.push(`  )`);
    return lines.join('\n');
  }

  function pad(pin: Pin, ox: number, oy: number, c: number, s: number, bottom: boolean): string {
    const wx = pin.position.x - ox;
    const wy = (flip ? -pin.position.y : pin.position.y) - oy;
    // Inverse of the parser's applyXf: world = o + [c s; -s c]·local.
    const lx = c * wx - s * wy;
    const ly = s * wx + c * wy;
    let w = pin.padWidth, h = pin.padHeight;
    if (!(w && h) && pin.padBounds && !pin.padAngleDeg) {
      w = pin.padBounds.maxX - pin.padBounds.minX;
      h = pin.padBounds.maxY - pin.padBounds.minY;
    }
    if (!(w && h)) w = h = Math.max(2, pin.radius * 2);
    const shape = pin.padShape;
    let kshape = 'rect', extra = '';
    if (shape === 'round') kshape = w === h ? 'circle' : 'oval';
    else if (shape === 'roundrect') {
      const rr = Math.min(0.5, Math.max(0, (pin.padCornerRadius ?? Math.min(w, h) * 0.25) / Math.min(w, h)));
      kshape = 'roundrect';
      extra = ` (roundrect_rratio ${Math.round(rr * 1000) / 1000})`;
    } else if (!shape) kshape = 'circle';
    if (kshape === 'circle') w = h = Math.max(w, h);
    const ang = kAngle(pin.padAngleDeg);
    const drill = pin.drill ?? 0;
    const kind = drill > 0 ? 'thru_hole' : 'smd';
    const layers = drill > 0 ? '"*.Cu" "*.Mask"' : bottom ? '"B.Cu" "B.Paste" "B.Mask"' : '"F.Cu" "F.Paste" "F.Mask"';
    const number = pin.number || pin.name || '';
    return `    (pad ${q(number)} ${kind} ${kshape} (at ${f(lx)} ${f(ly)}${ang ? ' ' + ang : ''}) (size ${f(w)} ${f(h)})${drill > 0 ? ` (drill ${f(drill)})` : ''} (layers ${layers})${extra}${net(pin.net)}${pin.name ? ` (pinfunction ${q(pin.name)})` : ''})`;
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
    for (const s of board.silkscreen ?? []) poly(s.points, s.side === 'bottom' ? 'B.SilkS' : 'F.SilkS', 4);
  }

  // --- copper ------------------------------------------------------------
  for (const t of board.traces ?? []) {
    if (!isFinite(t.start.x) || !isFinite(t.end.x)) continue;
    out.push(`  (segment (start ${X(t.start.x)} ${Y(t.start.y)}) (end ${X(t.end.x)} ${Y(t.end.y)}) (width ${f(Math.max(0.5, t.width))}) (layer ${q(cu(t.layer))})${net(t.net)})`);
  }
  for (const v of board.vias ?? []) {
    const ls = v.layers && v.layers.length >= 2 ? [Math.min(...v.layers), Math.max(...v.layers)] : [0, nL - 1];
    const size = Math.max(1, v.diameter);
    out.push(`  (via (at ${X(v.position.x)} ${Y(v.position.y)}) (size ${f(size)}) (drill ${f(size * 0.5)}) (layers ${q(cu(ls[0]))} ${q(cu(ls[1]))})${net(v.net)})`);
  }
  // Copper pours as zones with their computed fill (one island each). A pour
  // with holes is written without them: KiCad's own files carry fractured
  // fills and no hole list, and the parser reads it back the same way.
  for (const sf of board.surfaces ?? []) {
    const pts = sf.polygon.filter(p => isFinite(p.x) && isFinite(p.y));
    if (pts.length < 3) continue;
    const layer = q(cu(sf.layer));
    const xy = pts.map(p => `(xy ${X(p.x)} ${Y(p.y)})`).join(' ');
    const nid = sf.net && netIds.has(sf.net) ? netIds.get(sf.net)! : 0;
    out.push(`  (zone (net ${nid}) (net_name ${q(sf.net ?? '')}) (layer ${layer}) (hatch edge 0.5) (connect_pads (clearance 0)) (min_thickness 0.1) (fill yes) (polygon (pts ${xy})) (filled_polygon (layer ${layer}) (pts ${xy})))`);
  }
  out.push(`)`);
  return out.join('\n') + '\n';
}
