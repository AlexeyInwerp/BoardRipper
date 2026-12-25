/**
 * Generated 3D models for estimated parts. Every model is built from a
 * `PartEstimate` (family, L × W × H in mm, family parameters) — no mesh files.
 *
 * Local frame: X = the body's X axis, Y up from the board surface, local −Z =
 * the board's +y in the part's own frame. The estimator's conventions follow
 * it: a SOT-23's two-pin row and a connector's signal row sit at local +Z, a
 * USB-C opening at local +Z, a pin-1 dot at (−x, −z).
 *
 * Geometry is cached by dimensions and materials are shared, so the renderer
 * can merge everything per material afterwards.
 */
import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import type { PartEstimate } from '../store/package-estimate';
import { PACKAGES, type PackageSpec } from '../store/cpu-packages';

const std = (color: number, roughness: number, metalness = 0) => new THREE.MeshStandardMaterial({ color, roughness, metalness });
export const MAT = {
  tin: std(0xcfd3d8, 0.45, 0.85), // tinned terminals: satin, not a mirror (2026-11-17)
  gold: std(0xe3b95c, 0.3, 1),
  ceramic: std(0xeeeee6, 0.7),
  resTop: std(0x141414, 0.55),
  mlcc: std(0x9c7f5c, 0.75),
  dark: std(0x2b2b2d, 0.7),
  epoxy: std(0x1d1d20, 0.62),
  steel: std(0xc8ccd2, 0.3, 0.95),
  lid: std(0xc9ccd1, 0.38, 0.9),
  silicon: std(0x30343a, 0.18, 0.55),
  siliconTop: std(0x3c4148, 0.12, 0.7),
  // an Intel bare die reads silver: polished backside, mirror-like
  siliconIntel: std(0xaeb3b9, 0.22, 0.95),
  siliconIntelTop: std(0xc6cad0, 0.16, 0.95),
  underfill: std(0x202124, 0.7),
  substIntel: std(0x2d5637, 0.55),
  substNv: std(0x1e4d3a, 0.55),
  substAmd: std(0x2a4f3a, 0.55),
  interposer: std(0x3a3d44, 0.4, 0.3),
  moldSilver: std(0xb5b9be, 0.35, 0.85),
  hbm: std(0x262a30, 0.3, 0.5),
  ledBody: std(0xf4f4ee, 0.55),
  band: std(0xb8bcc2, 0.5),
  dot: std(0x55565a, 0.4),
  nylon: std(0xe8dfc8, 0.65),
  slot: std(0x0b0b0c, 0.9),
  polymer: std(0x17171a, 0.5),
  ferrite: std(0x5b5d61, 0.7, 0.2),
  subst: std(0x2f3d2a, 0.6),
  print: std(0xd9d9d2, 0.6),
  lens: std(0xf2f2e8, 0.15),
  ghost: new THREE.MeshStandardMaterial({ color: 0x8a9099, roughness: 0.8, transparent: true, opacity: 0.55 }),
};

const cache = new Map<string, THREE.BufferGeometry>();
const geo = (key: string, make: () => THREE.BufferGeometry) => { let g = cache.get(key); if (!g) { g = make(); cache.set(key, g); } return g; };
const k3 = (...v: number[]) => v.map(n => n.toFixed(3)).join(',');
function mesh(g: THREE.BufferGeometry, m: THREE.Material, x: number, y: number, z: number): THREE.Mesh { const o = new THREE.Mesh(g, m); o.position.set(x, y, z); return o; }
const box = (w: number, h: number, d: number, m: THREE.Material, x = 0, y = 0, z = 0) => mesh(geo('b' + k3(w, h, d), () => new THREE.BoxGeometry(w, h, d)), m, x, y, z);
// rounded edges only where they can show: a sub-0.6 mm box is drawn plain (2 k of the M1 board's parts)
// small bodies (0201, 0402, SOT…) get a one-segment bevel — a light chamfer on every edge, 4× a plain box's triangles,
// not the 2-segment rounding the large ones get (2026-11-17)
const cbox = (w: number, h: number, d: number, m: THREE.Material, x = 0, y = 0, z = 0) =>
  mesh(geo('k' + k3(w, h, d), () => chamferBox(w, h, d, Math.min(w, h, d) * 0.12)), m, x, y, z);
/** A box with its four top edges bevelled by `c`: bottom, four sides up to h − c, four bevel faces, an inset top —
 *  20 triangles, flat-shaded. The top edges are the ones the eye reads; a full rounded box was 48 per small part and put
 *  the Switch Lite board at 448 k triangles. */
function chamferBox(w: number, h: number, d: number, c: number): THREE.BufferGeometry {
  const x0 = -w / 2, x1 = w / 2, z0 = -d / 2, z1 = d / 2, y0 = -h / 2, ym = h / 2 - c, y1 = h / 2;
  const B = [[x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1]], M = [[x0, ym, z0], [x1, ym, z0], [x1, ym, z1], [x0, ym, z1]];
  const T = [[x0 + c, y1, z0 + c], [x1 - c, y1, z0 + c], [x1 - c, y1, z1 - c], [x0 + c, y1, z1 - c]];
  const quads: number[][][] = [[B[0], B[1], B[2], B[3]], [T[0], T[3], T[2], T[1]]];
  for (let i = 0; i < 4; i++) { const j = (i + 1) % 4; quads.push([B[i], M[i], M[j], B[j]], [M[i], T[i], T[j], M[j]]); }
  const pos: number[] = []; for (const [a, b2, c2, d2] of quads) pos.push(...a, ...b2, ...c2, ...a, ...c2, ...d2);
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.computeVertexNormals();
  // winding: make every face point outward from the centre
  const p = g.attributes.position.array as Float32Array, nrm = g.attributes.normal.array as Float32Array;
  for (let t = 0; t < p.length; t += 9) {
    const cx = (p[t] + p[t + 3] + p[t + 6]) / 3, cy = (p[t + 1] + p[t + 4] + p[t + 7]) / 3, cz = (p[t + 2] + p[t + 5] + p[t + 8]) / 3;
    if (nrm[t] * cx + nrm[t + 1] * cy + nrm[t + 2] * cz < 0) { for (let k = 0; k < 3; k++) { const a = p[t + 3 + k]; p[t + 3 + k] = p[t + 6 + k]; p[t + 6 + k] = a; } }
  }
  g.computeVertexNormals(); return g;
}
const rbox = (w: number, h: number, d: number, r: number, m: THREE.Material, x = 0, y = 0, z = 0) => Math.min(w, h, d) < 0.6 ? cbox(w, h, d, m, x, y, z) :
  mesh(geo('r' + k3(w, h, d, r), () => new RoundedBoxGeometry(w, h, d, 2, Math.max(0.001, Math.min(r, w / 2, h / 2, d / 2) * 0.99))), m, x, y, z);
const cyl = (r: number, h: number, m: THREE.Material, x = 0, y = 0, z = 0, seg = 24) => mesh(geo('c' + k3(r, h) + seg, () => new THREE.CylinderGeometry(r, r, h, seg)), m, x, y, z);

/** Gull-wing lead: out from the body side at height `hy`. axis 'z' = leads on ±Z sides. */
function gull(g: THREE.Group, x: number, side: number, half: number, out: number, hy: number, w: number, axis: 'x' | 'z' = 'z') {
  const t = 0.13, k1 = out * 0.35, k2 = out * 0.55;
  for (const [a, b, c, off, y] of [[k1, t, w, half + k1 / 2, hy], [t, hy, w, half + k1, hy / 2], [k2, t, w, half + k1 + k2 / 2, t / 2]] as const)
    g.add(axis === 'z' ? box(c, b, a, MAT.tin, x, y, side * off) : box(a, b, c, MAT.tin, side * off, y, x));
}

/** A lid with rectangular openings, lying on the substrate at height `y0`. */
function lidPlate(l: NonNullable<PackageSpec['lid']>, y0: number): THREE.Mesh {
  const key = 'lid' + [l.w, l.d, l.h, ...(l.openings ?? []).flatMap(o => [o.x, o.y, o.w, o.d])].join('_');
  const m = new THREE.Mesh(geo(key, () => {
    const rect = (P: THREE.Path, x: number, y: number, w: number, d: number) => { P.moveTo(x - w / 2, y - d / 2); P.lineTo(x + w / 2, y - d / 2); P.lineTo(x + w / 2, y + d / 2); P.lineTo(x - w / 2, y + d / 2); P.closePath(); return P; };
    const sh = rect(new THREE.Shape(), 0, 0, l.w, l.d) as THREE.Shape;
    for (const o of l.openings ?? []) sh.holes.push(rect(new THREE.Path(), o.x - (l.x ?? 0), o.y - (l.y ?? 0), o.w, o.d));
    return new THREE.ExtrudeGeometry(sh, { depth: l.h, bevelEnabled: false }).rotateX(-Math.PI / 2); // package +y → scene −z
  }), MAT.lid);
  m.position.set(l.x ?? 0, y0, -(l.y ?? 0));
  return m;
}

/** A known CPU / GPU / SoC package: its substrate, bare dies with underfill, lid or stiffener ring, die-side caps.
 *  Record frame: x along L, y along W toward A1's edge; the model's local −z is that +y. Balls collapsed to 0.36 mm. */
export function buildPackage(g: THREE.Group, spec: PackageSpec): void {
  const { L, W } = spec.body, sub = spec.body.sub ?? 1.0, ballH = Math.min(0.36, spec.pitch * 0.5);
  const substMat = { intel: MAT.substIntel, nvidia: MAT.substNv, amd: MAT.substAmd, apple: spec.lid ? MAT.substIntel : MAT.epoxy, memory: MAT.substIntel }[spec.vendor]; // the M-series rim is green
  if (sub > 0) g.add(box(L, sub, W, substMat, 0, ballH + sub / 2)); // a socket record has no substrate of its own
  const top = ballH + sub; let baseTop = top;
  if (spec.interposer) { const ip = spec.interposer; g.add(box(ip.w, ip.h, ip.d, MAT.interposer, ip.x ?? 0, top + ip.h / 2, -(ip.y ?? 0))); baseTop = top + ip.h; }
  for (const d of spec.dies ?? []) {
    // a tile on a base die has no underfill fillet and a visible seam to its neighbours
    const h = d.h ?? 0.75, y0 = d.onInterposer ? baseTop : top, gap = d.onInterposer ? 0.15 : 0, w = d.w - gap, dd = d.d - gap;
    // Apple's memory is a moulded LPDDR package, not a bare die
    if (spec.vendor === 'apple' && d.kind === 'mem') { g.add(rbox(d.w, h, d.d, 0.08, MAT.epoxy, d.x, top + h / 2, -d.y)); continue; }
    if (!d.onInterposer) g.add(box(d.w + 0.5, 0.12, d.d + 0.5, MAT.underfill, d.x, y0 + 0.06, -d.y));
    const silver = spec.vendor === 'intel' && d.kind !== 'mem' && d.kind !== 'base';
    g.add(box(w, h, dd, d.kind === 'mem' ? MAT.hbm : silver ? MAT.siliconIntel : MAT.silicon, d.x, y0 + h / 2, -d.y));
    g.add(box(w * 0.98, 0.01, dd * 0.98, silver ? MAT.siliconIntelTop : MAT.siliconTop, d.x, y0 + h + 0.005, -d.y));
  }
  if (spec.mold) { const m = spec.mold; g.add(rbox(L, m.h, W, 0.12, m.finish === 'silver' ? MAT.moldSilver : MAT.epoxy, 0, top + m.h / 2)); }
  if (spec.socket) { // LGA socket: plastic frame around the pad field, the lidded CPU inside it
    const q = spec.socket, iw = q.w - 2 * q.t, id = q.d - 2 * q.t;
    for (const sz of [-1, 1]) g.add(box(q.w, q.h, q.t, MAT.epoxy, 0, q.h / 2, sz * (q.d / 2 - q.t / 2)));
    for (const sx of [-1, 1]) g.add(box(q.t, q.h, id, MAT.epoxy, sx * (q.w / 2 - q.t / 2), q.h / 2, 0));
    g.add(box(iw, 0.6, id, MAT.dark, 0, 0.3));
  }
  if (spec.lid) {
    const l = spec.lid, lx = l.x ?? 0, ly = l.y ?? 0;
    if (l.openings) g.add(lidPlate(l, top));
    else {
      g.add(box(Math.min(l.w + 0.6, L - 2 * Math.abs(lx)), 0.08, Math.min(l.d + 0.6, W - 2 * Math.abs(ly)), MAT.epoxy, lx, top + 0.04, -ly)); // glue line, never past the substrate
      g.add(rbox(l.w, l.h, l.d, 0.35, MAT.lid, lx, top + l.h / 2, -ly));
    }
    // the plateau starts inside the plate, so only its upper edge shows
    if (l.step) { const q = l.step, h = l.h * 0.6 + q.h; g.add(rbox(q.w, h, q.d, 0.3, MAT.lid, q.x ?? 0, top + l.h + q.h - h / 2, -(q.y ?? 0))); }
    if (l.dot) g.add(cyl(0.4, 0.02, MAT.slot, l.dot.x, top + l.h + (l.step?.h ?? 0) + 0.01, -l.dot.y, 16));
  }
  if (spec.ring) {
    const q = spec.ring, t = q.t ?? 2.4, h = q.h ?? 0.6, id = q.d - 2 * t;
    for (const sz of [-1, 1]) g.add(box(q.w, h, t, MAT.lid, 0, top + h / 2, sz * (q.d / 2 - t / 2)));
    for (const sx of [-1, 1]) g.add(box(t, h, id, MAT.lid, sx * (q.w / 2 - t / 2), top + h / 2, 0));
  }
  for (const c of spec.caps ?? []) {
    const n = c.n, p = c.pitch ?? 0.8, along = c.dir === 'y', cw = c.size === '0201' ? 0.6 : 1.0, cd = c.size === '0201' ? 0.3 : 0.5;
    for (let i = 0; i < n; i++) { const t = (i - (n - 1) / 2) * p; g.add(box(along ? cw : cd, cd, along ? cd : cw, MAT.mlcc, c.x + (along ? 0 : t), top + cd / 2, -(c.y + (along ? t : 0)))); }
  }
  g.add(box(0.8, 0.02, 0.8, MAT.print, -L / 2 + 1.2, top + 0.01, -(W / 2 - 1.2))); // A1 mark
}

/** The model for one estimate, or null when the family draws nothing in 3D
 *  (test points, fiducials, mounting holes — those are on the board face). */
export function buildPartModel(e: PartEstimate): THREE.Group | null {
  const g = new THREE.Group(); const { L, W, H, p } = e;
  switch (e.family) {
    case 'chip': {
      const k = e.kind;
      if (k === 'R') { g.add(cbox(L * 0.96, H * 0.82, W, MAT.ceramic, 0, H * 0.41)); g.add(box(L * 0.62, H * 0.12, W * 0.92, MAT.resTop, 0, H * 0.88)); for (const s of [-1, 1]) g.add(box(L * 0.2, H, W * 1.02, MAT.tin, s * (L / 2 - L * 0.1), H / 2)); }
      else if (k === 'LED') { g.add(box(L * 0.96, H * 0.55, W, MAT.ledBody, 0, H * 0.275)); g.add(box(L * 0.7, H * 0.45, W * 0.8, MAT.lens, 0, H * 0.775)); for (const s of [-1, 1]) g.add(box(L * 0.16, H * 0.55, W * 1.02, MAT.tin, s * (L / 2 - L * 0.08), H * 0.275)); }
      else { const m = k === 'C' ? MAT.mlcc : k === 'L' || k === 'FB' ? MAT.dark : k === 'D' ? MAT.epoxy : MAT.dot; const r = Math.min(W, H) * 0.12; g.add(rbox(L * 0.98, H, W, r, m, 0, H / 2)); for (const s of [-1, 1]) g.add(rbox(L * 0.24, H * 1.02, W * 1.02, r, MAT.tin, s * (L / 2 - L * 0.12), H / 2)); if (k === 'D') g.add(box(L * 0.12, 0.01, W, MAT.band, -L * 0.28, H + 0.005)); }
      break;
    }
    case 'chip3t': { const r = Math.min(W, H) * 0.12; g.add(rbox(L * 0.98, H, W, r, MAT.mlcc, 0, H / 2)); for (const s of [-1, 1]) g.add(rbox(L * 0.2, H * 1.02, W * 1.02, r, MAT.tin, s * (L / 2 - L * 0.1), H / 2)); g.add(box(L * 0.22, H * 1.02, W * 1.04, MAT.tin, 0, H / 2)); break; }
    case 'molded-cap': g.add(rbox(L * 0.86, H, W, 0.18, MAT.polymer, 0, H / 2)); for (const s of [-1, 1]) g.add(box(L * 0.1, H * 0.45, W * 0.55, MAT.tin, s * (L / 2 - L * 0.05), H * 0.225)); g.add(box(L * 0.12, 0.02, W * 0.9, MAT.print, -L * 0.3, H + 0.005)); break;
    // molded power inductors have nearly square edges: a small radius, not a pillow
    case 'inductor': g.add(rbox(L, H, W, Math.min(0.2, Math.min(L, W) * 0.04), MAT.ferrite, 0, H / 2)); for (const s of [-1, 1]) g.add(box(L * 0.16, 0.1, W * 0.6, MAT.tin, s * (L / 2 - L * 0.08), 0.05)); break;
    case 'sod123': case 'sod323': g.add(rbox(L, H - 0.05, W, 0.08, MAT.epoxy, 0, 0.05 + (H - 0.05) / 2)); g.add(box(L * 0.14, 0.02, W * 0.98, MAT.band, -L * 0.33, H + 0.005)); for (const s of [-1, 1]) gull(g, 0, s, L / 2, 0.7, H * 0.4, W * 0.45, 'x'); break;
    case 'sot23': case 'sot23-5': {
      g.add(rbox(L, H - 0.1, W, 0.06, MAT.epoxy, 0, 0.1 + (H - 0.1) / 2));
      const five = e.family === 'sot23-5', lo = five ? [-0.95, 0, 0.95] : [-0.95, 0.95], hi = five ? [0.95, -0.95] : [0];
      lo.forEach(x => gull(g, x, 1, W / 2, 0.55, 0.5, 0.4)); hi.forEach(x => gull(g, x, -1, W / 2, 0.55, 0.5, 0.4)); break;
    }
    case 'son': case 'qfn': {
      g.add(rbox(L, H, W, 0.05, MAT.epoxy, 0, H / 2));
      const s = Math.min(L, W); g.add(cyl(s * 0.05, 0.02, MAT.dot, -L / 2 + s * 0.12, H + 0.005, -W / 2 + s * 0.12, 12));
      const pitch = p.pitch || 0.5, per = Math.min(p.perSide || 4, 60), o = -(per - 1) * pitch / 2;
      const sides = e.family === 'qfn' ? [[0, -1], [0, 1], [-1, 0], [1, 0]] : [[0, -1], [0, 1]];
      for (const [sx, sz] of sides) for (let i = 0; i < per; i++) { const t = o + i * pitch; const x = sx ? sx * (L / 2 - 0.15) : t, z = sz ? sz * (W / 2 - 0.15) : t; g.add(box(sx ? 0.32 : pitch * 0.5, 0.18, sx ? pitch * 0.5 : 0.32, MAT.tin, x + sx * 0.01, 0.09, z + sz * 0.01)); }
      break;
    }
    case 'soic': {
      g.add(rbox(L, H - 0.1, W, 0.08, MAT.epoxy, 0, 0.1 + (H - 0.1) / 2));
      const per = Math.min(p.perSide || 4, 40), pitch = p.pitch || 1.27, out = Math.max(0.5, ((p.span || W + 1.6) - W) / 2), o = -(per - 1) * pitch / 2;
      for (let i = 0; i < per; i++) { gull(g, o + i * pitch, 1, W / 2, out, H * 0.45, pitch * 0.33); gull(g, o + i * pitch, -1, W / 2, out, H * 0.45, pitch * 0.33); }
      break;
    }
    case 'bga': {
      const spec = e.pkg ? PACKAGES.find(s => s.id === e.pkg) : undefined;
      if (spec) { buildPackage(g, spec); break; }
      // an ordinary BGA (power ICs, controllers, memory not in the table) is a solid black moulded body down to the
      // collapsed balls — no substrate edge shows; only the CPUs / GPUs / APUs in cpu-packages.ts (and Apple's camera
      // controller) have bare silicon on an exposed substrate (2026-11-16)
      if (!(L * W > 400 && (p.balls ?? 0) >= 2000 && (p.pitch ?? 1) <= 0.55)) { g.add(rbox(L, H, W, Math.min(0.12, H * 0.15), MAT.epoxy, 0, 0.1 + H / 2)); break; }
      // substrate on collapsed balls: 0.1 mm off the board, not floating
      g.add(box(L, 0.36, W, MAT.subst, 0, 0.28));
      // Apple M-series: SoC under a lid with two memory dies along the long edge. Only for that kind of
      // package — ≥ 2,000 balls at ≤ 0.55 mm pitch and ≥ 400 mm²; Intel CPUs, Tegra, GPUs are plain moulded boxes
      // substrate top at 0.46; the lid is the highest point (as on the real M1), the memory dies lower beside it
      if (L * W > 400 && (p.balls ?? 0) >= 2000 && (p.pitch ?? 1) <= 0.55) {
        g.add(box(L * 0.84, 0.06, W * 0.66, MAT.epoxy, 0, 0.49, -W * 0.13)); // sealant rim under the lid
        g.add(rbox(L * 0.8, 0.62, W * 0.62, 0.35, MAT.lid, 0, 0.46 + 0.31, -W * 0.13));
        for (const sx of [-1, 1]) g.add(rbox(L * 0.42, 0.42, W * 0.25, 0.08, MAT.epoxy, sx * L * 0.22, 0.46 + 0.21, W * 0.34));
      }
      else g.add(rbox(L - 0.6, 0.6, W - 0.6, 0.1, MAT.epoxy, 0, 0.76));
      break;
    }
    case 'crystal': g.add(box(L, 0.3, W, MAT.ceramic, 0, 0.15)); g.add(rbox(L * 0.92, H - 0.3, W * 0.9, 0.1, MAT.steel, 0, 0.3 + (H - 0.3) / 2)); break;
    case 'button': { g.add(box(L, 0.55, W, MAT.dark, 0, 0.275)); g.add(rbox(L * 0.97, 0.3, W * 0.95, 0.06, MAT.steel, 0, 0.7)); g.add(cyl(Math.min(L, W) * 0.3, 0.3, MAT.dot, 0, 0.95, 0)); break; }
    case 'button-ra': g.add(rbox(L, H, W, 0.15, MAT.steel, 0, H / 2)); g.add(box(1.6, 1.2, 1.4, MAT.epoxy, 0, H * 0.55, W / 2 + 0.5)); break;
    case 'led3535': g.add(box(L, H * 0.75, W, MAT.ledBody, 0, H * 0.375)); g.add(cyl(L * 0.36, H * 0.3, MAT.lens, 0, H * 0.87, 0, 28)); break;
    case 'coax': g.add(box(L, 0.3, W, MAT.lid, 0, 0.15)); g.add(cyl(Math.min(L, W) * 0.38, H - 0.3, MAT.lid, 0, 0.3 + (H - 0.3) / 2, 0, 28)); break;
    case 'standoff': { const r = Math.min(L, W) * 0.42; g.add(cyl(r, H, MAT.lid, 0, H / 2, 0, 6)); g.add(cyl(r * 0.45, 0.02, MAT.slot, 0, H + 0.01, 0, 16)); break; }
    case 'b2b': g.add(rbox(L, H, W, 0.08, MAT.epoxy, 0, H / 2)); g.add(box(L - 1.2, 0.02, W * 0.45, MAT.slot, 0, H + 0.005)); for (const s of [-1, 1]) g.add(box(0.3, H * 0.9, W * 0.9, MAT.lid, s * (L / 2 - 0.1), H * 0.45)); break;
    case 'conn': {
      const kind = e.size ?? '', pitch = p.pitch || 1;
      // contacts per side: pads in two rows are two rows of contacts, and none stands past the end of the body
      const two = (p.rows ?? 1) >= 2 && !!p.cols, n = Math.max(1, Math.min(two ? p.cols : p.n || 2, 80, Math.floor((L - 0.4) / pitch) + 1));
      if (/^(USB-A|HDMI|DisplayPort|RJ45)$/.test(kind)) { // shielded port: steel shell, dark opening on the mating face
        g.add(rbox(L, H, W, 0.3, MAT.steel, 0, H / 2)); g.add(box(L - 1.2, H - 1.2, 0.1, MAT.slot, 0, H / 2, -W / 2 - 0.02));
        if (kind === 'RJ45') g.add(box(L * 0.4, 1.2, 0.1, MAT.slot, 0, H - 1.0, -W / 2 - 0.03));
        break;
      }
      if (kind === 'SODIMM') { // low socket: dark housing, slot along the top, latch arms at both ends
        g.add(rbox(L, H * 0.55, W, 0.3, MAT.epoxy, 0, H * 0.275)); g.add(box(L - 10, 0.06, 1.4, MAT.slot, 0, H * 0.55 + 0.03, 0.8));
        for (const s of [-1, 1]) g.add(box(2.2, H, 6.5, MAT.steel, s * (L / 2 - 1.1), H / 2, -(W / 2 - 3.6)));
        break;
      }
      if (kind === 'M.2') { g.add(rbox(L, H, W, 0.2, MAT.epoxy, 0, H / 2)); g.add(box(L - 2.0, 0.06, 1.2, MAT.slot, 0, H + 0.03, -0.6)); break; }
      if (/^FPC/.test(kind)) { g.add(rbox(L, H * 0.7, W, 0.1, MAT.epoxy, 0, H * 0.35)); g.add(box(L - 1.0, H * 0.3, W * 0.45, MAT.mlcc, 0, H * 0.85, W * 0.2)); for (let i = 0; i < n; i++) g.add(box(pitch * 0.4, 0.08, 0.7, MAT.tin, -(n - 1) * pitch / 2 + i * pitch, 0.04, W / 2 + 0.3)); break; }
      if (kind === 'DC-in') { g.add(rbox(L, H, W, 0.4, MAT.epoxy, 0, H / 2)); g.add(cyl(2.9, 0.2, MAT.slot, 0, H / 2, -W / 2 - 0.05, 20).rotateX(Math.PI / 2)); break; }
      if (kind === 'audio jack') { g.add(rbox(L, H, W, 0.3, MAT.epoxy, 0, H / 2)); g.add(cyl(1.9, 0.2, MAT.slot, 0, H / 2, -W / 2 - 0.05, 20).rotateX(Math.PI / 2)); break; }
      if (kind === 'card slot') { g.add(box(L, H, W, MAT.steel, 0, H / 2)); g.add(box(L - 2, H * 0.5, 0.1, MAT.slot, 0, H / 2, -W / 2 - 0.02)); break; }
      const housing = /JST|battery|fan|wire/.test(kind) ? MAT.nylon : MAT.epoxy;
      g.add(rbox(L, H, W, 0.12, housing, 0, H / 2)); g.add(box(L - 1.4, Math.max(0.2, H - 0.8), 0.05, MAT.slot, 0, H / 2 + 0.1, -W / 2 - 0.01));
      for (const side of two ? [1, -1] : [1]) for (let i = 0; i < n; i++) g.add(box(pitch * 0.32, 0.1, 0.9, MAT.tin, -(n - 1) * pitch / 2 + i * pitch, 0.05, side * (W / 2 + 0.35)));
      break;
    }
    case 'usb-c': {
      const st = (w: number, h: number) => { const sh = new THREE.Shape(), r = h / 2; sh.absarc(w / 2 - r, 0, r, -Math.PI / 2, Math.PI / 2, false); sh.absarc(-w / 2 + r, 0, r, Math.PI / 2, Math.PI * 1.5, false); return sh; };
      const shell = geo('usbc' + k3(L, H, W), () => { const s = st(L, H); s.holes.push(st(L - 0.5, H - 0.5)); const g2 = new THREE.ExtrudeGeometry(s, { depth: W, bevelEnabled: false, curveSegments: 12 }); g2.translate(0, H / 2, -W / 2); return g2; });
      g.add(new THREE.Mesh(shell, MAT.steel));
      const back = new THREE.Mesh(geo('usbcb' + k3(L, H), () => new THREE.ShapeGeometry(st(L, H), 12)), MAT.steel); back.position.set(0, H / 2, -W / 2); back.rotation.y = Math.PI; g.add(back);
      g.add(box(L - 3.2, 0.7, W - 1.6, MAT.epoxy, 0, H / 2, 0.4));
      break;
    }
    case 'header': {
      const pitch = p.pitch || 2.54, cols = Math.min(p.cols || 1, 60), rows = Math.min(p.rows || 1, 4);
      g.add(box(cols * pitch, 2.5, rows * pitch, MAT.epoxy, 0, 1.25));
      for (let i = 0; i < cols; i++) for (let j = 0; j < rows; j++) g.add(box(0.64, 8.5, 0.64, MAT.gold, -(cols - 1) * pitch / 2 + i * pitch, 2.6, -(rows - 1) * pitch / 2 + j * pitch));
      break;
    }
    case 'box': g.add(box(L, H, W, MAT.ghost, 0, H / 2)); break;
    default: return null;
  }
  return g;
}
