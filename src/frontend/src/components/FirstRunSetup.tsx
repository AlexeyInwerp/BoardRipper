/**
 * First-run library setup modal.
 *
 * Shown when the backend reports a library that was never indexed: no scan
 * recorded and no files. It explains the two indexes (files now, PDF text in
 * the background afterwards), offers automatic board↔PDF linking and the
 * OpenBoardData download — both on by default — and starts the scan. The
 * trigger is server state, so a database reset brings it back on reload.
 * Reuses the `.library-modal-*` shell like the FZ key dialog.
 */

import { useEffect, useState, useSyncExternalStore } from 'react';
import { firstRunStore } from '../store/first-run-store';
import { welcomeStore } from '../store/welcome-store';
import { databankStore, hasBackend } from '../store/databank-store';
import { useDatabank } from '../hooks/useDatabank';
import { obdStore } from '../store/obd-store';
import { isLiteBuild } from '../store/build-mode';
import { log } from '../store/log-store';
import { useT } from '../i18n/react';

/**
 * A sentence with markup inside it (a bold lead, a `<code>` path, a link):
 * the translated text carries a marker per slot and is split there, so a
 * translation may put each piece anywhere in its sentence.
 */
const slot = (name: string) => `\uE000${name}\uE000`;   // U+E000: private use, never in interface text
function rich(text: string, slots: Record<string, React.ReactNode>): React.ReactNode[] {
  return text.split(/\uE000([^\uE000]+)\uE000/).map((piece, i) => (i % 2 === 1 ? <span key={i}>{slots[piece] ?? null}</span> : piece));
}

export function FirstRunSetup() {
  const fr = useSyncExternalStore((cb) => firstRunStore.subscribe(cb), firstRunStore.getSnapshot);
  const welcomeOpen = useSyncExternalStore(welcomeStore.subscribe, welcomeStore.getSnapshot);
  const { stats, scanStatus, backendAvailable, electronMode, loadStatus } = useDatabank();

  // Fetch stats once when nothing is loaded yet, so the gate can decide.
  useEffect(() => {
    if (backendAvailable && hasBackend() && !stats) void databankStore.fetchStats();
  }, [backendAvailable, stats]);

  if (isLiteBuild() || electronMode || !hasBackend()) return null;
  if (welcomeOpen) return null; // the gesture wizard goes first
  const neverIndexed = !!stats && stats.last_file_scan_at === 0 && stats.boards + stats.pdfs === 0
    && !scanStatus?.running && loadStatus !== 'loading';
  // Opened from Settings / the start page it shows regardless of backend
  // state; the automatic case needs a reachable backend that reports a
  // never-indexed library.
  const auto = backendAvailable && neverIndexed && !fr.skipped && !fr.never && !firstRunStore.automated();
  if (!fr.forced && !auto) return null;
  return <FirstRunBody neverIndexed={neverIndexed} />;
}

function FirstRunBody({ neverIndexed }: { neverIndexed: boolean }) {
  const t = useT();
  const { libraryPath } = useDatabank();
  const [folders, setFolders] = useState<string[] | null>(null);
  const [bind, setBind] = useState(true);
  const [obd, setObd] = useState(true);
  const [rescan, setRescan] = useState(true);
  const [busy, setBusy] = useState(false);

  // The mounted top-level folders come from the live browse endpoint, which
  // needs no index — so the user sees the mount worked before indexing.
  useEffect(() => {
    let alive = true;
    fetch('/api/databank/browse?path=')
      .then(r => r.ok ? r.json() : null)
      .then((res: { entries?: { name: string; is_dir: boolean }[] } | null) => {
        if (!alive) return;
        setFolders((res?.entries ?? []).filter(e => e.is_dir).map(e => e.name));
      })
      .catch(() => { if (alive) setFolders([]); });
    return () => { alive = false; };
  }, []);

  const start = async () => {
    setBusy(true);
    try {
      await databankStore.setConfig('auto_bind', bind ? 'true' : '');
      await databankStore.setConfig('auto_scan', rescan ? 'true' : '');
      await databankStore.triggerFileScan();
      if (obd) void obdStore.fetchAll();
      log.scan.log(`[first-run] started: auto_bind=${bind} auto_scan=${rescan} obd=${obd}`);
      firstRunStore.close();
    } finally {
      setBusy(false);
    }
  };

  const folderText = folders === null ? '…'
    : folders.length === 0 ? t('firstRun.folders.none', 'nothing mounted yet')
    : folders.length > 6 ? t('firstRun.folders.more', '{list}, +{n}', { list: folders.slice(0, 6).join(', '), n: folders.length - 6 })
    : folders.join(', ');
  const codePath = <code translate="no">{libraryPath ?? '/library'}</code>;

  return (
    <div className="library-modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="firstrun-title" data-testid="firstrun-modal">
      <div className="library-modal library-modal-wide firstrun-modal">
        <div className="library-modal-title" id="firstrun-title">{t('firstRun.title', 'Set up your library')}</div>
        <div className="library-modal-filename">
          {/* i18n: {path} is the mount path shown as code, e.g. /library */
            rich(t('firstRun.intro', 'BoardRipper reads the folders mounted at {path}. Nothing is imported or copied.', { path: slot('path') }), { path: codePath })}
          {' '}
          {/* i18n: {folders} lists the top-level folders found at the mount */
            rich(t('firstRun.mounted', 'Mounted: {folders}', { folders: slot('folders') }), { folders: <span data-testid="firstrun-folders">{folderText}</span> })}
          {folders !== null && folders.length === 0 && (
            <span className="firstrun-warn"> — {/* i18n: follows "Mounted: nothing mounted yet —"; {path} is /library shown as code */ rich(t('firstRun.mountWarn', 'mount your board folders as subfolders of {path} (see Getting started) and reload.', { path: slot('path') }), { path: <code translate="no">/library</code> })}</span>
          )}
        </div>

        <ol className="firstrun-steps">
          <li>
            <b>{/* i18n: step 1 of the library setup — build the file list */ t('firstRun.step.files', 'Index files')}</b>
            <span>{t('firstRun.step.filesText', 'Walks the folders and builds the board and PDF list. About 200 files a second; everything else depends on it. Starts when you press Start.')}</span>
          </li>
          <li>
            <b>{/* i18n: step 2 of the library setup — extract PDF text for search */ t('firstRun.step.pdfText', 'Index PDF text')}</b>
            <span>{t('firstRun.step.pdfTextText', 'Extracts the text of every schematic for full-text search. Slow, runs in the background, starts by itself when step 1 finishes. Nothing to click.')}</span>
          </li>
          <li>
            <label className="welcome-check">
              <input type="checkbox" checked={bind} onChange={e => setBind(e.target.checked)} data-testid="firstrun-bind" />
              <span className="welcome-check-text">
                {/* i18n: {title} is the bold lead "Link boards to their PDFs automatically" */
                  rich(t('firstRun.bind.text', '{title} — by name, board number, similarity, or the only PDF in a folder. Rules and a preview live in Settings ▸ Library.', { title: slot('title') }), {
                    title: <b>{t('firstRun.bind.title', 'Link boards to their PDFs automatically')}</b>,
                  })}
              </span>
            </label>
          </li>
          <li>
            <label className="welcome-check">
              <input type="checkbox" checked={obd} onChange={e => setObd(e.target.checked)} data-testid="firstrun-obd" />
              <span className="welcome-check-text">
                {/* i18n: {title} is the bold lead "Download OpenBoardData", {site} the link openboarddata.org */
                  rich(t('firstRun.obd.text', '{title} — community diode and voltage readings for about a hundred boards, a couple of minutes, from {site} under the ODbL licence. Readings appear on matching boards by themselves.', { title: slot('title'), site: slot('site') }), {
                    title: <b>{t('firstRun.obd.title', 'Download OpenBoardData')}</b>,
                    site: <a href="https://openboarddata.org" target="_blank" rel="noopener noreferrer" translate="no">openboarddata.org</a>,
                  })}
              </span>
            </label>
          </li>
        </ol>

        <label className="welcome-check firstrun-rescan">
          <input type="checkbox" checked={rescan} onChange={e => setRescan(e.target.checked)} data-testid="firstrun-rescan" />
          <span className="welcome-check-text">
            {/* i18n: {title} is the bold lead "Re-index on every start" */
              rich(t('firstRun.rescan.text', '{title} — picks up files added since the last run.', { title: slot('title') }), {
                title: <b>{t('firstRun.rescan.title', 'Re-index on every start')}</b>,
              })}
          </span>
        </label>

        <div className="library-modal-actions">
          {neverIndexed && (
            <button type="button" className="welcome-never-btn" onClick={() => firstRunStore.neverAgain()} disabled={busy}>
              {t('firstRun.neverAgain', "Don't show again")}
            </button>
          )}
          <button type="button" onClick={() => firstRunStore.skip()} disabled={busy}>{t('firstRun.skip', 'Skip for now')}</button>
          <button type="button" className="library-modal-save" onClick={start} disabled={busy} data-testid="firstrun-start">
            {busy
              ? t('firstRun.starting', 'Starting…')
              : /* i18n: button that starts the library indexing; one word */ t('firstRun.start', 'Start')}
          </button>
        </div>
      </div>
    </div>
  );
}
