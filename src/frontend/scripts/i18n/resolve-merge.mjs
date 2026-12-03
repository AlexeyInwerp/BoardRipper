// node scripts/i18n/resolve-merge.mjs
// Resolves a git merge conflict in the catalog files without hand-editing JSON.
// Two branches that both add interface text conflict in en.json, en.notes.json,
// <lang>.json and <lang>.state.json on every merge; the right resolution is
// not "ours" or "theirs" but the union, and en.json is generated anyway:
//   1. for every conflicted locale file, read both sides from the index
//      (:2: ours, :3: theirs) and write the union — a key present on both sides
//      with different text takes the side whose state is `vetted`, else the
//      side with the newer `at`, else ours;
//   2. run i18n:extract so en.json / en.notes.json match the merged code;
//   3. `git add` the files; the caller runs i18n:check (holes left by code
//      that only one side has are what fill is for) and finishes the merge.
// Code conflicts (a .tsx both sides edited) are still resolved by hand first.
import { execSync } from 'node:child_process';
import path from 'node:path';
import { LOCALES, readJson, writeJson, languages, FRONTEND } from './lib.mjs';

const sh = cmd => execSync(cmd, { cwd: FRONTEND, encoding: 'utf8' });
const conflicted = sh('git diff --name-only --diff-filter=U').split('\n').filter(Boolean)
  .map(p => path.resolve(sh('git rev-parse --show-toplevel').trim(), p))
  .filter(p => p.startsWith(LOCALES));
if (!conflicted.length) { console.log('resolve-merge — no conflicted catalog files'); process.exit(0); }

const side = (file, n) => {
  const rel = path.relative(sh('git rev-parse --show-toplevel').trim(), file);
  try { return JSON.parse(sh(`git show :${n}:${rel}`)); } catch { return {}; }
};
for (const file of conflicted) {
  const base = path.basename(file);
  const ours = side(file, 2), theirs = side(file, 3);
  const isState = base.endsWith('.state.json');
  const lang = base.replace(/\.state\.json$|\.json$/, '');
  const merged = { ...theirs, ...ours };
  if (isState) {
    for (const k of Object.keys(theirs)) {
      if (!(k in ours)) continue;
      const a = ours[k], b = theirs[k];
      if (a.state !== 'vetted' && b.state === 'vetted') merged[k] = b;
      else if (a.state === b.state && String(b.at) > String(a.at)) merged[k] = b;
    }
  } else if (lang !== 'en' && lang !== 'en.notes' && languages().includes(lang)) {
    // text files follow the state decision for the same key
    const stOurs = side(path.join(LOCALES, `${lang}.state.json`), 2), stTheirs = side(path.join(LOCALES, `${lang}.state.json`), 3);
    for (const k of Object.keys(theirs)) {
      if (!(k in ours) || ours[k] === theirs[k]) continue;
      const a = stOurs[k], b = stTheirs[k];
      const takeTheirs = (a?.state !== 'vetted' && b?.state === 'vetted') || (a?.state === b?.state && String(b?.at) > String(a?.at));
      if (takeTheirs) merged[k] = theirs[k];
    }
  }
  writeJson(file, merged);
  console.log(`${base}: ours ${Object.keys(ours).length} + theirs ${Object.keys(theirs).length} → ${Object.keys(merged).length}`);
}
// en.json / en.notes.json are generated from the merged code
execSync('node scripts/i18n/extract.mjs', { cwd: FRONTEND, stdio: 'inherit' });
sh(`git add ${conflicted.map(f => JSON.stringify(f)).join(' ')}`);
console.log('resolve-merge — catalogs resolved and staged; now: npm run i18n:check (fill what the other side\'s code added), then finish the merge');
