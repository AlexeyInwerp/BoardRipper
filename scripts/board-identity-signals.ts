/**
 * Corpus survey: which content signals could identify a board or bind boards
 * to each other (same board in another delivery, same platform, same EC, same ODM).
 *
 *   cd src/frontend && npx vite-node ../../scripts/board-identity-signals.ts -- <dir|file> [...] > out.jsonl
 *
 * One JSON line per parsed board. Pure read; nothing is written to the repo.
 */
import { readFileSync, readdirSync, statSync } from 'fs';
import { join } from 'path';
import { parseBoardFile } from '../src/frontend/src/parsers';
import { estimatePart } from '../src/frontend/src/store/package-estimate';

const EXT = /\.(brd|bvr|pcb|cad|fz|tvw|bdv|kicad_pcb|pcbdoc|asc)$/i;
function walk(p: string, out: string[]) {
  const st = statSync(p);
  if (st.isDirectory()) { if (/3d-compare|archives/.test(p)) return; for (const n of readdirSync(p)) walk(join(p, n), out); }
  else if (EXT.test(p)) out.push(p);
}
const files: string[] = [];
for (const a of process.argv.slice(2).filter(a => a !== '--')) walk(a, files);

// Net-name vocabulary that tends to be ODM / platform / EC specific.
const NET_PREFIXES = ['EC_', 'KBC_', 'SMC_', 'PCH_', 'CPU_', 'PM_', 'SIO_', 'APU_', 'GPU_', 'H_', 'PP', '+3VALW', '+3VS', '+3V_S5', '+5VALW', '+5VS', 'VCC3', 'VCCRTC', 'RSMRST', 'SLP_S3', 'SLP_S4', 'DNBSWON', 'NBSWON', 'EC_ON', 'PWRBTN', 'AC_IN', 'ACIN', 'BATT', 'LID', 'MAINPWON', 'SUSP', 'SMBUS', 'PLT_RST', 'DDR', 'PCIE', 'EDP', 'LVDS', 'HDMI', 'USB'];
const EC_VALUE = /\b(IT8\d{3}|IT5\d{3}|KB9\d{3}|KB3\d{3}|NPCE\d{3}|NPCX\d{3}|MEC1\d{3}|MEC5\d{3}|ENE|ITE|NUVOTON|TPS65|RT8|SMC|T2|KBC|EC)\b/i;

const MIN_BGA = 100;
(async () => {
  for (const f of files) {
    const buf = readFileSync(f);
    let board: any;
    try { board = await parseBoardFile(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer, f); }
    catch (e: any) { console.log(JSON.stringify({ file: f, error: String(e?.message || e).slice(0, 120) })); continue; }
    const parts = board.parts as any[]; const netNames: string[] = board.nets instanceof Map ? [...board.nets.keys()] : Object.keys(board.nets ?? {});
    const pinCount = parts.reduce((s, p) => s + p.pins.length, 0);
    // outline bbox in mm
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const p of parts) for (const pin of p.pins) { const { x, y } = pin.position; if (x < minX) minX = x; if (x > maxX) maxX = x; if (y < minY) minY = y; if (y > maxY) maxY = y; }
    const sizeMm = isFinite(minX) ? [Math.round((maxX - minX) * 0.0254), Math.round((maxY - minY) * 0.0254)] : null;
    // big parts + package matches
    const big = parts.filter(p => p.pins.length >= MIN_BGA).sort((a, b) => b.pins.length - a.pins.length).slice(0, 8)
      .map(p => { let e: any = null; try { e = estimatePart(p, { usePackage: true }); } catch {} return { ref: p.name, pins: p.pins.length, pkg: e?.pkg ?? null, kind: e?.kind ?? null, family: e?.family ?? null, value: p.meta?.value ?? null, package: p.meta?.package ?? null }; });
    // EC candidates: 100–176-pin non-BGA, or value match, or part whose nets start with EC_/KBC_/SMC_
        const ecByNet = parts.filter(p => p.pins.length >= 48 && p.pins.length <= 256).map(p => {
      let ecNets = 0; for (const pin of p.pins) { const n = typeof pin.net === 'string' ? pin.net : ''; if (/^(EC_|KBC_|SMC_|EC[0-9A-Z]*_)/i.test(n) || /_EC\b|_EC_|KBC/i.test(n)) ecNets++; }
      return { ref: p.name, pins: p.pins.length, ecNets, value: p.meta?.value ?? null, package: p.meta?.package ?? null };
    }).filter(x => x.ecNets >= 8 || (x.value && EC_VALUE.test(x.value))).sort((a, b) => b.ecNets - a.ecNets).slice(0, 3);
    // net vocabulary
    const vocab: Record<string, number> = {};
    for (const n of netNames) { const nm = String(n || '').toUpperCase(); for (const pre of NET_PREFIXES) if (nm.startsWith(pre.toUpperCase())) { vocab[pre] = (vocab[pre] || 0) + 1; break; } }
    const valueFilled = parts.filter(p => p.meta?.value).length;
    const serialFilled = parts.filter(p => p.meta?.serial).length;
    const pkgFilled = parts.filter(p => p.meta?.package).length;
    // refdes prefix histogram (U/Q/J/C …) as a cheap fingerprint
    const refHist: Record<string, number> = {};
    for (const p of parts) { const m = /^[A-Z]+/.exec(p.name); const k = m ? m[0] : '?'; refHist[k] = (refHist[k] || 0) + 1; }
    console.log(JSON.stringify({
      file: f, format: board.format, parts: parts.length, pins: pinCount, nets: netNames.length, sizeMm,
      layers: board.layerNames?.length ?? 0, boards: board.boards?.length ?? 0,
      valueFilled, serialFilled, pkgFilled, netDescriptions: board.netDescriptions ? Object.keys(board.netDescriptions).length : 0,
      annotations: board.annotations?.tables?.length ?? 0, notes: board.annotations?.notes?.length ?? 0,
      big, ec: ecByNet, vocab, refHist,
    }));
  }
})();
