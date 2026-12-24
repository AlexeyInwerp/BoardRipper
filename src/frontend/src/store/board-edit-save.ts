/**
 * Getting an edited copy out as a file: into the library's Incoming folder, a
 * place on this computer (desktop app), or a download. The copy counts as
 * saved only once the file is really there, and the name and place shown are
 * the ones the other side answered with.
 *
 * Incoming is the one library folder BoardRipper writes to. Whether it is set
 * up is the server's to say (`GET /api/incoming`): in a container without a
 * folder mounted there, a "saved" file would sit inside the container and be
 * gone with the next update.
 */
import { useSyncExternalStore } from 'react';
import { boardStore } from './board-store';
import { boardEditStore } from './board-edit-store';
import { databankStore } from './databank-store';
import { hasHttpBackend } from './build-mode';
import { log } from './log-store';
import type { ExportLeft } from '../editor/export-kicad';
import { t } from '../i18n';

/** "4,195 probe points, 2 …" — what the format has no place for. */
export function leftText(left: ExportLeft[]): string {
  return left.map(({ kind, n }) => {
    switch (kind) {
      case 'nails': return t('edit.left.nails', '{n, plural, one {# probe point} other {# probe points}}', { n });
      case 'pack': return t('edit.left.pack', 'the split into {n} boards', { n });
      case 'notes': return t('edit.left.notes', '{n, plural, one {# note} other {# notes}} from the file', { n });
      case 'layers': return t('edit.left.layers', '{n, plural, one {# layer that is} other {# layers that are}} not copper', { n });
      case 'alternates': return t('edit.left.alternates', '{n, plural, one {# overlapping alternate part} other {# overlapping alternate parts}}', { n });
    }
  }).join(', ');
}

type Export = ReturnType<typeof boardEditStore.exportKiCad>;
function warnings(x: Export): string {
  const w: string[] = [];
  if (!x.check.ok) w.push(t('edit.save.mismatch', 'Read back, the file does not match the board: {what}. Keep your edits and report this.', { what: x.check.problems[0] }));
  if (x.left.length) w.push(t('edit.save.left', 'Not in the file: {what}.', { what: leftText(x.left) }));
  return w.length ? ` ${w.join(' ')}` : '';
}
const say = (x: Export, m: string) => boardStore.addToast(m + warnings(x), x.check.ok ? 'info' : 'error', undefined, 10000);

// ── where can it go ─────────────────────────────────────────────────────

/** `none`: no server here (lite, desktop); `unknown`: not answered yet. */
export type IncomingState = 'unknown' | 'none' | 'ok' | 'temporary' | 'readonly';
export interface SaveTarget {
  /** What the main button does. */
  main: 'library' | 'disk' | 'download';
  incoming: IncomingState;
  /** Where Incoming is on the server. */
  path: string;
}

let target: SaveTarget = { main: 'download', incoming: 'unknown', path: '' };
let busy = false;
let asked = 0;
const listeners = new Set<() => void>();
const onDisk = () => typeof window !== 'undefined' && !!window.electronAPI?.saveBoard;

/** Ask the server again, at most once a minute unless `now`. */
export async function checkSaveTarget(now = false): Promise<SaveTarget> {
  if (!now && asked && Date.now() - asked < 60_000) return target;
  asked = Date.now();
  let incoming: IncomingState = 'none', path = '';
  if (hasHttpBackend()) {
    try {
      const r = await fetch('/api/incoming', { cache: 'no-store' });
      // A server from before this question existed can still take the file.
      if (r.status === 404) incoming = 'ok';
      else if (r.ok) { const j = await r.json() as { state: IncomingState; path: string }; incoming = j.state; path = j.path; }
      else throw new Error(String(r.status));
    } catch (e) { log.ui.warn('incoming folder state', e); incoming = 'unknown'; asked = 0; }
  }
  // On the desktop a file goes where the user says, MCP server or not.
  const main = onDisk() ? 'disk' : incoming === 'ok' ? 'library' : 'download';
  if (main !== target.main || incoming !== target.incoming || path !== target.path) { target = { main, incoming, path }; for (const l of listeners) l(); }
  return target;
}
const listen = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };
export const useSaveTarget = (): SaveTarget => useSyncExternalStore(listen, () => target);
/** A file is being written. */
export const useSaving = (): boolean => useSyncExternalStore(listen, () => busy);
const setBusy = (on: boolean) => { busy = on; for (const l of listeners) l(); };

// ── saving ──────────────────────────────────────────────────────────────

export function downloadEdited(tabId?: number): void {
  const tab = tabId === undefined ? boardStore.activeTab : boardStore.getTab(tabId);
  const give = (name: string, blob: Blob) => {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  };
  // A saved copy opened as it is: the file itself, not another version of it.
  if (tab && !tab.draft && tab.file) { give(tab.fileName, tab.file); return; }
  const x = boardEditStore.exportKiCad(tabId);
  give(x.fileName, new Blob([x.text], { type: 'application/octet-stream' }));
  boardEditStore.markSaved({ ...x.mark, file: x.fileName, where: 'download' }, tabId);
  say(x, t('edit.toast.exported', 'Downloaded {file}.', { file: x.fileName }));
}

export interface UploadedFile { status: string; name: string; path: string; id?: number; size?: number; mod_time?: number; temporary?: boolean }

/** Store the copy in the library: the first time as a new file in
 *  incoming/edited/, from then on into that same file, which is renamed to its
 *  new version number (its library id and links stay). When that file is not
 *  what was saved last — changed by someone else, moved — a new one is made
 *  beside it. Throws when the server refuses. */
export async function uploadEdited(tabId?: number): Promise<{ file: UploadedFile; text: string; note: string; ok: boolean }> {
  let x = boardEditStore.exportKiCad(tabId);
  const baseId = boardEditStore.baseFileId(tabId);
  const state = boardEditStore.saveState(tabId);
  if (!state.live && !state.fromCopy) throw new Error(t('edit.err.nothing', 'nothing was changed yet'));
  const s = state.saved, own = s ? undefined : boardEditStore.ownRow(tabId);
  const into = s?.where === 'library' && s.fileId !== undefined && s.size !== undefined ? { id: s.fileId, size: s.size, mod: s.modTime }
    : own ? { id: own.id, size: own.size, mod: own.mod_time } : null;
  const send = (over: boolean) => {
    const fd = new FormData();
    if (over) { fd.append('replace', String(into!.id)); fd.append('replace_size', String(into!.size)); fd.append('replace_mod_time', String(into!.mod)); }
    fd.append('file', new File([x.text], x.fileName, { type: 'application/octet-stream' }));
    return fetch('/api/upload', { method: 'POST', body: fd, credentials: 'same-origin' });
  };
  let r = await send(!!into), note = '';
  if (into && r.status === 409) {
    note = ` ${t('edit.save.conflict', 'The file saved before is not the same any more, so this is a new one beside it.')}`;
    // Someone saved on into it, and that took the next number: ours is the one after.
    await databankStore.mergeFilesById([into.id]);
    if (boardEditStore.saveState(tabId).next !== x.mark.v) x = boardEditStore.exportKiCad(tabId);
    r = await send(false);
  }
  const body = await r.text();
  if (!r.ok) throw new Error(body.trim() || String(r.status));
  let file: UploadedFile;
  try { file = JSON.parse(body) as UploadedFile; } catch { file = { status: 'ok', name: x.fileName, path: x.fileName }; }
  if (file.temporary) note += ` ${t('edit.save.temporary', 'It is inside the container only and will be gone after the next update: no folder is mounted at /library/incoming.')}`;
  boardEditStore.markSaved({ ...x.mark, file: file.name || x.fileName, where: 'library', fileId: file.id, size: file.size, modTime: file.mod_time }, tabId);
  if (file.id !== undefined) {
    void databankStore.mergeFilesById([file.id]);
    if (file.status !== 'replaced' && baseId !== undefined && baseId !== file.id) void copyLinks(baseId, file.id);
  }
  return { file, text: x.text, note: note + warnings(x), ok: x.check.ok };
}

/** The schematics linked to the original belong to its edited copy too. */
async function copyLinks(from: number, to: number) {
  try {
    for (const b of await databankStore.getBindingsFor(from)) await databankStore.createBinding(to, b.pdf_file_id, b.category, b.auto_open);
  } catch (e) { log.ui.warn('PDF links of the original were not copied', e); }
}

/** Desktop app: write the copy to a file of the user's choosing — the last one
 *  again unless `as`. False when the dialog was cancelled. */
export async function saveToDisk(as = false, tabId?: number): Promise<boolean> {
  const x = boardEditStore.exportKiCad(tabId);
  const s = boardEditStore.saveState(tabId).saved;
  const row = databankStore.rowOf((tabId === undefined ? boardStore.activeTab : boardStore.getTab(tabId))?.file);
  const r = await window.electronAPI!.saveBoard!({
    text: x.text, name: x.fileName, beside: row?.path,
    ...(!as && s?.where === 'disk' ? { path: s.path, size: s.size, modTime: s.modTime } : {}),
  });
  if (!r) return false;
  boardEditStore.markSaved({ ...x.mark, file: r.name, where: 'disk', path: r.path, size: r.size, modTime: r.modTime }, tabId);
  if (r.inLibrary) void databankStore.triggerFileScan();
  say(x, t('edit.toast.saved', 'Saved {file}.', { file: r.name }));
  return true;
}

export type SaveHow = 'library' | 'disk' | 'disk-as' | 'download';

/** Save the way a button or ⌘S asks for, and say what came of it. Without
 *  `how` it is the main way on this installation. */
export async function saveEdited(how?: SaveHow, tabId?: number): Promise<void> {
  if (busy) return;
  setBusy(true);
  try {
    const way = how ?? (await checkSaveTarget()).main;
    // One frame for the button to show it: the write and the read-back block.
    await new Promise(r => setTimeout(r, 30));
    if (way === 'download') downloadEdited(tabId);
    else if (way !== 'library') await saveToDisk(way === 'disk-as', tabId);
    else {
      const { file, note, ok } = await uploadEdited(tabId);
      boardStore.addToast((file.status === 'exists'
        ? t('edit.toast.exists', 'The library already has exactly this file: {path}.', { path: file.path })
        : t('edit.toast.uploaded', 'Saved to the library as {path}.', { path: file.path })) + note, ok && !file.temporary ? 'info' : 'error', undefined, 10000);
    }
  } catch (e) {
    log.ui.warn('edited board was not saved', e);
    boardStore.addToast(t('edit.toast.saveFailed', 'Not saved: {error}. Your changes are still kept here.', { error: String((e as Error)?.message ?? e).replace(/\.$/, '') }), 'error', undefined, 12000);
  } finally { setBusy(false); }
}
