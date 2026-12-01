// npm run i18n:report [lang|all] [--list] [--changelog] [--progress]
//   --list       the machine and stale entries with English and current text
//   --changelog  the "Translations:" line for CHANGELOG.md (new since the last release commit)
//   --progress   untranslated literal sites per file (the ESLint rule), top 20
import { execSync } from 'node:child_process';
import path from 'node:path';
import { readJson, EN_PATH, NOTES_PATH, languages, catalogPath, statePath, hashOf, FRONTEND } from './lib.mjs';

const args = process.argv.slice(2);
const want = args.find(a => !a.startsWith('--')) ?? 'all';
const langs = want === 'all' ? languages() : [want];
const en = readJson(EN_PATH);
const notes = readJson(NOTES_PATH);

if (args.includes('--progress')) {
  const { ESLint } = await import('eslint');
  const eslint = new ESLint({ cwd: FRONTEND, overrideConfig: { rules: { 'i18n/no-literal-text': 'warn' } } });
  const results = await eslint.lintFiles(['src/**/*.tsx', 'src/**/*.ts']);
  const perFile = results.map(r => [path.relative(FRONTEND, r.filePath), r.messages.filter(m => m.ruleId === 'i18n/no-literal-text').length]).filter(([, n]) => n > 0);
  perFile.sort((a, b) => b[1] - a[1]);
  const total = perFile.reduce((s, [, n]) => s + n, 0);
  console.log(`Untranslated literal text sites: ${total} in ${perFile.length} files`);
  for (const [f, n] of perFile.slice(0, 20)) console.log(`  ${String(n).padStart(4)}  ${f}`);
  process.exit(0);
}

if (args.includes('--changelog')) {
  let base = {};
  let since = '1970-01-01';
  try {
    const sha = execSync("git log --grep '^release:' -1 --format=%H", { cwd: FRONTEND, encoding: 'utf8' }).trim();
    if (sha) {
      since = execSync(`git show -s --format=%cs ${sha}`, { cwd: FRONTEND, encoding: 'utf8' }).trim();
      try { base = JSON.parse(execSync(`git show ${sha}:src/frontend/src/i18n/locales/en.json`, { cwd: FRONTEND, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })); } catch { base = {}; }
    }
  } catch { /* no git */ }
  const newKeys = Object.keys(en).filter(k => !(k in base));
  const parts = [];
  for (const lang of langs) {
    const st = readJson(statePath(lang));
    const cat = readJson(catalogPath(lang));
    const fresh = newKeys.filter(k => k in cat);
    const machine = fresh.filter(k => st[k]?.state !== 'vetted').length;
    const vetted = Object.keys(st).filter(k => st[k].state === 'vetted' && st[k].at > since).length;
    const bits = [];
    if (fresh.length) bits.push(`${fresh.length} new${machine ? ` (${machine} machine)` : ''}`);
    if (vetted) bits.push(`${vetted} vetted`);
    parts.push(`${lang} ${bits.length ? bits.join(', ') : '—'}`);
  }
  console.log(`Translations: ${parts.join(' · ')}`);
  process.exit(0);
}

for (const lang of langs) {
  const cat = readJson(catalogPath(lang));
  const st = readJson(statePath(lang));
  const rows = [];
  for (const k of Object.keys(en)) {
    if (!(k in cat)) { rows.push([k, 'missing']); continue; }
    const s = st[k];
    const stale = !s || s.src !== hashOf(en[k]);
    const state = s?.state ?? 'none';
    if (stale) rows.push([k, `stale (${state})`]);
    else if (state !== 'vetted') rows.push([k, state]);
  }
  const count = kind => rows.filter(r => r[1].startsWith(kind)).length;
  console.log(`${lang}: ${Object.keys(en).length} keys — ${count('missing')} missing, ${count('stale')} stale, ${count('machine')} machine, ${Object.keys(en).length - rows.length} vetted`);
  if (args.includes('--list')) {
    for (const [k, why] of rows) {
      console.log(`  [${why}] ${k}`);
      console.log(`      en: ${en[k]}`);
      if (notes[k]) console.log(`      note: ${notes[k]}`);
      if (k in cat) console.log(`      ${lang}: ${cat[k]}`);
    }
  }
}
