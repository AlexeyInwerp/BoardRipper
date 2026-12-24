const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { BoardSaver, sniffEdited, safeName } = require('./save-board');

function setup(answers) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'save-board-'));
  let settings = { libraryPath: path.join(dir, 'lib'), mcpEnabled: true };
  fs.mkdirSync(path.join(dir, 'lib', 'apple'), { recursive: true });
  const asked = [];
  const saver = new BoardSaver({
    documents: dir, loadSettings: () => settings, saveSettings: s => { settings = s; },
    ask: async p => { asked.push(p); return answers.length ? answers.shift() : p; },
  });
  return { dir, saver, asked, settings: () => settings };
}
const board = n => `(kicad_pcb (version 1)\n(property "BoardRipper.copy" "abc ${n} e${n}")\n(property "BoardRipper.original" "820 \\"x\\".cad"))`;

test('asks beside the original, then writes the same file without asking', async () => {
  const { dir, saver, asked, settings } = setup([]);
  const a = await saver.save({ text: board(1), name: '820-1 (edited).kicad_pcb', beside: 'apple/820-1.cad' });
  assert.strictEqual(a.path, path.join(dir, 'lib', 'apple', '820-1 (edited).kicad_pcb'));
  assert.ok(a.inLibrary);
  assert.ok(settings().mcpEnabled, 'other settings stay');
  const b = await saver.save({ text: board(22), name: 'x', path: a.path, size: a.size, modTime: a.modTime });
  assert.strictEqual(b.path, a.path);
  assert.strictEqual(asked.length, 1);
  assert.strictEqual(fs.readFileSync(a.path, 'utf8'), board(22));
  assert.deepStrictEqual(fs.readdirSync(path.dirname(a.path)), ['820-1 (edited).kicad_pcb']);
});

test('asks again when the file changed, and for a path it never wrote', async () => {
  const { dir, saver, asked } = setup([]);
  const a = await saver.save({ text: board(1), name: 'a' });
  fs.writeFileSync(a.path, 'someone else was here');
  await saver.save({ text: board(2), name: 'a', path: a.path, size: a.size, modTime: a.modTime });
  assert.strictEqual(asked.length, 2);
  const other = path.join(dir, 'notes.kicad_pcb');
  fs.writeFileSync(other, 'x');
  const st = fs.statSync(other);
  await saver.save({ text: board(3), name: '../../b', path: other, size: st.size, modTime: Math.floor(st.mtimeMs) });
  assert.strictEqual(asked.length, 3);
  assert.strictEqual(path.basename(asked[2]), 'b.kicad_pcb');
  assert.strictEqual(fs.readFileSync(other, 'utf8'), 'x');
});

test('a cancelled dialog saves nothing; the ending is added', async () => {
  const { dir, saver, settings } = setup([null]);
  assert.strictEqual(await saver.save({ text: board(1), name: 'a' }), null);
  assert.strictEqual(settings().savedBoards, undefined);
  const s2 = setup([path.join(dir, 'named')]);
  assert.strictEqual((await s2.saver.save({ text: board(1), name: 'a' })).name, 'named.kicad_pcb');
  await assert.rejects(saver.save({ text: 'MZ…', name: 'a' }));
});

test('recognises an edited copy', () => {
  const { dir } = setup([]);
  const f = path.join(dir, 'c.kicad_pcb');
  fs.writeFileSync(f, board(3));
  assert.deepStrictEqual(sniffEdited(f), { edited_copy: 'abc 3 e3', edited_from: '820 "x".cad' });
  fs.writeFileSync(f, '(kicad_pcb (version 1))');
  assert.deepStrictEqual(sniffEdited(f), {});
  assert.deepStrictEqual(sniffEdited(path.join(dir, 'none.kicad_pcb')), {});
  assert.strictEqual(safeName('../..'), 'board (edited).kicad_pcb');
});
