import { boardStore } from './board-store';
import { pdfStore } from './pdf-store';
import { databankStore, isElectron } from './databank-store';
import { isLiteBuild } from './build-mode';
import { log } from './log-store';
import { recentDropsStore } from './recent-drops';
import { t } from '../i18n';

/** Wire shape of a `POST /api/upload` success (see handlers/files.go
 *  writeUploadResponse). `status` is:
 *  - `ok`      — saved under its own name;
 *  - `renamed` — saved as "name (n).ext" because a *different* file already
 *                had that name (never overwritten);
 *  - `exists`  — nothing written: the library already holds these exact
 *                bytes (any name, any folder); `id`/`path` point at it. */
interface UploadResponse {
  status: 'ok' | 'renamed' | 'exists';
  name: string;
  path: string;
  id?: number;
  file_type?: string;
  /** The folder is inside the container: the next update removes it. */
  temporary?: boolean;
}

/**
 * Save dropped board/PDF files into the server library's `incoming/` folder
 * and index them so they appear in the Library panel. This runs *in addition*
 * to the in-memory open (which gives instant rendering) — its job is to
 * persist the dropped file on the server so it survives reload and is shared
 * across devices.
 *
 * Best-effort and non-blocking from the user's point of view: rendering has
 * already happened by the time this is called.
 *
 * Duplicates never produce copies: the backend answers `exists` for bytes it
 * already holds, and the open tab is simply tagged with the existing id.
 *
 * Gated on isElectron() — NOT hasBackend() — deliberately: even when the
 * desktop MCP sidecar is running (so /api/upload exists), the desktop
 * library is the user's own curated local folder, and silently copying a
 * dropped-to-view file into its incoming/ subdir is an unwanted mutation of
 * their collection. On web/NAS the library is a managed shared store where
 * persisting is the desired behaviour.
 */
export async function saveDroppedToIncoming(files: File[]): Promise<void> {
  if (isElectron() || isLiteBuild()) return;
  if (files.length === 0) return;

  const saved: string[] = [];
  const renamed: string[] = [];
  const existing: string[] = [];
  const newIds: number[] = [];
  let pdfSaved = false;
  let temporary = false;
  const failures: string[] = [];

  for (const file of files) {
    try {
      const form = new FormData();
      form.append('file', file, file.name);
      const res = await fetch('/api/upload', { method: 'POST', body: form });
      if (!res.ok) {
        failures.push(`${file.name}: ${(await res.text()).trim() || res.status}`);
        continue;
      }
      let body: UploadResponse | null = null;
      try { body = await res.json() as UploadResponse; } catch { /* non-JSON — treat as plain save */ }

      // Tag the already-open board tab / PDF doc with its databank id —
      // for `exists` that is the ORIGINAL's id, so board↔PDF binding and
      // session restore resolve to the library copy. For a PDF, tagging
      // also arms the on-open fast path (pdfStore.setDocFileId), which
      // uploads the text pdf.js already extracted.
      if (typeof body?.id === 'number') {
        if (body.file_type === 'pdf') pdfStore.setDocFileId(file.name, body.id);
        else boardStore.setTabFileId(file.name, body.id);
      }

      if (body?.status === 'exists') {
        existing.push(body.path);
        if (typeof body.id === 'number') recentDropsStore.record([{ id: body.id, dropped: file.name }]);
        continue;
      }
      if (typeof body?.id === 'number') newIds.push(body.id);
      if (body?.temporary) temporary = true;
      if (body?.status === 'renamed') renamed.push(body.name);
      else saved.push(file.name);
      if (body?.file_type === 'pdf' || file.name.toLowerCase().endsWith('.pdf')) pdfSaved = true;
    } catch (err) {
      failures.push(`${file.name}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  const written = saved.length + renamed.length;
  if (written > 0) {
    log.ui.log(`Saved ${written} dropped file(s) to library incoming/`, { saved, renamed });
    // Merge just the new rows into the in-memory library (and refresh the
    // folder tree) instead of forcing a full re-stream + IDB rewrite of a
    // multi-MB list for one file. Falls back to a forced refresh only when
    // the upload response carried no id (legacy backend).
    if (newIds.length === written) {
      void databankStore.mergeFilesById(newIds);
    } else {
      void databankStore.fetchFiles({ force: true });
    }
    // The backend hands every ingested PDF to the text indexer itself;
    // just surface the progress in the UI.
    if (pdfSaved) databankStore.startPdfIndexPolling();
    // i18n: "incoming" is the library folder dropped files land in
    const parts = [t('toast.library.saved', 'Saved {n, plural, one {# file} other {# files}} to library (incoming)', { n: written })];
    if (renamed.length > 0) {
      parts.push(t('toast.library.renamed', '{n} renamed — a different file had that name', { n: renamed.length }));
    }
    boardStore.addToast(parts.join('; '), 'info');
    if (temporary) warnTemporary();
  }
  if (existing.length > 0) {
    log.ui.log('Dropped file(s) already in library — not copied', existing);
    // i18n: {first} is a file name; {more} the number of further files beyond it
    boardStore.addToast(t('toast.library.alreadyInLibrary', 'Already in library: {first}{more, plural, =0 {} other { (+# more)}}', { first: existing[0], more: existing.length - 1 }), 'info');
  }
  if (failures.length > 0) {
    log.ui.warn('Failed to save dropped file(s) to incoming/', failures);
    boardStore.addToast(t('toast.library.saveFailed', "Couldn't save to library: {error}", { error: failures[0] }), 'error');
  }
}

/** Once per page: the drop worked, but the folder will not outlive an update. */
let warned = false;
function warnTemporary() {
  if (warned) return;
  warned = true;
  boardStore.addToast(t('toast.library.temporary', 'This server has no folder for Incoming, so dropped files are kept inside the container and are gone after the next update. Start the container with {mount} to keep them.', { mount: '-v /your/folder:/library/incoming:rw' }), 'error', undefined, 15000);
}

/** `.zip`, `.7z`, `.rar` — unpacked by the server into incoming/. */
export function isArchiveFile(name: string): boolean {
  return /\.(zip|7z|rar)$/i.test(name);
}

/** Wire shape of `POST /api/upload` for an archive (handlers/files.go
 *  uploadArchive): every board and PDF inside, with the single-file statuses. */
interface ArchiveResponse {
  status: 'unpacked';
  archive: string;
  folder: string;
  files: Array<{ name: string; path: string; status: 'ok' | 'renamed' | 'exists'; id?: number; file_type?: string }>;
  skipped: number;
  /** Up to ten of the entries that were left out. */
  left_out?: string[];
  warning?: string;
}

/**
 * Send dropped archives to the server, which unpacks the boards and PDFs in
 * each into `incoming/<archive name>/` — duplicates of library files are not
 * copied, other entries (executables, readmes) stay in the archive. Nothing
 * is opened: an archive may hold dozens of boards. One toast per archive says
 * what came of it.
 */
export async function unpackDroppedArchives(files: File[]): Promise<void> {
  if (files.length === 0) return;
  if (isElectron() || isLiteBuild()) {
    boardStore.addToast(
      // i18n: {what} is one archive's file name or "N archives"
      t('toast.library.unpackNeedsServer', '{what}: unpacking needs the server library. Extract it here and drop the files instead.', {
        what: files.length === 1 ? files[0].name : t('toast.library.archivesCount', '{n} archives', { n: files.length }),
      }),
      'error',
    );
    return;
  }
  const newIds: number[] = [];
  let pdf = false;
  for (const file of files) {
    boardStore.addToast(t('toast.library.unpacking', 'Unpacking {file}…', { file: file.name }), 'info');
    try {
      const form = new FormData();
      form.append('file', file, file.name);
      const res = await fetch('/api/upload', { method: 'POST', body: form });
      if (!res.ok) {
        // i18n: {what} is the server's reason (e.g. "locked.rar: the archive is password-protected") or "name (HTTP status)"
        boardStore.addToast(t('toast.library.unpackFailed', "Couldn't unpack {what}", { what: (await res.text()).trim() || `${file.name} (${res.status})` }), 'error');
        continue;
      }
      const body = await res.json() as ArchiveResponse;
      const added = body.files.filter(f => f.status !== 'exists');
      const existing = body.files.length - added.length;
      recentDropsStore.record(body.files
        .filter(f => f.status === 'exists' && typeof f.id === 'number')
        .map(f => ({ id: f.id!, dropped: `${file.name} › ${f.name}` })));
      for (const f of added) {
        if (typeof f.id === 'number') newIds.push(f.id);
        if (f.file_type === 'pdf') pdf = true;
      }
      log.ui.log(`Unpacked ${file.name} into ${body.folder}`, body);
      if (body.files.length === 0) {
        const sample = (body.left_out ?? []).map(n => n.split('/').pop()).slice(0, 3);
        boardStore.addToast(
          // i18n: {sample} lists up to three entry names of the archive, or is empty; {more} counts the rest
          t('toast.library.archiveEmpty', '{file} holds no boardview or PDF files — nothing was added.{sample, select, none {} other { It contains {sample}{more, plural, =0 {} other { and # more}}.}}', {
            file: file.name, sample: sample.length > 0 ? sample.join(', ') : 'none', more: Math.max(0, body.skipped - sample.length),
          }),
          'info',
        );
        continue;
      }
      const parts: string[] = [];
      // i18n: {folder} is the library folder the archive was unpacked into
      if (added.length > 0) parts.push(t('toast.library.archiveAdded', '{n, plural, one {# file} other {# files}} added to {folder}', { n: added.length, folder: body.folder }));
      if (existing > 0) parts.push(t('toast.library.archiveExisting', '{n} already in the library', { n: existing }));
      // i18n: archive entries that are neither boardviews nor PDFs and stayed in the archive
      if (body.skipped > 0) parts.push(t('toast.library.archiveSkipped', '{n, plural, one {# other file} other {# other files}} left out', { n: body.skipped }));
      // i18n: {summary} is the list of results above, joined by semicolons
      boardStore.addToast(t('toast.library.archiveSummary', '{file}: {summary}', { file: file.name, summary: parts.join('; ') }), 'info');
      if (body.warning) boardStore.addToast(t('toast.library.archiveStoppedEarly', '{file}: stopped early — {warning}', { file: file.name, warning: body.warning }), 'error');
    } catch (err) {
      boardStore.addToast(t('toast.library.unpackError', "Couldn't unpack {file}: {error}", { file: file.name, error: err instanceof Error ? err.message : String(err) }), 'error');
    }
  }
  if (newIds.length > 0) {
    void databankStore.mergeFilesById(newIds);
    if (pdf) databankStore.startPdfIndexPolling();
  }
}
