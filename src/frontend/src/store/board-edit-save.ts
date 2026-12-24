/**
 * Getting an edited board out as a file: Download, or the library's Incoming
 * folder. The log counts as saved only once the file is really there, and the
 * name and place the server answered with are the ones shown.
 */
import { boardStore } from './board-store';
import { boardEditStore } from './board-edit-store';
import { databankStore } from './databank-store';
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

function warnings(x: ReturnType<typeof boardEditStore.exportKiCad>): string {
  const w: string[] = [];
  if (!x.check.ok) w.push(t('edit.save.mismatch', 'Read back, the file does not match the board: {what}. Keep your edits and report this.', { what: x.check.problems[0] }));
  if (x.left.length) w.push(t('edit.save.left', 'Not in the file: {what}.', { what: leftText(x.left) }));
  return w.length ? ` ${w.join(' ')}` : '';
}

export function downloadEdited(tabId?: number): void {
  const x = boardEditStore.exportKiCad(tabId);
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([x.text], { type: 'application/octet-stream' }));
  a.download = x.fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  boardEditStore.markSaved({ ...x.mark, file: x.fileName, where: 'download' }, tabId);
  boardStore.addToast(t('edit.toast.exported', 'Downloaded {file}.', { file: x.fileName }) + warnings(x), x.check.ok ? 'info' : 'error', undefined, 10000);
}

export interface UploadedFile { status: string; name: string; path: string; id?: number }

/** Store the edited board in the library. Throws when the server refuses. */
export async function uploadEdited(tabId?: number): Promise<{ file: UploadedFile; text: string; note: string; ok: boolean }> {
  const x = boardEditStore.exportKiCad(tabId);
  const fd = new FormData();
  fd.append('file', new File([x.text], x.fileName, { type: 'application/octet-stream' }));
  const r = await fetch('/api/upload', { method: 'POST', body: fd, credentials: 'same-origin' });
  const body = await r.text();
  if (!r.ok) throw new Error(body.trim() || String(r.status));
  let file: UploadedFile;
  try { file = JSON.parse(body) as UploadedFile; } catch { file = { status: 'ok', name: x.fileName, path: x.fileName }; }
  boardEditStore.markSaved({ ...x.mark, file: file.name || x.fileName, where: 'library', fileId: file.id }, tabId);
  if (file.id != null) void databankStore.mergeFilesById([file.id]);
  return { file, text: x.text, note: warnings(x), ok: x.check.ok };
}
