// node scripts/chip-codes-import.mjs --amd <processors.html> --intel-pch <marking.html> [--intel-pch …]
//      --wiki-chipsets <List_of_Intel_chipsets.wiki> --wiki-rev <revision id> [--check]
//
// Builds src/tools/chip-codes-catalog.json, the data behind Tools ▸ CPU and
// chipset code decoder: the code printed on a processor or chipset → what
// the part is. Every record names where it comes from, and whether that is
// the manufacturer or a secondary source.
//
// Sources (saved by hand, read here as text — nothing in them is executed):
//
//   --amd            AMD's processor specification table, one page:
//                    https://www.amd.com/en/products/specifications/processors.html
//                    It embeds the whole table as JSON in an attribute. Gives
//                    the "Product ID Tray" (the order code printed on the
//                    chip), name, codename, cores, clocks, power, socket.
//   --intel-pch      The "Marking" page of an Intel chipset specification
//                    update on Intel's design-document site (edc.intel.com):
//                    a table "PCH Stepping | Top Marking (S-Spec) | Notes".
//                    Read so far: 600 series (doc 681906), 700 (743621),
//                    800 (832375). Their URLs are in SOURCES below.
//   --wiki-chipsets  Wikitext of Wikipedia's "List of Intel chipsets"
//                    (…/w/index.php?title=List_of_Intel_chipsets&action=raw),
//                    with --wiki-rev its revision id. SECONDARY: used only
//                    for the 300–500 series, whose Intel documents could not
//                    be obtained, and every such record is marked so. The
//                    rows it shares with Intel's tables must agree with them
//                    or the import stops.
//
// NOT here: Intel processor S-Spec codes. Intel publishes them only on its
// product pages (ARK), which refuse automated reading, and its processor
// specification updates no longer list them (checked: 10th, 11th, 12th,
// 13th/14th generation). The agreed source is cpu-world.com (2026-12-20),
// to be marked secondary. It refuses automated requests as well (403 on the
// first page: "we deny access to automated requests … or scrap the content
// of our site"), so its pages have to be saved by hand in a browser. There
// is no reader for them yet: it has to be written against a saved page.
//
// AMD scope: Zen and later (Ryzen, Threadripper, and the Athlons built on
// Zen). Older lines are left out, as agreed ("from the 8th-generation era").
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.resolve(HERE, '../src/tools/chip-codes-catalog.json');

const AMD_TABLE_URL = 'https://www.amd.com/en/products/specifications/processors.html';
const WIKI_TITLE = 'List_of_Intel_chipsets';

// ── arguments ──
const argv = process.argv.slice(2);
const checkOnly = argv.includes('--check');
const many = name => argv.flatMap((a, i) => (a === name && argv[i + 1] ? [argv[i + 1]] : []));
const one = name => many(name)[0] ?? null;
const amdFile = one('--amd');
const pchFiles = many('--intel-pch');
const wikiFile = one('--wiki-chipsets');
const wikiRev = one('--wiki-rev');
if (!amdFile || pchFiles.length === 0) {
  console.error('usage: node scripts/chip-codes-import.mjs --amd <processors.html> --intel-pch <marking.html> [--intel-pch …] [--wiki-chipsets <file.wiki> --wiki-rev <id>] [--check]');
  process.exit(2);
}
if (wikiFile && !/^\d+$/.test(wikiRev ?? '')) { console.error('--wiki-chipsets needs --wiki-rev <revision id>: a secondary source is cited by the exact revision that was read'); process.exit(2); }

const problems = [];
const notes = [];
const bad = why => problems.push(why);

const unescapeHtml = s => s
  .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
  .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
  .replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&nbsp;/g, ' ').replace(/&reg;/g, '®').replace(/&trade;/g, '™').replace(/&amp;/g, '&');
const plain = s => unescapeHtml(String(s).replace(/<[^>]+>/g, '')).replace(/[​ ]/g, ' ').replace(/\s+/g, ' ').trim();
/** "AMD Ryzen™ 5 3500U" → "Ryzen 5 3500U": marks and the maker's own name are not part of the model. */
const modelName = s => plain(s).replace(/[™®]/g, '').replace(/^AMD\s+/, '').replace(/\s+/g, ' ').trim();
const isHttps = u => { try { const url = new URL(u); return url.protocol === 'https:' && !url.username && !url.password; } catch { return false; } };

// ── AMD ──
/** Codenames of Zen-based parts outside the Ryzen families (the Athlons). */
const ZEN_CODENAMES = new Set(['Raven Ridge', 'Picasso', 'Dali', 'Pollock', 'Mendocino']);
const AMD_OPN = /\b(100-\d{9}|[A-Z]{2}[A-Z0-9]{9,12})\b/g;

function importAmd(file) {
  const html = readFileSync(file, 'utf8');
  // The table is one attribute value: {&#34;items&#34;:[…]} — the only one that holds product ids.
  const blobs = [...html.matchAll(/="(\{&#34;[^"]*)"/g)].map(m => m[1]).filter(v => v.includes('productIdTray'));
  if (blobs.length !== 1) { bad(`AMD: expected one embedded table, found ${blobs.length} — the page layout changed`); return []; }
  let items;
  try { items = JSON.parse(unescapeHtml(blobs[0])).items; } catch (err) { bad(`AMD: the embedded table is not JSON: ${err.message}`); return []; }
  if (!Array.isArray(items) || items.length < 300) { bad(`AMD: the embedded table has ${items?.length ?? 0} products — too few to be the whole table`); return []; }

  const value = el => {
    const v = el?.formatValue ?? el?.value;
    return v === undefined || v === null || v === '' ? [] : (Array.isArray(v) ? v : [v]).map(x => plain(x)).filter(Boolean);
  };
  const out = [];
  const skipped = [];
  let skippedOld = 0, noCode = 0;
  for (const it of items) {
    const el = it.elements ?? {};
    const name = modelName(value(el.name)[0] ?? it.title ?? '');
    const family = value(el.family)[0] ?? '';
    const codename = value(el.formerCodename)[0] ?? '';
    const zen = family.startsWith('Ryzen') || ZEN_CODENAMES.has(codename);
    if (!zen) { skippedOld++; continue; }
    if (!name) { bad(`AMD: a product without a name (${it.title})`); continue; }

    // "100-000001108 (FP7r2)", "FP7:100-000000546 FP7r2:\t100-000000562": the
    // order codes, each with the package AMD writes beside it, if any.
    const codes = [];
    for (const raw of value(el.productIdTray)) {
      // Whole tokens only: "1100-000001380" and "100-000001835C" are AMD's
      // own typing mistakes, and guessing the intended code would put a
      // marking in the catalog that no chip carries. Left out and reported.
      const found = [...raw.matchAll(AMD_OPN)].filter(m => !/[A-Z0-9]/.test(raw[m.index - 1] ?? '') && !/[A-Z0-9]/.test(raw[m.index + m[0].length] ?? ''));
      if (found.length === 0) { skipped.push(`${name}: "${raw}"`); continue; }
      for (const m of found) {
        const before = /(FP\d+(?:r\d)?|FL\d+|AM\d\+?)\s*:\s*$/.exec(raw.slice(0, m.index));
        const after = /^\s*\(\s*([A-Za-z0-9+ ]+?)\s*\)/.exec(raw.slice(m.index + m[0].length));
        const pkg = before?.[1] ?? after?.[1];
        if (!codes.some(c => c.code === m[1])) codes.push(pkg ? { code: m[1], pkg } : { code: m[1] });
      }
    }
    if (codes.length === 0) { noCode++; continue; }
    // What is printed on the retail box rather than on the chip: found by search, never shown as the marking.
    const aliases = [...value(el.productIdBoxed), ...value(el.productIdMpk)].flatMap(raw => [...raw.matchAll(/\b(100-\d{9}[A-Z0-9]*|[A-Z]{2}[A-Z0-9]{9,14})\b/g)].map(m => m[1]))
      .filter((a, i, all) => all.indexOf(a) === i && !codes.some(c => c.code === a));

    const num = k => { const v = value(el[k])[0]; const n = Number(v); return v !== undefined && Number.isFinite(n) && n > 0 ? n : undefined; };
    const ghz = k => { const v = value(el[k])[0]; const m = /([\d.]+)\s*GHz/.exec(v ?? ''); return m ? Number(m[1]) : undefined; };
    const page = it.productPages?.en;
    const rec = {
      kind: 'cpu', vendor: 'AMD', codes, name,
      family, series: value(el.series)[0], codename: codename || undefined,
      segments: value(el.formFactor),
      cores: num('numOfCpuCores'), threads: num('numOfThreads'),
      baseGHz: ghz('baseClock'), boostGHz: ghz('maxBoostClock'),
      tdpW: num('defaultTdp'), socket: value(el.cpuSocket).join(', ') || undefined,
      node: value(el.processorTechnologyForCpuCores)[0], launch: value(el.launchDate)[0],
      graphics: value(el.graphicsModel)[0]?.replace(/[™®]/g, ''),
      aliases: aliases.length ? aliases : undefined,
      source: page && isHttps(page) ? page : AMD_TABLE_URL,
      sourceKind: 'manufacturer',
    };
    for (const k of Object.keys(rec)) if (rec[k] === undefined || (Array.isArray(rec[k]) && rec[k].length === 0 && k !== 'codes')) delete rec[k];
    out.push(rec);
  }
  notes.push(`AMD: ${items.length} products in the table, ${out.length} taken (Zen and later, with an order code); ${skippedOld} older, ${noCode} without an order code`);
  if (skipped.length) notes.push(`AMD: ${skipped.length} order code(s) not in a valid form in AMD's table, left out:\n    ${skipped.join('\n    ')}`);
  return out;
}

// ── Intel chipsets, from Intel's specification updates ──
/** Where each document was read. Keyed by the document id shown on its page. */
const SOURCES = {
  681906: 'https://edc.intel.com/content/www/us/en/design/ipla/software-development-platforms/client/platforms/alder-lake-desktop/intel-600-series-chipset-family-platform-controller-hub-pch-specification-upd/009/marking/',
  743621: 'https://edc.intel.com/content/www/us/en/design/products-and-solutions/700-series-chipset-family-platform-controller-hub-pch-specification-upd/marking/',
  832375: 'https://edc.intel.com/content/www/us/en/design/products/platforms/details/arrow-lake-s/800-series-chipset-family-platform-controller-hub-pch-specification-upd/marking/',
};
const CHIPSET_NAME = /\b([A-Z]{1,3}\d{3}[A-Z]?)\b/;
/** "HM570" → "500 Series": the hundreds digit of an Intel chipset number is its series. */
const seriesOf = name => { const m = /(\d)\d\d/.exec(name); return m ? `${m[1]}00 Series` : undefined; };

function tableRows(html) {
  return [...html.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/g)]
    .map(r => [...r[1].matchAll(/<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/g)].map(c => plain(c[1])))
    .filter(cells => cells.length > 0);
}

function importIntelPch(file) {
  const html = readFileSync(file, 'utf8');
  const rows = tableRows(html);
  // "ID | Date | Version | Classification" then "743621 | 11/01/2025 | 007 006 … | Public"
  const meta = rows.find(r => /^\d{6}$/.test(r[0]) && /^\d{2}\/\d{2}\/\d{4}$/.test(r[1] ?? ''));
  if (!meta) { bad(`${file}: no document id and date row — not a specification-update page`); return []; }
  const [docId, date, versions] = meta;
  const rev = (versions ?? '').split(/\s+/)[0];
  const source = SOURCES[docId];
  if (!source) { bad(`${file}: document ${docId} has no address in SOURCES — add the page's URL to the importer`); return []; }
  const head = rows.findIndex(r => /stepping/i.test(r[0]) && /top marking/i.test(r[1] ?? ''));
  if (head < 0) { bad(`${file}: no "PCH Stepping | Top Marking" table`); return []; }
  const out = [];
  for (const [stepping, code, note] of rows.slice(head + 1)) {
    if (!/^S[A-Z0-9]{4}$/.test(code ?? '')) { bad(`${file}: "${code}" is not an S-Spec`); continue; }
    if (!/^[A-Z]\d$/.test(stepping)) bad(`${file} ${code}: stepping "${stepping}"`);
    // "Mobile Intel® Chipset HM770", "Desktop Intel® H810 Chipset", "Desktop Intel® IOTG Embedded Chipset R680E"
    const text = (note ?? '').replace(/[®™]/g, '');
    const name = CHIPSET_NAME.exec(text.replace(/\bIOTG\b/, ''))?.[1];
    if (!name) { bad(`${file} ${code}: no chipset name in "${note}"`); continue; }
    const segment = /embedded/i.test(text) ? 'Embedded' : (/^(.*?)\s*Intel\b/.exec(text)?.[1] || undefined);
    out.push({
      kind: 'pch', vendor: 'Intel', codes: [{ code }], name, series: seriesOf(name), segments: segment ? [segment] : undefined,
      stepping, source, sourceKind: 'manufacturer',
      sourceNote: `Intel specification update ${docId}, revision ${rev}, ${date}`,
    });
  }
  notes.push(`Intel ${docId} rev ${rev} (${date}): ${out.length} chipset codes`);
  return out;
}

// ── Intel chipsets, older series, from Wikipedia ──
function importWikiChipsets(file, rev) {
  const lines = readFileSync(file, 'utf8').split('\n');
  const source = `https://en.wikipedia.org/w/index.php?title=${WIKI_TITLE}&oldid=${rev}`;
  const out = [];
  let name = null;
  for (let i = 0; i < lines.length; i++) {
    const row = /^[|!]\s*(?:rowspan="?\d+"?\s*\|)?\s*'''\[?\[?([^\]|']+?)\]?\]?'''/.exec(lines[i]);
    if (row) { name = row[1].replace(/<[^>]+>/g, '').trim(); continue; }
    const m = /^\|\s*(S[A-Z0-9]{4})\b\s*(?:\(([A-Z]\d)\))?/.exec(lines[i]);
    if (!m || !name || !CHIPSET_NAME.test(name)) continue;
    const part = /^\|\s*([A-Z]{2}82[A-Z0-9]+)\b/.exec(lines[i + 1] ?? '')?.[1];
    const rec = { kind: 'pch', vendor: 'Intel', codes: [{ code: m[1] }], name, series: seriesOf(name), stepping: m[2], part, source, sourceKind: 'secondary', sourceNote: `Wikipedia, List of Intel chipsets, revision ${rev}` };
    for (const k of Object.keys(rec)) if (rec[k] === undefined) delete rec[k];
    out.push(rec);
  }
  return out;
}

// ── build ──
const amd = importAmd(amdFile);
const intel = pchFiles.flatMap(importIntelPch);
// A chipset can be in two documents (W790 is in the 600- and the 700-series one): once is enough, if they agree.
const pch = [];
for (const r of intel) {
  const have = pch.find(p => p.codes[0].code === r.codes[0].code);
  if (!have) { pch.push(r); continue; }
  if (have.name !== r.name || have.stepping !== r.stepping) bad(`Intel ${r.codes[0].code}: two documents disagree (${have.name} ${have.stepping} / ${r.name} ${r.stepping})`);
}

if (wikiFile) {
  const wiki = importWikiChipsets(wikiFile, wikiRev);
  // The cross-check that earns Wikipedia its place: every row it shares with
  // Intel's own tables has to say the same thing.
  let agree = 0;
  for (const w of wiki) {
    const official = pch.find(p => p.codes[0].code === w.codes[0].code);
    if (!official) continue;
    if (official.name !== w.name || (w.stepping && official.stepping !== w.stepping)) bad(`Wikipedia disagrees with Intel on ${w.codes[0].code}: ${w.name} ${w.stepping ?? ''} / Intel ${official.name} ${official.stepping}`);
    else agree++;
  }
  if (agree < 10) bad(`only ${agree} Wikipedia rows could be checked against Intel's tables — too few to trust the rest`);
  // Taken from Wikipedia: only the 300–500 series, and only codes Intel's tables do not already give.
  const taken = wiki.filter(w => /^[345]00 Series$/.test(w.series ?? '') && /^(H|B|Z|Q|W|HM|QM|WM|CM|RM)\d{3}E?$/.test(w.name) && !pch.some(p => p.codes[0].code === w.codes[0].code));
  pch.push(...taken);
  notes.push(`Wikipedia rev ${wikiRev}: ${agree} rows agree with Intel's tables; ${taken.length} rows of the 300–500 series taken as secondary`);
}

const all = [...pch, ...amd];
// One marking, one meaning — except where the maker itself lists a code for
// two models (AMD does: a rebrand keeps its order code). Those stay, and the
// tool shows both; a code shared across makers or kinds is an import error.
const owners = new Map();
for (const r of all) for (const c of r.codes) {
  const key = c.code.toUpperCase();
  const first = owners.get(key);
  if (first && (first.vendor !== r.vendor || first.kind !== r.kind)) bad(`${c.code} is listed for ${first.name} and ${r.name}`);
  if (!first) owners.set(key, r);
}
for (const r of all) {
  if (!isHttps(r.source)) bad(`${r.name}: source is not an https link`);
  if (!['manufacturer', 'secondary'].includes(r.sourceKind)) bad(`${r.name}: source kind`);
  for (const c of r.codes) if (c.code !== c.code.trim() || !/^[A-Z0-9-]+$/.test(c.code)) bad(`${r.name}: code "${c.code}"`);
}

if (problems.length) {
  console.error(`chip-codes-import — ${problems.length} problem(s), nothing written:`);
  for (const p of problems.slice(0, 40)) console.error('  ' + p);
  process.exit(1);
}
for (const n of notes) console.log(n);
const count = pred => all.filter(pred).length;
console.log(`${all.length} records: ${count(r => r.kind === 'cpu')} processors, ${count(r => r.kind === 'pch')} chipsets (${count(r => r.sourceKind === 'secondary')} from a secondary source); ${all.reduce((n, r) => n + r.codes.length, 0)} codes`);
if (checkOnly) process.exit(0);
writeFileSync(OUT, '[\n' + all.map(r => JSON.stringify(r)).join(',\n') + '\n]\n');
console.log(`written: ${path.relative(process.cwd(), OUT)}`);
