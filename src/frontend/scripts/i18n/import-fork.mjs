// node scripts/i18n/import-fork.mjs [path to a clone of yueqihe/BoardRipper] [--overwrite-machine]
// Without a path, reads the seed copy in scripts/i18n/seed/zh-CN.yueqihe.json.
// Seeds zh-CN from the fork's dictionary (English text → Chinese). Our keys
// are matched by their English default, normalised the way the fork did:
// whitespace collapsed, {name} → {{0}}, {{1}}… in order of appearance. Every
// hit is written as state "machine" — the fork's sentences are machine
// output and nothing is vetted by import.
import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';
import { readJson, writeJson, EN_PATH, catalogPath, statePath, hashOf, today, placeholders } from './lib.mjs';

import { fileURLToPath } from 'node:url';
const [forkRoot] = process.argv.slice(2).filter(a => !a.startsWith('--'));
const overwriteMachine = process.argv.includes('--overwrite-machine');
// Default: the seed copy checked into scripts/i18n/seed/ (see its README).
const seedPath = path.join(path.dirname(fileURLToPath(import.meta.url)), 'seed', 'zh-CN.yueqihe.json');
const dictPath = forkRoot ? path.join(forkRoot, 'src/frontend/src/i18n/zh-CN.json') : seedPath;
const dict = readJson(dictPath, null);
if (!dict) { console.error(`no dictionary at ${dictPath}`); process.exit(2); }
let sha = 'c192dd3';
if (forkRoot) { try { sha = execSync('git rev-parse --short HEAD', { cwd: forkRoot, encoding: 'utf8' }).trim(); } catch { sha = 'unknown'; } }

const en = readJson(EN_PATH);
const cat = readJson(catalogPath('zh-CN'));
const st = readJson(statePath('zh-CN'));
let hits = 0, misses = 0, kept = 0;
for (const k of Object.keys(en)) {
  const src = en[k];
  if (/\{[A-Za-z_]+,\s*(plural|select)/.test(src)) { misses++; continue; }
  if (k in cat && !(overwriteMachine && st[k]?.state === 'machine')) { kept++; continue; }
  const names = [];
  const forkKey = src.replace(/\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (_, n) => {
    let i = names.indexOf(n);
    if (i < 0) { names.push(n); i = names.length - 1; }
    return `{{${i}}}`;
  }).replace(/\s+/g, ' ').trim();
  const zh = dict[forkKey];
  if (zh === undefined) { misses++; continue; }
  const text = zh.replace(/\{\{(\d+)\}\}/g, (m, i) => names[Number(i)] !== undefined ? `{${names[Number(i)]}}` : m);
  if (placeholders(text).join(',') !== placeholders(src).join(',')) { misses++; continue; }
  cat[k] = text;
  st[k] = { state: 'machine', src: hashOf(src), at: today(), by: `fork:yueqihe@${sha}` };
  hits++;
}
writeJson(catalogPath('zh-CN'), cat);
writeJson(statePath('zh-CN'), st);
console.log(`import-fork — ${hits} imported, ${kept} already present, ${misses} not in the fork`);
