// Read a schematic PDF's drawing: the words with their positions, every line
// segment and every junction dot, one JSON per page. Input for
// schematic_nets.py.
//
//   node scripts/mcp/pdf-geometry.mjs <file.pdf> <from> <to> <outdir>
//
// Writes <outdir>/page-<n>.json: { page, width, height, words: [{s, x, y, w, h,
// cx, cy, rot}], segs: [[x1, y1, x2, y2, closed]], dots: [[cx, cy, d]] }.
// Coordinates are PDF points at scale 1 with the origin top-left (y down), the
// same frame as the MCP tool pdf_page_words. `closed` marks segments of a
// closed sub-path (symbol bodies, resistor boxes) — never wires. Dots are small
// closed curves: the junction marks that say two crossing lines connect.
// pdfjs-dist is taken from src/frontend/node_modules (npm install there first).
import fs from 'node:fs';
import path from 'node:path';

const pdfjs = await import(new URL('../../src/frontend/node_modules/pdfjs-dist/legacy/build/pdf.mjs', import.meta.url).href);

const [,, file, from, to, outdir] = process.argv;
if (!file || !from || !to || !outdir) {
  console.error('usage: node pdf-geometry.mjs <file.pdf> <fromPage> <toPage> <outdir>');
  process.exit(2);
}
fs.mkdirSync(outdir, { recursive: true });
const doc = await pdfjs.getDocument({ data: new Uint8Array(fs.readFileSync(file)) }).promise;
const OPS = pdfjs.OPS;
const mul = (m, n) => [m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1], m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3], m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5]];
const r2 = v => Math.round(v * 100) / 100;

for (let p = +from; p <= Math.min(+to, doc.numPages); p++) {
  const page = await doc.getPage(p);
  const vp = page.getViewport({ scale: 1 });

  // words, in the viewport frame (y down)
  const tc = await page.getTextContent();
  const words = [];
  for (const it of tc.items) {
    const s = (it.str ?? '').trim();
    if (!s) continue;
    const m = mul(vp.transform, it.transform);
    const h = Math.hypot(m[2], m[3]);
    const rot = Math.round(Math.atan2(m[1], m[0]) * 180 / Math.PI);
    const w = it.width * (h / Math.hypot(it.transform[2], it.transform[3]) || 1);
    // m[4], m[5] is the baseline start; the box centre sits half a height above
    const x = m[4], y = m[5];
    const cx = rot === 0 ? x + w / 2 : x, cy = rot === 0 ? y - h / 2 : y - w / 2;
    for (const part of s.split(/\s+/).length > 1 && rot === 0 ? splitWords(it.str, x, y, w, h) : [{ s, x, w }]) {
      words.push({ s: part.s, x: r2(part.x), y: r2(y), w: r2(part.w), h: r2(h), cx: r2(rot === 0 ? part.x + part.w / 2 : cx), cy: r2(cy), rot });
    }
  }

  // lines and dots from the operator list
  const ol = await page.getOperatorList();
  let ctm = vp.transform.slice();
  const stack = [], segs = [], dots = [];
  const tp = (x, y) => [ctm[0] * x + ctm[2] * y + ctm[4], ctm[1] * x + ctm[3] * y + ctm[5]];
  for (let i = 0; i < ol.fnArray.length; i++) {
    const fn = ol.fnArray[i], a = ol.argsArray[i];
    if (fn === OPS.save) stack.push(ctm.slice());
    else if (fn === OPS.restore) ctm = stack.pop() || ctm;
    else if (fn === OPS.transform) ctm = mul(ctm, a);
    else if (fn === OPS.constructPath) {
      if (typeof a[0] !== 'number') continue;   // pdf.js ≥ 5 path format only
      const d = a[1]?.[0];
      if (!d) continue;
      let k = 0, cur = null, start = null, sub = segs.length;
      const curvePts = [];
      while (k < d.length) {
        const c = d[k++];
        if (c === 0) { cur = tp(d[k], d[k + 1]); start = cur; k += 2; sub = segs.length; }
        else if (c === 1) { const n = tp(d[k], d[k + 1]); k += 2; if (cur) segs.push([...cur, ...n, 0]); cur = n; }
        else if (c === 2) { const n = tp(d[k + 4], d[k + 5]); k += 6; cur = n; curvePts.push(n); }
        else if (c === 3) { const n = tp(d[k + 2], d[k + 3]); k += 4; cur = n; curvePts.push(n); }
        else if (c === 4) { if (cur && start) segs.push([...cur, ...start, 0]); for (let j = sub; j < segs.length; j++) segs[j][4] = 1; cur = start; }
        else break;
      }
      if (curvePts.length >= 4) {
        const xs = curvePts.map(q => q[0]), ys = curvePts.map(q => q[1]);
        const w = Math.max(...xs) - Math.min(...xs), h = Math.max(...ys) - Math.min(...ys);
        if (w > 0.2 && w < 2 && h < 2) dots.push([r2((Math.max(...xs) + Math.min(...xs)) / 2), r2((Math.max(...ys) + Math.min(...ys)) / 2), r2(w)]);
      }
    }
  }
  const out = { page: p, width: r2(vp.width), height: r2(vp.height), words, segs: segs.map(s => [...s.slice(0, 4).map(r2), s[4]]), dots };
  fs.writeFileSync(path.join(outdir, `page-${p}.json`), JSON.stringify(out));
  console.log(`page ${p}: ${words.length} words, ${segs.length} segments, ${dots.length} dots`);
}

// One text item can hold several words; give each its share of the width.
function splitWords(str, x, y, w, h) {
  const out = [];
  const n = str.length || 1;
  const re = /\S+/g;
  let m;
  while ((m = re.exec(str))) out.push({ s: m[0], x: x + w * m.index / n, w: w * m[0].length / n });
  return out;
}
