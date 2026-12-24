// Read a schematic PDF's drawing: the words with their positions, every line
// segment and every junction dot, one JSON per page. Input for
// schematic_nets.py.
//
//   node scripts/mcp/pdf-geometry.mjs <file.pdf> <from> <to> <outdir>
//
// Writes <outdir>/page-<n>.json, all in PDF points at scale 1 with the origin
// top-left (y down), the same frame as the MCP tool pdf_page_words:
//   words    [{s, x, y, w, h, cx, cy, rot}]
//   colours  ['#rrggbb', ...]; the shapes below name theirs by index
//   segs     [[x1, y1, x2, y2, closed, colour, width]]   stroked lines; `closed`
//            marks the sides of a closed shape (symbol bodies, resistor boxes),
//            which are never wires
//   rails    [[x1, y1, x2, y2, colour, width]]   thick lines drawn as a filled
//            shape with round ends, reduced to their centre line: this is how
//            Sony's drawings colour a supply. They are wires like the others
//   fills    [[colour, x1, y1, x2, y2, ...]]   other filled polygons
//   dots     [[cx, cy, d, colour]]   filled circles: the junction marks that say
//            two crossing lines connect
//   circles  [[cx, cy, d]]           stroked circles: check points, transistors
//   curves   [[x1, y1, x2, y2, minX, minY, maxX, maxY]]   other stroked arcs:
//            coils, connector bodies, the rounded ends of a bus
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
  const stack = [], segs = [], rails = [], fills = [], dots = [], circles = [], curves = [], colours = [];
  let gs = { stroke: '#000000', fill: '#000000', w: 1 };
  const col = c => { const i = colours.indexOf(c); return i >= 0 ? i : colours.push(c) - 1; };
  const rgb = a => typeof a[0] === 'string' ? a[0] : `#${a.slice(0, 3).map(v => Math.round(v).toString(16).padStart(2, '0')).join('')}`;
  const tp = (x, y) => [ctm[0] * x + ctm[2] * y + ctm[4], ctm[1] * x + ctm[3] * y + ctm[5]];
  for (let i = 0; i < ol.fnArray.length; i++) {
    const fn = ol.fnArray[i], a = ol.argsArray[i];
    if (fn === OPS.save) stack.push([ctm.slice(), { ...gs }]);
    else if (fn === OPS.restore) { const t = stack.pop(); if (t) [ctm, gs] = t; }
    else if (fn === OPS.transform) ctm = mul(ctm, a);
    else if (fn === OPS.setStrokeRGBColor) gs.stroke = rgb(a);
    else if (fn === OPS.setFillRGBColor) gs.fill = rgb(a);
    else if (fn === OPS.setLineWidth) gs.w = a[0];
    else if (fn === OPS.constructPath) {
      if (typeof a[0] !== 'number' || a[0] === OPS.endPath) continue;   // pdf.js ≥ 5 path format; clip paths draw nothing
      const d = a[1]?.[0];
      if (!d) continue;
      const filled = a[0] === OPS.fill || a[0] === OPS.eoFill;
      const ink = col(filled ? gs.fill : gs.stroke), width = r2(gs.w * Math.hypot(ctm[0], ctm[1]));
      // one sub-path at a time
      let k = 0, cur = null, sub = null;
      const flush = () => {
        if (!sub) return;
        const { pts, lines, arcs, closed } = sub;
        sub = null;
        const all = [...pts, ...arcs.flat()], xs = all.map(q => q[0]), ys = all.map(q => q[1]);
        const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
        const w = x1 - x0, h = y1 - y0;
        if (arcs.length >= 4 && !lines.length && w > 0.2 && Math.abs(w - h) < 0.15 * Math.max(w, h)) {
          if (filled) dots.push([r2((x0 + x1) / 2), r2((y0 + y1) / 2), r2(w), ink]);
          else circles.push([r2((x0 + x1) / 2), r2((y0 + y1) / 2), r2(w)]);
        } else if (filled && lines.length === 2 && arcs.length) {
          const [a, b] = lines;   // the two long sides, drawn in opposite directions
          rails.push([(a[0] + b[2]) / 2, (a[1] + b[3]) / 2, (a[2] + b[0]) / 2, (a[3] + b[1]) / 2].map(r2).concat(ink, r2(Math.min(w, h))));
        } else if (filled) {
          fills.push([ink, ...all.flat().map(r2)]);
        } else {
          for (const l of lines) segs.push([...l.map(r2), closed ? 1 : 0, ink, width]);
          for (const q of arcs) {
            const ax = q.map(v => v[0]), ay = q.map(v => v[1]);
            curves.push([...q[0], ...q[3], Math.min(...ax), Math.min(...ay), Math.max(...ax), Math.max(...ay)].map(r2));
          }
        }
      };
      while (k < d.length) {
        const c = d[k++];
        if (c === 0) { flush(); cur = tp(d[k], d[k + 1]); k += 2; sub = { pts: [cur], lines: [], arcs: [], closed: false }; }
        else if (!sub) break;
        else if (c === 1) { const n = tp(d[k], d[k + 1]); k += 2; sub.lines.push([...cur, ...n]); sub.pts.push(n); cur = n; }
        else if (c === 2) { const n = tp(d[k + 4], d[k + 5]); sub.arcs.push([cur, tp(d[k], d[k + 1]), tp(d[k + 2], d[k + 3]), n]); k += 6; cur = n; }
        else if (c === 3) { const q = tp(d[k], d[k + 1]), n = tp(d[k + 2], d[k + 3]); sub.arcs.push([cur, q, q, n]); k += 4; cur = n; }
        else if (c === 4) { const s0 = sub.pts[0]; if (Math.hypot(cur[0] - s0[0], cur[1] - s0[1]) > 0.005) sub.lines.push([...cur, ...s0]); sub.closed = true; cur = s0; }
        else break;
      }
      flush();
    }
  }
  const out = { page: p, width: r2(vp.width), height: r2(vp.height), colours, words, segs, rails, fills, dots, circles, curves };
  fs.writeFileSync(path.join(outdir, `page-${p}.json`), JSON.stringify(out));
  console.log(`page ${p}: ${words.length} words, ${segs.length} lines, ${rails.length} rails, ${fills.length} fills, ${dots.length} dots, ${circles.length} circles, ${curves.length} arcs, ${colours.length} colours`);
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
