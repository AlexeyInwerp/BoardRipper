/**
 * Saving an edited board to a file on this computer.
 *
 * The first Save asks where, starting next to the original; after that Save
 * writes that file again — but only when it is a file this app wrote itself
 * (the list is kept in settings.json) and nobody changed it since. In every
 * other case the user is asked. The renderer can therefore never name a path
 * to write to: it can only ask for one the user chose.
 *
 * Each version of a copy has its number in the name ("… (edited) v3"), so that
 * file is renamed when the next one is written into it. A name the user typed
 * without a number stays as it is.
 */
const fs = require('node:fs');
const path = require('node:path');

const EXT = '.kicad_pcb';
const KEPT = 300;
/** Kept in step with EDITED_HEAD_BYTES in src/frontend/src/editor/edit-trail.ts. */
const HEAD_BYTES = 65536;

/** { edited_copy, edited_from } of a board saved by the editor, {} otherwise —
 *  the same marks `databank/edited.go` reads on a server. */
function sniffEdited(file) {
  if (!file.toLowerCase().endsWith(EXT)) return {};
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const buf = Buffer.alloc(HEAD_BYTES);
    const head = buf.toString('utf8', 0, fs.readSync(fd, buf, 0, HEAD_BYTES, 0));
    const c = /\(property\s+"BoardRipper\.copy"\s+"([^"\\]+)"/.exec(head);
    if (!c) return {};
    const o = /\(property\s+"BoardRipper\.original"\s+"((?:[^"\\]|\\.)*)"/.exec(head);
    // another program saved it since: not the content the stamp names (RESAVED in edit-trail.ts)
    const stamp = /\(generator\s+"boardripper"\)/.test(head) ? c[1] : c[1].replace(/( v\d+)?$/, '~$1');
    return { edited_copy: stamp, edited_from: (o ? o[1] : '').replace(/\\(.)/g, '$1') };
  } catch { return {}; } finally { if (fd !== undefined) fs.closeSync(fd); }
}

/** Through a file beside it, so a full disk or a crash leaves the old version. */
function writeWhole(file, text) {
  const tmp = path.join(path.dirname(file), `.${path.basename(file)}.${process.pid}-${Date.now()}.tmp`);
  try {
    fs.writeFileSync(tmp, text);
    fs.renameSync(tmp, file);
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch { /* never made */ }
    throw e;
  }
}

/** The name without version and ending — splitName in edit-trail.ts. */
const titleOf = name => {
  const stem = name.replace(/\.kicad_pcb$/i, ''), m = /^(.*\S) v\d{1,5}(?: ?\(\d+\))?$/.exec(stem);
  return m ? m[1] : stem;
};

/** Give a file just written the name of its version. The old name stays when
 *  it is the user's own, when the new one is taken, or when the rename fails
 *  (on Windows, while another program has the file open). */
function renameVersion(file, name) {
  const old = path.basename(file), to = path.join(path.dirname(file), safeName(name));
  const ours = titleOf(old) !== old.replace(/\.kicad_pcb$/i, '') || / \(edited(?: \d+)?\)\.kicad_pcb$/i.test(old);
  if (!ours || to === file || titleOf(path.basename(to)) !== titleOf(old) || fs.existsSync(to)) return file;
  try { fs.renameSync(file, to); return to; } catch { return file; }
}

const within = (dir, file) => {
  const rel = path.relative(path.resolve(dir), path.resolve(file));
  return !!rel && !rel.startsWith('..') && !path.isAbsolute(rel);
};

/** A file name and nothing else, whatever the renderer sends. */
function safeName(name) {
  const base = path.basename(String(name || '')).replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').replace(/\.kicad_pcb$/i, '').trim();
  return `${base.replace(/^\.+/, '') || 'board (edited)'}${EXT}`;
}

class BoardSaver {
  /** @param env { ask(defaultPath) → path|null, loadSettings, saveSettings, documents } */
  constructor(env) { this.env = env; }

  mayWriteAgain(req) {
    const known = this.env.loadSettings().savedBoards || [];
    if (typeof req.path !== 'string' || !known.includes(req.path)) return false;
    try {
      const st = fs.statSync(req.path);
      return st.size === req.size && Math.floor(st.mtimeMs) === req.modTime;
    } catch { return false; }
  }

  startFolder(req) {
    const s = this.env.loadSettings();
    const tries = [];
    if (typeof req.path === 'string' && (s.savedBoards || []).includes(req.path)) tries.push(path.dirname(req.path));
    if (s.libraryPath && typeof req.beside === 'string') {
      const orig = path.resolve(s.libraryPath, req.beside);
      if (within(s.libraryPath, orig)) tries.push(path.dirname(orig));
    }
    if (s.savedBoards && s.savedBoards.length) tries.push(path.dirname(s.savedBoards[0]));
    return tries.find(d => fs.existsSync(d)) || this.env.documents;
  }

  async save(req) {
    if (!req || typeof req.text !== 'string' || !req.text.startsWith('(kicad_pcb')) throw new Error('not a board');
    const again = this.mayWriteAgain(req);
    let file = again ? req.path : null;
    if (!file) {
      file = await this.env.ask(path.join(this.startFolder(req), safeName(req.name)));
      if (!file) return null;
      if (!file.toLowerCase().endsWith(EXT)) file += EXT;
    }
    writeWhole(file, req.text);
    const was = file;
    if (again) file = renameVersion(file, req.name);
    const st = fs.statSync(file), s = this.env.loadSettings();
    this.env.saveSettings({ ...s, savedBoards: [file, ...(s.savedBoards || []).filter(p => p !== file && p !== was)].slice(0, KEPT) });
    return { path: file, name: path.basename(file), size: st.size, modTime: Math.floor(st.mtimeMs), inLibrary: !!s.libraryPath && within(s.libraryPath, file) };
  }
}

function registerSaveBoardIpc(ipcMain, { dialog, shell, app, window, loadSettings, saveSettings }) {
  const saver = new BoardSaver({
    loadSettings, saveSettings, documents: app.getPath('documents'),
    ask: async (defaultPath) => {
      const { canceled, filePath } = await dialog.showSaveDialog(window(), {
        title: 'Save Edited Board', defaultPath, filters: [{ name: 'KiCad board', extensions: ['kicad_pcb'] }],
      });
      return canceled || !filePath ? null : filePath;
    },
  });
  ipcMain.handle('save-board', (_e, req) => saver.save(req));
  ipcMain.handle('show-saved-board', (_e, p) => {
    if (!(loadSettings().savedBoards || []).includes(p) || !fs.existsSync(p)) return false;
    shell.showItemInFolder(p);
    return true;
  });
}

module.exports = { BoardSaver, registerSaveBoardIpc, sniffEdited, safeName };
