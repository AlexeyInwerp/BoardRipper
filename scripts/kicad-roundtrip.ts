/** Parse a board, export it as KiCad, parse that again, compare.  npx vite-node ../../scripts/kicad-roundtrip.ts -- <file> [out.kicad_pcb] */
import { readFileSync, writeFileSync } from 'fs';
import { parseBoardFile } from '../src/frontend/src/parsers';
import { exportToKiCad } from '../src/frontend/src/editor/export-kicad';
import { applyEdits, ensureEditKeys } from '../src/frontend/src/editor/board-edit';
const [f, outPath] = process.argv.slice(2).filter(a => a !== '--');
const buf = readFileSync(f);
const ab = (b: Buffer) => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
const t0 = Date.now();
let a = await parseBoardFile(ab(buf), f.split('/').pop()!);
ensureEditKeys(a);
const big = a.parts.reduce((m, p) => (p.pins.length > m.pins.length ? p : m));
const net0 = big.pins.find(p => p.net && p.net !== 'GND')!.net;
a = applyEdits(a, [
  { op: 'renamePart', part: big.editKey!, to: 'U_TEST' },
  { op: 'renameNet', from: net0, to: '/TEST_NET' },
  { op: 'setPartMeta', part: big.editKey!, value: 'TESTVAL', note: 'a note' },
]);
const t1 = Date.now();
const text = exportToKiCad(a);
const t2 = Date.now();
if (outPath) writeFileSync(outPath, text);
const b = await parseBoardFile(ab(Buffer.from(text)), 'x.kicad_pcb');
const t3 = Date.now();
console.log(`edit ${t1 - t0}ms export ${t2 - t1}ms (${(text.length / 1e6).toFixed(1)} MB) reparse ${t3 - t2}ms`);
console.log('parts', a.parts.length, '→', b.parts.length, 'nets', a.nets.size, '→', b.nets.size, 'traces', a.traces?.length, '→', b.traces?.length, 'vias', a.vias?.length, '→', b.vias?.length, 'silk', a.silkscreen?.length, '→', b.silkscreen?.length);
console.log('layers', JSON.stringify(b.layerNames));
const byName = new Map(b.parts.map(p => [p.name, p]));
let maxD = 0, missing = 0, netMis = 0, nameMis = 0;
for (const p of a.parts) {
  const q = byName.get(p.name);
  if (!q) { missing++; continue; }
  for (const pin of p.pins) {
    const qp = q.pins.find(x => x.number === (pin.number || pin.name));
    if (!qp) { missing++; continue; }
    const yy = a.flipY ? -pin.position.y : pin.position.y;
    const d = Math.hypot(qp.position.x - pin.position.x, qp.position.y - yy); if (d > 1 && process.env.SHOW) console.log("drift", p.name, pin.number, d.toFixed(1), p.angleDeg, p.side, p.pins.filter(x => x.number === pin.number).length); maxD = Math.max(maxD, d);
    if ((qp.net || '') !== (pin.net || '')) netMis++;
    if ((qp.name || '') !== (pin.name || '')) nameMis++;
  }
}
const u = byName.get('U_TEST');
console.log('max pin drift mils', maxD.toFixed(3), 'missing', missing, 'netMismatch', netMis, 'pinNameMismatch', nameMis, 'U_TEST', u?.meta?.value, u?.meta?.note, 'net', b.nets.has('/TEST_NET'));
