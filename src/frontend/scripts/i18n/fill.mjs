// npm run i18n:fill [-- --langs de,zh-CN,ru] [--engine anthropic|deepseek|manual] [--from file.json]
//                    [--model m] [--batch 40] [--dry-run] [--by name]
// Machine-translates every key that is missing in a language, and re-drafts
// machine translations whose English changed. Writes state "machine". A
// vetted translation is never overwritten: when its English changed it is
// listed here and left for the vetter (npm run i18n:report -- <lang> --list).
//
// Engines: anthropic (ANTHROPIC_API_KEY), deepseek (DEEPSEEK_API_KEY) — from
// the environment or ~/.config/boardripper/release.env — or manual, which
// takes translations from --from <file.json> ({ key: text }) for one language.
import fs from 'node:fs';
import { readJson, writeJson, EN_PATH, catalogPath, statePath, hashOf, today, languages, placeholders, secret, GLOSSARY_PATH } from './lib.mjs';

const args = process.argv.slice(2);
const opt = (name, dflt) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : dflt; };
const dryRun = args.includes('--dry-run');
const langs = (opt('langs', languages().join(','))).split(',').filter(Boolean);
const batchSize = Number(opt('batch', 40));
let engine = opt('engine', null);
const from = opt('from', null);
const by = opt('by', null);
if (!engine) engine = from ? 'manual' : secret('ANTHROPIC_API_KEY') ? 'anthropic' : secret('DEEPSEEK_API_KEY') ? 'deepseek' : null;
if (!engine) { console.error('i18n:fill — no engine: set ANTHROPIC_API_KEY or DEEPSEEK_API_KEY, or use --engine manual --from file.json'); process.exit(2); }
if (engine === 'manual' && (!from || langs.length !== 1)) { console.error('i18n:fill — manual needs --from <file.json> and exactly one --langs'); process.exit(2); }

const LANG_NAMES = { de: 'German', 'zh-CN': 'Simplified Chinese', ru: 'Russian' };
const PLURALS = { de: 'one, other', 'zh-CN': 'other only', ru: 'one, few, many, other' };
const en = readJson(EN_PATH);
const glossary = fs.existsSync(GLOSSARY_PATH) ? fs.readFileSync(GLOSSARY_PATH, 'utf8') : '';

function systemPrompt(lang) {
  return `You translate the interface of BoardRipper, a PCB boardview and schematic viewer used by board-level repair technicians, from English into ${LANG_NAMES[lang] ?? lang}.

Rules:
- Terse interface wording, as in a native application for that language. Buttons and labels stay short. Sentences stay sentences.
- Keep every {placeholder} exactly as written. ICU syntax: {n, plural, …} keeps the SAME argument name; use the categories this language needs (${PLURALS[lang] ?? 'per CLDR'}); "#" is the number. {x, select, …} keeps its option keys in English, only the texts inside change.
- Never translate: file names, part references (U1, C203), net names (PP3V3_S0), format names (BVR, XZZ, KiCad, Allegro), product names (BoardRipper, Docker, PDF), keyboard key names written as symbols (⌘ ⌥ ⇧), units (mil, mV, Ω, px, %).
- The key path tells you where the text appears (settings, ribbon, toast, library…). "label" is a short caption, "hint"/"title" a tooltip sentence.
- Follow the glossary below exactly.
- Answer with a JSON array only: [{"key": "...", "text": "..."}], one entry per input key, no commentary.

Glossary:
${glossary}`;
}

async function callAnthropic(system, user, model) {
  const key = secret('ANTHROPIC_API_KEY');
  const res = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-api-key': key, 'anthropic-version': '2023-06-01' },
    body: JSON.stringify({ model, max_tokens: 8000, system, messages: [{ role: 'user', content: user }] }),
  });
  if (!res.ok) throw new Error(`anthropic ${res.status}: ${await res.text()}`);
  const data = await res.json();
  return data.content.map(c => c.text ?? '').join('');
}

async function callDeepseek(system, user, model) {
  const key = secret('DEEPSEEK_API_KEY');
  const res = await fetch('https://api.deepseek.com/chat/completions', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
    body: JSON.stringify({ model, messages: [{ role: 'system', content: system }, { role: 'user', content: user }], temperature: 0.2 }),
  });
  if (!res.ok) throw new Error(`deepseek ${res.status}: ${await res.text()}`);
  const data = await res.json();
  return data.choices[0].message.content;
}

function parseArray(text) {
  const a = text.indexOf('['), b = text.lastIndexOf(']');
  if (a < 0 || b < a) throw new Error('no JSON array in the answer');
  return JSON.parse(text.slice(a, b + 1));
}

const model = opt('model', engine === 'deepseek' ? 'deepseek-chat' : 'claude-sonnet-5-5');
const stamp = engine === 'manual' ? `manual:${by ?? 'unknown'}` : `${engine}:${model}`;

for (const lang of langs) {
  const cat = readJson(catalogPath(lang));
  const st = readJson(statePath(lang));
  const todo = [];
  const vettedStale = [];
  for (const k of Object.keys(en)) {
    const h = hashOf(en[k]);
    if (!(k in cat)) { todo.push(k); continue; }
    const s = st[k];
    if (!s || s.src !== h) {
      if (s?.state === 'vetted') vettedStale.push(k);
      else todo.push(k);
    }
  }
  if (vettedStale.length) console.log(`${lang}: ${vettedStale.length} vetted translation(s) whose English changed — left for the vetter: ${vettedStale.slice(0, 8).join(', ')}${vettedStale.length > 8 ? ', …' : ''}`);
  if (!todo.length) { console.log(`${lang}: nothing to fill`); continue; }

  let got = {};
  if (engine === 'manual') {
    got = readJson(from, null);
    if (!got) { console.error(`cannot read ${from}`); process.exit(2); }
  } else {
    for (let i = 0; i < todo.length; i += batchSize) {
      const batch = todo.slice(i, i + batchSize).map(k => ({ key: k, en: en[k] }));
      const user = JSON.stringify(batch, null, 1);
      if (dryRun) { console.log(`--- ${lang} batch ${i / batchSize + 1} (${batch.length}) ---\n${user}`); continue; }
      const text = engine === 'anthropic' ? await callAnthropic(systemPrompt(lang), user, model) : await callDeepseek(systemPrompt(lang), user, model);
      for (const e of parseArray(text)) if (e && typeof e.key === 'string' && typeof e.text === 'string') got[e.key] = e.text;
      console.log(`${lang}: batch ${i / batchSize + 1} — ${Object.keys(got).length}/${todo.length}`);
    }
    if (dryRun) continue;
  }

  let written = 0;
  const skipped = [];
  for (const k of todo) {
    const text = got[k];
    if (typeof text !== 'string' || !text.trim()) { skipped.push(`${k} (no answer)`); continue; }
    if (placeholders(text).join(',') !== placeholders(en[k]).join(',')) { skipped.push(`${k} (placeholders {${placeholders(text)}} ≠ {${placeholders(en[k])}})`); continue; }
    cat[k] = text;
    st[k] = { state: 'machine', src: hashOf(en[k]), at: today(), by: stamp };
    written++;
  }
  writeJson(catalogPath(lang), cat);
  writeJson(statePath(lang), st);
  console.log(`${lang}: ${written} written as machine (${stamp})${skipped.length ? `, ${skipped.length} skipped:\n  ${skipped.join('\n  ')}` : ''}`);
}
