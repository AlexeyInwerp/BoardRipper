// npm run i18n:extract — regenerate locales/en.json from the t()/msg() calls in the code.
//   --check   exit 1 when the committed en.json differs (CI, i18n:check)
import { scanMessages, englishFromScan, notesFromScan, readJson, writeJson, EN_PATH, NOTES_PATH } from './lib.mjs';

const check = process.argv.includes('--check');
const { messages, errors } = scanMessages();
if (errors.length) {
  console.error(`i18n:extract — ${errors.length} problem(s):\n  ` + errors.join('\n  '));
  process.exit(1);
}
const fresh = englishFromScan(messages);
if (check) {
  const cur = readJson(EN_PATH);
  const added = Object.keys(fresh).filter(k => !(k in cur));
  const removed = Object.keys(cur).filter(k => !(k in fresh));
  const changed = Object.keys(fresh).filter(k => k in cur && cur[k] !== fresh[k]);
  if (added.length || removed.length || changed.length) {
    console.error(`i18n:extract --check — en.json is out of date (run npm run i18n:extract): +${added.length} −${removed.length} ~${changed.length}`);
    for (const k of added.slice(0, 10)) console.error(`  + ${k}`);
    for (const k of removed.slice(0, 10)) console.error(`  − ${k}`);
    for (const k of changed.slice(0, 10)) console.error(`  ~ ${k}`);
    process.exit(1);
  }
  const notes = notesFromScan(messages);
  if (JSON.stringify(notes) !== JSON.stringify(readJson(NOTES_PATH))) { console.error('i18n:extract --check — en.notes.json is out of date (run npm run i18n:extract)'); process.exit(1); }
  console.log(`i18n:extract --check — en.json is current (${Object.keys(fresh).length} keys)`);
} else {
  writeJson(EN_PATH, fresh);
  const notes = notesFromScan(messages);
  writeJson(NOTES_PATH, notes);
  console.log(`i18n:extract — ${Object.keys(fresh).length} keys → src/i18n/locales/en.json (${Object.keys(notes).length} translator notes)`);
}
