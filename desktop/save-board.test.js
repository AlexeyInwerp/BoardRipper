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
const board = n => `(kicad_pcb (version 1) (generator "boardripper")\n(property "BoardRipper.copy" "abc ${n} e${n}")\n(property "BoardRipper.original" "820 \\"x\\".cad"))`;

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

test('the next version renames the file, a name of the user\'s own stays', async () => {
  const { dir, saver, asked, settings } = setup([]);
  const a = await saver.save({ text: board(1), name: '820-1 (edited) v1.kicad_pcb' });
  const again = (r, n, name) => saver.save({ text: board(n), name, path: r.path, size: r.size, modTime: r.modTime });
  const b = await again(a, 22, '820-1 (edited) v2.kicad_pcb');
  assert.strictEqual(b.name, '820-1 (edited) v2.kicad_pcb');
  assert.deepStrictEqual(fs.readdirSync(dir).filter(f => f.endsWith('.kicad_pcb')), [b.name]);
  assert.strictEqual(fs.readFileSync(b.path, 'utf8'), board(22));
  assert.deepStrictEqual(settings().savedBoards, [b.path]);
  // the name of the next one is taken: that file is left alone
  fs.writeFileSync(path.join(dir, '820-1 (edited) v3.kicad_pcb'), 'mine');
  const c = await again(b, 333, '820-1 (edited) v3.kicad_pcb');
  assert.strictEqual(c.path, b.path);
  assert.strictEqual(fs.readFileSync(path.join(dir, '820-1 (edited) v3.kicad_pcb'), 'utf8'), 'mine');
  // another board's name is not a version of this one
  assert.strictEqual((await again(c, 4444, 'other v4.kicad_pcb')).path, b.path);
  assert.strictEqual(asked.length, 1);
  // saved by an earlier version of the app, without a number
  const s2 = setup([]), o = await s2.saver.save({ text: board(1), name: 'k (edited).kicad_pcb' });
  assert.strictEqual((await s2.saver.save({ text: board(22), name: 'k (edited) v1.kicad_pcb', path: o.path, size: o.size, modTime: o.modTime })).name, 'k (edited) v1.kicad_pcb');
  const s3 = setup([]);
  s3.saver.env.ask = async () => path.join(s3.dir, 'for Sean.kicad_pcb');
  const u = await s3.saver.save({ text: board(1), name: 'k (edited) v1.kicad_pcb' });
  assert.strictEqual((await s3.saver.save({ text: board(22), name: 'for Sean v2.kicad_pcb', path: u.path, size: u.size, modTime: u.modTime })).name, 'for Sean.kicad_pcb');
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
  // saved by KiCad since: still that copy, no longer the content the stamp names
  const kicad = s => s.replace('"boardripper"', '"pcbnew"');
  fs.writeFileSync(f, kicad(board(3)));
  assert.strictEqual(sniffEdited(f).edited_copy, 'abc 3 e3~');
  fs.writeFileSync(f, kicad(board('3 e3 v2" "')));
  assert.strictEqual(sniffEdited(f).edited_copy, 'abc 3 e3~ v2');
  fs.writeFileSync(f, '(kicad_pcb (version 1))');
  assert.deepStrictEqual(sniffEdited(f), {});
  assert.deepStrictEqual(sniffEdited(path.join(dir, 'none.kicad_pcb')), {});
  assert.strictEqual(safeName('../..'), 'board (edited).kicad_pcb');
});
