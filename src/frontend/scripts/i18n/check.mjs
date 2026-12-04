// npm run i18n:check — the gate: code ↔ en.json ↔ every language ↔ its state.
// Fails on: extraction out of date, a bad call shape, a top-level t(), a .tsx
// that imports t without useT, a key missing in a language, an unused key, a
// placeholder mismatch, a key without a state entry. Does NOT fail on
// machine or stale translations — those are reported, and ship tagged.
import { scanMessages, englishFromScan, readJson, EN_PATH, languages, catalogPath, statePath, hashOf, placeholders } from './lib.mjs';

const problems = [];
const { messages, errors, componentFilesWithoutUseT, shadowedT } = scanMessages();
problems.push(...errors);
for (const f of componentFilesWithoutUseT) problems.push(`${f} imports t but never calls useT(): a component would not follow a language switch (or add "// i18n: t-outside-render")`);

for (const site of shadowedT) problems.push(`${site} declares another \`t\` in a file that binds t = useT() — it shadows the translator; rename it`);

// A `//` or `/* … */` written among JSX children is not a comment there, it is
// visible text — a translator note placed that way showed up in the 3D ribbon
// (2026-12-04). Every .tsx is parsed and such text nodes fail the check.
{
  const tsMod = (await import('typescript')).default;
  const fsMod = (await import('node:fs')).default;
  const pathMod = (await import('node:path')).default;
  const { listSourceFiles: lsf, FRONTEND: FE } = await import('./lib.mjs');
  for (const f of lsf()) {
    if (!f.endsWith('.tsx')) continue;
    const src = fsMod.readFileSync(f, 'utf8');
    if (!/\/\/|\/\*/.test(src)) continue;
    const sf = tsMod.createSourceFile(f, src, tsMod.ScriptTarget.Latest, true, tsMod.ScriptKind.TSX);
    const visit = node => {
      if (tsMod.isJsxText(node) && /(^|\s)(\/\/|\/\*)|i18n:/.test(node.text)) {
        problems.push(`${pathMod.relative(FE, f)}:${sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1} JSX text looks like a comment ("${node.text.trim().slice(0, 50)}") — it renders as visible text; write {/* … */}`);
      }
      tsMod.forEachChild(node, visit);
    };
    visit(sf);
  }
}

const fresh = englishFromScan(messages);
const en = readJson(EN_PATH);
const drift = Object.keys(fresh).filter(k => fresh[k] !== en[k]).length + Object.keys(en).filter(k => !(k in fresh)).length;
if (drift) problems.push(`en.json differs from the code in ${drift} key(s) — run npm run i18n:extract`);

const rows = [];
for (const lang of languages()) {
  const cat = readJson(catalogPath(lang));
  const st = readJson(statePath(lang));
  const missing = Object.keys(fresh).filter(k => !(k in cat));
  const unused = Object.keys(cat).filter(k => !(k in fresh));
  let stale = 0, machine = 0, vetted = 0;
  for (const k of Object.keys(cat)) {
    if (!(k in fresh)) continue;
    const a = placeholders(fresh[k]).join(','), b = placeholders(cat[k]).join(',');
    if (a !== b) problems.push(`${lang}: ${k} placeholders differ — en {${a}} vs ${lang} {${b}}`);
    const s = st[k];
    if (!s) { problems.push(`${lang}: ${k} has no state entry (fill or vet writes it)`); continue; }
    if (s.src !== hashOf(fresh[k])) stale++;
    if (s.state === 'vetted') vetted++; else machine++;
  }
  for (const k of missing.slice(0, 15)) problems.push(`${lang}: missing ${k}`);
  if (missing.length > 15) problems.push(`${lang}: … ${missing.length - 15} more missing — run npm run i18n:fill`);
  for (const k of unused) problems.push(`${lang}: ${k} is not in the code any more — remove it from ${lang}.json and ${lang}.state.json`);
  rows.push({ lang, keys: Object.keys(fresh).length, translated: Object.keys(cat).length - unused.length, missing: missing.length, stale, machine, vetted });
}

console.log('lang    keys  translated  missing  stale  machine  vetted');
for (const r of rows) console.log(`${r.lang.padEnd(6)} ${String(r.keys).padStart(5)}  ${String(r.translated).padStart(10)}  ${String(r.missing).padStart(7)}  ${String(r.stale).padStart(5)}  ${String(r.machine).padStart(7)}  ${String(r.vetted).padStart(6)}`);
if (problems.length) {
  console.error(`\ni18n:check — ${problems.length} problem(s):\n  ` + problems.join('\n  '));
  process.exit(1);
}
console.log('i18n:check — ok');
