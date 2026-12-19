// node scripts/vram-catalog-import.mjs <VRAM-Decoder.html> [--check]
//
// Reads the catalog out of the stand-alone "VRAM marking decoder" page (the
// RipperDoc Werkstatt tool this feature was ported from) and writes
// src/tools/vram-catalog.json, the data behind Tools ▸ VRAM marking decoder.
//
// The page is read as text and its `<script id="catalog" type="application/json">`
// block is parsed as JSON. Nothing in it is executed. Every record is
// checked before anything is written; one bad record stops the import.
// `--check` validates and prints the summary without writing.
//
// What changes on the way in:
//   - width "x32" → 32
//   - a board example [name, url, rate] → { name, url, rate? }
//   - three sentences the page repeats in `note` become flags, so the app can
//     say them in the user's language: es (engineering sample), specialty
//     (specialty grade), crossRef (secondary cross-reference only)
//   - links must be https, without a user name in them
//
// What it refuses, because the app would show it wrongly or not at all: two
// records that mean the same marking once case and punctuation are ignored
// (the search keeps only one of them), a marking or part with spaces around
// it, a voltage that is not a plain number, a board example or a faster grade
// listed twice.
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.resolve(HERE, '../src/tools/vram-catalog.json');

const args = process.argv.slice(2);
const checkOnly = args.includes('--check');
const file = args.find(a => !a.startsWith('--'));
if (!file) { console.error('usage: node scripts/vram-catalog-import.mjs <VRAM-Decoder.html> [--check]'); process.exit(2); }

const VENDORS = ['Micron', 'Samsung', 'SK hynix', 'Elpida', 'Qimonda'];
const GENS = ['GDDR7', 'GDDR6X', 'GDDR6', 'GDDR5X', 'GDDR5', 'GDDR4', 'GDDR3', 'DDR3'];
const NOTE_ES = 'Engineering sample. Confirm the final specification separately.';
const NOTE_SPECIALTY = 'Specialty grade. Retain the full application and revision suffix.';
const NOTE_CROSSREF = 'Secondary cross-reference only. Confirm the FBGA code with Micron.';
const KNOWN_KEYS = new Set(['vendor', 'code', 'part', 'gen', 'mb', 'rate', 'width', 'volts', 'source', 'note', 'boards', 'balls', 'es', 'verify', 'donors']);

const html = readFileSync(file, 'utf8');
const m = /<script id="catalog" type="application\/json">([\s\S]*?)<\/script>/.exec(html);
if (!m) { console.error(`${file}: no <script id="catalog" type="application/json"> block`); process.exit(1); }
let raw;
try { raw = JSON.parse(m[1]); } catch (err) { console.error(`${file}: the catalog is not valid JSON: ${err.message}`); process.exit(1); }
if (!Array.isArray(raw) || raw.length === 0) { console.error('the catalog is not a list of records'); process.exit(1); }

const problems = [];
const bad = (r, why) => problems.push(`${r?.code ?? '?'}: ${why}`);
// "https://micron.com@evil.example/…" is https and goes somewhere else: no user names in links.
const isHttps = u => { try { const url = new URL(u); return url.protocol === 'https:' && !url.username && !url.password; } catch { return false; } };
/** The app's own normalisation of a marking (tools/vram.ts ▸ normalizeMarking). */
const norm = v => String(v).toUpperCase().replace(/[^A-Z0-9?]/g, '');
const text = v => typeof v === 'string';

function takeSentence(note, sentence) {
  if (!note.includes(sentence)) return { note, found: false };
  return { note: note.replace(sentence, '').replace(/\s{2,}/g, ' ').trim(), found: true };
}

const out = [];
const codes = new Set();
/** Normalised marking or part number → the code of the record it belongs to. */
const owners = new Map();
for (const r of raw) {
  if (!r || typeof r !== 'object') { bad(r, 'not an object'); continue; }
  for (const k of Object.keys(r)) if (!KNOWN_KEYS.has(k)) bad(r, `unknown field "${k}" — teach the importer what it means`);
  if (!text(r.code) || !r.code.trim()) { bad(r, 'no code'); continue; }
  if (r.code !== r.code.trim()) bad(r, 'code has spaces around it');
  if (codes.has(r.code)) bad(r, 'code listed twice');
  codes.add(r.code);
  if (!VENDORS.includes(r.vendor)) bad(r, `unknown vendor "${r.vendor}"`);
  if (!GENS.includes(r.gen)) bad(r, `unknown memory type "${r.gen}"`);
  if (!text(r.part) || !r.part.trim()) { bad(r, 'no part number'); continue; }
  if (r.part !== r.part.trim()) bad(r, 'part number has spaces around it');
  // The search finds a record by its normalised marking and part number and
  // keeps one record per key: a second record under the same key could never
  // be found by typing it.
  for (const key of new Set([norm(r.code), norm(r.part)])) {
    const owner = owners.get(key);
    if (owner !== undefined && owner !== r.code) bad(r, `"${key}" is also the marking or part of ${owner} — only one of the two could be found`);
    owners.set(key, r.code);
  }
  if (!Number.isInteger(r.mb) || r.mb <= 0) bad(r, `capacity "${r.mb}" is not a positive whole number of MB`);
  if (typeof r.rate !== 'number' || !(r.rate > 0)) bad(r, `rate "${r.rate}" is not a positive number`);
  const width = /^x(16|32)$/.exec(r.width ?? '');
  if (!width) bad(r, `width "${r.width}" is not x16 or x32`);
  if (!text(r.volts) || (r.volts !== '' && !(/^\d+(\.\d+)?$/.test(r.volts) && Number(r.volts) > 0))) bad(r, `volts "${r.volts}" is neither empty nor a plain number`);
  if (!(r.balls === null || (Number.isInteger(r.balls) && r.balls > 0))) bad(r, `balls "${r.balls}" is neither null nor a count`);
  if (!isHttps(r.source)) bad(r, `source is not an https link: ${r.source}`);
  if (!text(r.note)) { bad(r, 'note is not text'); continue; }
  if (!Array.isArray(r.boards)) { bad(r, 'boards is not a list'); continue; }

  const boards = [];
  const boardKeys = new Set();
  for (const b of r.boards) {
    if (!Array.isArray(b) || b.length !== 3 || !text(b[0]) || !b[0].trim() || !text(b[2])) { bad(r, `board example is not [name, url, rate]: ${JSON.stringify(b)}`); continue; }
    if (!isHttps(b[1])) { bad(r, `board link is not https: ${b[1]}`); continue; }
    if (b[2] !== '' && !(/^\d+(\.\d+)?$/.test(b[2]) && Number(b[2]) > 0)) bad(r, `board rate "${b[2]}" is neither empty nor a plain number`);
    const boardKey = `${b[0]}\n${b[1]}`;
    if (boardKeys.has(boardKey)) { bad(r, `board example listed twice: ${b[0]}`); continue; }
    boardKeys.add(boardKey);
    boards.push(b[2] ? { name: b[0], url: b[1], rate: b[2] } : { name: b[0], url: b[1] });
  }

  let note = r.note ?? '';
  const es = takeSentence(note, NOTE_ES); note = es.note;
  const specialty = takeSentence(note, NOTE_SPECIALTY); note = specialty.note;
  const crossRef = takeSentence(note, NOTE_CROSSREF); note = crossRef.note;
  // The flag and the sentence must agree, or the app would say something the
  // page does not (or stay silent where the page speaks).
  if (!!r.es !== es.found) bad(r, `es flag (${!!r.es}) and the engineering-sample note (${es.found}) disagree`);
  if (crossRef.found && !r.verify) bad(r, 'cross-reference note without the verify flag');
  // A sentence written twice would be said once by its flag and once more in the note.
  for (const sentence of [NOTE_ES, NOTE_SPECIALTY, NOTE_CROSSREF]) if (note.includes(sentence)) bad(r, `the note repeats "${sentence.slice(0, 24)}…"`);

  const rec = {
    vendor: r.vendor, code: r.code, part: r.part, gen: r.gen, mb: r.mb, rate: r.rate,
    width: width ? Number(width[1]) : 0, volts: r.volts, balls: r.balls,
    source: r.source, note,
  };
  if (r.es) rec.es = true;
  if (specialty.found) rec.specialty = true;
  if (r.verify) rec.verify = true;
  if (crossRef.found) rec.crossRef = true;
  if (r.donors !== undefined) {
    if (!Array.isArray(r.donors) || r.donors.length === 0 || !r.donors.every(text)) bad(r, 'donors is not a list of codes');
    else if (new Set(r.donors).size !== r.donors.length) bad(r, 'a faster grade is listed twice');
    else if (r.donors.includes(r.code)) bad(r, 'a part cannot be its own faster grade');
    else rec.donors = r.donors;
  }
  rec.boards = boards;
  out.push(rec);
}
// A faster grade the page points at has to be in the catalog: the app makes
// it a link.
for (const r of out) for (const d of r.donors ?? []) if (!codes.has(d)) bad(r, `faster grade "${d}" is not in the catalog`);

if (problems.length) {
  console.error(`vram-catalog-import — ${problems.length} problem(s), nothing written:`);
  for (const p of problems) console.error('  ' + p);
  process.exit(1);
}

const count = pred => out.filter(pred).length;
const boardsTotal = out.reduce((n, r) => n + r.boards.length, 0);
console.log(`${out.length} codes (${count(r => r.es)} engineering samples) · ${new Set(out.map(r => r.vendor)).size} manufacturers · ${boardsTotal} board examples`);
console.log(`flags: specialty ${count(r => r.specialty)}, verify ${count(r => r.verify)}, crossRef ${count(r => r.crossRef)}, faster grades ${count(r => r.donors)}; notes left ${count(r => r.note)}`);
if (checkOnly) process.exit(0);

// One record per line: a re-import shows up in git as the lines that changed.
writeFileSync(OUT, '[\n' + out.map(r => JSON.stringify(r)).join(',\n') + '\n]\n');
console.log(`written: ${path.relative(process.cwd(), OUT)}`);
