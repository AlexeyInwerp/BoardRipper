import { useCallback, useState, useRef, useEffect, useSyncExternalStore } from 'react';
import { useT } from './i18n/react';
import { msg } from './i18n';
import {
  DockviewReact,
} from 'dockview-react';
import type {
  DockviewReadyEvent,
  IDockviewPanelProps,
} from 'dockview-react';
import 'dockview-react/dist/styles/dockview.css';
import { Toolbar } from './components/Toolbar';
import { HelpCenter } from './components/HelpCenter';
import { consumeTextFastGraduationNotice } from './store/render-settings';
import { StatusBar } from './components/StatusBar';
import { ContextMenu } from './components/ContextMenu';
import { ShortcutsOverlay } from './components/ShortcutsOverlay';
import { TranslationCorrection } from './components/TranslationCorrection';
import { Sidebar } from './components/Sidebar';
import { cycleSidebar, showSidebarTab } from './components/Sidebar.utils';
import { useSidebarState } from './hooks/useSidebarState';
import { ActivityRail } from './components/ActivityRail';
import { PanelErrorBoundary } from './components/PanelErrorBoundary';
import { BoardViewerPanel } from './panels/BoardViewerPanel';
import { PdfViewerPanel } from './panels/PdfViewerPanel';
import { DatabaseEditorPanel } from './panels/DatabaseEditorPanel';
import { WorklistPanel } from './panels/WorklistPanel';
import { SchematicIntelligencePanel } from './panels/SchematicIntelligencePanel';
import { BoardTab } from './components/BoardTab';
import { PdfTab } from './components/PdfTab';
import { HomeBackdrop } from './components/home/HomeBackdrop';
import { UpdateProgressOverlay } from './components/UpdateProgressOverlay';
import { ResizePopup } from './components/ResizePopup';
import { LoadProgressOverlay } from './components/LoadProgressOverlay';
import { PeekHintChip } from './components/PeekHintChip';
import { FZKeyDialog } from './components/FZKeyDialog';
import { WelcomeSetup } from './components/WelcomeSetup';
import { FirstRunSetup } from './components/FirstRunSetup';
import { LicenseDialog } from './components/LicenseDialog';
import { FeatureGate } from './components/FeatureGate';
import { SessionRestorePrompt } from './components/SessionRestorePrompt';
import { setDockviewApi, ensureBoardPanel, boardPanelId, isRedockingPdf } from './store/dockview-api';
import { boardStore } from './store/board-store';
import { pdfStore } from './store/pdf-store';
import { openPdfFiles, openDeepLink } from './store/file-actions';
import { saveDroppedToIncoming, unpackDroppedArchives, isArchiveFile } from './store/incoming-upload';
import { isElectron } from './store/databank-store';
import { isLiteBuild, isOfflineBuild } from './store/build-mode';
import { UpdatePrompt } from './components/UpdatePrompt';
import { BackgroundLoadBanner } from './components/BackgroundLoadBanner';
import { useKeyboardShortcuts } from './hooks/useKeyboardShortcuts';
import { getAllExtensions, getFileExtension } from './parsers';
import { themeStore } from './store/themes';
import { updateStore } from './store/update-store';
import { databankStore, captureDroppedFolder } from './store/databank-store';

const subscribeBoard = (cb: () => void) => boardStore.subscribe(cb);
const getToasts = () => boardStore.toasts;

// Every Dockview panel is wrapped in a PanelErrorBoundary so one bad board
// file / render-time throw in a single panel can't white-screen the whole app
// (an uncaught exception would otherwise unmount the entire React tree).
const components: Record<string, React.FC<IDockviewPanelProps>> = {
  boardViewer: (props) => (
    <PanelErrorBoundary label={msg('panel.boardViewer.title', 'Board Viewer')}>
      <FeatureGate feature="board_viewer"><BoardViewerPanel {...props} /></FeatureGate>
    </PanelErrorBoundary>
  ),
  pdfViewer: (props) => (
    <PanelErrorBoundary label={msg('panel.pdfViewer.title', 'PDF Viewer')}>
      <FeatureGate feature="pdf_viewer"><PdfViewerPanel {...props} /></FeatureGate>
    </PanelErrorBoundary>
  ),
  databaseEditor: (props) => (
    <PanelErrorBoundary label={msg('panel.databaseEditor.title', 'Database Editor')}>
      <FeatureGate feature="databank"><DatabaseEditorPanel {...props} /></FeatureGate>
    </PanelErrorBoundary>
  ),
  schematicIntelligence: () => (
    <PanelErrorBoundary label="AI Schematic Analyzer">
      <FeatureGate feature="schematic_ai"><SchematicIntelligencePanel /></FeatureGate>
    </PanelErrorBoundary>
  ),
  worklist: () => (
    <PanelErrorBoundary label={msg('panel.worklist.title', 'Worklist')}>
      <FeatureGate feature="worklists"><WorklistPanel /></FeatureGate>
    </PanelErrorBoundary>
  ),
};

const tabComponents = {
  boardTab: BoardTab,
  pdfTab: PdfTab,
};

const BOARD_EXTS = new Set<string>(); // populated lazily
const PDF_EXT = '.pdf';

/** More dropped files than this offers the "Add to library only" target. */
const MANY_FILES_DROP = 4;

/** Dropped files can be copied into the server library (Docker build only). */
function canUploadToLibrary(): boolean {
  return !isElectron() && !isLiteBuild() && !(window.__dtitCentralMode && window.__dtitCentralUser?.role === 'user');
}

function isFileDrag(e: React.DragEvent): boolean {
  return e.dataTransfer.types.includes('Files');
}

function isSupportedFile(name: string): 'board' | 'pdf' | null {
  if (BOARD_EXTS.size === 0) getAllExtensions().forEach(e => BOARD_EXTS.add(e.toLowerCase()));
  const ext = getFileExtension(name);
  if (ext === PDF_EXT) return 'pdf';
  if (BOARD_EXTS.has(ext)) return 'board';
  return null;
}

/** Match update bundles created by scripts/release.sh:
 *    boardripper-update-vX.Y.Z.tar       (canonical versioned)
 *    boardripper-update-vX.Y.Z.brupdate  (alias extension)
 *    latest-update.tar                   (stable-alias on ripperdoc.de)
 *    latest-update.brupdate              (stable-alias, brupdate ext)
 *    *.brupdate                          (our own extension — strong signal
 *                                         even after a rename)
 *  The signature inside is what grants trust — the filename is just a
 *  routing hint for the drop dispatcher. Reject only on names that can't
 *  plausibly be ours; let `applyBundle` reject the bytes if the signature
 *  doesn't verify. */
function isUpdateBundle(name: string): boolean {
  const lower = name.toLowerCase();
  if (lower.endsWith('.brupdate')) return true;
  if (!lower.endsWith('.tar')) return false;
  return /^boardripper-update-v[0-9]/.test(lower) || lower === 'latest-update.tar';
}

/** The Docker image tarball — same releases directory as the update bundle,
 *  but for `docker load`, NOT for drop-to-update. Users hit "boardripper-
 *  v0.30.8.tar.gz" first alphabetically and drop it expecting an update.
 *  Detect and redirect them to the right file instead of silently ignoring. */
function isDockerImageTarball(name: string): boolean {
  const lower = name.toLowerCase();
  if (lower === 'latest.tar.gz') return true;
  // boardripper-vX.Y.Z.tar.gz — note no 'update-' between 'boardripper-' and 'v'
  return /^boardripper-v[0-9][^/]*\.tar\.gz$/.test(lower);
}

function App() {
  // Subscribes App itself to the interface language. Dockview panels render
  // through portals and are NOT reached from here: every panel root and every
  // component that shows text calls useT() on its own (i18n:check enforces it).
  const t = useT();
  themeStore.init();
  useKeyboardShortcuts();
  // Toasts only. The whole board snapshot here re-rendered the entire app —
  // every panel, the hidden start page and its Markdown — on every board
  // change: ~170 ms of React per rotation release at 4× CPU throttle, the
  // "rotation is laggy" report on an A12Z iPad (2026-10-07). The toast array
  // is replaced on change, so its reference is the snapshot.
  const toasts = useSyncExternalStore(subscribeBoard, getToasts);
  const [dragOver, setDragOver] = useState(false);
  const dragCounter = useRef(0);
  // A drop of many files (> MANY_FILES_DROP) offers a second target that only
  // copies them into the library — opening and parsing a dozen boards at once
  // is rarely what a bulk drop means. The target is chosen by where the
  // pointer is, read from the zone's rect: the overlay is pointer-events:none
  // so the drag-enter/leave counting on the app container stays untouched.
  const [dropMany, setDropMany] = useState(false);
  const [dropZone, setDropZone] = useState<'open' | 'library'>('open');
  const dropZoneRef = useRef<'open' | 'library'>('open');
  const libraryZoneEl = useRef<HTMLDivElement>(null);
  // Subscribe to all sidebar changes (collapse, side flip, tab switch)

  // Pre-load the library at app boot so the sidebar's Library tab is
  // ready by the time the user opens it. ensureLoaded is idempotent —
  // safe to call from a mount effect even if other code has already
  // triggered the load. See databank-store.ts:_runStartupLoad.
  useEffect(() => {
    void databankStore.ensureLoaded();
  }, []);

  // Deeplink: `/?board=<board_key>&net=<net_name>` opens a library board and
  // highlights a net on mount (Block A1 Step 3 — see
  // docs/assistant/reports/boardripper-contract.md). No-op when `board` is
  // absent; failures surface as toasts, not a blank screen.
  useEffect(() => {
    void openDeepLink(window.location.search);
  }, []);

  // One-time post-update notice: Text fast mode was force-enabled by the
  // graduation migration on a pre-existing install — tell the user what
  // changed and where the fallback lives. 20 s + an action button so it
  // isn't missed the way a default 6 s toast would be.
  useEffect(() => {
    if (consumeTextFastGraduationNotice()) {
      boardStore.addToast(
        t('toast.textFastGraduated', 'Board text rendering was updated — board text is now drawn on an overlay. The previous renderer is available under Settings ▸ Rendering ▸ “Board text on an overlay”.'),
        'info',
        { label: t('toast.openSettings', 'Open Settings'), run: () => showSidebarTab('settings') },
        20_000,
      );
    }
  },[t]);

  const { side: sidebarSide, rail: sidebarRail, stage: sidebarStage, statusHidden: statusBarHidden } = useSidebarState();
  // The edge arrow is the way back when nothing of the sidebar area is on
  // screen — the 'hidden' stage in either layout (legacy: panel hidden; rail:
  // rail hidden too, "nothing but the board").
  const showEdgeArrow = sidebarStage === 'hidden';

  const handleDragEnter = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    if (!isFileDrag(e)) return;
    dragCounter.current++;
    if (dragCounter.current === 1) {
      setDragOver(true);
      setDropMany(canUploadToLibrary() && e.dataTransfer.items.length > MANY_FILES_DROP);
      dropZoneRef.current = 'open';
      setDropZone('open');
    }
  }, []);

  const handleDragLeave = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    if (!isFileDrag(e)) return;
    dragCounter.current--;
    if (dragCounter.current <= 0) {
      dragCounter.current = 0;
      setDragOver(false);
    }
  }, []);

  const handleDragOver = useCallback((e: React.DragEvent) => {
    if (!isFileDrag(e)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
    const r = libraryZoneEl.current?.getBoundingClientRect();
    const zone = r && e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom
      ? 'library' : 'open';
    if (zone !== dropZoneRef.current) {
      dropZoneRef.current = zone;
      setDropZone(zone);
    }
  }, []);

  const handleDrop = useCallback(async (e: React.DragEvent) => {
    e.preventDefault();
    dragCounter.current = 0;
    setDragOver(false);
    const libraryOnly = dropZoneRef.current === 'library' && canUploadToLibrary();
    dropZoneRef.current = 'open';

    // A dropped FOLDER becomes the library in the backend-free builds (the
    // Docker build's Go scanner owns the library there). Captured here and
    // nowhere later: DataTransferItems are neutered the moment this handler
    // yields, so `webkitGetAsEntry` / `getAsFileSystemHandle` have to be
    // called before the first await.
    const droppedFolder = databankStore.folderLibrarySupported
      ? captureDroppedFolder(e.dataTransfer)
      : null;

    const files = e.dataTransfer.files;
    if (droppedFolder) {
      const ok = await databankStore.adoptDroppedFolder(droppedFolder);
      if (ok) {
        showSidebarTab('library');
        boardStore.addToast(t('toast.libraryFolder', 'Library folder: {path}', { path: databankStore.libraryPath }), 'info');
      } else {
        boardStore.addToast(t('toast.folderUnreadable', 'Could not read that folder.'), 'error');
      }
      return;
    }
    if (!files || files.length === 0) return;

    // Update-bundle drop takes priority over board/PDF dispatch. If the user
    // drops an update bundle (with or without other files alongside), we
    // confirm and apply it; the other files are ignored — restarting mid-load
    // would be confusing.
    for (const file of files) {
      if (!isElectron() && !isLiteBuild() && isUpdateBundle(file.name)) {
        const sizeMiB = (file.size / (1024 * 1024)).toFixed(1);
        const ok = window.confirm(t('drop.updateBundleConfirm', "Install update bundle?\n\nFile: {file}\nSize: {size} MiB\n\nThe container will verify the bundle's signature, apply the update, and restart. The browser will reload after ~30 s.", { file: file.name, size: sizeMiB }));
        if (ok) await updateStore.applyBundle(file);
        return;
      }
      if (!isElectron() && !isLiteBuild() && isDockerImageTarball(file.name)) {
        // Friendly redirect — same directory ships both files and the
        // alphabetised listing puts the image first.
        boardStore.addToast(
          t('drop.dockerTarball', "'{file}' is the Docker image tarball, not the drop-to-update bundle. Download 'app-update-v*.tar' (or the 'latest-update.tar' alias) from the releases directory and drop that instead.", { file: file.name }),
          'error',
        );
        return;
      }
    }

    const boardFiles: File[] = [];
    const pdfFiles: File[] = [];
    const archives: File[] = [];
    const skipped: string[] = [];

    for (const file of files) {
      if (isArchiveFile(file.name)) { archives.push(file); continue; }
      const type = isSupportedFile(file.name);
      if (type === 'board') boardFiles.push(file);
      else if (type === 'pdf') pdfFiles.push(file);
      else skipped.push(file.name);
    }

    // Never discard a drop silently — name what was ignored and why.
    if (skipped.length > 0) {
      const shown = skipped.slice(0, 3).join(', ');
      // i18n: appended to a list of up to three file names when more were dropped
      const more = skipped.length > 3 ? ' ' + t('drop.andMore', '(+{n} more)', { n: skipped.length - 3 }) : '';
      boardStore.addToast(
        t('drop.ignoredUnsupported', '{n, plural, one {Ignored unsupported file: {list}} other {Ignored # unsupported files: {list}}}. DTIT Repair AI opens boardview files and PDFs.', { n: skipped.length, list: shown + more }),
        'error',
      );
    }

    // Archives are never opened: the server unpacks their boards and PDFs
    // into incoming/<archive name>/, whichever drop zone they landed on.
    if (archives.length > 0) void unpackDroppedArchives(archives);

    if (libraryOnly) {
      const all = [...boardFiles, ...pdfFiles];
      if (all.length === 0) return;
      boardStore.addToast(t('drop.addingToLibrary', 'Adding {n, plural, one {# file} other {# files}} to the library…', { n: all.length }), 'info');
      await saveDroppedToIncoming(all);
      return;
    }

    // Load board files
    if (boardFiles.length > 0) {
      await boardStore.loadFiles(boardFiles);
    }

    // Load PDF files
    if (pdfFiles.length > 0) {
      await openPdfFiles(pdfFiles);

      // Re-activate the board panel so PDFs don't steal focus
      if (boardFiles.length > 0) {
        const activeTab = boardStore.activeTabId;
        if (activeTab != null) {
          ensureBoardPanel(activeTab, boardFiles[boardFiles.length - 1].name);
        }
      }
    }

    // Persist the dropped files into the server library's incoming/ folder so
    // they survive reload and appear in the Library panel. Rendering above has
    // already happened; this is best-effort and runs in the background.
    void saveDroppedToIncoming([...boardFiles, ...pdfFiles]);
  }, [t]);

  const onReady = useCallback((event: DockviewReadyEvent) => {
    const api = event.api;
    setDockviewApi(api);

    // Wire up board-store callbacks for dockview panel lifecycle
    boardStore.onTabCreated = (tabId, fileName) => {
      ensureBoardPanel(tabId, fileName);
    };
    boardStore.onTabClosed = (tabId) => {
      try {
        const panel = api.getPanel(boardPanelId(tabId));
        if (panel) api.removePanel(panel);
      } catch { /* panel already removed */ }
    };

    // When user closes a panel via dockview X button, clean up store state
    api.onDidRemovePanel((e) => {
      if (e.id.startsWith('board-')) {
        const tabId = parseInt(e.id.slice('board-'.length), 10);
        if (!isNaN(tabId)) {
          boardStore.closeTab(tabId);
        }
      } else if (e.id.startsWith('pdf-')) {
        const pdfFileName = (e.params as Record<string, unknown>)?.pdfFileName as string | undefined;
        if (pdfFileName) {
          // Skip cleanup if the panel is in transit (2-window-mode redock):
          // we just close+re-add to move it; the user did not close the PDF.
          if (isRedockingPdf(pdfFileName)) return;
          for (const tab of boardStore.tabs) {
            if (tab.pdfFileNames.includes(pdfFileName)) {
              boardStore.removePdfBinding(tab.id, pdfFileName);
            }
          }
          pdfStore.closeFile(pdfFileName);
          boardStore.removePdf(pdfFileName);
        }
      }
    });
  }, []);

  return (
    <div
      className="app-container"
      data-testid="app"
      onDragEnter={handleDragEnter}
      onDragLeave={handleDragLeave}
      onDragOver={handleDragOver}
      onDrop={handleDrop}
    >
      <Toolbar />
      {/* Body row: [rail] [dockview area over status bar]. The rail sits
          OUTSIDE the dockview wrapper so it spans the status bar's row too —
          its foot toggle lines up exactly with the bar it controls. The rail
          orders itself to the outer edge (-1 left / 3 right). */}
      <div className="app-body">
        {sidebarRail && sidebarStage !== 'hidden' && (
          <PanelErrorBoundary label={t('panel.activityRail.title', 'Activity rail')}>
            <ActivityRail />
          </PanelErrorBoundary>
        )}
        <div className="app-main">
          <div className="dockview-wrapper">
            {showEdgeArrow && (
              <button
                className={`sidebar-toggle collapsed sidebar-toggle-${sidebarSide}`}
                style={{ order: sidebarSide === 'left' ? 0 : 2 }}
                onClick={cycleSidebar}
                title={t('sidebar.show', 'Show sidebar')}
              >
                {sidebarSide === 'left' ? '▶' : '◀'}
              </button>
            )}
            <PanelErrorBoundary label={t('rail.label', 'Sidebar')}>
              <Sidebar />
            </PanelErrorBoundary>
            <div className="dockview-container" style={{ order: sidebarSide === 'left' ? 1 : 0 }}>
              <DockviewReact
                className="dockview-theme-dark"
                onReady={onReady}
                components={components}
                tabComponents={tabComponents}
                disableFloatingGroups={false}
                popoutUrl="popout.html"
              />
              <HomeBackdrop />
              {/* Mounted here, over the whole dock area, never inside a
                  board panel: Dockview drops an inactive panel's DOM, so a
                  banner in the panel you are looking at is gone at the very
                  moment the new tab mounts and builds — the block it exists
                  to explain. */}
              <BackgroundLoadBanner />
            </div>
          </div>
          {!statusBarHidden && <StatusBar />}
        </div>
      </div>
      <ContextMenu />
      {/* Interactive Mode handles. Mounted ONCE here, not per board panel:
          the popup state and the settings it edits are global, and a second
          instance's outside-click listener would close the popup the moment
          you pressed a handle in the first. */}
      <ResizePopup />
      <ShortcutsOverlay />
      <HelpCenter />
      <TranslationCorrection />
      {isLiteBuild() && !isOfflineBuild() && <UpdatePrompt />}
      {toasts.length > 0 && (
        <div className="toast-container">
          {toasts.map(toast => (
            <div key={toast.id} className={`toast toast-${toast.type}`} onClick={() => boardStore.dismissToast(toast.id)}>
              <span>{toast.message}</span>
              {toast.action && (
                <button
                  className="toast-action"
                  onClick={(e) => { e.stopPropagation(); toast.action?.run(); boardStore.dismissToast(toast.id); }}
                >
                  {toast.action.label}
                </button>
              )}
            </div>
          ))}
        </div>
      )}
      {dragOver && dropMany && (
        <div className="drop-overlay drop-overlay-split" data-testid="drop-overlay">
          <div
            className={`drop-overlay-content${dropZone === 'open' ? ' active' : ''}`}
            data-testid="drop-zone-open"
          >
            {/* i18n: drop target: open the dropped files in the viewer */ t('drop.zone.open', 'Open')}
            <div className="drop-overlay-hint">{t('drop.zone.openHint', 'open and parse every file')}</div>
          </div>
          <div
            ref={libraryZoneEl}
            className={`drop-overlay-content${dropZone === 'library' ? ' active' : ''}`}
            data-testid="drop-zone-library"
          >
            {t('drop.zone.library', 'Add to library only')}
            <div className="drop-overlay-hint">{/* i18n: incoming/ is the library folder dropped files land in; keep it */ t('drop.zone.libraryHint', 'copy into incoming/, open nothing')}</div>
          </div>
        </div>
      )}
      {dragOver && !dropMany && (
        <div className="drop-overlay" data-testid="drop-overlay">
          <div className="drop-overlay-content">
            {t('drop.overlay.title', 'Drop board files, PDFs, archives, or an update bundle')}
            <div className="drop-overlay-hint" translate="no">
              {/* i18n: file kinds and names; translate only the two words boards and pdfs, keep the names and arrows */ t('drop.overlay.hint', 'boards · pdfs · zip / 7z / rar → incoming/ · app-update-v*.tar · latest-update.tar · *.brupdate')}
            </div>
          </div>
        </div>
      )}
      <UpdateProgressOverlay />
      <LoadProgressOverlay />
      <PeekHintChip />
      <FZKeyDialog />
      <WelcomeSetup />
      <FirstRunSetup />
      <SessionRestorePrompt />
      {isElectron() && <LicenseDialog />}
    </div>
  );
}

export default App;
