// node scripts/i18n/apply-vetting.mjs <suggestions.json> [--dry-run]
// Merges what vetters did on the "BoardRipper Translations" artifact into the
// catalogs. Input: the artifact's `suggestions` collection as a JSON array of
// documents ({lang, key, action: "approve"|"edit", text, by, at, src, base,
// comment}) — the parent session exports it with the ArtifactData tool.
//   approve → state vetted (by, at), text unchanged
//   edit    → text replaced (placeholders must match), state vetted
// Skipped and reported: an unknown key, a language we do not have, a
// placeholder mismatch, an English that changed since the vetter saw it
// (src ≠ current hash — their judgement was about an older sentence), an
// approval whose base text is no longer the catalog's text.
import fs from 'node:fs';
import { readJson, writeJson, EN_PATH, catalogPath, statePath, hashOf, languages, placeholders } from './lib.mjs';

const [file] = process.argv.slice(2).filter(a => !a.startsWith('--'));
const dry = process.argv.includes('--dry-run');
if (!file) { console.error('usage: node scripts/i18n/apply-vetting.mjs <suggestions.json> [--dry-run]'); process.exit(2); }
const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
const docs = Array.isArray(raw) ? raw : Array.isArray(raw.documents) ? raw.documents : Object.values(raw);
const en = readJson(EN_PATH);
const langs = languages();
const perLang = {};
const skipped = [];
for (const d0 of docs) {
  const d = d0.data ?? d0;
  if (!d || !d.key || !d.lang) continue;
  if (!langs.includes(d.lang)) { skipped.push(`${d.lang}/${d.key}: unknown language`); continue; }
  if (!(d.key in en)) { skipped.push(`${d.lang}/${d.key}: key no longer in the code`); continue; }
  (perLang[d.lang] ??= []).push(d);
}
for (const lang of Object.keys(perLang)) {
  const cat = readJson(catalogPath(lang)); const st = readJson(statePath(lang));
  let approved = 0, edited = 0;
  for (const d of perLang[lang].sort((a, b) => String(a.at).localeCompare(String(b.at)))) {
    const h = hashOf(en[d.key]);
    if (d.src && d.src !== h) { skipped.push(`${lang}/${d.key}: English changed since ${d.by} looked (${d.src} → ${h})`); continue; }
    if (d.action === 'approve') {
      if (d.base !== undefined && d.base !== cat[d.key]) { skipped.push(`${lang}/${d.key}: ${d.by} approved "${d.base}" but the catalog now says "${cat[d.key]}"`); continue; }
      st[d.key] = { state: 'vetted', src: h, at: String(d.at).slice(0, 10), by: d.by || 'vetter' }; approved++;
    } else if (d.action === 'edit') {
      if (typeof d.text !== 'string' || !d.text.trim()) { skipped.push(`${lang}/${d.key}: empty edit`); continue; }
      if (placeholders(d.text).join(',') !== placeholders(en[d.key]).join(',')) { skipped.push(`${lang}/${d.key}: placeholders differ in ${d.by}'s edit`); continue; }
      cat[d.key] = d.text; st[d.key] = { state: 'vetted', src: h, at: String(d.at).slice(0, 10), by: d.by || 'vetter' }; edited++;
      if (d.comment) console.log(`  note on ${lang}/${d.key} from ${d.by}: ${d.comment}`);
    }
  }
  if (!dry) { writeJson(catalogPath(lang), cat); writeJson(statePath(lang), st); }
  console.log(`${lang}: ${approved} approved, ${edited} edited${dry ? ' (dry run, nothing written)' : ''}`);
}
if (skipped.length) console.log(`skipped ${skipped.length}:\n  ` + skipped.join('\n  '));
