// npm run i18n:vet -- <lang> <key-or-glob…> [--by name]
// Marks translations as read and approved by a person: state "vetted", the
// current source hash, today, who. Only for text that exists. Read it first.
import { readJson, writeJson, EN_PATH, catalogPath, statePath, hashOf, today, glob2re, languages } from './lib.mjs';

const args = process.argv.slice(2);
const byIdx = args.indexOf('--by');
const by = byIdx >= 0 ? args[byIdx + 1] : (process.env.USER ?? 'maintainer');
const positional = args.filter((a, i) => !a.startsWith('--') && (byIdx < 0 || i !== byIdx + 1));
const [lang, ...patterns] = positional;
if (!lang || !languages().includes(lang) || patterns.length === 0) {
  console.error('usage: npm run i18n:vet -- <lang> <key-or-glob…> [--by name]');
  process.exit(2);
}
const en = readJson(EN_PATH);
const cat = readJson(catalogPath(lang));
const st = readJson(statePath(lang));
const res = patterns.map(glob2re);
let n = 0;
for (const k of Object.keys(cat)) {
  if (!(k in en) || !res.some(r => r.test(k))) continue;
  if (!cat[k].trim()) { console.error(`  skip ${k}: empty translation`); continue; }
  st[k] = { state: 'vetted', src: hashOf(en[k]), at: today(), by };
  n++;
}
writeJson(statePath(lang), st);
console.log(`i18n:vet — ${n} ${lang} translation(s) marked vetted by ${by}`);
