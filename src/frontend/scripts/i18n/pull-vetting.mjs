// npm run i18n:pull-vetting [-- --langs de,zh-CN] [--dry-run] [--save file.json]
// Fetches what reviewers did on https://www.ripperdoc.de/boardripper/vet/ (the
// api.php export, one request per language, keys from
// ~/.config/boardripper/vet-keys.json) and hands it to apply-vetting.mjs:
// approve → vetted, edit → new text + vetted; stale or mismatched ones listed.
// --save keeps the raw export for the record (or for a later --dry-run).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { languages } from './lib.mjs';

const args = process.argv.slice(2);
const opt = (n, d) => { const i = args.indexOf(`--${n}`); return i >= 0 && args[i + 1] && !args[i + 1].startsWith('--') ? args[i + 1] : d; };
const base = opt('url', 'https://www.ripperdoc.de/boardripper/vet/api.php');
const langs = opt('langs', languages().join(',')).split(',').filter(Boolean);
const keysPath = path.join(os.homedir(), '.config', 'boardripper', 'vet-keys.json');
let keys = {};
try { keys = JSON.parse(fs.readFileSync(keysPath, 'utf8')); } catch { console.error(`no ${keysPath} — run scripts/i18n-vet-deploy.sh once`); process.exit(2); }

const all = [];
for (const lang of langs) {
  if (!keys[lang]) { console.error(`${lang}: no key`); continue; }
  const url = `${base}?op=export&lang=${encodeURIComponent(lang)}&key=${encodeURIComponent(keys[lang])}`;
  const r = await fetch(url);
  if (!r.ok) { console.error(`${lang}: HTTP ${r.status} ${await r.text()}`); continue; }
  const docs = await r.json();
  console.log(`${lang}: ${docs.length} suggestion(s)`);
  all.push(...docs);
}
const file = opt('save', path.join(os.tmpdir(), `vet-export-${Date.now()}.json`));
fs.writeFileSync(file, JSON.stringify(all, null, 2));
const here = path.dirname(fileURLToPath(import.meta.url));
const res = spawnSync(process.execPath, [path.join(here, 'apply-vetting.mjs'), file, ...(args.includes('--dry-run') ? ['--dry-run'] : [])], { stdio: 'inherit' });
if (!args.includes('--save')) fs.unlinkSync(file); else console.log(`export kept at ${file}`);
process.exit(res.status ?? 1);
