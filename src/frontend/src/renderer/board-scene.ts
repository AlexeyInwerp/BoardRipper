/**
 * Shared scene-building logic for both the main BoardRenderer and SettingsMockup.
 * Any visual change made here is automatically reflected in both places.
 *
 * All text uses BitmapText with shared glyph atlases for dramatically lower
 * GPU memory and draw calls compared to per-label canvas Text objects.
 *
 * Pin drawing uses spatial grid culling with color batching: the board is divided
 * into NxN cells (auto-sized by pin count), each containing color-batched Graphics
 * in a cullable Container. PixiJS skips off-screen cells entirely, and within each
 * cell pins share one Graphics per color — O(cells × colors) draw calls, with most
 * cells culled when zoomed in. Pin-1 triangles are batched per-cell likewise.
 *
 * Pin labels (numbers + net names) use the same spatial grid: each cell accumulates
 * labels during the part loop, then flushes them into cullable Containers within
 * the label layers. This gives O(visible cells) label rendering instead of O(all labels).
 */
import { Graphics, Container, BitmapText, BitmapFont, Rectangle } from 'pixi.js';
import type { BoardData } from '../parsers';
import { log } from '../store/log-store';
import { pinDisplayId } from '../parsers/types';
import type { Point, Pin, DiodeReading, BBox } from '../parsers/types';
import { diodeReadingColor } from '../store/diode-readings';
import { computeBBox } from '../parsers/types';
import {
  computePinRadius,
  computeMinPinSpacing,
  computeTwoPinBodyRect,
  computeEffectiveBounds,
  computePartRenderPoly,
  computeTwoPinOBB,
  computeDiag2PinPads,
  resolvePinColor,
  quantizeFontSize,
  resolvePartTypeOverride,
  applyBodyShapeOverride,
  isOutlineOnlyNet,
} from '../store/render-settings';
import type { RenderSettings } from '../store/render-settings';
import { pushLabel, sortLabelModel, inkOn, haloFor, type LabelModel, type LabelRecord, type RotLayout } from './label-model';
import { capsuleParams, isOblongRoundPad, capsuleGrowForRadius, type CapsuleParams } from './pad-capsule';
import { defaultLayerColor } from '../store/layer-store';
import { themeStore, hexToInt } from '../store/themes';

/**
 * Themed color constants used throughout the renderer. Theme-driven entries
 * are getters that read from the active theme on each access — switching
 * themes is reflected on the next read (next scene rebuild). Static color
 * literals (palette entries that are not theme slots) stay as plain numbers.
 */
export const BOARD_COLORS = {
  get background()         { return hexToInt(themeStore.activeTheme().board.canvasBackground); },
  get outline()            { return hexToInt(themeStore.activeTheme().board.outline); },
  get netHighlight()       { return hexToInt(themeStore.activeTheme().board.selection); },
  get butterflySelection() { return hexToInt(themeStore.activeTheme().board.butterflySelection); },
  get labelPin()           { return hexToInt(themeStore.activeTheme().board.labelText); },
  get labelPart()          { return hexToInt(themeStore.activeTheme().board.labelPart); },
  get labelNet()           { return hexToInt(themeStore.activeTheme().board.labelNet); },
  // Net-label background box. Fallbacks cover custom themes persisted before
  // these fields existed (old JSON has no netLabelBg/netLabelBgOpacity).
  get netLabelBg()         { return hexToInt(themeStore.activeTheme().board.netLabelBg ?? '#000000'); },
  get netLabelBgAlpha()    { return themeStore.activeTheme().board.netLabelBgOpacity ?? 0.6; },
  get boardFillDefault()   { return hexToInt(themeStore.activeTheme().board.boardFill); },
  // Part borders: a palette theme sets its own; Default keeps green / red.
  get partBoundsTop()      { return hexToInt(themeStore.activeTheme().board.partOutlineTop ?? '#336633'); },
  get partBoundsBottom()   { return hexToInt(themeStore.activeTheme().board.partOutlineBottom ?? '#663333'); },
  // Palette entries below are not theme slots — they remain static.
  /** Parts whose position was inferred from routing rather than read from the
   *  file (`Part.placementInferred`). Amber and dashed so it can never be
   *  mistaken for real placement data. */
  partBoundsInferred: 0xB8860B,
  partSelected:      0xffaa00,
  pin1:              0xcc2222,
};

const LABEL_FONT_FAMILY = 'monospace';

/** BitmapText path: pin labels that sit on their pin, with the colour they take
 *  while that pin is filled with a light scheme's ink (see LabelRecord.inkColor).
 *  renderSelection recolours the selected part's raised labels from this. */
export const pinLabelInk = new WeakMap<BitmapText, { pinIndex: number; color: number }>();

/** Fill opacity multipliers for a part body by size: full up to 0.5 % of the
 *  board's area, then three steps down to a tint. */
const FADE_ALPHA = [1, 0.6, 0.35, 0.18];
function fadeStep(shareOfBoard: number): number {
  if (shareOfBoard <= 0.005) return 0;
  if (shareOfBoard <= 0.02) return 1;
  if (shareOfBoard <= 0.08) return 2;
  return 3;
}

/** Clamp trace stroke width to prevent power pours from visually dominating signal traces */
const MAX_TRACE_WIDTH = 30;

/** Choose grid resolution based on total pin count — returns 1 (no grid) for small boards */
function computeGridSize(pinCount: number, pinSizeScale = 1): number {
  let base: number;
  if (pinCount < 1000) base = 1;
  else if (pinCount < 5000) base = 4;
  else base = 8;
  // Enlarged pins (Resize Mode's pinSizeScale) tessellate each circle into more
  // segments, so a per-cell pin Graphics can overflow the uint16 vertex ceiling
  // at high scale. Refine the grid with the scale so each cell's Graphics holds
  // proportionally fewer pins → fewer vertices. No-op at the default scale of 1.
  const mult = Math.min(3, Math.max(1, Math.round(Math.sqrt(pinSizeScale || 1))));
  return base * mult;
}

/** Chain trace segments that share endpoints into polylines, so consecutive
 *  bends emit one `join: 'round'` instead of two overlapping `cap: 'round'`
 *  half-circles. Parsers emit traces as discrete segments; stroking each as a
 *  separate subpath made every L-bend draw two round caps on top of each other
 *  — alpha-blended to a visibly darker dot at every pivot point.
 *
 *  Greedy traversal: pick an unvisited segment, walk forward through matching
 *  endpoints, then walk backward through the start. Coordinate matching uses
 *  3-decimal-mil quantisation to absorb float jitter from parsers that emit
 *  endpoints via multiple computations. At T- and 4-way junctions only one
 *  branch chains through; remaining branches become their own polylines, so
 *  the junction still sees a small darkened spot — but the per-segment L-bend
 *  doubling that motivated this fix is fully eliminated. */
function chainTraceSegments(traces: { start: Point; end: Point }[]): Point[][] {
  if (traces.length === 0) return [];
  const keyOf = (x: number, y: number): string => `${Math.round(x * 1000)},${Math.round(y * 1000)}`;
  const endpointMap = new Map<string, number[]>();
  for (let i = 0; i < traces.length; i++) {
    const t = traces[i];
    const ks = keyOf(t.start.x, t.start.y);
    const ke = keyOf(t.end.x, t.end.y);
    let arr = endpointMap.get(ks);
    if (!arr) { arr = []; endpointMap.set(ks, arr); }
    arr.push(i);
    if (ks !== ke) {
      arr = endpointMap.get(ke);
      if (!arr) { arr = []; endpointMap.set(ke, arr); }
      arr.push(i);
    }
  }

  const visited = new Uint8Array(traces.length);
  const polylines: Point[][] = [];

  const findNext = (key: string): number => {
    const candidates = endpointMap.get(key);
    if (!candidates) return -1;
    for (let k = 0; k < candidates.length; k++) {
      if (!visited[candidates[k]]) return candidates[k];
    }
    return -1;
  };

  for (let seed = 0; seed < traces.length; seed++) {
    if (visited[seed]) continue;
    visited[seed] = 1;
    const s0 = traces[seed].start;
    const e0 = traces[seed].end;
    const chain: Point[] = [{ x: s0.x, y: s0.y }, { x: e0.x, y: e0.y }];

    // Extend forward from the tail.
    while (true) {
      const tail = chain[chain.length - 1];
      const next = findNext(keyOf(tail.x, tail.y));
      if (next < 0) break;
      visited[next] = 1;
      const t = traces[next];
      const startMatches = keyOf(t.start.x, t.start.y) === keyOf(tail.x, tail.y);
      const nextPt = startMatches ? t.end : t.start;
      chain.push({ x: nextPt.x, y: nextPt.y });
    }

    // Extend backward from the head.
    while (true) {
      const head = chain[0];
      const next = findNext(keyOf(head.x, head.y));
      if (next < 0) break;
      visited[next] = 1;
      const t = traces[next];
      const startMatches = keyOf(t.start.x, t.start.y) === keyOf(head.x, head.y);
      const nextPt = startMatches ? t.end : t.start;
      chain.unshift({ x: nextPt.x, y: nextPt.y });
    }

    polylines.push(chain);
  }

  return polylines;
}

/** Traces per cull tile, roughly. Below this a board keeps one Graphics per
 *  layer — the tiles' extra draw calls would cost more than culling saves. */
const TRACE_TILE_TARGET = 1000;

/** Stroke a layer's traces into a grid of cullable tiles.
 *
 *  A trace layer used to be ONE Graphics, so the culler could never skip any
 *  of it: on a 39k-trace Allegro board that is 2.35 M indices through the GPU
 *  every frame, and still all of them at 16× zoom where a tenth is on screen
 *  (measured 2026-10-06, the A12Z iPad's 20–30 fps). Chaining stays global,
 *  so no polyline is cut at a tile border (a cut would add two overlapping
 *  caps — a darker dot at alpha 0.85); each whole polyline goes to the tile
 *  holding its bbox centre, and each tile's cullArea is the union of what it
 *  actually holds, padded by the stroke, so a long trace leaving its tile is
 *  never culled while visible.
 *
 *  `simple` corners stroke with bevel joins and square caps: ~2 triangles a
 *  segment instead of a round fan at every bend and end — about a fifth of
 *  the geometry. Indistinguishable at overview zoom; square corners show only
 *  deep in. The quality preset's "Fast" picks it. */
function strokeTraceTiles(
  parent: Container,
  traces: readonly { start: Point; end: Point; width: number }[],
  color: number,
  simple: boolean,
): void {
  const byWidth = new Map<number, { start: Point; end: Point; width: number }[]>();
  for (const t of traces) {
    let arr = byWidth.get(t.width);
    if (!arr) { arr = []; byWidth.set(t.width, arr); }
    arr.push(t);
  }
  type Chain = { pts: Point[]; w: number; minX: number; minY: number; maxX: number; maxY: number };
  const chains: Chain[] = [];
  let gMinX = Infinity, gMinY = Infinity, gMaxX = -Infinity, gMaxY = -Infinity;
  for (const [width, group] of byWidth) {
    const w = Math.min(width, MAX_TRACE_WIDTH);
    for (const pts of chainTraceSegments(group)) {
      if (pts.length < 2) continue;
      let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
      for (const p of pts) {
        if (p.x < minX) minX = p.x; if (p.x > maxX) maxX = p.x;
        if (p.y < minY) minY = p.y; if (p.y > maxY) maxY = p.y;
      }
      chains.push({ pts, w, minX, minY, maxX, maxY });
      if (minX < gMinX) gMinX = minX; if (maxX > gMaxX) gMaxX = maxX;
      if (minY < gMinY) gMinY = minY; if (maxY > gMaxY) gMaxY = maxY;
    }
  }
  if (chains.length === 0) return;
  const n = Math.max(1, Math.min(12, Math.round(Math.sqrt(traces.length / TRACE_TILE_TARGET))));
  const cw = (gMaxX - gMinX) / n || 1, ch = (gMaxY - gMinY) / n || 1;
  const tiles = new Map<number, Chain[]>();
  for (const c of chains) {
    const tx = Math.min(n - 1, Math.max(0, Math.floor(((c.minX + c.maxX) / 2 - gMinX) / cw)));
    const ty = Math.min(n - 1, Math.max(0, Math.floor(((c.minY + c.maxY) / 2 - gMinY) / ch)));
    const k = ty * n + tx;
    let arr = tiles.get(k);
    if (!arr) { arr = []; tiles.set(k, arr); }
    arr.push(c);
  }
  const join = simple ? 'bevel' : 'round';
  const cap = simple ? 'square' : 'round';
  for (const tile of tiles.values()) {
    const gfx = new Graphics();
    // Stroke per width, in first-seen order — the same batching as before.
    const byW = new Map<number, Chain[]>();
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity, pad = 0;
    for (const c of tile) {
      let arr = byW.get(c.w);
      if (!arr) { arr = []; byW.set(c.w, arr); }
      arr.push(c);
      if (c.minX < minX) minX = c.minX; if (c.maxX > maxX) maxX = c.maxX;
      if (c.minY < minY) minY = c.minY; if (c.maxY > maxY) maxY = c.maxY;
      if (c.w > pad) pad = c.w;
    }
    for (const [w, group] of byW) {
      for (const c of group) {
        gfx.moveTo(c.pts[0].x, c.pts[0].y);
        for (let i = 1; i < c.pts.length; i++) gfx.lineTo(c.pts[i].x, c.pts[i].y);
      }
      gfx.stroke({ width: w, color, alpha: 0.85, join, cap });
    }
    if (n > 1) {
      gfx.cullable = true;
      gfx.cullArea = new Rectangle(minX - pad, minY - pad, maxX - minX + 2 * pad, maxY - minY + 2 * pad);
    }
    parent.addChild(gfx);
  }
}

/** Lay down a pad's geometry on a Graphics using its actual shape. Used by
 *  the pad-layer rendering and by the pin-selection highlight so both reads
 *  the same primitive (a round D-code becomes a circle, not a square AABB).
 *
 *  - `bounds`     AABB envelope (carries position via centre + size fallback).
 *  - `shape`      'round' | 'rect' | 'roundrect' | 'poly' | undefined →
 *                 falls through to a plain rect (legacy parsers).
 *  - `width/height` original pre-rotation dims; required to draw rotated
 *                 rects without the AABB widening.
 *  - `angleDeg`   CCW rotation. 0/90/180/270 → axis-aligned primitive;
 *                 anything else → 4-vertex polygon.
 *  - `cornerRadius` for 'roundrect' shapes.
 *  - `grow`       outward expansion in mils. Used by selection highlights to
 *                 produce a halo around the pad. Negative is allowed.
 */
export interface PadGeometry {
  bounds: { minX: number; minY: number; maxX: number; maxY: number };
  shape?: 'round' | 'rect' | 'roundrect' | 'poly';
  width?: number;
  height?: number;
  angleDeg?: number;
  cornerRadius?: number;
  /** Outline vertices in board coords for poly-shape pads (chamfered /
   *  octagonal copper). When present, drawPadShape traces the actual outline
   *  rather than the AABB rectangle. */
  polygon?: { x: number; y: number }[];
}

/** Emit ONE pin primitive — the shape a pin is drawn as, everywhere.
 *
 *  Proposed by Sean Johnson (@sjohnson1021) in issue #32, together with the
 *  observation that six highlight paths in BoardRenderer were detectors of one
 *  changed premise rather than six separate bugs.
 *
 *  Before this existed, the base pin sprite was always a circle and six
 *  highlight paths in BoardRenderer each re-derived "pin → shape" on the
 *  premise that the sprite underneath them was a circle unless the pad
 *  overlay was on. Oblong round pads broke that premise: an XZZ capsule
 *  (shape 0x01 with w ≠ h) is a stadium in the file and was rendered as the
 *  inscribed pen circle in the default view, so a connector leg looked like a
 *  dot. Once the base sprite draws the capsule, every halo that still stamped
 *  a circle put a bead in the capsule's waist.
 *
 *  `radius` is the pin's computed, settings-scaled radius; `grow` is extra
 *  outward offset (selection padding, highlight bloom). For a capsule both
 *  land on `capsuleParams`' geometric offset, so the pen tracks the pin-size
 *  settings exactly as a circle's radius does — see capsuleGrowForRadius. */
export function drawPinShape(gfx: Graphics, pin: Pin, radius: number, grow = 0): void {
  if (isOblongRoundPad(pin)) {
    const cap = capsuleParams(
      pin.position.x, pin.position.y,
      pin.padWidth!, pin.padHeight!, pin.padAngleDeg ?? 0,
      capsuleGrowForRadius(pin, radius) + grow,
    );
    if (cap) {
      emitCapsulePath(gfx, cap);
      return;
    }
    // Degenerate (the grown stadium is no longer longer than it is wide) —
    // fall through to the circle, which is what capsuleParams means by null.
  }
  gfx.circle(pin.position.x, pin.position.y, radius + grow);
}

/** Emit a stadium as its own sub-path: two half-circle caps joined by the
 *  straight flanks (the flanks are implicit in the arc-to-arc move).
 *
 *  The leading `moveTo` is load-bearing, not decoration. `arc()` follows
 *  Canvas2D semantics — with a current point already set it draws a straight
 *  line from that point to the arc's start. Pin capsules share a Graphics with
 *  part outlines and net-highlight geometry, every one of which ends in
 *  `closePath()` and therefore leaves a current point behind, so a capsule
 *  that opened with a bare `arc()` joined the previous shape to this pin: a
 *  wedge across the board, or a line running to the board corner when the
 *  leftover point was the origin. Reported on PL5TU1B, whose pins are 60%
 *  capsules. Anchoring the sub-path first makes each capsule independent of
 *  whatever was drawn before it. */
function emitCapsulePath(gfx: Graphics, cap: CapsuleParams): void {
  const startAngle = cap.axisRad + Math.PI / 2;
  gfx.moveTo(cap.c1x + Math.cos(startAngle) * cap.r, cap.c1y + Math.sin(startAngle) * cap.r);
  gfx.arc(cap.c1x, cap.c1y, cap.r, startAngle, cap.axisRad + Math.PI * 1.5);
  gfx.arc(cap.c2x, cap.c2y, cap.r, cap.axisRad - Math.PI / 2, startAngle);
  gfx.closePath();
}

export function drawPadShape(gfx: Graphics, p: PadGeometry, grow = 0): void {
  const cx = (p.bounds.minX + p.bounds.maxX) / 2;
  const cy = (p.bounds.minY + p.bounds.maxY) / 2;
  const aabbW = p.bounds.maxX - p.bounds.minX;
  const aabbH = p.bounds.maxY - p.bounds.minY;
  const w = (p.width  != null && p.width  > 0) ? p.width  : aabbW;
  const h = (p.height != null && p.height > 0) ? p.height : aabbH;
  const ang = p.angleDeg ?? 0;
  const gW = w + grow * 2;
  const gH = h + grow * 2;

  // Round D-code → filled circle when square; non-square Round entries are
  // oblong pads (round-capped stroke: XZZ shape 0x01, oval D-codes) and draw
  // as a rotated stadium. The old max-dim circle inflated a 15×60 QFP lead
  // into a Ø60 blob (huge-pin reports on PL5TU1B EC1).
  if (p.shape === 'round') {
    const cap = capsuleParams(cx, cy, w, h, ang, grow);
    if (!cap) {
      gfx.circle(cx, cy, Math.max(gW, gH) / 2);
      return;
    }
    emitCapsulePath(gfx, cap);
    return;
  }

  // Poly D-code → trace the actual outline (chamfered / octagonal). Grow is
  // applied by pushing each vertex outward along the (vertex - centroid)
  // direction by `grow` mils, which keeps the chamfer angles intact for
  // selection halos.
  if (p.shape === 'poly' && p.polygon && p.polygon.length >= 3) {
    const pts: number[] = [];
    if (grow === 0) {
      for (const v of p.polygon) pts.push(v.x, v.y);
    } else {
      for (const v of p.polygon) {
        const dx = v.x - cx, dy = v.y - cy;
        const len = Math.hypot(dx, dy);
        if (len < 1e-6) { pts.push(v.x, v.y); continue; }
        pts.push(v.x + (dx / len) * grow, v.y + (dy / len) * grow);
      }
    }
    gfx.poly(pts);
    return;
  }

  // Quantise to detect axis-aligned cases (turn=0/90/180/270 within ~0.01°)
  const mod90 = Math.abs(((ang % 90) + 90) % 90);
  const axisAligned = mod90 < 0.01 || mod90 > 89.99;
  if (axisAligned) {
    const mod180 = Math.abs(((ang % 180) + 180) % 180);
    const swapped = Math.abs(mod180 - 90) < 0.01;
    const rw = swapped ? gH : gW;
    const rh = swapped ? gW : gH;
    if (p.shape === 'roundrect' && p.cornerRadius && p.cornerRadius > 0) {
      gfx.roundRect(cx - rw / 2, cy - rh / 2, rw, rh, p.cornerRadius + grow);
    } else {
      gfx.rect(cx - rw / 2, cy - rh / 2, rw, rh);
    }
    return;
  }

  // Off-axis rotation — emit the rotated rect as a 4-vertex polygon.
  const rad = ang * Math.PI / 180;
  const co = Math.cos(rad), si = Math.sin(rad);
  const hx = gW / 2, hy = gH / 2;
  const pts: number[] = [];
  for (const [x, y] of [[-hx, -hy], [hx, -hy], [hx, hy], [-hx, hy]]) {
    pts.push(cx + x * co - y * si, cy + x * si + y * co);
  }
  gfx.poly(pts);
}

/** Border rectangle data for batched redraw */
export interface BorderRect {
  x: number; y: number; w: number; h: number;
  /** If set, draw this polygon instead of the axis-aligned rect (for diagonal parts) */
  poly?: [number, number][];
}

/** Batched border Graphics per layer — rebuilt on zoom, 2 draw calls instead of 3K */
/**
 * Trace a closed ring as a dashed outline. PixiJS v8 Graphics has no dash
 * support, so the dashes are emitted as individual move/line pairs.
 */
export function strokeDashedRing(gfx: Graphics, ring: Array<[number, number]>, dash: number): void {
  for (let i = 0; i < ring.length; i++) {
    const [x1, y1] = ring[i];
    const [x2, y2] = ring[(i + 1) % ring.length];
    const len = Math.hypot(x2 - x1, y2 - y1);
    if (len === 0) continue;
    const steps = Math.max(1, Math.floor(len / (dash * 2)));
    const ux = (x2 - x1) / len, uy = (y2 - y1) / len;
    for (let d = 0; d < steps; d++) {
      const a = (d * len) / steps;
      const b = Math.min(a + dash, len);
      gfx.moveTo(x1 + ux * a, y1 + uy * a);
      gfx.lineTo(x1 + ux * b, y1 + uy * b);
    }
  }
}

export interface BorderBatch {
  /** Draw the ring as dashes rather than a solid outline. */
  dashed?: boolean;
  gfx: Graphics;
  rects: BorderRect[];
  color: number;
  alpha: number;
  /** Last drawn effective width — skip redraw when unchanged */
  lastWidth: number;
}

/** Labels bucketed by font size for O(groups) visibility updates instead of O(labels) */
export interface FontSizeGroup {
  /** Lower bound of the bucket (2^bucket) — used for threshold check */
  minSize: number;
  labels: BitmapText[];
  /** Cached visibility state — skip iteration when unchanged */
  visible: boolean;
}

/** Pin/net labels bucketed by font size — same idea as FontSizeGroup but items can be Container wrappers */
export interface PinFontSizeGroup {
  minSize: number;
  items: Container[];
  visible: boolean;
}

export interface BoardSceneGraph {
  root:        Container;
  outlineGfx:  Graphics;
  topLayer:    Container;
  bottomLayer: Container;
  /** Sub-layer containers for granular visibility control */
  topFillLayer: Container;
  bottomFillLayer: Container;
  topPinLayer: Container;
  bottomPinLayer: Container;
  topOutlineLayer: Container;
  bottomOutlineLayer: Container;
  topLabelLayer: Container;
  bottomLabelLayer: Container;
  labels:      BitmapText[];
  topLabels:   BitmapText[];
  bottomLabels: BitmapText[];
  /** On-pin diode-value labels, per side — counter-flipped by applyFlips. */
  topDiodeLabels: BitmapText[];
  bottomDiodeLabels: BitmapText[];
  /** Pin number labels (and net-name wrappers), tracked for zoom-based LoD */
  topPinLabels:    Container[];
  bottomPinLabels: Container[];
  /** Part-index → its pin labels (numbers + net names). Used by the renderer
   *  to un-dim a selected part's pin labels above the ambient dim overlay. */
  pinLabelsByPartIndex: Map<number, Container[]>;
  /** Batched border Graphics per layer — rebuilt on zoom with minimum-width enforcement */
  borderBatches: BorderBatch[];
  /** Labels grouped by font-size bucket for efficient LoD visibility */
  fontSizeGroups: FontSizeGroup[];
  /** Global pin Graphics keyed by color — one per unique color per layer.
   *  Exposed for future incremental updates (e.g. re-coloring a net without full rebuild). */
  topPinGfx:    Map<number, Graphics>;
  bottomPinGfx: Map<number, Graphics>;
  /** Group A: pin numbers + net names on circle/1-pin parts */
  topCircleLabelLayer:    Container;
  bottomCircleLabelLayer: Container;
  /** Group B: net names inside 2-pin part pads */
  topTwoPinNetLayer:    Container;
  bottomTwoPinNetLayer: Container;
  /** Font-size groups for Group A (circle/1-pin pin labels) — progressive zoom visibility */
  circleFontSizeGroups: PinFontSizeGroup[];
  /** Font-size groups for Group B (2-pin net labels) — progressive zoom visibility */
  twoPinFontSizeGroups: PinFontSizeGroup[];
  /** Part index → part name BitmapText label. For selection highlighting (tint/brightness). */
  partLabelByIndex: Map<number, BitmapText>;
  /** Per-part max pin radius to prevent overlap (BGA etc). partIndex → maxRadius. Only set when < Infinity. */
  pinRadiusClamp: Map<number, number>;
  /** Per 2-pin part: per-pin pad polygons (4 corners each). Used for exact selection highlights. */
  twoPinPadPolys: Map<number, [number, number][][]>;
  /** PCB trace lines container — toggled by showTraces */
  traceLayer: Container | null;
  /** Per-layer trace containers for multi-layer boards (indexed by layer). Empty for single-layer. */
  traceLayerContainers: Container[];
  /** Copper-fill polygons (ground planes, power pours) — toggled by
   *  `showSurfaces`. Single root container holding per-layer child
   *  containers; each layer follows the same colour as its trace layer so
   *  the user can read "this fill belongs to L2" at a glance. Renders
   *  BEHIND the trace layer so traces stay readable on top of the dim
   *  fill. Voids inside surfaces are NOT punched — earcut over hundreds
   *  of ground-plane polygons with thousands of via-clearance voids
   *  regressed first-load badly without delivering a visible difference,
   *  per user testing on NM-G611. The pad + via overlay layers cover
   *  most clearances anyway. */
  surfacesLayer: Container | null;
  /** Per-layer surface containers, indexed by layer. Parallel to
   *  `traceLayerContainers`; allows the layer-emphasis pass to lift a
   *  layer's surface fill alongside its traces. */
  surfacesLayerContainers: Container[];
  /** Silkscreen / assembly outline overlay — toggled by showSilkscreen.
   *  Two child containers (top, bottom); each side container is shown only
   *  when its corresponding board side is visible. */
  silkscreenLayer: Container | null;
  silkscreenTop: Container | null;
  silkscreenBottom: Container | null;
  /** Copper pad overlay — toggled by `showPads` AND the corresponding
   *  side-visibility. Attached as the layer ABOVE the pin layer so the
   *  copper-color rectangle substitutes the pin sprite, eliminating the
   *  earlier "circle behind pad" doubling. Only includes pads where
   *  `attached === true` (pin-bound pads). */
  padsTop: Container | null;
  padsBottom: Container | null;
  /** Standalone copper-drop pads (GND stitching, power-rail tie pads,
   *  mounting-hole pads) — pads where `attached === false`. Toggled by
   *  `showCopperDrops` AND the corresponding side-visibility. Renders
   *  BELOW the pin layer (they're noise, shouldn't occlude pins). */
  copperDropsTop: Container | null;
  copperDropsBottom: Container | null;
  /** Via/drill hole overlay container — toggled by showVias */
  viaLayer: Container | null;
  /** Via labels — tracked for counter-rotation on board flip */
  viaLabels: BitmapText[];
  /** Per-via connected layer indices (parallel to board.vias). Empty for single-layer boards. */
  viaConnectedLayers: number[][];
  /** Canvas2D-overlay label records — non-null only when s.textFastMode.
   *  When set, part/pin/circle/two-pin/diode BitmapTexts were NOT created and
   *  the corresponding arrays/groups above are empty (via labels excluded). */
  labelModel: LabelModel | null;
}

/** PCB character set — covers part names, pin numbers, net names, and common accented chars */
const PCB_CHARS = ' ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-./+#()[]{}:;,<>!@$%^&*=~|\\?\'"ÄÖÜäöüß';

/** Resolution for pre-installed BitmapFonts (higher = sharper at deep zoom, larger atlas).
 *  Small font sizes get half the multiplier — extra pixels aren't visible past the
 *  magnification ceiling. The `mult` argument comes from
 *  `RenderSettings.labelAtlasResolution`, exposed in Settings → Performance & Debug. */
function bitmapFontResolution(fontSize: number, mult: number): number {
  return fontSize < 8 ? Math.max(2, Math.round(mult / 2)) : mult;
}

// BitmapFont atlases are globally registered in PixiJS and shared across every
// open tab/Application. They must NOT be uninstalled on per-tab scene teardown
// — tearing down tab A's fonts destroys the TextureStyle that BitmapText in
// tabs B/C/D still references, causing a later "addressModeU of null" crash in
// GlTextureSystem.updateStyle. Atlases are keyed by content (board-shadow-N-v3,
// board-pin-N), idempotently cached, and cheap to leak for the app lifetime.
const installedShadowFonts = new Set<string>();
const installedPinFonts = new Set<string>();

/** Install (once) a plain BitmapFont atlas for pin number labels at a specific quantized size */
function ensurePinFont(fontSize: number, mult: number): string {
  const name = `board-pin-${fontSize}-r${mult}`;
  if (!installedPinFonts.has(name)) {
    try {
      BitmapFont.install({
        name,
        style: { fontFamily: LABEL_FONT_FAMILY, fontSize, fill: 0xffffff },
        chars: PCB_CHARS,
        resolution: bitmapFontResolution(fontSize, mult),
      });
      installedPinFonts.add(name);
    } catch {
      return LABEL_FONT_FAMILY;
    }
  }
  return name;
}


/**
 * Accumulate a background block behind a label into a batched Graphics object.
 * Flush the batch with `bgGfx.fill({ color, alpha })` after all labels are processed.
 * Uses estimated monospace character dimensions (0.55 × fontSize wide, 1.1 × fontSize tall).
 * @param bgGfx  Accumulated Graphics object (shared per layer)
 * @param cx/cy  Label anchor position in world space
 * @param anchorX/Y  BitmapText anchor (0–1 normalised)
 * @param fontSize  Quantized font size in mils
 * @param charCount  Number of characters in the text
 * @param pad  Extra padding around the text rectangle
 */
export function accumulateLabelBg(
  bgGfx: Graphics,
  cx: number, cy: number,
  anchorX: number, anchorY: number,
  fontSize: number,
  charCount: number,
  pad: number,
): void {
  const estW = fontSize * charCount * 0.55;
  const estH = fontSize * 1.1;
  bgGfx.rect(
    cx - anchorX * estW - pad,
    cy - anchorY * estH - pad,
    estW + pad * 2,
    estH + pad * 2,
  );
}

/** Install a BitmapFont for part labels with baked drop shadow at a specific quantized size */
function ensureShadowFont(fontSize: number, mult: number): string {
  const name = `board-shadow-${fontSize}-v3-r${mult}`;
  if (!installedShadowFonts.has(name)) {
    try {
      BitmapFont.install({
        name,
        style: {
          fontFamily: LABEL_FONT_FAMILY,
          fontSize,
          fill: 0xffffff,
          // distance:0 keeps shadow centered (no offset). blur ~0.35× gives a tight
          // dark halo without overflowing the atlas glyph tile.
          dropShadow: { color: 0x000000, alpha: 0.85, blur: fontSize * 0.35, distance: 0 },
        },
        chars: PCB_CHARS,
        resolution: bitmapFontResolution(fontSize, mult),
      });
      installedShadowFonts.add(name);
    } catch (err) {
      log.render.warn('BitmapFont shadow install failed:', err);
      return LABEL_FONT_FAMILY;
    }
  }
  return name;
}

/** Draw the board outline path into a Graphics object.
 *  Points with NaN coords act as sub-path separators. Sub-paths whose start
 *  and end points coincide (within `CLOSE_EPS` mils) are closed with
 *  `closePath()`; open sub-paths are left open so they don't render a spurious
 *  diagonal closing line (previously turned every L-bracket feature on a
 *  `.pcb` file into a filled triangle).
 *  Duplicate consecutive points are skipped to keep the polygon clean.
 */
const CLOSE_EPS = 2.0;

/**
 * Pick the effective board fill color for the current draw.
 * Returns metadata hex when (a) `useMetadata` is true AND (b) `metadataHex`
 * is non-empty. Otherwise returns the theme's default board fill.
 */
export function resolveBoardFillColor(metadataHex: string | undefined, useMetadata: boolean): number {
  if (useMetadata && metadataHex) return hexToInt(metadataHex);
  return BOARD_COLORS.boardFillDefault;
}

export function drawOutline(gfx: Graphics, board: BoardData, s: RenderSettings, metadataHex?: string): void {
  const pts = board.outline;
  if (pts.length <= 1) return;

  // Split on the NaN pen-up sentinel into contours, dropping consecutive
  // duplicate points. A contour is "closed" when it returns to its start
  // within CLOSE_EPS; open chains are stroked but never closed, since closing
  // one would draw a long diagonal back across the board.
  const contours: Array<{ pts: { x: number; y: number }[]; closed: boolean; bbox: BBox }> = [];
  let cur: { x: number; y: number }[] = [];
  const flush = () => {
    if (cur.length >= 2) {
      const a = cur[0], z = cur[cur.length - 1];
      const closed = cur.length >= 3 && Math.hypot(z.x - a.x, z.y - a.y) < CLOSE_EPS;
      contours.push({ pts: cur, closed, bbox: computeBBox(cur) });
    }
    cur = [];
  };
  for (const pt of pts) {
    if (isNaN(pt.x) || isNaN(pt.y)) { flush(); continue; }
    const prev = cur[cur.length - 1];
    if (prev && prev.x === pt.x && prev.y === pt.y) continue;
    cur.push(pt);
  }
  flush();
  if (contours.length === 0) return;

  // Coherent = every contour with area is a closed loop, which is what the
  // parsers that split contours (KiCad, EAGLE) guarantee. Otherwise fall back
  // to the length heuristic: a real perimeter has at least ~20 points (corner
  // arcs + straight edges), and a pile of shorter open chains means no
  // sub-path encloses the board (some Teboview Roul layers ship slot edges
  // without their joining arcs). A fragmented outline gets a bbox fill so the
  // board still reads as an area, with the real fragments stroked on top.
  const largest = contours.reduce((m, c) => (c.pts.length > m.pts.length ? c : m), contours[0]);
  const coherent = contours.every(c => c.closed || c.pts.length < 3);
  const fragmented = !coherent && largest.pts.length < 20;

  const fill = () => gfx.fill({ color: resolveBoardFillColor(metadataHex, s.useMetadataBoardColor), alpha: s.boardFillAlpha });

  if (s.boardFillAlpha > 0) {
    if (fragmented) {
      let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
      for (const c of contours) {
        minX = Math.min(minX, c.bbox.minX); minY = Math.min(minY, c.bbox.minY);
        maxX = Math.max(maxX, c.bbox.maxX); maxY = Math.max(maxY, c.bbox.maxY);
      }
      if (isFinite(minX)) { gfx.rect(minX, minY, maxX - minX, maxY - minY); fill(); }
    } else {
      // Fill pass. PixiJS v8 triangulates every closed sub-path independently
      // — there is no even-odd rule — so a cutout drawn as a plain second
      // sub-path is PAINTED, not punched. Holes have to be declared with
      // cut(), which subtracts the last shape from the previous fill. A
      // closed contour whose bbox sits inside the perimeter's is a hole;
      // one outside it is a separate board piece and gets its own fill.
      const inside = (c: BBox, o: BBox) =>
        c.minX >= o.minX && c.maxX <= o.maxX && c.minY >= o.minY && c.maxY <= o.maxY;
      const holes = contours.filter(c => c !== largest && c.closed && inside(c.bbox, largest.bbox));
      gfx.poly(largest.pts, true);
      fill();
      for (const h of holes) { gfx.poly(h.pts, true); gfx.cut(); }
      for (const c of contours) {
        if (c === largest || holes.includes(c) || !c.closed) continue;
        gfx.poly(c.pts, true);
        fill();
      }
    }
  }

  // Stroke pass: every contour, closed ones closed.
  for (const c of contours) {
    gfx.moveTo(c.pts[0].x, c.pts[0].y);
    for (let i = 1; i < c.pts.length; i++) gfx.lineTo(c.pts[i].x, c.pts[i].y);
    if (c.closed) gfx.closePath();
  }
  gfx.stroke({ width: s.outlineWidth, color: BOARD_COLORS.outline, alpha: s.outlineAlpha });
}

/** Debug dots at each outline vertex (world space). Returns world positions for screen-space labels. */
export function drawOutlineDebug(container: Container, board: BoardData): Array<{x: number; y: number}> {
  const gfx = new Graphics();
  container.addChild(gfx);
  const positions: Array<{x: number; y: number}> = [];
  for (const pt of board.outline) {
    if (isNaN(pt.x)) { positions.push({x: NaN, y: NaN}); continue; }
    gfx.circle(pt.x, pt.y, 20);
    positions.push({x: pt.x, y: pt.y});
  }
  gfx.fill({ color: 0xff4444 });
  return positions;
}

/** Redraw batched border Graphics with an effective minimum width — 2 draw calls total */
export function updateBorderWidths(batches: BorderBatch[], configuredWidth: number, viewportScale: number): void {
  const minScreenPx = 1;
  const effectiveWidth = Math.max(configuredWidth, minScreenPx / viewportScale);

  // Check first batch to skip redundant redraws (2% relative tolerance).
  if (batches.length > 0 && Math.abs(effectiveWidth - batches[0].lastWidth) / Math.max(effectiveWidth, 0.001) < 0.02) {
    return;
  }

  for (const batch of batches) {
    batch.lastWidth = effectiveWidth;
    batch.gfx.clear();
    for (const r of batch.rects) {
      // Same three cases as the initial flush in buildBoardScene — a dashed
      // batch must stay dashed across every zoom-time rebuild.
      if (batch.dashed) {
        const ring: Array<[number, number]> = r.poly ?? [
          [r.x, r.y], [r.x + r.w, r.y], [r.x + r.w, r.y + r.h], [r.x, r.y + r.h],
        ];
        strokeDashedRing(batch.gfx, ring, Math.max(4, Math.min(r.w, r.h) / 6));
      } else if (r.poly) {
        batch.gfx.moveTo(r.poly[0][0], r.poly[0][1]);
        for (let i = 1; i < r.poly.length; i++) batch.gfx.lineTo(r.poly[i][0], r.poly[i][1]);
        batch.gfx.closePath();
      } else {
        batch.gfx.rect(r.x, r.y, r.w, r.h);
      }
    }
    batch.gfx.stroke({ width: effectiveWidth, color: batch.color, alpha: batch.alpha });
  }
}


/** Per-part user overrides surfaced via right-click. See
 *  `boardStore.partOverrides` — keyed by refdes (`part.name`). */
export type PartOverrideMap = ReadonlyMap<string, { hidden?: boolean; sendToBack?: boolean }>;

const EMPTY_PART_OVERRIDES: PartOverrideMap = new Map();

/** A trace endpoint within this distance of a via (15 mil, squared) joins
 *  the via to that endpoint's layer. */
const VIA_MATCH_R2 = 15 * 15;
const VIA_MATCH_CELL = 15;

/**
 * For each via, the sorted copper layers that a trace of the via's own net
 * ends on within 15 mil — the via's layer span. Trace data is the source of
 * truth here. Endpoints are bucketed per net into a 15-mil grid, so a via
 * reads only the nine cells around it; the old scan read every endpoint of
 * its net, which on a GPU board (RTX 4090: 515k traces, 13k vias, most on
 * GND or a rail) was billions of distance tests and an 8 s frozen load.
 */
export function viaLayersFromTraces(
  traces: readonly { net?: string; layer?: number; start: { x: number; y: number }; end: { x: number; y: number } }[],
  vias: readonly { net?: string; position: { x: number; y: number } }[],
): number[][] {
  const cellOf = (v: number) => Math.floor(v / VIA_MATCH_CELL);
  const key = (cx: number, cy: number) => cx * 4_194_304 + cy; // 2^22 cells a side is far beyond any board
  const byNet = new Map<string, Map<number, number[]>>(); // cell → [layer, x, y, layer, x, y, …]
  const add = (cells: Map<number, number[]>, layer: number, x: number, y: number) => {
    const k = key(cellOf(x), cellOf(y));
    let a = cells.get(k);
    if (!a) { a = []; cells.set(k, a); }
    a.push(layer, x, y);
  };
  for (const t of traces) {
    if (!t.net || t.layer == null) continue;
    let cells = byNet.get(t.net);
    if (!cells) { cells = new Map(); byNet.set(t.net, cells); }
    add(cells, t.layer, t.start.x, t.start.y);
    add(cells, t.layer, t.end.x, t.end.y);
  }
  const out: number[][] = [];
  for (const via of vias) {
    const cells = via.net ? byNet.get(via.net) : undefined;
    if (!cells) { out.push([]); continue; }
    const { x, y } = via.position;
    const cx = cellOf(x), cy = cellOf(y);
    const connected = new Set<number>();
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        const a = cells.get(key(cx + dx, cy + dy));
        if (!a) continue;
        for (let i = 0; i < a.length; i += 3) {
          const ex = a[i + 1] - x, ey = a[i + 2] - y;
          if (ex * ex + ey * ey < VIA_MATCH_R2) connected.add(a[i]);
        }
      }
    }
    out.push([...connected].sort((p, q) => p - q));
  }
  return out;
}

/**
 * Build a PixiJS scene graph for a board.
 * Pure function — no side effects on any store.
 */
export function buildBoardScene(
  board: BoardData,
  s: RenderSettings,
  metadataHex?: string,
  partOverrides: PartOverrideMap = EMPTY_PART_OVERRIDES,
  /** Resolves a pin's diode-mode reading from any source (XZZ-baked + OBD).
   *  When supplied and `s.showDiodeValues` is on, readings are drawn on pins.
   *  Optional so SettingsMockup and tests can build scenes without it. */
  diodeResolver?: (pin: Pin) => DiodeReading | undefined,
  /** Current view rotation in degrees (`boardStore.rotation`). Only the 90°
   *  parity matters: at 90°/270° the scene root is rotated, so board X/Y map
   *  to the opposite screen axes and the pin-label stagger has to be computed
   *  on the transposed axis to stay useful (see `axesSwapped` below). Defaults
   *  to 0 so SettingsMockup and tests keep the unrotated layout. */
  viewRotationDeg = 0,
): BoardSceneGraph {
  // Which board axis is screen-horizontal. At 90°/270° the scene root is
  // rotated by `BoardRenderer.applyFlips`, so a pin run that varies in board Y
  // is what the user sees as a horizontal row — and that's the run that needs
  // the label stagger.
  const rot90 = ((Math.round(viewRotationDeg / 90) % 4) + 4) % 4;
  const axesSwapped = rot90 === 1 || rot90 === 3;
  // Sign that turns "even → visually above the pin" into a board-space offset.
  // Rotation is clockwise in Pixi's y-down space: at 90° board +X maps to screen
  // +Y (down), at 270° it maps to screen −Y (up).
  const swapUpSign = rot90 === 1 ? -1 : 1;
  // Sub-phase timing reporter — surfaces buildBoardScene's internal cost
  // breakdown on the load-progress overlay so the user can see whether
  // surfaces, pins, labels, etc. dominate. Dynamic-imported to avoid a
  // hard dep on a store from this pure(-ish) scene builder; the overhead
  // of `console`-style timing is irrelevant compared to the work being
  // measured. No-op when no load is being tracked.
  let lastTick = performance.now();
  const tick = (label: string): void => {
    const now = performance.now();
    const dt = now - lastTick;
    lastTick = now;
    if (dt < 1) return; // skip noise on instant phases
    void import('../store/load-progress-store').then(({ loadProgressStore }) => {
      loadProgressStore.pushLog(`buildBoardScene: ${label} took ${dt.toFixed(0)}ms`);
    });
  };
  // `board` arrives pre-derived via `boardStore.board` (see
  // `store/derive-board-view.ts`): filtered, folded, sides tagged. Hidden
  // parts stay at their raw array index with `hidden: true` so
  // `selection.partIndex` stays stable — skip them below.
  const root        = new Container();
  const outlineGfx  = new Graphics();
  const bottomLayer = new Container();
  const topLayer    = new Container();

  // Sub-layer containers for granular visibility control.
  // Each wraps a rendering phase so visibility can be toggled independently.
  const topFillLayer     = new Container();
  const bottomFillLayer  = new Container();
  const topPinLayer      = new Container();
  const bottomPinLayer   = new Container();
  const topOutlineLayer  = new Container();
  const bottomOutlineLayer = new Container();
  const topLabelLayer    = new Container();
  const bottomLabelLayer = new Container();

  // Add sub-layers to parent layers in z-order: fills → pins → outlines → labels
  topLayer.addChild(topFillLayer, topPinLayer, topOutlineLayer, topLabelLayer);
  bottomLayer.addChild(bottomFillLayer, bottomPinLayer, bottomOutlineLayer, bottomLabelLayer);

  const labels: BitmapText[] = [];
  const topLabels: BitmapText[] = [];
  const bottomLabels: BitmapText[] = [];
  const topPinLabels: Container[] = [];
  const bottomPinLabels: Container[] = [];

  // Text fast mode: when on, part/pin/circle/two-pin/diode label sites push a
  // plain LabelRecord into this model instead of constructing a BitmapText
  // (the corresponding BitmapText arrays/groups above stay empty, and a
  // Canvas2D overlay paints the records). Null = off = byte-identical legacy
  // BitmapText path. Via labels are excluded (always BitmapText).
  const labelModel: LabelModel | null = s.textFastMode ? { top: [], bottom: [] } : null;

  // Diode-only mode (third state of the diode button): while readings are
  // being drawn, nothing else competes for the pin. Gated on `diodeResolver`
  // too — without one no reading is ever drawn, and blanking every pin label
  // on a board that has no diode data would just look broken.
  const diodeOnly = s.showDiodeValues && s.diodeValuesOnly && !!diodeResolver;
  // Every pin-number / net-name decision below reads these, never the raw
  // settings, so leaving diode-only mode restores the user's own toggles.
  const showPinNumbers = s.showPinNumbers && !diodeOnly;
  const showNetNames   = s.showNetNames   && !diodeOnly;
  const pinLabelsByPartIndex: Map<number, Container[]> = new Map();
  // Group A: pin numbers + net names on circle/1-pin parts (smallest text, highest zoom threshold).
  const topCircleLabelLayer    = new Container();
  const bottomCircleLabelLayer = new Container();
  // Group B: net names inside 2-pin part pads (medium zoom threshold).
  const topTwoPinNetLayer    = new Container();
  const bottomTwoPinNetLayer = new Container();
  // Background plates for pin labels are attached as children of each BitmapText
  // (not a shared Graphics) so they inherit the per-label counter-rotation from applyFlips.
  // Component-type fill Graphics — one Graphics per color, same batching pattern as pins.
  // A single Graphics with multiple fill() calls of different colors doesn't work reliably
  // in PixiJS v8 (all paths may get the last color). Use Map<color, Graphics> instead.
  // Keyed colour + fade step × 0x1000000 (see fadeStep).
  const topFillMap    = new Map<number, Graphics>();
  const bottomFillMap = new Map<number, Graphics>();
  const fadeBodies = !!themeStore.activeTheme().palette?.fadeLargeBodies;
  const autoInk = !!themeStore.activeTheme().palette;
  // Light schemes: the ink renderSelection fills a lit pin with under the
  // 'ink' / 'inkHighlighter' styles (same expression as there). A label on
  // such a pin needs its own colour against that ink — see LabelRecord.inkColor.
  const selTheme = themeStore.activeTheme();
  const selInk = selTheme.board.highlighter ? hexToInt(selTheme.board.selectedPart ?? selTheme.board.labelPart) : null;
  const boardArea = Math.max(1, (board.bounds.maxX - board.bounds.minX) * (board.bounds.maxY - board.bounds.minY));
  // NC (no-connect) pins are drawn as outline-only circles — no fill, single Graphics per side.
  const topNcPinGfx    = new Graphics();
  const bottomNcPinGfx = new Graphics();
  // Background plates for pin net-name labels — one batched Graphics per layer,
  // added at index 0 of topPinLabelsLayer so it renders behind all BitmapTexts.
  // Batched border Graphics — one per (layer, color), rebuilt on zoom
  const topBorderBatch: BorderBatch    = { gfx: new Graphics(), rects: [], color: BOARD_COLORS.partBoundsTop,    alpha: s.partBorderAlpha, lastWidth: s.partBorderWidth };
  const bottomBorderBatch: BorderBatch = { gfx: new Graphics(), rects: [], color: BOARD_COLORS.partBoundsBottom, alpha: s.partBorderAlpha, lastWidth: s.partBorderWidth };
  // Inferred-placement parts get their own batches so they can be stroked in a
  // different colour and dashed. Kept per side so they still sort with the
  // side they belong to.
  const topInferredBatch: BorderBatch    = { gfx: new Graphics(), rects: [], color: BOARD_COLORS.partBoundsInferred, alpha: 1, lastWidth: s.partBorderWidth, dashed: true };
  const bottomInferredBatch: BorderBatch = { gfx: new Graphics(), rects: [], color: BOARD_COLORS.partBoundsInferred, alpha: 1, lastWidth: s.partBorderWidth, dashed: true };

  // Skip event system traversal for all board objects — events are handled
  // manually via viewport hit-testing, so PixiJS doesn't need to walk the tree.
  root.interactiveChildren = false;

  // Enable zIndex-based sorting so overlay objects (selection, elevated labels)
  // can use zIndex to guarantee render order regardless of addChild sequence.
  root.sortableChildren = true;

  root.addChild(outlineGfx);
  tick('init + outlineGfx attach');

  const isMultiLayer = !!board.layerNames && board.layerNames.length > 0;

  // ── Copper-fill polygons (ground planes, power pours) ─────────────────────
  // Each Surface is rendered as a single filled polygon via Graphics.poly()
  // + Graphics.fill(). Voids (pad clearances, via anti-pads) are NOT
  // punched — earlier exploration (commit 6bd488f, since reverted) used
  // earcut to tessellate polygon-with-holes meshes, but user testing on
  // NM-G611 showed (a) the visual difference was negligible because the
  // pad/via overlay layers already cover most clearances, and (b) the
  // tessellation cost was several seconds on dense ground planes. Going
  // back to a one-Graphics-per-layer fill: PixiJS' internal earcut on a
  // simple closed polygon is fast (no holes), one draw call per copper
  // layer regardless of polygon count, and the user explicitly opted for
  // this trade-off.
  let surfacesLayer: Container | null = null;
  const surfacesLayerContainers: Container[] = [];
  const SURFACE_ALPHA = 0.25;
  if (board.surfaces && board.surfaces.length > 0) {
    surfacesLayer = new Container();
    surfacesLayer.label = 'surfaces';
    surfacesLayer.sortableChildren = true;

    const drawSurface = (gfx: Graphics, surf: typeof board.surfaces[number]): void => {
      const poly = surf.polygon;
      if (!poly || poly.length < 3) return;
      gfx.moveTo(poly[0].x, poly[0].y);
      for (let i = 1; i < poly.length; i++) gfx.lineTo(poly[i].x, poly[i].y);
      gfx.closePath();
    };

    if (isMultiLayer) {
      const byLayer = new Map<number, typeof board.surfaces>();
      for (const s of board.surfaces) {
        const li = s.layer ?? 0;
        let arr = byLayer.get(li);
        if (!arr) { arr = []; byLayer.set(li, arr); }
        arr.push(s);
      }
      for (const [layerIdx, layerSurfaces] of byLayer) {
        const layerContainer = new Container();
        layerContainer.label = `surface-layer-${layerIdx}`;
        const gfx = new Graphics();
        for (const s of layerSurfaces) drawSurface(gfx, s);
        const layerColor = board.layerNames && layerIdx < board.layerNames.length
          ? defaultLayerColor(board.layerNames[layerIdx], layerIdx)
          : 0xcc3333;
        gfx.fill({ color: layerColor, alpha: SURFACE_ALPHA });
        layerContainer.addChild(gfx);
        surfacesLayer.addChild(layerContainer);
        while (surfacesLayerContainers.length <= layerIdx) surfacesLayerContainers.push(null!);
        surfacesLayerContainers[layerIdx] = layerContainer;
      }
    } else {
      const gfx = new Graphics();
      for (const s of board.surfaces) drawSurface(gfx, s);
      gfx.fill({ color: 0xcc3333, alpha: SURFACE_ALPHA });
      surfacesLayer.addChild(gfx);
    }
    root.addChild(surfacesLayer);
  }
  if (board.surfaces && board.surfaces.length > 0) {
    tick(`surfaces (${board.surfaces.length} polygons → Graphics.fill per layer)`);
  }

  // PCB traces — drawn behind components, after outline.
  // Multi-layer: per-layer trace containers (each gets its own color from layerStates).
  // Single-layer: single traceLayer container with default red color.
  let traceLayer: Container | null = null;
  const traceLayerContainers: Container[] = [];

  if (board.traces && board.traces.length > 0) {
    if (isMultiLayer) {
      // Group traces by layer index → per-layer containers
      const byLayer = new Map<number, typeof board.traces>();
      for (const t of board.traces) {
        const li = t.layer ?? 0;
        let arr = byLayer.get(li);
        if (!arr) { arr = []; byLayer.set(li, arr); }
        arr.push(t);
      }
      traceLayer = new Container();
      // Per-layer containers restack by zIndex so one layer can be bumped to
      // the top (see BoardRenderer.applyLayerVisibility layer-emphasis pass).
      traceLayer.sortableChildren = true;
      for (const [layerIdx, layerTraces] of byLayer) {
        const layerContainer = new Container();
        layerContainer.label = `trace-layer-${layerIdx}`;
        // Use palette color for this layer
        const layerColor = board.layerNames && layerIdx < board.layerNames.length
          ? defaultLayerColor(board.layerNames[layerIdx], layerIdx)
          : 0xcc3333;
        strokeTraceTiles(layerContainer, layerTraces, layerColor, s.traceCorners === 'simple');
        traceLayer.addChild(layerContainer);
        // Ensure array is big enough
        while (traceLayerContainers.length <= layerIdx) traceLayerContainers.push(null!);
        traceLayerContainers[layerIdx] = layerContainer;
      }
      root.addChild(traceLayer);
    } else {
      // Single-layer: one container with default red
      traceLayer = new Container();
      strokeTraceTiles(traceLayer, board.traces, 0xcc3333, s.traceCorners === 'simple');
      root.addChild(traceLayer);
    }
  }
  if (board.traces && board.traces.length > 0) {
    tick(`traces (${board.traces.length} segments → chain → stroke)`);
  }

  // ── Silkscreen / assembly outlines ────────────────────────────────────────
  // Per-component polylines from the parser, already in board coordinates.
  // Two side containers so the renderer can independently toggle visibility
  // alongside the existing top/bottom side toggles.
  let silkscreenLayer: Container | null = null;
  let silkscreenTop: Container | null = null;
  let silkscreenBottom: Container | null = null;
  if (board.silkscreen && board.silkscreen.length > 0) {
    silkscreenLayer = new Container();
    silkscreenLayer.label = 'silkscreen';
    silkscreenTop = new Container();
    silkscreenTop.label = 'silkscreen-top';
    silkscreenBottom = new Container();
    silkscreenBottom.label = 'silkscreen-bottom';

    const SILK_TOP_COLOR    = 0xc8c8c8;
    const SILK_BOTTOM_COLOR = 0x9aa8c0;
    const SILK_WIDTH        = 1.5;
    const SILK_ALPHA        = 0.85;

    const topGfx = new Graphics();
    const botGfx = new Graphics();
    for (const path of board.silkscreen) {
      const pts = path.points;
      if (pts.length < 2) continue;
      const g = path.side === 'top' ? topGfx : botGfx;
      g.moveTo(pts[0].x, pts[0].y);
      for (let i = 1; i < pts.length; i++) g.lineTo(pts[i].x, pts[i].y);
    }
    topGfx.stroke({ width: SILK_WIDTH, color: SILK_TOP_COLOR,    alpha: SILK_ALPHA, join: 'round', cap: 'round' });
    botGfx.stroke({ width: SILK_WIDTH, color: SILK_BOTTOM_COLOR, alpha: SILK_ALPHA, join: 'round', cap: 'round' });
    silkscreenTop.addChild(topGfx);
    silkscreenBottom.addChild(botGfx);
    silkscreenLayer.addChild(silkscreenBottom);
    silkscreenLayer.addChild(silkscreenTop);
    root.addChild(silkscreenLayer);
  }
  if (board.silkscreen && board.silkscreen.length > 0) {
    tick(`silkscreen (${board.silkscreen.length} paths)`);
  }

  // ── Copper pads ─────────────────────────────────────────────────────────────
  // Filled rectangles in board coordinates (already pre-rotated/translated).
  // Through-hole pads (side='both') render on both side containers so they
  // remain visible regardless of which side is selected.
  //
  // Two parallel layer trees so the user can toggle them independently:
  //   - padsTop / padsBottom        = pads where pad.attached === true  (real pin pads)
  //   - copperDropsTop / -Bottom    = the rest (GND stitching, power drops, mounting pads)
  // Parsers that don't tag attachment (Allegro/BVR/etc.) leave `attached`
  // undefined; we treat undefined as "attached" so existing formats render
  // exactly as before.
  //
  // Both pairs are attached INTO their corresponding side layer (topLayer /
  // bottomLayer) — pads above the pin layer, drops below it — so the copper
  // overlay substitutes the pin sprite when "Show pads" is on, eliminating
  // the earlier circle-behind-rectangle doubling. Visibility is gated by the
  // renderer via combined showPads/showCopperDrops + showTop/showBottom.
  let padsTop: Container | null = null;
  let padsBottom: Container | null = null;
  let copperDropsTop: Container | null = null;
  let copperDropsBottom: Container | null = null;
  // Pad overlay is built whenever the parser supplies real pad geometry.
  // Earlier the build was gated on `isMultiLayer` to avoid uniform warm-
  // copper hiding net colors on XZZ single-layer boards; the z-order
  // change (pads now sit BELOW the pin layer, see addChildAt calls
  // below) keeps net-colored pins on top, so the overlay can render on
  // every format the parser populates `board.pads` for. User feedback
  // on 820-02016: the pads ARE there in the file, they should be
  // toggleable from the sidebar.
  if (board.pads && board.pads.length > 0) {
    padsTop = new Container();
    padsTop.label = 'pads-top';
    padsBottom = new Container();
    padsBottom.label = 'pads-bottom';
    copperDropsTop = new Container();
    copperDropsTop.label = 'copper-drops-top';
    copperDropsBottom = new Container();
    copperDropsBottom.label = 'copper-drops-bottom';

    // Pads are now NET-COLOURED (was uniform warm copper). The user wants
    // the real pad geometry to be the dominant visible primitive on
    // single-layer boards — "better than auto-drawn pins" — but the
    // earlier uniform-copper rendering hid per-net colouring entirely.
    // Per-net colouring keeps the pad's distinctive shape (rect, chamfered
    // poly, etc.) while preserving net identity through colour. Pads sit
    // ABOVE the pin layer in z-order (see addChildAt at the end), so the
    // pad shape covers the pin circle and is what the user sees.
    // A palette scheme may draw copper pads as a tint, so a large pad is not a
    // block of the pin colour (the light schemes' pins are dark to read as dots).
    const PAD_ALPHA        = themeStore.activeTheme().palette?.padAlpha ?? 0.95;
    const DROP_ALPHA       = 0.55;      // dimmer than real pads — they're noise
    const DRILL_COLOR      = 0x111111;
    const DRILL_ALPHA      = 0.95;

    // Map colour → Graphics so a single fill batches every pad sharing
    // that net colour. Far fewer draw calls than one Graphics per pad,
    // and the colour palette typically resolves to a few dozen entries
    // (resolvePinColor bins signals into a small set).
    const topPadByColor    = new Map<number, Graphics>();
    const botPadByColor    = new Map<number, Graphics>();
    const topDropByColor   = new Map<number, Graphics>();
    const botDropByColor   = new Map<number, Graphics>();
    // Drill hole graphics are duplicated per side (identical content).
    const topDrillGfx = new Graphics();
    const botDrillGfx = new Graphics();
    let anyDrill = false;
    // Spatial tiles, as for traces: one Graphics per (tile, colour) instead
    // of per colour, each with a cullArea of what it holds, so a zoomed view
    // stops sending every pad on the board through the GPU (517 k indices
    // on a 3369-part Allegro board, all of them at any zoom, before).
    const padTiles = Math.max(1, Math.min(12, Math.round(Math.sqrt(board.pads.length / 800))));
    const pbMinX = board.bounds.minX, pbMinY = board.bounds.minY;
    const ptW = (board.bounds.maxX - pbMinX) / padTiles || 1;
    const ptH = (board.bounds.maxY - pbMinY) / padTiles || 1;
    const padGfxBounds = new Map<Graphics, { minX: number; minY: number; maxX: number; maxY: number }>();
    let curPad: (typeof board.pads)[number] | null = null;
    let curTile = 0;
    const getOrCreate = (m: Map<number, Graphics>, color: number): Graphics => {
      const key = curTile * 0x1000000 + color;
      let g = m.get(key);
      if (!g) { g = new Graphics(); m.set(key, g); }
      if (padTiles > 1 && curPad) {
        const b = curPad.bounds;
        const e = padGfxBounds.get(g);
        if (!e) padGfxBounds.set(g, { minX: b.minX, minY: b.minY, maxX: b.maxX, maxY: b.maxY });
        else {
          if (b.minX < e.minX) e.minX = b.minX; if (b.maxX > e.maxX) e.maxX = b.maxX;
          if (b.minY < e.minY) e.minY = b.minY; if (b.maxY > e.maxY) e.maxY = b.maxY;
        }
      }
      return g;
    };
    for (const p of board.pads) {
      curPad = p;
      if (padTiles > 1) {
        const tx = Math.min(padTiles - 1, Math.max(0, Math.floor(((p.bounds.minX + p.bounds.maxX) / 2 - pbMinX) / ptW)));
        const ty = Math.min(padTiles - 1, Math.max(0, Math.floor(((p.bounds.minY + p.bounds.maxY) / 2 - pbMinY) / ptH)));
        curTile = ty * padTiles + tx;
      }
      const aabbW = p.bounds.maxX - p.bounds.minX;
      const aabbH = p.bounds.maxY - p.bounds.minY;
      if (aabbW <= 0 || aabbH <= 0) continue;
      // Pre-rotation dims when the format carries them, AABB otherwise — the
      // same rule drawPadShape applies internally, needed here for the drill.
      const padW = (p.width  != null && p.width  > 0) ? p.width  : aabbW;
      const padH = (p.height != null && p.height > 0) ? p.height : aabbH;
      const isAttached = p.attached !== false; // undefined → treat as attached
      // resolvePinColor honours user palette, NC-pattern detection, GND
      // bucketing, etc. so pad colours match the pin colours the user is
      // already used to.
      const colorTop = resolvePinColor(s, p.net ?? '', 'top');
      const colorBot = resolvePinColor(s, p.net ?? '', 'bottom');
      if (p.side === 'top' || p.side === 'both') {
        const gfx = isAttached
          ? getOrCreate(topPadByColor, colorTop)
          : getOrCreate(topDropByColor, colorTop);
        drawPadShape(gfx, p);
      }
      if (p.side === 'bottom' || p.side === 'both') {
        const gfx = isAttached
          ? getOrCreate(botPadByColor, colorBot)
          : getOrCreate(botDropByColor, colorBot);
        drawPadShape(gfx, p);
      }
      if (p.drill && p.drill > 0) {
        // The hole in an oblong pad is a SLOT — the same capsule at a smaller
        // radius, not a circle centred in it. Construction, proof and worked
        // examples by Sean Johnson (@sjohnson1021), issue #32. A stadium is every point within
        // r of a line segment, so the pad is that segment inflated by
        // min(w,h)/2 and the slot is the SAME segment inflated by drill/2;
        // the copper ring then comes out uniform all the way around, caps
        // included, with no margin to tune. `grow` in capsuleParams is a true
        // geometric offset (it cancels out of the centre→cap distance), so
        // the slot is the existing draw call at a negative grow — no new
        // geometry code. Square pads fall through capsuleParams' own
        // degenerate guard to circle(drill/2), which is exactly right.
        // Non-round shapes keep the plain circle: shrinking a rect or an
        // octagon would draw a smaller rect or octagon, which is not a drill.
        const short = Math.min(padW, padH);
        if (p.shape === 'round' && p.drill < short) {
          const shrink = -(short - p.drill) / 2;
          drawPadShape(topDrillGfx, p, shrink);
          drawPadShape(botDrillGfx, p, shrink);
        } else {
          const cx = (p.bounds.minX + p.bounds.maxX) / 2;
          const cy = (p.bounds.minY + p.bounds.maxY) / 2;
          topDrillGfx.circle(cx, cy, p.drill / 2);
          botDrillGfx.circle(cx, cy, p.drill / 2);
        }
        anyDrill = true;
      }
    }
    const cullPadGfx = (gfx: Graphics): Graphics => {
      const b = padGfxBounds.get(gfx);
      if (b) {
        gfx.cullable = true;
        gfx.cullArea = new Rectangle(b.minX, b.minY, b.maxX - b.minX, b.maxY - b.minY);
      }
      return gfx;
    };
    const colorOf = (key: number): number => key % 0x1000000;
    for (const [key, gfx] of topPadByColor)  { gfx.fill({ color: colorOf(key), alpha: PAD_ALPHA }); padsTop.addChild(cullPadGfx(gfx)); }
    for (const [key, gfx] of botPadByColor)  { gfx.fill({ color: colorOf(key), alpha: PAD_ALPHA }); padsBottom.addChild(cullPadGfx(gfx)); }
    for (const [key, gfx] of topDropByColor) { gfx.fill({ color: colorOf(key), alpha: DROP_ALPHA }); copperDropsTop.addChild(cullPadGfx(gfx)); }
    for (const [key, gfx] of botDropByColor) { gfx.fill({ color: colorOf(key), alpha: DROP_ALPHA }); copperDropsBottom.addChild(cullPadGfx(gfx)); }
    if (anyDrill) {
      topDrillGfx.fill({ color: DRILL_COLOR, alpha: DRILL_ALPHA });
      botDrillGfx.fill({ color: DRILL_COLOR, alpha: DRILL_ALPHA });
      padsTop.addChild(topDrillGfx);
      padsBottom.addChild(botDrillGfx);
    }
    // Z-order inside each side container: fill → drops → pin → pads → outline → label.
    // Pads sit ABOVE the pin layer so the net-coloured pad shape is the
    // dominant visible primitive (covers the auto-drawn pin circle).
    // Drops stay BELOW the pin layer since they're ambient copper noise
    // and shouldn't occlude pin labels.
    topLayer.addChildAt(copperDropsTop, topLayer.getChildIndex(topPinLayer));
    bottomLayer.addChildAt(copperDropsBottom, bottomLayer.getChildIndex(bottomPinLayer));
    topLayer.addChildAt(padsTop, topLayer.getChildIndex(topPinLayer) + 1);
    bottomLayer.addChildAt(padsBottom, bottomLayer.getChildIndex(bottomPinLayer) + 1);
  }
  if (board.pads && board.pads.length > 0) {
    tick(`pads + drops (${board.pads.length} rects + drill)`);
  }

  root.addChild(bottomLayer);
  root.addChild(topLayer);

  drawOutline(outlineGfx, board, s, metadataHex);

  // ── Spatial grid for pin/triangle culling ────────────────────────────────────
  // Divide the board into NxN cells. Each cell has its own color-batched pin
  // Graphics + triangle Graphics inside a cullable Container with explicit
  // cullArea. PixiJS skips off-screen cells entirely during rendering.
  // For small boards (gridSize=1) this degrades to the previous flat batching.
  const totalPins = board.parts.reduce((n, p) => n + p.pins.length, 0);
  const gridSize  = computeGridSize(totalPins, s.pinSizeScale);
  const bMinX = board.bounds.minX, bMinY = board.bounds.minY;
  const bW = board.bounds.maxX - bMinX || 1;
  const bH = board.bounds.maxY - bMinY || 1;
  const cellW = bW / gridSize, cellH = bH / gridSize;

  interface GridCell {
    pinGfx: Map<number, Graphics>;
    triGfx: Graphics | null;
    container: Container;
    // Label accumulation arrays — flushed into cullable containers after all parts
    circleNums: BitmapText[];       // pin number labels (Group A, lower z)
    circleNets: Container[];        // net name labels (Group A, higher z)
    twoPinItems: Container[];       // 2-pin net labels (Group B)
  }

  const makeGrid = (): GridCell[][] => {
    const cells: GridCell[][] = [];
    for (let cy = 0; cy < gridSize; cy++) {
      cells[cy] = [];
      for (let cx = 0; cx < gridSize; cx++) {
        const container = new Container();
        container.cullable = true;
        container.cullableChildren = false;
        container.cullArea = new Rectangle(
          bMinX + cx * cellW,
          bMinY + cy * cellH,
          cellW,
          cellH,
        );
        cells[cy][cx] = { pinGfx: new Map(), triGfx: null, container, circleNums: [], circleNets: [], twoPinItems: [] };
      }
    }
    return cells;
  };

  const topGrid    = makeGrid();
  const bottomGrid = makeGrid();

  const posToCell = (x: number, y: number): [number, number] => [
    Math.min(gridSize - 1, Math.max(0, Math.floor((x - bMinX) / cellW))),
    Math.min(gridSize - 1, Math.max(0, Math.floor((y - bMinY) / cellH))),
  ];

  const getGridPinGfx = (isBottom: boolean, color: number, x: number, y: number): Graphics => {
    const [cx, cy] = posToCell(x, y);
    const cell = (isBottom ? bottomGrid : topGrid)[cy][cx];
    let gfx = cell.pinGfx.get(color);
    if (!gfx) { gfx = new Graphics(); cell.pinGfx.set(color, gfx); }
    return gfx;
  };

  // Part containers are queued and added AFTER global pin Graphics so borders/labels render on top
  const partQueue: { container: Container; isBottom: boolean }[] = [];
  const pinRadiusClamp = new Map<number, number>();
  const twoPinPadPolys = new Map<number, [number, number][][]>();
  const partLabelByIndex = new Map<number, BitmapText>();

  // Parts
  for (let pi = 0; pi < board.parts.length; pi++) {
    const part = board.parts[pi];
    if (part.hidden) continue; // filtered out by the board-selection UI

    // Resolve per-type override — prefix match, longest key wins (e.g. 'FB' beats 'F' for FB1)
    const override = resolvePartTypeOverride(part.name, s);
    if (override?.hidden) continue;
    // Per-part user override (right-click). `hidden` removes the part entirely;
    // `sendToBack` is OR-ed with the auto-mechanical flag below — both cause
    // the body fill to be skipped while the border and pins still draw.
    const userOverride = partOverrides.get(part.name);
    if (userOverride?.hidden) continue;
    const skipFill = userOverride?.sendToBack === true
      || (s.autoMarkMechanical && part.mechanical === true);

    // Push helper: adds a pin label to both the flat side-array and the
    // per-part index (used by the renderer to un-dim selected parts).
    const pushPinLabel = (isBot: boolean, c: Container) => {
      (isBot ? bottomPinLabels : topPinLabels).push(c);
      let arr = pinLabelsByPartIndex.get(pi);
      if (!arr) { arr = []; pinLabelsByPartIndex.set(pi, arr); }
      arr.push(c);
    };

    const partContainer = new Container();
    partContainer.cullable = true;
    partContainer.cullableChildren = false;
    partContainer.label   = part.name;

    const isSmallPart  = part.pins.length <= 4;
    const isMultiPin   = part.pins.length > 2;
    const isBottom     = part.side === 'bottom';
    const eb = computeEffectiveBounds(part.bounds, part.pins, s);

    // Detect diagonal 2-pin parts: if min(dx,dy)/max(dx,dy) > 0.4, it's diagonal
    // enough that axis-aligned rendering produces oversized outlines.
    const isDiag2Pin = part.pins.length === 2 && (() => {
      const dx = Math.abs(part.pins[1].position.x - part.pins[0].position.x);
      const dy = Math.abs(part.pins[1].position.y - part.pins[0].position.y);
      const ratio = Math.min(dx, dy) / (Math.max(dx, dy) || 1);
      return ratio > 0.4;
    })();
    const isTwoPinPart = part.pins.length === 2 && !isDiag2Pin;
    // Single-pin parts (testpoints, fiducials, standalone pads) have a
    // degenerate `eb`: computePartGeometry bounds the pin *centres*, so one pin
    // gives a zero-size box and computeEffectiveBounds' inflate branch needs
    // ≥2 pins. That left the part label sized off a 0-width box (always
    // labelMinSize) and centred on exactly the same point as the net label,
    // which is anchored at the pin centre — the two drew straight on top of
    // each other. The pin loop below records the pad radius and the net
    // label's fitted size so the part label can be sized and stacked clear.
    const isSinglePin = part.pins.length === 1;
    let singlePinR = 0;
    let singlePinNetFont = 0;

    applyBodyShapeOverride(eb, override, isSmallPart);

    // Explicit cullArea avoids PixiJS calling getBounds() on every child each frame.
    // Pad generously (2× pinMaxRadius) so net-name labels that extend beyond part
    // bounds are never accidentally clipped.
    const cullPad = s.pinMaxRadius * 2;
    partContainer.cullArea = new Rectangle(
      eb.px - cullPad, eb.py - cullPad,
      eb.pw + cullPad * 2, eb.ph + cullPad * 2,
    );

    // ── Pins ─────────────────────────────────────────────────────────────────
    // Shapes are drawn directly into the board-wide global pin Graphics (by color).
    // Group A labels (circle/single-pin) and Group B labels (2-pin net names) go to separate layers.
    const deferredCircleNumTexts: BitmapText[] = [];  // Group A — pin numbers (flushed first → below)
    const deferredCircleNetTexts: Container[] = [];   // Group A — net names  (flushed last  → on top)
    const deferredTwoPinTexts: Container[] = [];      // Group B
    // Track pad rectangles for 2-pin net labels (indexed by pin index)
    const padRects: { rx: number; ry: number; rw: number; rh: number }[] = [];

    // Pre-compute pad depth for 2-pin parts (used in pin loop and border drawing)
    const padDepth = isTwoPinPart
      ? (eb.horiz ? Math.min(eb.ph, eb.pw * 0.4) : Math.min(eb.pw, eb.ph * 0.4))
      : 0;

    // Pre-compute rotated pads for diagonal 2-pin parts
    const diag2Pads = isDiag2Pin ? computeDiag2PinPads(part.pins, s) : null;

    // Auto-clamp pin radius for dense parts (e.g. BGA) so pins don't overlap.
    // Uses sorted-axis approach: O(N log N) instead of O(N²) for finding
    // minimum pin-to-pin distance. Sort by X, then only check neighbors
    // whose X-gap is smaller than the current best distance.
    // The border padding already uses the clamped radius — computeEffective-
    // Bounds pads with computeOutlinePadding, the same rule the selection
    // rectangle, hit box and halo go through, so all of them share one box.
    let maxNonOverlapRadius = Infinity;
    let minPinSpacing = Infinity; // used for row grouping below
    if (isMultiPin) {
      minPinSpacing = computeMinPinSpacing(part.pins);
      if (minPinSpacing < Infinity) {
        maxNonOverlapRadius = minPinSpacing * 0.45;
        pinRadiusClamp.set(pi, maxNonOverlapRadius);
      }
    }

    // Pre-compute per-pin column index for BGA alternating label layout.
    // Groups pins into SCREEN-horizontal rows by cross-axis proximity (within 50%
    // of min pin spacing), then assigns a 0-based column index by sorting each row
    // along the run. This gives the correct "left-to-right position within the row"
    // regardless of sequential pin numbering order.
    //
    // The stagger only pays off on a row the user sees as horizontal (labels are
    // counter-rotated, so they always read left-to-right and collide along screen
    // X). Under 90°/270° view rotation, that row is the one varying in board Y —
    // e.g. a QFP's left/right edge pin columns — so the grouping axis transposes
    // with the view. Without this, those runs land one pin per bucket, every pin
    // gets column 0, and the whole edge renders un-staggered.
    //
    // Both groupings are computed — rows along board X (unturned view) and
    // along board Y (90°/270°) — so the label records can carry both
    // placements and a 90° turn moves labels instead of rebuilding the scene.
    const colIndexFor = (swapped: boolean): number[] => {
      const out: number[] = new Array(part.pins.length).fill(0);
      const rowMap = new Map<number, number[]>();
      for (let i = 0; i < part.pins.length; i++) {
        const pos = part.pins[i].position;
        const rowKey = Math.round((swapped ? pos.x : pos.y) / minPinSpacing);
        const row = rowMap.get(rowKey);
        if (row) row.push(i); else rowMap.set(rowKey, [i]);
      }
      // Within each row, sort along the run and assign column index
      for (const indices of rowMap.values()) {
        indices.sort((a, b) => swapped
          ? part.pins[a].position.y - part.pins[b].position.y
          : part.pins[a].position.x - part.pins[b].position.x);
        for (let col = 0; col < indices.length; col++) out[indices[col]] = col;
      }
      return out;
    };
    let pinColN: number[] = new Array(part.pins.length).fill(0);
    let pinColS: number[] = pinColN;
    if (isMultiPin && showPinNumbers && minPinSpacing < Infinity) {
      pinColN = colIndexFor(false);
      pinColS = colIndexFor(true);
    }
    const pinColIndex = axesSwapped ? pinColS : pinColN;

    for (let pni = 0; pni < part.pins.length; pni++) {
      const pin    = part.pins[pni];
      const isPin1 = pni === 0 && isMultiPin;
      // Compute netUpper early — needed for both NC drawing routing and label suppression.
      const netUpper = pin.net?.toUpperCase() ?? '';
      const isNcPin  = isOutlineOnlyNet(s, netUpper);
      const color = (isPin1 && s.showPin1Marker) ? BOARD_COLORS.pin1 : resolvePinColor(s, pin.net, pin.side);
      const ncGfx = isBottom ? bottomNcPinGfx : topNcPinGfx;

      // Mechanical / "send to back" parts: render pins as small placeholder
      // circles at min-radius regardless of the file's pad shape and size.
      // Matches the FlexBV rendering for shields/heatsinks/oversized through-
      // hole connectors so they don't occlude smaller components beneath.
      // padRects entry kept so hit-testing + label sizing still work.
      if (skipFill) {
        const r = s.pinMinRadius;
        const target = isNcPin
          ? ncGfx
          : getGridPinGfx(isBottom, color, pin.position.x, pin.position.y);
        target.circle(pin.position.x, pin.position.y, r);
        padRects[pni] = {
          rx: pin.position.x - r, ry: pin.position.y - r, rw: r * 2, rh: r * 2,
        };
        continue;
      }

      if (isTwoPinPart) {
        const padShape = override?.padShape ?? 'natural';
        // Compute pad bounds: real per-pin pad geometry when the parser
        // supplies it (TVW/Allegro/XZZ), otherwise synthesize the FlexBV
        // rect from the part's effective bounds + padDepth (BVR/BDV/CAD/
        // Mentor have no per-pin bounds). All shape variants below
        // — natural, round override, square override, rect fallback —
        // size themselves to these bounds, so a per-type override no
        // longer pokes a wider synth rect out past the real pad covering
        // it. (Doubling regression after the natural-path-only fix.)
        const useRealBounds = pin.padBounds !== undefined;
        let padRx: number, padRy: number, padRw: number, padRh: number;
        if (useRealBounds) {
          padRx = pin.padBounds!.minX;
          padRy = pin.padBounds!.minY;
          padRw = pin.padBounds!.maxX - pin.padBounds!.minX;
          padRh = pin.padBounds!.maxY - pin.padBounds!.minY;
        } else if (eb.horiz) {
          padRx = pin.position.x - padDepth / 2;
          padRy = eb.py; padRw = padDepth; padRh = eb.ph;
        } else {
          padRx = eb.px; padRy = pin.position.y - padDepth / 2;
          padRw = eb.pw; padRh = padDepth;
        }
        const cx = padRx + padRw / 2;
        const cy = padRy + padRh / 2;
        const targetGfx = isNcPin
          ? ncGfx
          : getGridPinGfx(isBottom, color, cx, cy);
        // Natural shape with real geometry → draw the actual pad outline
        // (chamfered poly, rotated rect, etc.); falls through to a plain
        // rect for parsers without padShape.
        if (padShape === 'natural' && pin.padShape !== undefined && useRealBounds) {
          drawPadShape(targetGfx, {
            bounds: pin.padBounds!,
            shape: pin.padShape,
            width: pin.padWidth,
            height: pin.padHeight,
            angleDeg: pin.padAngleDeg,
            cornerRadius: pin.padCornerRadius,
            polygon: pin.padPolygon,
          });
          padRects[pni] = { rx: padRx, ry: padRy, rw: padRw, rh: padRh };
        } else if (padShape === 'round') {
          const pr = Math.min(padRw, padRh) / 2;
          targetGfx.circle(cx, cy, pr);
          padRects[pni] = { rx: cx - pr, ry: cy - pr, rw: pr * 2, rh: pr * 2 };
        } else if (padShape === 'square') {
          const side = Math.min(padRw, padRh);
          const sx = cx - side / 2;
          const sy = cy - side / 2;
          targetGfx.rect(sx, sy, side, side);
          padRects[pni] = { rx: sx, ry: sy, rw: side, rh: side };
        } else {
          targetGfx.rect(padRx, padRy, padRw, padRh);
          padRects[pni] = { rx: padRx, ry: padRy, rw: padRw, rh: padRh };
        }
      } else if (diag2Pads) {
        // Diagonal 2-pin: draw rotated rectangular pads along the pin axis
        const poly = diag2Pads.pads[pni];
        const targetGfx = isNcPin ? ncGfx : getGridPinGfx(isBottom, color, pin.position.x, pin.position.y);
        targetGfx.moveTo(poly[0][0], poly[0][1]);
        for (let vi = 1; vi < poly.length; vi++) targetGfx.lineTo(poly[vi][0], poly[vi][1]);
        targetGfx.closePath();
        // Store axis-aligned bounding rect for label sizing
        const xs = poly.map(p => p[0]), ys = poly.map(p => p[1]);
        padRects[pni] = {
          rx: Math.min(...xs), ry: Math.min(...ys),
          rw: Math.max(...xs) - Math.min(...xs),
          rh: Math.max(...ys) - Math.min(...ys),
        };
      } else {
        // Multi-pin parts (BGAs, ICs, etc.) render as classic FlexBV
        // circles. The pad-overlay layer (padsTop / padsBottom) sits ABOVE
        // this pin layer, so when "Show pads" is on the real pad shape
        // (chamfered rect / poly) from the parser covers the circle. When
        // off, the circle is the visible pin sprite. To stop the circle
        // from poking past a narrow pad's bounds (e.g. 50×10 pad with
        // pin.radius=25 leaves a 15-mil halo), cap the radius at half the
        // shorter pad dimension when the parser supplied real dims —
        // matches FlexBV's "inscribed" classic pin convention.
        let r = Math.min(computePinRadius(s, pin.radius), maxNonOverlapRadius);
        if (pin.padWidth != null && pin.padHeight != null
            && pin.padWidth > 0 && pin.padHeight > 0) {
          r = Math.min(r, Math.min(pin.padWidth, pin.padHeight) / 2);
        }
        // Single-pin part: this is the pin's true drawn radius (pad-clamped),
        // so it's the one the name/net label pair below sizes and offsets from.
        if (isSinglePin) singlePinR = r;
        const padShape = override?.padShape ?? 'natural';
        if (isNcPin) {
          // Inset by half stroke width so outer edge aligns with filled pins of same radius
          const ncInset = Math.max(0.15, s.pinMinRadius * 0.06);
          const ri = r - ncInset;
          if (padShape === 'square') {
            ncGfx.rect(pin.position.x - ri, pin.position.y - ri, ri * 2, ri * 2);
          } else {
            drawPinShape(ncGfx, pin, ri);
          }
        } else {
          const pinGfx = getGridPinGfx(isBottom, color, pin.position.x, pin.position.y);
          if (padShape === 'square') {
            pinGfx.rect(pin.position.x - r, pin.position.y - r, r * 2, r * 2);
          } else {
            drawPinShape(pinGfx, pin, r);
          }
        }
      }

      // Whether this pin has a displayable net name (GND/NC suppressed — already
      // color-coded). `showNetNames` folds in here rather than guarding the
      // label block alone, so everything derived from it — the BGA alternating
      // layout, the two-level 2-pin layout, the single-pin name straddle —
      // reverts to its no-net-label geometry instead of leaving a gap.
      const hasNet = showNetNames &&
        !!(pin.net && pin.net !== '(null)' && pin.net !== '' && !netUpper.includes('GND') && !isNcPin);
      // BGA alternating: when both pin number and net name are shown on a multi-pin part,
      // alternate their vertical positions by pin index so adjacent pins' labels interleave.
      const bgaAlternate = isMultiPin && showPinNumbers && hasNet;

      // Whether 2-pin parts show pin numbers (two-level layout like BGA)
      const twoPinShowNum = false;
      // Whether this 2-pin pad uses two-level layout (pin number + net name stacked)
      const twoPinTwoLevel = twoPinShowNum && hasNet;

      // ── Pin number label ──────────────────────────────────────────────
      // The overlay record for this pin's number (Text fast mode); the net
      // block below stamps its own fontSize on it so the overlay can tell
      // when the name is visible and move the number out of the centre.
      let numRec: LabelRecord | null = null;
      // Multi-pin (BGA/IC): always shown when showPinNumbers is on.
      // 2-pin: shown when showTwoPinNumbers is on — sized to fit the pad rectangle.
      // NC pins skip labels entirely — no useful info, saves draw calls.
      if (((isMultiPin && showPinNumbers) || twoPinShowNum) && !isNcPin) {
        const numStr = pinDisplayId(pin, pni);
        let pinFontSize: number;
        let pinX: number, pinY: number;
        let numAnchorY = 0.5;
        // Centred fallback for the overlay while the net name is hidden (see
        // LabelRecord.alt). Only set when the number is shifted for a net name.
        let numAlt: { x: number; y: number; anchorY: number } | undefined;
        let numRot: RotLayout | undefined;

        if (isTwoPinPart) {
          // 2-pin: fit pin number inside the pad rectangle.
          // When two-level, use the top half; otherwise center in the full pad.
          const pad = padRects[pni];
          const fitW = pad.rw * 0.85;
          const fitH = twoPinTwoLevel ? (pad.rh * 0.45) : (pad.rh * 0.85);
          pinFontSize = Math.min(fitW / (Math.max(numStr.length, 2) * 0.6), fitH * 0.8);
          pinFontSize = Math.max(pinFontSize, s.labelMinSize);
          pinX = pad.rx + pad.rw / 2;
          pinY = twoPinTwoLevel
            ? pad.ry + pad.rh * 0.25   // top quarter of pad
            : pad.ry + pad.rh / 2;     // center of pad
        } else {
          // Multi-pin (BGA/IC): size to pin circle diameter
          const r = Math.min(computePinRadius(s, pin.radius), maxNonOverlapRadius);
          const diameter = r * 2;
          pinFontSize = (diameter * 0.55) / (Math.max(numStr.length, 3) * 0.6);
          pinFontSize = Math.min(pinFontSize, diameter * 0.65);
          pinX = pin.position.x;
          pinY = pin.position.y;
          // BGA alternating: even column → number above pin center, odd → below.
          // Half the requested gap is applied here; the matching net label adds
          // the other half on the opposite side, so the visible gap between the
          // two labels equals `r * bgaLabelGapFactor` (matches the UI tooltip).
          const even = pinColIndex[pni] % 2 === 0;
          numAnchorY = bgaAlternate ? (even ? 1.0 : 0.0) : 0.8;
          const bgaHalfGap = (r * s.bgaLabelGapFactor) / 2;
          // The offset must land VERTICALLY on screen (the anchors above are in
          // label space, which stays upright via the counter-rotation in
          // applyFlips). Under 90°/270° that means offsetting board X instead.
          if (bgaAlternate) {
            numAlt = { x: pin.position.x, y: pin.position.y, anchorY: 0.5 };
            const up = even ? -bgaHalfGap : bgaHalfGap;
            if (axesSwapped) pinX += up * swapUpSign; else pinY += up;
            const evenN = pinColN[pni] % 2 === 0, evenS = pinColS[pni] % 2 === 0;
            numRot = {
              cx: pin.position.x, cy: pin.position.y,
              nUp: evenN ? -bgaHalfGap : bgaHalfGap, nA: evenN ? 1.0 : 0.0,
              sUp: evenS ? -bgaHalfGap : bgaHalfGap, sA: evenS ? 1.0 : 0.0,
            };
          }
        }

        pinFontSize *= s.pinNumberScale || 1;      // Resize Mode: pin-number size
        pinFontSize = quantizeFontSize(pinFontSize);
        if (pinFontSize >= s.labelHideThreshold) {
          // On a palette scheme the number reads against what is behind it:
          // the pin itself, or the board when the BGA layout moves it beside the pin.
          const numColor = autoInk ? inkOn(color, BOARD_COLORS.labelPin) : BOARD_COLORS.labelPin;
          // In the BGA layout the number moves beside the pin once the net name
          // shows, onto the board — a halo keeps it legible in both places.
          const numHalo = autoInk && bgaAlternate && !isTwoPinPart ? { halo: haloFor(numColor) } : {};
          const numInk = selInk !== null ? inkOn(selInk, BOARD_COLORS.labelPin) : null;
          numRec = {
            x: pinX, y: pinY, text: numStr, fontSize: pinFontSize,
            color: numColor, kind: isTwoPinPart ? 'twoPinNet' : 'circleNum', partIndex: pi, pinIndex: pni,
            anchorX: 0.5, anchorY: numAnchorY,  // mirrors pinLabel.anchor.set(0.5, numAnchorY) incl. BGA alternating
            bg: false,
            ...numHalo,
            ...(numInk !== null ? { inkColor: numInk } : {}),
            alt: numAlt,
            pitch: minPinSpacing < Infinity ? minPinSpacing : undefined,
            stacked: bgaAlternate,
            ...(numRot ? { rot: numRot } : {}),
          };
          if (!(labelModel && pushLabel(labelModel, isBottom ? 'bottom' : 'top', numRec))) {
            const pinLabel = new BitmapText({
              text: numStr,
              style: { fontSize: pinFontSize, fill: numColor, fontFamily: (s.pinLabelShadow ? ensureShadowFont : ensurePinFont)(pinFontSize, s.labelAtlasResolution) },
            });
            pinLabel.anchor.set(0.5, numAnchorY);
            pinLabel.x = pinX;
            pinLabel.y = pinY;
            if (numInk !== null) pinLabelInk.set(pinLabel, { pinIndex: pni, color: numInk });
            if (isTwoPinPart) {
              deferredTwoPinTexts.push(pinLabel);
            } else {
              deferredCircleNumTexts.push(pinLabel);
            }
            pushPinLabel(isBottom, pinLabel);
          }
        }
      }

      // ── Net name label on pin (skip GND — already color-coded) ─────
      // `hasNet` already carries `showNetNames`.
      if (hasNet) {
        let netFontSize: number;
        let nx: number, ny: number;
        let netRot: RotLayout | undefined;
        const anchorX = 0.5;
        let anchorY = 0.5;

        if (isTwoPinPart) {
          // 2-pin: fit net name inside pad. When two-level, use the bottom half.
          const pad = padRects[pni];
          const fitW = pad.rw * 0.85;
          const fitH = twoPinTwoLevel ? (pad.rh * 0.45) : (pad.rh * 0.85);
          netFontSize = Math.min(fitW / (pin.net.length * 0.6), fitH * 0.8);
          nx = pad.rx + pad.rw / 2;
          if (twoPinTwoLevel) {
            ny = pad.ry + pad.rh * 0.75;   // bottom quarter of pad
          } else if (eb.horiz) {
            // Horizontal: alternate labels above/below part-name level
            // so they don't overlap each other or the component name.
            const gap = (eb.ph / 2) * s.twoPinLabelGapFactor;
            ny = pad.ry + pad.rh / 2;
            anchorY = pni === 0 ? 1.0 : 0.0; // pin 0 above, pin 1 below
            ny += pni === 0 ? -gap : gap;
          } else {
            ny = pad.ry + pad.rh / 2;       // vertical: center in pad
          }
        } else {
          const r = Math.min(computePinRadius(s, pin.radius), maxNonOverlapRadius);
          const diameter = r * 2;
          // Use max(len, 3) so short names like "NC" don't get oversized — mirrors pin number formula.
          netFontSize = diameter * 0.85 / (Math.max(pin.net.length, 3) * 0.6);
          netFontSize = Math.min(netFontSize, diameter * 0.85);
          nx = pin.position.x;
          ny = pin.position.y;
          if (bgaAlternate) {
            // BGA alternating: mirror of pin number — even column → net below pin center, odd → above.
            // anchor 0.0 = text top at y; anchor 1.0 = text bottom at y.
            // Half-gap matches the pin-number side; combined visible separation = r * factor.
            const even = pinColIndex[pni] % 2 === 0;
            anchorY = even ? 0.0 : 1.0;
            const bgaHalfGap = (r * s.bgaLabelGapFactor) / 2;
            const down = even ? bgaHalfGap : -bgaHalfGap;
            if (axesSwapped) nx += down * -swapUpSign; else ny += down;
            const evenN = pinColN[pni] % 2 === 0, evenS = pinColS[pni] % 2 === 0;
            netRot = {
              cx: pin.position.x, cy: pin.position.y,
              nUp: evenN ? bgaHalfGap : -bgaHalfGap, nA: evenN ? 0.0 : 1.0,
              // turned: x = cx + down·(−sign) = cx + (−down)·sign
              sUp: evenS ? -bgaHalfGap : bgaHalfGap, sA: evenS ? 0.0 : 1.0,
            };
          } else if (isSinglePin) {
            // Testpoint/fiducial: the part name is the only other label on this
            // pin, so the two straddle the pin centre exactly like a BGA's
            // number/net pair — name above (anchor 1.0), net below (anchor 0.0).
            // Same half-gap each way, so the visible separation is
            // r * bgaLabelGapFactor and the pair stays centred on the pad.
            anchorY = 0.0;
            ny += (r * s.bgaLabelGapFactor) / 2;
          } else if (isMultiPin && showPinNumbers) {
            anchorY = 0.05; // standard offset when pin number also shown
          }
        }

        // Floor: user's active label-size setting keeps net names legible even on tiny pins.
        // For BGA, also cap at pin diameter so text doesn't spill beyond the circle.
        const netFloor = isTwoPinPart
          ? s.labelMinSize
          : Math.min(s.labelMinSize, maxNonOverlapRadius * 2 * 0.85);
        netFontSize = Math.max(netFontSize, netFloor);
        netFontSize *= s.netLabelScale || 1;        // Resize Mode: net-label size
        netFontSize = quantizeFontSize(netFontSize);
        if (numRec && numRec.alt && netFontSize >= s.labelHideThreshold) numRec.pairFontSize = netFontSize;
        // Single-pin part: record whether a net label actually lands. When one
        // does, the part name takes the upper half; when it doesn't, there is
        // nothing to straddle and the name stays centred on the pad.
        if (isSinglePin) {
          singlePinNetFont = netFontSize >= s.labelHideThreshold ? netFontSize : 0;
        }
        if (netFontSize >= s.labelHideThreshold) {
          // With its backing box on, a net name reads against the box (the
          // scheme picks that pair); without it, against the pin.
          const netBg = isTwoPinPart ? s.twoPinNetLabelBg : s.pinNetLabelBg;
          const netColor = autoInk && !netBg ? inkOn(color, BOARD_COLORS.labelNet) : BOARD_COLORS.labelNet;
          const netInk = selInk !== null && !netBg ? inkOn(selInk, BOARD_COLORS.labelNet) : null;
          // Text fast mode: emit a record (kind circleNet / twoPinNet) instead
          // of the BitmapText AND its background-rect wrapper Graphics — the
          // overlay (Task 6) paints the backing rect behind records whose `bg`
          // flag is set. `labelModel &&` short-circuits so the record object is
          // never allocated on the default (off) path.
          if (!(labelModel && pushLabel(labelModel, isBottom ? 'bottom' : 'top', {
            x: nx, y: ny, text: pin.net, fontSize: netFontSize,
            color: netColor, kind: isTwoPinPart ? 'twoPinNet' : 'circleNet', partIndex: pi, pinIndex: pni,
            anchorX, anchorY,  // mirrors netLabel.anchor.set(anchorX, anchorY) — same locals, incl. 2-pin/BGA parity
            bg: isTwoPinPart ? s.twoPinNetLabelBg : s.pinNetLabelBg,  // same condition the wrapper Graphics is created under
            ...(autoInk ? { bgColor: BOARD_COLORS.netLabelBg, bgAlpha: BOARD_COLORS.netLabelBgAlpha } : {}),
            ...(netInk !== null ? { inkColor: netInk } : {}),
            pitch: minPinSpacing < Infinity ? minPinSpacing : undefined,
            stacked: bgaAlternate,
            ...(netRot ? { rot: netRot } : {}),
          }))) {
            const netLabel = new BitmapText({
              text: pin.net,
              style: { fontSize: netFontSize, fill: netColor, fontFamily: (s.pinLabelShadow ? ensureShadowFont : ensurePinFont)(netFontSize, s.labelAtlasResolution) },
            });
            netLabel.anchor.set(anchorX, anchorY);
            netLabel.x = nx;
            netLabel.y = ny;
            if (netInk !== null) pinLabelInk.set(netLabel, { pinIndex: pni, color: netInk });
            const bgPad = Math.max(1, netFontSize * 0.12);
            if (isTwoPinPart) {
              if (s.twoPinNetLabelBg) {
                // Container wrapper: bg (index 0) renders behind netLabel (index 1).
                const estW = netFontSize * pin.net.length * 0.55;
                const estH = netFontSize * 1.1;
                const bg = new Graphics();
                bg.rect(-anchorX * estW - bgPad, -anchorY * estH - bgPad, estW + bgPad * 2, estH + bgPad * 2);
                bg.fill({ color: BOARD_COLORS.netLabelBg, alpha: BOARD_COLORS.netLabelBgAlpha });
                netLabel.x = 0; netLabel.y = 0;
                const wrapper = new Container();
                wrapper.x = nx; wrapper.y = ny;
                wrapper.addChild(bg);
                wrapper.addChild(netLabel);
                deferredTwoPinTexts.push(wrapper);
                pushPinLabel(isBottom, wrapper);
              } else {
                deferredTwoPinTexts.push(netLabel);
                pushPinLabel(isBottom, netLabel);
              }
            } else {
              if (s.pinNetLabelBg) {
                // Cap background width to 3× pin diameter; Container wrapper keeps bg behind text.
                const pinR = Math.min(computePinRadius(s, pin.radius), maxNonOverlapRadius);
                const estW = Math.min(netFontSize * pin.net.length * 0.55, pinR * 6);
                const estH = netFontSize * 1.1;
                const bg = new Graphics();
                bg.rect(-anchorX * estW - bgPad, -anchorY * estH - bgPad, estW + bgPad * 2, estH + bgPad * 2);
                bg.fill({ color: BOARD_COLORS.netLabelBg, alpha: BOARD_COLORS.netLabelBgAlpha });
                netLabel.x = 0; netLabel.y = 0;
                const wrapper = new Container();
                wrapper.x = nx; wrapper.y = ny;
                wrapper.addChild(bg);
                wrapper.addChild(netLabel);
                deferredCircleNetTexts.push(wrapper);
                pushPinLabel(isBottom, wrapper);
              } else {
                deferredCircleNetTexts.push(netLabel);
                pushPinLabel(isBottom, netLabel);
              }
            }
          }
        }
      }
    }

    // ── Pin 1 triangle marker (multi-pin only) ──────────────────────────
    // Accumulated into the grid cell's triangle Graphics (by layer).
    if (s.showPin1Marker && isMultiPin && part.pins.length > 0) {
      const pin = part.pins[0];
      const r = Math.min(computePinRadius(s, pin.radius), maxNonOverlapRadius);
      const triSize = r * 0.7;
      const distLeft   = pin.position.x - eb.px;
      const distRight  = (eb.px + eb.pw) - pin.position.x;
      const distTop    = pin.position.y - eb.py;
      const distBottom = (eb.py + eb.ph) - pin.position.y;
      const minDist    = Math.min(distLeft, distRight, distTop, distBottom);
      let tx: number, ty: number, angle: number;
      if (minDist === distLeft) {
        tx = eb.px + triSize * 0.3; ty = pin.position.y; angle = Math.PI / 2;
      } else if (minDist === distRight) {
        tx = eb.px + eb.pw - triSize * 0.3; ty = pin.position.y; angle = -Math.PI / 2;
      } else if (minDist === distTop) {
        tx = pin.position.x; ty = eb.py + triSize * 0.3; angle = Math.PI;
      } else {
        tx = pin.position.x; ty = eb.py + eb.ph - triSize * 0.3; angle = 0;
      }
      const [cx, cy] = posToCell(tx, ty);
      const triCell = (isBottom ? bottomGrid : topGrid)[cy][cx];
      if (!triCell.triGfx) triCell.triGfx = new Graphics();
      const triGfx = triCell.triGfx;
      const cos = Math.cos(angle), sin = Math.sin(angle);
      const pts = [
        { x: 0, y: -triSize * 0.6 },
        { x: -triSize * 0.5, y: triSize * 0.4 },
        { x:  triSize * 0.5, y: triSize * 0.4 },
      ];
      triGfx.moveTo(tx + pts[0].x * cos - pts[0].y * sin, ty + pts[0].x * sin + pts[0].y * cos);
      triGfx.lineTo(tx + pts[1].x * cos - pts[1].y * sin, ty + pts[1].x * sin + pts[1].y * cos);
      triGfx.lineTo(tx + pts[2].x * cos - pts[2].y * sin, ty + pts[2].x * sin + pts[2].y * cos);
      triGfx.closePath();
    }

    // Store pad polygons for 2-pin parts so selection highlights can reuse exact geometry
    if (isTwoPinPart && padRects.length === 2) {
      twoPinPadPolys.set(pi, padRects.map(r => [
        [r.rx, r.ry], [r.rx + r.rw, r.ry],
        [r.rx + r.rw, r.ry + r.rh], [r.rx, r.ry + r.rh],
      ] as [number, number][]));
    } else if (diag2Pads) {
      twoPinPadPolys.set(pi, diag2Pads.pads);
    }

    // ── Part border + optional component-type fill ───────────────────────────
    if (part.pins.length > 1 || (part.pins.length === 0 && eb.pw > 0 && eb.ph > 0)) {
      let borderRect: BorderRect;
      let fillX: number, fillY: number, fillW: number, fillH: number;
      let fillPoly: [number, number][] | null = null;
      if (part.pins.length === 0) {
        // No pin data — draw simple bounds rectangle from parser-assigned defaults
        borderRect = { x: eb.px, y: eb.py, w: eb.pw, h: eb.ph };
        fillX = eb.px; fillY = eb.py; fillW = eb.pw; fillH = eb.ph;
      } else if (isTwoPinPart) {
        // The body rect: the real pad union when the parser gave pad
        // outlines, else the pin span plus one synthesised pad depth. Shared
        // with computePartRenderBounds so selection / hit box / halo draw
        // the same rectangle as this border.
        const body = computeTwoPinBodyRect(eb, part.pins);
        borderRect = { x: body.px, y: body.py, w: body.pw, h: body.ph };
        fillX = body.px; fillY = body.py; fillW = body.pw; fillH = body.ph;
      } else {
        // For diagonal 2-pin parts, compute a simple OBB along the pin axis.
        // For multi-pin parts, defer to computePartRenderPoly — it honours
        // an explicit `part.angleDeg` from the source format before falling
        // through to PCA, so 45°-rotated XZZ chips get an OBB even when the
        // pin cloud's PCA area-saving gate would otherwise reject it.
        const obb = isDiag2Pin
          ? computeTwoPinOBB(part.pins, s)
          : computePartRenderPoly(part, s);
        borderRect = obb
          ? { x: eb.px, y: eb.py, w: eb.pw, h: eb.ph, poly: obb }
          : { x: eb.px, y: eb.py, w: eb.pw, h: eb.ph };
        fillX = eb.px; fillY = eb.py; fillW = eb.pw; fillH = eb.ph;
        fillPoly = obb ?? null;
      }
      // Mechanical / sent-to-back parts: skip the border too. FlexBV renders
      // shields/heatsinks as nothing but the pin placeholders, and a giant
      // border outline on a DIMM-shadow or shield frame is still visually
      // dominant. Pins (drawn above as small circles) keep the part findable.
      if (!skipFill) {
        const batch = part.placementInferred
          ? (isBottom ? bottomInferredBatch : topInferredBatch)
          : (isBottom ? bottomBorderBatch : topBorderBatch);
        batch.rects.push(borderRect);
      }

      if (s.showComponentColors && override?.color && !skipFill) {
        const fillColor = parseInt(override.color.replace('#', ''), 16);
        const map = isBottom ? bottomFillMap : topFillMap;
        // Large parts fade (palette themes): one of four alpha steps by the
        // part's share of the board, so a board-wide connector is a tint.
        const step = fadeBodies ? fadeStep((fillW * fillH) / boardArea) : 0;
        const key = fillColor + step * 0x1000000;
        let gfx = map.get(key);
        if (!gfx) { gfx = new Graphics(); map.set(key, gfx); }
        if (fillPoly) {
          gfx.moveTo(fillPoly[0][0], fillPoly[0][1]);
          for (let i = 1; i < fillPoly.length; i++) gfx.lineTo(fillPoly[i][0], fillPoly[i][1]);
          gfx.closePath();
        } else {
          gfx.rect(fillX, fillY, fillW, fillH);
        }
      }
    }

    // ── Label (last = always on top within the part) ────────────────────────
    // A single-pin part (testpoint, pad, fiducial — 2346 of 4686 on
    // iPhone16_16Plus) has no body to write on, so its designator is drawn
    // centred ON the pin, in the exact spot the diode reading takes. It is a
    // pin label in all but name, so diode-only mode suppresses it along with
    // the pin numbers and net names. Multi-pin designators are on the part
    // body, not the pin, and stay — they are what tells you which chip you are
    // looking at. Suppression is unconditional rather than "only where a
    // reading exists": 574 of those 2346 pins carry one, and leaving the other
    // 1772 named would make visible text ambiguous (is `N1530_1` a designator
    // or a measurement?) and read as a bug rather than a rule.
    if (s.showPartLabels && !(diodeOnly && isSinglePin)) {
      let fontSize: number;
      if (isSinglePin) {
        // Size against the pad, not the zero-width `eb`. Same fit formula the
        // net label uses on circle pins, so a testpoint's refdes and its net
        // name come out visually matched.
        const diameter = Math.max(singlePinR, s.pinMinRadius) * 2;
        fontSize = Math.min(
          diameter * 0.85 / (Math.max(part.name.length, 3) * 0.6),
          diameter * 0.85,
        );
        fontSize = Math.max(fontSize, s.labelMinSize);
      } else if (isTwoPinPart) {
        // Horizontal: text is always rendered horizontally so size to full part width.
        // Vertical:   text spans the narrow width, height limited to center-body gap.
        // Floor at settings font size so tiny parts always have a readable label.
        const fitW = eb.pw;
        const fitH = eb.horiz ? eb.ph : eb.ph - 2 * padDepth;
        const fromBounds = Math.min(fitW * 0.85 / (part.name.length * 0.6), fitH * 0.85);
        fontSize = Math.max(s.labelMinSize, fromBounds);
      } else {
        const targetW = eb.pw * 0.7;
        fontSize = targetW / (part.name.length * 0.6);
        fontSize = Math.max(s.labelMinSize, Math.min(fontSize, eb.ph * 0.8));
      }
      // Direct scale on the fitted size (applied after the fit-clamp so labels
      // can grow beyond the part body). Resize Mode edits this per component.
      fontSize *= s.partLabelScale || 1;
      fontSize = quantizeFontSize(fontSize);
      if (fontSize >= s.labelHideThreshold) {
        const labelColor: number = BOARD_COLORS.labelPart;
        let fontFamily = LABEL_FONT_FAMILY;
        if (s.partLabelShadow) {
          fontFamily = ensureShadowFont(fontSize, s.labelAtlasResolution);
        }
        // Single-pin parts split the pair around the pin centre: the name takes
        // the upper half (anchor 1.0 = text bottom sits at y), the net label
        // the lower half (anchor 0.0), each offset by the same half-gap. With
        // no net label there is nothing to straddle, so the name stays centred.
        const hasNetLabel = isSinglePin && singlePinNetFont > 0;
        const labelX = isSinglePin ? part.pins[0].position.x : eb.px + eb.pw / 2;
        const labelY = hasNetLabel
          ? part.pins[0].position.y - (singlePinR * s.bgaLabelGapFactor) / 2
          : isSinglePin ? part.pins[0].position.y : eb.py + eb.ph / 2;
        const labelAnchorY = hasNetLabel ? 1.0 : 0.5;
        if (!(labelModel && pushLabel(labelModel, isBottom ? 'bottom' : 'top', {
          x: labelX, y: labelY,
          text: part.name, fontSize, color: labelColor, kind: 'part', partIndex: pi,
          anchorX: 0.5, anchorY: labelAnchorY,  // mirrors label.anchor.set below
          bg: false,
          ...(autoInk ? { halo: haloFor(labelColor) } : {}),
        }))) {
          const label = new BitmapText({
            text:  part.name,
            style: { fontSize, fill: labelColor, fontFamily },
          });
          label.anchor.set(0.5, labelAnchorY);
          label.x = labelX;
          label.y = labelY;
          partContainer.addChild(label);
          labels.push(label);
          (isBottom ? bottomLabels : topLabels).push(label);
          partLabelByIndex.set(pi, label);
        }
      }
    }

    // ── Deferred text — route to grid cells for spatial culling ────────────
    // Labels are accumulated in grid cells and flushed after all parts,
    // maintaining z-order (pin numbers below net names) within each cell.
    const targetGrid = isBottom ? bottomGrid : topGrid;
    for (const txt of deferredCircleNumTexts) {
      const [cx, cy] = posToCell(txt.x, txt.y);
      targetGrid[cy][cx].circleNums.push(txt);
    }
    for (const txt of deferredCircleNetTexts) {
      const [cx, cy] = posToCell(txt.x, txt.y);
      targetGrid[cy][cx].circleNets.push(txt);
    }
    for (const txt of deferredTwoPinTexts) {
      // Extract position from BitmapText or Container wrapper
      const px = txt instanceof BitmapText ? txt.x : txt.x;
      const [cx, cy] = posToCell(px, txt instanceof BitmapText ? txt.y : txt.y);
      targetGrid[cy][cx].twoPinItems.push(txt);
    }

    partQueue.push({ container: partContainer, isBottom });
  }
  tick(`parts loop (${board.parts.length} parts, pin Graphics + label BitmapTexts)`);

  // Flush component-type fills — one Graphics per color, added before grid cells (fills under pins)
  for (const [key, gfx] of topFillMap) {
    gfx.fill({ color: key % 0x1000000, alpha: s.componentFillAlpha * FADE_ALPHA[Math.floor(key / 0x1000000)] });
    topFillLayer.addChild(gfx);
  }
  for (const [key, gfx] of bottomFillMap) {
    gfx.fill({ color: key % 0x1000000, alpha: s.componentFillAlpha * FADE_ALPHA[Math.floor(key / 0x1000000)] });
    bottomFillLayer.addChild(gfx);
  }

  // ── Flush grid cells ─────────────────────────────────────────────────────
  // Each grid cell container holds color-batched pin Graphics + triangle Graphics.
  // fill() finalizes accumulated paths; empty cells are skipped entirely.
  // Cells are added BEFORE partContainers so borders/labels render on top.
  const topPinGfx    = new Map<number, Graphics>();
  const bottomPinGfx = new Map<number, Graphics>();

  for (const [grid, layer, flatMap] of [
    [topGrid, topPinLayer, topPinGfx],
    [bottomGrid, bottomPinLayer, bottomPinGfx],
  ] as [GridCell[][], Container, Map<number, Graphics>][]) {
    for (let cy = 0; cy < gridSize; cy++) {
      for (let cx = 0; cx < gridSize; cx++) {
        const cell = grid[cy][cx];
        if (cell.pinGfx.size === 0) continue; // skip empty cells
        for (const [color, gfx] of cell.pinGfx) {
          gfx.fill({ color, alpha: s.pinAlpha });
          cell.container.addChild(gfx);
          // Merge into flat map for backward compat (net re-coloring, SettingsMockup)
          flatMap.set(color, gfx);
        }
        if (cell.triGfx) {
          cell.triGfx.fill({ color: BOARD_COLORS.pin1, alpha: 0.9 });
          cell.container.addChild(cell.triGfx);
        }
        layer.addChild(cell.container);
      }
    }
  }

  // Flush NC (no-connect) pin outlines — stroke-only, no fill.
  // Thin stroke so NC pins don't visually dominate over filled pins.
  // Stroke extends outward by half its width, so the drawn NC circle
  // already appears slightly larger than same-radius filled pins.
  const ncStrokeWidth = Math.max(0.3, s.pinMinRadius * 0.12);
  for (const [ncGfx, layer] of [[topNcPinGfx, topPinLayer], [bottomNcPinGfx, bottomPinLayer]] as [Graphics, Container][]) {
    ncGfx.stroke({ width: ncStrokeWidth, color: 0x555555, alpha: s.pinAlpha });
    layer.addChild(ncGfx);
  }

  // Flush batched border Graphics — initial draw, will be rebuilt on zoom
  const borderBatches: BorderBatch[] = [];
  for (const [batch, layer] of [
    [topBorderBatch, topOutlineLayer], [bottomBorderBatch, bottomOutlineLayer],
    [topInferredBatch, topOutlineLayer], [bottomInferredBatch, bottomOutlineLayer],
  ] as [BorderBatch, Container][]) {
    if (batch.rects.length === 0) continue;
    for (const r of batch.rects) {
      const ring: Array<[number, number]> = r.poly ?? [
        [r.x, r.y], [r.x + r.w, r.y], [r.x + r.w, r.y + r.h], [r.x, r.y + r.h],
      ];
      if (batch.dashed) {
        strokeDashedRing(batch.gfx, ring, Math.max(4, Math.min(r.w, r.h) / 6));
      } else if (r.poly) {
        batch.gfx.moveTo(r.poly[0][0], r.poly[0][1]);
        for (let i = 1; i < r.poly.length; i++) batch.gfx.lineTo(r.poly[i][0], r.poly[i][1]);
        batch.gfx.closePath();
      } else {
        batch.gfx.rect(r.x, r.y, r.w, r.h);
      }
    }
    batch.gfx.stroke({ width: s.partBorderWidth, color: batch.color, alpha: batch.alpha });
    layer.addChild(batch.gfx);
    borderBatches.push(batch);
  }

  // Add part containers above pins, triangles, and borders
  // In text fast mode (the default) a part container has no children — its
  // one child is the BitmapText name, which the label model replaces — yet
  // all 3369 of them on a dense Allegro board were tested by the culler and
  // re-transformed on every frame of a pan (~4 ms a frame at 4× CPU
  // throttle, 2026-10-06). An empty one is not added at all.
  for (const { container, isBottom } of partQueue) {
    if (container.children.length === 0) { container.destroy(); continue; }
    (isBottom ? bottomLabelLayer : topLabelLayer).addChild(container);
  }


  // ── Flush grid cell labels into cullable containers ──────────────────────
  // Each non-empty grid cell gets a cullable Container within the label layers.
  // Pin numbers are added before net names for correct z-ordering within each cell.
  // Generous cullArea padding accounts for label text extending beyond pin center.
  const labelCullPad = Math.max(cellW, cellH) * 0.5;
  for (const [grid, circleLayer, twoPinLayer] of [
    [topGrid, topCircleLabelLayer, topTwoPinNetLayer],
    [bottomGrid, bottomCircleLabelLayer, bottomTwoPinNetLayer],
  ] as [GridCell[][], Container, Container][]) {
    for (let cy = 0; cy < gridSize; cy++) {
      for (let cx = 0; cx < gridSize; cx++) {
        const cell = grid[cy][cx];
        if (cell.circleNums.length > 0 || cell.circleNets.length > 0) {
          const c = new Container();
          c.cullable = true;
          c.cullableChildren = false;
          c.cullArea = new Rectangle(
            bMinX + cx * cellW - labelCullPad,
            bMinY + cy * cellH - labelCullPad,
            cellW + labelCullPad * 2,
            cellH + labelCullPad * 2,
          );
          // Z-order: nums first (below), nets second (on top)
          for (const txt of cell.circleNums) c.addChild(txt);
          for (const txt of cell.circleNets) c.addChild(txt);
          circleLayer.addChild(c);
        }
        if (cell.twoPinItems.length > 0) {
          const c = new Container();
          c.cullable = true;
          c.cullableChildren = false;
          c.cullArea = new Rectangle(
            bMinX + cx * cellW - labelCullPad,
            bMinY + cy * cellH - labelCullPad,
            cellW + labelCullPad * 2,
            cellH + labelCullPad * 2,
          );
          for (const txt of cell.twoPinItems) c.addChild(txt);
          twoPinLayer.addChild(c);
        }
      }
    }
  }

  // Group B (2-pin net names) added below Group A (circle labels) — Group A is smallest/densest.
  topLabelLayer.addChild(topTwoPinNetLayer);
  topLabelLayer.addChild(topCircleLabelLayer);
  bottomLabelLayer.addChild(bottomTwoPinNetLayer);
  bottomLabelLayer.addChild(bottomCircleLabelLayer);
  tick('grid flush (pin Graphics → containers, label culling)');

  // Build font-size groups: bucket all labels by floor(log2(fontSize)).
  // This gives ~5-6 groups, enabling O(groups) visibility checks instead of O(labels).
  const bucketMap = new Map<number, BitmapText[]>();
  const allLabelArrays = [topLabels, bottomLabels]; // pin labels managed separately by pin-size threshold
  for (const arr of allLabelArrays) {
    for (const lbl of arr) {
      const fs = lbl.style.fontSize as number;
      const bucket = Math.floor(Math.log2(Math.max(fs, 1)));
      let list = bucketMap.get(bucket);
      if (!list) { list = []; bucketMap.set(bucket, list); }
      list.push(lbl);
    }
  }
  const fontSizeGroups: FontSizeGroup[] = [];
  for (const [bucket, lbls] of bucketMap) {
    fontSizeGroups.push({ minSize: 2 ** bucket, labels: lbls, visible: true });
  }
  // Sort ascending so we can early-exit: once a group is visible, all larger groups are too
  fontSizeGroups.sort((a, b) => a.minSize - b.minSize);

  // Build font-size groups for pin labels (Group A: circle, Group B: 2-pin).
  // Items are either BitmapText or Container wrappers — extract fontSize from the BitmapText child.
  // Labels are now nested inside grid-cell containers, so flatten through one level.
  const pinFontSize = (item: Container): number => {
    if (item instanceof BitmapText) return item.style.fontSize as number;
    // Container wrapper: bg at [0], BitmapText at [1]
    const child = item.children[1];
    return child instanceof BitmapText ? (child.style.fontSize as number) : 1;
  };
  const buildPinGroups = (items: Container[]): PinFontSizeGroup[] => {
    const map = new Map<number, Container[]>();
    for (const item of items) {
      const bucket = Math.floor(Math.log2(Math.max(pinFontSize(item), 1)));
      let list = map.get(bucket);
      if (!list) { list = []; map.set(bucket, list); }
      list.push(item);
    }
    const groups: PinFontSizeGroup[] = [];
    for (const [bucket, grp] of map) {
      groups.push({ minSize: 2 ** bucket, items: grp, visible: true });
    }
    groups.sort((a, b) => a.minSize - b.minSize);
    return groups;
  };
  // Circle labels = pin numbers + net names on multi-pin parts.
  // Flatten through grid-cell containers to get individual label items.
  const flattenLabelLayer = (layer: Container): Container[] => {
    const items: Container[] = [];
    for (const cellContainer of layer.children) {
      for (const label of (cellContainer as Container).children) {
        items.push(label as Container);
      }
    }
    return items;
  };
  const allCircleItems: Container[] = [...flattenLabelLayer(topCircleLabelLayer), ...flattenLabelLayer(bottomCircleLabelLayer)];
  const circleFontSizeGroups = buildPinGroups(allCircleItems);
  // 2-pin net labels — also flatten through grid-cell containers
  const allTwoPinItems: Container[] = [...flattenLabelLayer(topTwoPinNetLayer), ...flattenLabelLayer(bottomTwoPinNetLayer)];
  const twoPinFontSizeGroups = buildPinGroups(allTwoPinItems);

  // ── Debug: pad vertex crosshairs ─────────────────────────────────────────
  const padVertexGfx = new Graphics();
  if (s.showPadVertices) {
    const ARM = 6; // crosshair arm length in mils
    padVertexGfx.setStrokeStyle({ width: 1.5, color: 0xff00ff });
    for (const part of board.parts) {
      if (part.hidden) continue;
      for (const pin of part.pins) {
        const { x, y } = pin.position;
        padVertexGfx.moveTo(x - ARM, y).lineTo(x + ARM, y);
        padVertexGfx.moveTo(x, y - ARM).lineTo(x, y + ARM);
      }
    }
    padVertexGfx.stroke();
  }
  root.addChild(padVertexGfx);

  // ── Via / drill hole markers ───────────────────────────────────────────────
  // Rendered as a pad ring sized to the via's actual diameter, plus a
  // proportionally smaller filled drill hole. No crosshair — boards with
  // thousands of vias (LA-H271P: 10791) turn a fixed crosshair into visual
  // noise that hides the real geometry. A small minimum radius keeps the
  // smallest vias visible at far zoom; otherwise size tracks reality.
  let viaLayer: Container | null = null;
  const viaLabels: BitmapText[] = [];
  const viaConnectedLayers: number[][] = []; // parallel to board.vias — connected layer indices per via
  if (board.vias && board.vias.length > 0 && isMultiLayer) {
    viaLayer = new Container();
    viaLayer.label = 'vias';
    const viaGfx = new Graphics();
    const viaCenterGfx = new Graphics();
    const VIA_COLOR = 0xcccccc;
    const VIA_HOLE_COLOR = 0x111111;
    const VIA_MIN_OUTER_R = 3;       // mil — visibility floor at far zoom
    const VIA_DRILL_RATIO = 0.4;     // drill ≈ 40% of pad diameter (typical)

    // Short layer labels for overlay
    const layerShortNames = board.layerNames
      ? board.layerNames.map((n, _i) => {
          const upper = n.toUpperCase();
          if (upper.includes('TOP')) return 'T';
          if (upper.includes('BOTTOM') || upper.includes('BOT')) return 'B';
          // Inner layers: use the layer name, strip parenthesized type suffix
          const short = n.replace(/\s*\(.*\)$/, '');
          return short.length <= 4 ? short : String(_i + 1);
        })
      : [];

    // ── Resolve per-via layer connectivity from trace endpoints ──────────
    // Trace coloring works perfectly, so trace data is our source of truth.
    // For each via, find traces on the same net with an endpoint touching the via.
    const viaLayers = viaLayersFromTraces(board.traces ?? [], board.vias);

    const viaFontSize = quantizeFontSize(4);

    let viaIndex = 0;
    for (const via of board.vias) {
      const { x, y } = via.position;

      const sorted = viaLayers[viaIndex++];
      viaConnectedLayers.push(sorted);

      // Pad ring sized to the via's real diameter, with a small visibility floor.
      const outerR = Math.max(VIA_MIN_OUTER_R, via.diameter / 2);
      const innerR = Math.max(0.5, outerR * VIA_DRILL_RATIO);

      viaGfx.circle(x, y, outerR);
      viaCenterGfx.circle(x, y, innerR);

      // Layer connectivity label — only show for vias with 2+ resolved layers
      if (layerShortNames.length > 0 && sorted.length >= 2) {
        const from = layerShortNames[sorted[0]] ?? '?';
        const to = layerShortNames[sorted[sorted.length - 1]] ?? '?';
        const labelStr = `${from}-${to}`;

        const label = new BitmapText({
          text: labelStr,
          style: { fontSize: viaFontSize, fill: 0xffcc44, fontFamily: ensurePinFont(viaFontSize, s.labelAtlasResolution) },
        });
        label.anchor.set(0.5, 0);
        label.x = x;
        label.y = y + outerR + 1;
        viaLayer.addChild(label);
        viaLabels.push(label);
      }
    }

    viaGfx.stroke({ width: 1.5, color: VIA_COLOR, alpha: 0.7 });
    viaCenterGfx.fill({ color: VIA_HOLE_COLOR, alpha: 0.9 });
    viaLayer.addChild(viaGfx);
    viaLayer.addChild(viaCenterGfx);
    root.addChild(viaLayer);
  }
  // ── Diode-value labels (on-pin reference readings) ───────────────────────
  // Source-agnostic via `diodeResolver` (XZZ-baked per pin + OBD per net).
  // Drawn into the per-side label layers AND tracked in topDiodeLabels /
  // bottomDiodeLabels so applyFlips counter-mirrors them per side (the test
  // board folds — without this the text renders mirrored on the bottom half).
  // `none` readings (OBD zeros) are skipped; XZZ-baked zeros arrive as
  // kind 'value' with mv=0 and draw as a literal "0" (short to ground —
  // XZZ's viewer shows these, and on connector diode maps they're the
  // majority of the table). Non-zero values shown in volts, `OL` literally.
  // Colour encodes the value (diodeReadingColor): red = short / near zero,
  // yellow = 0.2–0.4 V, green = higher, blue = OL. In diode-only mode the
  // reading is the only thing on the pin, so it takes the pin: centred,
  // larger, on a dark plate, and drawn above everything (label-model sort +
  // the overlay's no-dim rule for this kind).
  const topDiodeLabels: BitmapText[] = [];
  const bottomDiodeLabels: BitmapText[] = [];
  if (s.showDiodeValues && diodeResolver) {
    for (let dpi = 0; dpi < board.parts.length; dpi++) {
      const part = board.parts[dpi];
      if (part.hidden) continue;
      const isBottom = part.side === 'bottom';
      const layer = isBottom ? bottomLabelLayer : topLabelLayer;
      const track = isBottom ? bottomDiodeLabels : topDiodeLabels;
      for (let dpni = 0; dpni < part.pins.length; dpni++) {
        const pin = part.pins[dpni];
        const r = diodeResolver(pin);
        if (!r || r.kind === 'none') continue;
        const text = r.kind === 'open'
          ? 'OL'
          : r.mv === 0 ? '0'
          : (r.mv != null ? (r.mv / 1000).toFixed(3) : r.raw);
        const radius = computePinRadius(s, pin.radius);
        const color = diodeReadingColor(r);
        // Small but legible. NOT quantizeFontSize'd — its steps jump 4→6, so a
        // small value would snap to a near-invisible 4. Round to an integer
        // (caps atlas count) so we can land on intermediate sizes.
        // The width fit is what actually bounds a 5-char "0.734" on a pad
        // (≈0.55 r); the 0.55 height cap only ever mattered when the number
        // and net name shared the pin. Diode-only: nothing else is on the pin
        // and the text sits on its own plate, so let it run 1.5× the pad
        // width (spilling ~25% each side into the pin gap) up to 0.9 r tall —
        // measured: mean size ×1.4 on iPhone16, no neighbour overlap on a
        // 0.35 mm BGA at the zoom where readings are legible at all.
        const fit = (radius * 2 * 0.85) / (text.length * 0.62);
        // Supplement mode on an IC/BGA pin (text overlay only): the reading
        // takes the pin's centre, on its plate, and the overlay moves the
        // pin number and net name out of its band and shares the pitch
        // three ways (LabelRecord.slot, readingSlots in label-overlay.ts).
        // It is sized like the other pin labels, from the radius as drawn
        // (clamped to 45 % of the pitch) — the file's radius made a reading
        // wider than its pin and laid it over its neighbours' labels.
        const clamp = pinRadiusClamp.get(dpi);
        const slotted = !diodeOnly && !!labelModel && part.pins.length > 2 && clamp !== undefined;
        const rDrawn = slotted ? Math.min(radius, clamp!) : radius;
        const fitR = slotted ? (rDrawn * 2 * 0.85) / (text.length * 0.62) : fit;
        const fontSize = Math.max(
          3,
          Math.round(Math.min(diodeOnly || slotted ? rDrawn * 0.9 : radius * 0.55, diodeOnly ? fit * 1.5 : fitR) * (s.diodeValueScale || 1)),
        );
        const centred = diodeOnly || slotted;
        const ly = centred ? pin.position.y : pin.position.y - radius * 0.7;
        const anchorY = centred ? 0.5 : 1.1;
        if (!(labelModel && pushLabel(labelModel, isBottom ? 'bottom' : 'top', {
          x: pin.position.x, y: ly, text,
          fontSize, color, kind: 'diode', partIndex: dpi, pinIndex: dpni,
          anchorX: 0.5, anchorY,       // mirrors label.anchor.set below
          bg: centred,                 // dark plate: colour must read over any pin fill
          ...(slotted ? { slot: 'centre' as const, pitch: clamp! / 0.45 } : {}),
        }))) {
          const label = new BitmapText({
            text,
            style: { fontSize, fill: color, fontFamily: ensurePinFont(fontSize, s.labelAtlasResolution) },
          });
          label.anchor.set(0.5, anchorY);              // above the pin, or centred on it (diode-only)
          label.x = pin.position.x;
          label.y = ly;
          layer.addChild(label);
          track.push(label);
        }
      }
    }
  }

  // Batch overlay records by kind then size (no-op when textFastMode off).
  if (labelModel) sortLabelModel(labelModel);

  tick('fontSizeGroups + vias + tail');

  return { root, outlineGfx, topLayer, bottomLayer, topFillLayer, bottomFillLayer, topPinLayer, bottomPinLayer, topOutlineLayer, bottomOutlineLayer, topLabelLayer, bottomLabelLayer, labels, topLabels, bottomLabels, topDiodeLabels, bottomDiodeLabels, topPinLabels, bottomPinLabels, pinLabelsByPartIndex, borderBatches, fontSizeGroups, topPinGfx, bottomPinGfx, topCircleLabelLayer, bottomCircleLabelLayer, topTwoPinNetLayer, bottomTwoPinNetLayer, circleFontSizeGroups, twoPinFontSizeGroups, partLabelByIndex, pinRadiusClamp, twoPinPadPolys, traceLayer, traceLayerContainers, surfacesLayer, surfacesLayerContainers, silkscreenLayer, silkscreenTop, silkscreenBottom, padsTop, padsBottom, copperDropsTop, copperDropsBottom, viaLayer, viaLabels, viaConnectedLayers, labelModel };
}
