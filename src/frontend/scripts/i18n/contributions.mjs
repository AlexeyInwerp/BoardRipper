// npm run i18n:contributions                     list pending corrections sent from the app, every language
// npm run i18n:contributions -- --all            include accepted and rejected
// npm run i18n:contributions -- --accept id,id   take them into the catalogs (as vetted edits) and mark them accepted
// npm run i18n:contributions -- --reject id,id   mark them rejected (kept in the log, left out of the public counts)
//
// Reads https://www.ripperdoc.de/boardripper/vet/contribute.php with the maintainer key from
// ~/.config/boardripper/vet-keys.json. Accepting runs apply-vetting.mjs, so the same rules hold:
// placeholders must match and an English changed since the correction was sent is skipped.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { languages, readJson, EN_PATH, hashOf } from './lib.mjs';

const BASE = 'https://www.ripperdoc.de/boardripper/vet/contribute.php';
const args = process.argv.slice(2);
const opt = n => { const i = args.indexOf(`--${n}`); return i >= 0 ? (args[i + 1] ?? '') : null; };
const keys = JSON.parse(fs.readFileSync(path.join(os.homedir(), '.config/boardripper/vet-keys.json'), 'utf8'));
const mk = keys.maintainer;
if (!mk) { console.error('no maintainer key — run scripts/i18n-vet-deploy.sh once'); process.exit(2); }

const all = [];
for (const lang of languages()) {
  const r = await fetch(`${BASE}?op=list&lang=${encodeURIComponent(lang)}&key=${encodeURIComponent(mk)}`);
  const d = await r.json().catch(() => ({ ok: false, error: `HTTP ${r.status}` }));
  if (!d.ok) { console.error(`${lang}: ${d.error}`); continue; }
  all.push(...d.items);
}
const byId = new Map(all.map(c => [c.id, c]));
const setStatus = async (id, status) => {
  const r = await fetch(`${BASE}?op=status&key=${encodeURIComponent(mk)}`, { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: JSON.stringify({ id, status }) });
  const d = await r.json().catch(() => ({}));
  if (!d.ok) console.error(`${id}: could not mark ${status} (${d.error ?? r.status})`);
};

const ids = s => (s ?? '').split(',').map(x => x.trim()).filter(Boolean);
const accept = ids(opt('accept')), reject = ids(opt('reject'));
if (accept.length || reject.length) {
  for (const id of reject) { if (!byId.has(id)) { console.error(`unknown id ${id}`); continue; } await setStatus(id, 'rejected'); console.log(`rejected ${id}`); }
  if (accept.length) {
    const en = readJson(EN_PATH);
    const docs = accept.map(id => byId.get(id)).filter(Boolean).map(c => ({
      lang: c.lang, key: c.key, action: 'edit', text: c.text, by: c.by ? `${c.by} (app)` : 'app user', at: c.at,
      // the English the user saw: hash it, so an English changed since is skipped by apply-vetting
      src: hashOf(c.en ?? en[c.key] ?? ''), comment: '',
    }));
    const file = path.join(os.tmpdir(), `contrib-accept-${Date.now()}.json`);
    fs.writeFileSync(file, JSON.stringify(docs, null, 2));
    const here = path.dirname(fileURLToPath(import.meta.url));
    const res = spawnSync(process.execPath, [path.join(here, 'apply-vetting.mjs'), file], { stdio: 'inherit' });
    fs.unlinkSync(file);
    if (res.status === 0) for (const id of accept) if (byId.has(id)) await setStatus(id, 'accepted');
    console.log('then: npm run i18n:check, commit, release, scripts/i18n-vet-deploy.sh');
  }
  process.exit(0);
}

const show = all.filter(c => args.includes('--all') || c.status === 'pending');
if (!show.length) { console.log('no pending corrections'); process.exit(0); }
for (const c of show.sort((a, b) => String(a.at).localeCompare(String(b.at)))) {
  console.log(`\n[${c.id}] ${c.lang} ${c.key}  — ${c.by || 'anonymous'}, ${c.at.slice(0, 16).replace('T', ' ')}, ${c.build || '?'} ${c.version || ''}${c.status !== 'pending' ? `  (${c.status})` : ''}`);
  console.log(`   en:      ${c.en}`);
  console.log(`   now:     ${c.current}`);
  console.log(`   suggest: ${c.text}`);
}
console.log(`\n${show.length} shown. Accept: --accept id,id   Reject: --reject id,id`);
