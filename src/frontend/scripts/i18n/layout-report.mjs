// node scripts/i18n/layout-report.mjs — reads test-results/i18n-layout/<lang>.json
// (written by tests/i18n-layout-review.spec.ts) and prints, per language:
//   layout  — cut / overlapping text and too-long placeholders that English does not have
//   leaks   — English catalog text on screen where the language has its own text
// Some overlap hits are measurement noise (text inside a closed <details> or a
// scrolled list measured against the status bar); judge each against a screenshot.
import fs from 'node:fs';
import path from 'node:path';
import { FRONTEND, LOCALES, languages } from './lib.mjs';

const dir = path.join(FRONTEND, 'test-results', 'i18n-layout');
const read = f => JSON.parse(fs.readFileSync(f, 'utf8'));
if (!fs.existsSync(path.join(dir, 'en.json'))) { console.error('no results — run: npm run i18n:layout'); process.exit(2); }
const en = read(path.join(dir, 'en.json'));
const enCat = read(path.join(LOCALES, 'en.json'));
const shape = h => h.kind + '|' + h.id.replace(/#\d+/g, '');
const base = new Set(en.hits.map(shape));
let total = 0;
for (const lang of languages()) {
  const f = path.join(dir, `${lang}.json`);
  if (!fs.existsSync(f)) continue;
  const d = read(f);
  const cat = read(path.join(LOCALES, `${lang}.json`));
  const layout = new Map();
  for (const h of d.hits) { if (base.has(shape(h))) continue; const k = `${h.kind}|${h.id}|${h.text}`; if (!layout.has(k)) layout.set(k, h); }
  const enText = new Map();
  for (const [k, v] of Object.entries(enCat)) if (/[a-z]{3}/i.test(v) && cat[k] && cat[k] !== v) enText.set(v.trim(), k);
  const leaks = new Map();
  for (const s of d.seen) { const k = enText.get(s.text.trim()); if (k && !leaks.has(k)) leaks.set(k, s.where); }
  console.log(`\n== ${lang}: ${layout.size} layout, ${leaks.size} English`);
  for (const h of layout.values()) console.log(`  ${h.kind.padEnd(11)} ${String(h.over).padStart(4)}px  ${h.where.padEnd(22)} ${h.text.slice(0, 60)}\n${' '.repeat(20)}${h.id.slice(-110)}`);
  for (const [k, where] of leaks) console.log(`  english     ${where.padEnd(28)} ${k} = "${enCat[k]}"`);
  total += layout.size + leaks.size;
}
console.log(`\n${total} finding(s). Some English hits are words that are the same in both (a brand, "PDF"); some overlaps are measurement noise.`);
