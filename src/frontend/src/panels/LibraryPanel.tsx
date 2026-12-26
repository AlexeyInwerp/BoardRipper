import { useEffect, useState, useCallback, useRef, useMemo } from 'react';
import { uiZoom } from '../store/ui-zoom';
import { useDatabank } from '../hooks/useDatabank';
import { useLibraryLoad } from '../store/library-load-store';
import { databankStore, contentCollapsePlan, isElectron, AUTOBIND_RULE_LABEL } from '../store/databank-store';
import type { CollapsedFileInfo, DatabankBinding, DatabankFile, DonorBackupInfo, DonorEntry, FileDetail, FolderNode, MetadataGroup, ModelGroup, PdfSearchOutcome, SearchResult, ViewMode } from '../store/databank-store';
import { useRecentDrops } from '../store/recent-drops';
import { recentlyAdded } from '../store/recently-added';
import { pdfIndexClient } from '../pdf/pdf-index-client';
import type { PdfIndexFailedEntry } from '../pdf/pdf-index-client';
import { boardStore } from '../store/board-store';
import { pdfStore } from '../store/pdf-store';
import { ensurePdfPanel, ensureBoardPanel } from '../store/dockview-api';
import { beginPdfOpen, loadLibraryBoard, openFolderFileFromCache } from '../store/file-actions';
import { loadBoardWithAscSiblings } from '../store/asc-open';
import { lookupBoard } from '../store/apple-boards';
import { IconStack2, IconHistory, IconFolder, IconHash, IconPin, IconPinFilled, IconSettings, IconChevronsUp, IconChevronDown, IconDatabase, IconDeviceDesktop, IconCheck, IconFileText, IconExternalLink, IconDownload, IconFolderOpen, IconPencil } from '@tabler/icons-react';
import { log } from '../store/log-store';
import { fetchWithCloudRetry, readCloudError, formatCloudErrorToast } from '../store/fetch-with-cloud-retry';
import { ObdSection } from '../components/ObdSection';
import { LibraryAssetViewer } from '../components/LibraryAssetViewer';
import { IntelligentLibraryWorkspace } from '../components/IntelligentLibraryWorkspace';
import { showSidebarTab } from '../components/Sidebar.utils';
import { FolderLibraryChip, FolderLibraryEmptyState } from '../components/FolderLibraryControls';
import { useT, useLanguage } from '../i18n/react';
import { msg, fmtBytes, fmtDate, type MessageRef } from '../i18n';

/** The translator a component gets from `useT()`; helpers outside a component take it as a parameter. */
type TFn = ReturnType<typeof useT>;

/** Persisted tree expansion state — survives tab switches and page reloads.
 *  Closing a parent keeps children's keys in the Set so re-opening restores them. */
function usePersistedExpanded(storageKey: string, defaultKeys: string[] = []): [Set<string>, (key: string) => void, () => void, (keys: string[]) => void] {
  const [expanded, setExpanded] = useState<Set<string>>(() => {
    try {
      const raw = localStorage.getItem(storageKey);
      if (raw) return new Set(JSON.parse(raw) as string[]);
    } catch { /* ignore */ }
    return new Set(defaultKeys);
  });

  const toggle = useCallback((key: string) => {
    setExpanded(prev => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      try { localStorage.setItem(storageKey, JSON.stringify([...next])); } catch { /* ignore */ }
      return next;
    });
  }, [storageKey]);

  const collapseAll = useCallback(() => {
    const empty = new Set<string>();
    setExpanded(empty);
    try { localStorage.setItem(storageKey, '[]'); } catch { /* ignore */ }
  }, [storageKey]);

  /** Opens every key in `keys` (a path's ancestors), leaving the rest as is. */
  const expandPaths = useCallback((keys: string[]) => {
    setExpanded(prev => {
      if (keys.every(k => prev.has(k))) return prev;
      const next = new Set(prev);
      for (const k of keys) next.add(k);
      try { localStorage.setItem(storageKey, JSON.stringify([...next])); } catch { /* ignore */ }
      return next;
    });
  }, [storageKey]);

  return [expanded, toggle, collapseAll, expandPaths];
}

/** Returns `value` after `delayMs` ms of stillness — empty values short-circuit
 *  the delay so clearing the search feels instant. Used to keep the filter
 *  input responsive on large libraries where per-keystroke re-filtering blocks
 *  the input event loop. */
function useDebouncedValue<T extends string>(value: T, delayMs: number): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    if (value === debounced) return;
    // Empty values short-circuit the debounce so clearing the search feels
    // instant. Both paths schedule via setTimeout (rather than a synchronous
    // setState in this effect) — same async update shape, avoids the
    // react-hooks "cascading renders" error.
    const delay = value === '' ? 0 : delayMs;
    const id = setTimeout(() => setDebounced(value), delay);
    return () => clearTimeout(id);
  }, [value, debounced, delayMs]);
  return debounced;
}

/** Rows the bind picker renders before asking the user to narrow. */
const BIND_PICKER_VISIBLE = 200;

const MULTILAYER_FORMATS = new Set(['TVW', 'ALLEGRO_BRD']);
/** Extensions that always indicate multi-layer formats (format_id may not be set by backend) */
const MULTILAYER_EXTENSIONS = new Set(['.tvw']);

function tailTruncate(s: string, max = 60) {
  return s.length > max ? '...' + s.slice(-(max - 3)) : s;
}

/** Render an FTS5 snippet safely. SQLite's snippet() wraps each match in
 *  literal `<b>` / `</b>` delimiters; the rest is the user's PDF text which
 *  may contain arbitrary HTML (`<script>`, `<img onerror=…>`, etc.). Split
 *  on the delimiters and render the segments as plain React text — React
 *  auto-escapes — wrapping the marked segments in <b> elements. The only
 *  HTML that ever ends up in the DOM is the literal <b>; nothing the
 *  attacker controls. */
function donorStatusLabel(t: TFn, s?: string): string {
  switch (s) {
    // i18n: PDF text-index status badge on a donor row
    case 'indexed': return t('library.donors.status.indexed', 'Indexed');
    case 'indexing': return t('library.donors.status.indexing', 'Indexing…');
    case 'pending': return t('library.donors.status.pending', 'Pending');
    case 'failed': return t('library.donors.status.failed', 'Failed');
    // i18n: the PDF has no extractable text
    case 'empty': return t('library.donors.status.empty', 'No text');
    // i18n: a byte-identical copy of another PDF; only the original is indexed
    case 'duplicate': return t('library.donors.status.duplicate', 'Duplicate');
    default: return t('library.donors.status.unknown', 'Unknown');
  }
}

function renderSnippet(snippet: string): React.ReactNode[] {
  const out: React.ReactNode[] = [];
  let rest = snippet;
  let key = 0;
  while (rest.length > 0) {
    const open = rest.indexOf('<b>');
    if (open < 0) { out.push(rest); break; }
    if (open > 0) out.push(<span key={key++}>{rest.slice(0, open)}</span>);
    rest = rest.slice(open + 3);
    const close = rest.indexOf('</b>');
    if (close < 0) { out.push(<b key={key++}>{rest}</b>); break; }
    out.push(<b key={key++}>{rest.slice(0, close)}</b>);
    rest = rest.slice(close + 4);
  }
  return out;
}

/** The PDF search status strip: why a search ended other than with the full
 *  answer, and whether there is an index to search at all. Lives above the
 *  results so the list never jumps; says nothing while a search runs or when
 *  it simply finished. */
function PdfSearchStatus({ outcome, shown, indexState, indexReason, onRetry }: {
  outcome: PdfSearchOutcome | null;
  shown: number;
  indexState: 'unknown' | 'ok' | 'unavailable';
  indexReason: string;
  onRetry: () => void;
}) {
  const t = useT();
  if (outcome?.kind === 'failed' && outcome.code !== 'cancelled') {
    const text = outcome.code === 'too_short'
      ? t('library.pdfSearch.tooShort', 'Search terms need at least 2 letters or digits.')
      // i18n: {reason} is a lower-case clause from the server or the store, e.g. "the answer was cut off before it finished"
      : t('library.pdfSearch.failed', 'Search failed: {reason}.', { reason: outcome.reason });
    return (
      <div className="library-search-results-header library-pdf-search-status" data-testid="pdf-search-failed">
        <span>{text}</span>
        {outcome.code !== 'too_short' && outcome.code !== 'no_index' && outcome.code !== 'no_server' && (
          <button className="library-search-btn" onClick={onRetry}>{t('library.pdfSearch.retry', 'Retry')}</button>
        )}
      </div>
    );
  }
  if (outcome?.kind === 'done' && (outcome.partial || outcome.ignored.length > 0)) {
    const parts: string[] = [];
    if (outcome.partial) {
      parts.push(outcome.reason === 'time'
        ? t('library.pdfSearch.partialTime', 'Showing what was found in 10 s ({n} files) — add a word to narrow the search.', { n: shown })
        : t('library.pdfSearch.partialCount', 'Showing the first {n} files — add a word to narrow the search.', { n: shown }));
    }
    // i18n: the search words that were dropped for being under two characters; {terms} lists them
    if (outcome.ignored.length > 0) parts.push(t('library.pdfSearch.ignored', 'Ignored (too short): {terms}', { terms: outcome.ignored.join(' ') }));
    return (
      <div className="library-search-results-header library-pdf-search-status" data-testid="pdf-search-partial">
        {parts.map((p) => <span key={p}>{p}</span>)}
      </div>
    );
  }
  if (indexState === 'unavailable') {
    return (
      <div className="library-search-results-header library-pdf-search-status" data-testid="pdf-index-unavailable">
        <span>{/* i18n: {reason} is a lower-case clause, e.g. "this server has no PDF text index" */ t('library.pdfSearch.unavailable', 'PDF text search is not available: {reason}.', { reason: indexReason })}</span>
      </div>
    );
  }
  return null;
}

// Global setter for toolbar search integration
let _externalSearchSetter: ((q: string) => void) | null = null;
export function setLibrarySearch(query: string): void {
  _externalSearchSetter?.(query);
}

/** Compute a "rate/min · ETA Xh Ym" string for index progress bars.
 *  started_at is an ISO-8601 string (from the backend wire format). */
export function fmtIndexEta(p: { running: boolean; total: number; done: number; started_at: number }): string {
  if (!p.running || !p.started_at || p.done <= 0) return '';
  // started_at is unix SECONDS (backend time.Now().Unix()), not an ISO string.
  const elapsed = Math.max(1, Math.floor(Date.now() / 1000) - p.started_at);
  const rate = p.done / elapsed; // files/sec
  if (rate <= 0) return '';
  const remain = Math.max(0, p.total - p.done);
  const etaSec = Math.round(remain / rate);
  const h = Math.floor(etaSec / 3600), m = Math.floor((etaSec % 3600) / 60);
  const eta = h > 0 ? `${h}h ${m}m` : `${m}m`;
  return `${(rate * 60).toFixed(1)}/min · ETA ${eta}`;
}

/** How long the folder-source dropdown stays open after the Folders tab is
 *  clicked before it auto-dismisses (hover over it to pause). */
const SOURCE_MENU_MS = 4000;

export function LibraryPanel() {
  const t = useT();
  const {
    files, folderTree, folderTreeLoading, scanStatus, viewMode, selectedFileId,
    selectedFileDetail, loadStatus, loadError,
    autoPdf, backendState, backendRetryDelaySec,
    libraryPath, localLibrary, folderState,
    browseMode, browseResult, browsing,
    stats, filesComplete, loading,
    filesVersion,
    donorIds,
    pdfIndexProgress, pdfIndexStats, pdfIndexState, pdfIndexReason, dedupProgress,
    pendingPdfSearch,
  } = useDatabank();
  const libraryLoad = useLibraryLoad();
  // The local-folder library replaces the server one in the backend-free
  // builds. `supported` is a build/browser fact; the state check keeps the
  // controls visible for a folder picked before a browser update.
  const folderLibraryUi = databankStore.folderLibrarySupported || folderState.kind !== 'none';
  void donorIds; // consumed by FileDetailPane and ContextMenu via databankStore.isDonor

  // Tree groupings are O(N) at 100k entries — only compute the one the user
  // is actually looking at. Each is internally version-cached in the store
  // (keyed on _filesVersion), so flipping back to a previously-rendered tab
  // is free. We key these memos on `filesVersion` (a monotonic counter bumped
  // on every mutation), NOT on `files`: streaming/cache-restore appends push
  // into the store's array in place, so its reference is stable across a load
  // and a `[viewMode, files]` dep would short-circuit — returning the tree
  // captured when the array was still empty (stale/empty trees on first load
  // or any rescan). `filesVersion` changes on every batch, forcing a re-grab.
  const metadataTree = useMemo(
    () => viewMode === 'metadata' ? databankStore.metadataTree : null,
    [viewMode, filesVersion],
  );
  // Sidecar folder-tree of files the resolver couldn't categorise (no brand
  // AND no ODM). Renders under "---unrecognized---" separator in MetadataView.
  const unrecognizedFolderTree = useMemo(
    () => viewMode === 'metadata' ? databankStore.unrecognizedFolderTree : null,
    [viewMode, filesVersion],
  );
  const modelTree = useMemo(
    () => viewMode === 'model' ? databankStore.modelTree : null,
    [viewMode, filesVersion],
  );
  const [localSearch, setLocalSearch] = useState('');
  const [workspaceMode, setWorkspaceMode] = useState(false);
  const [assetPreview, setAssetPreview] = useState<{ file: File; kind: 'bios' | 'image' } | null>(null);
  const [failedList, setFailedList] = useState<PdfIndexFailedEntry[] | null>(null);
  const [failedListLoading, setFailedListLoading] = useState(false);
  const [retrying, setRetrying] = useState(false);
  // Status bar collapse (single-row by default; auto-expands while an operation
  // is pending, or on click).
  const [statusOpen, setStatusOpen] = useState(false);
  // Folder-source (DB / Live) dropdown: pops open when the Folders tab is
  // clicked and auto-dismisses after a short window — no permanent toolbar row.
  const [sourceMenuOpen, setSourceMenuOpen] = useState(false);
  const sourceMenuTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const sourceMenuWrapRef = useRef<HTMLDivElement>(null);
  const armSourceMenuTimeout = useCallback(() => {
    if (sourceMenuTimerRef.current) clearTimeout(sourceMenuTimerRef.current);
    sourceMenuTimerRef.current = setTimeout(() => setSourceMenuOpen(false), SOURCE_MENU_MS);
  }, []);
  const closeSourceMenu = useCallback(() => {
    if (sourceMenuTimerRef.current) clearTimeout(sourceMenuTimerRef.current);
    setSourceMenuOpen(false);
  }, []);
  // Dismiss on outside click; always clear the timer on unmount.
  useEffect(() => {
    if (!sourceMenuOpen) return;
    const onDown = (e: MouseEvent) => {
      if (sourceMenuWrapRef.current && !sourceMenuWrapRef.current.contains(e.target as Node)) closeSourceMenu();
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [sourceMenuOpen, closeSourceMenu]);
  useEffect(() => () => { if (sourceMenuTimerRef.current) clearTimeout(sourceMenuTimerRef.current); }, []);

  // PDF tab sub-menu (PDF search / Donor boards) — same auto-dismiss dropdown
  // system as the Folders source menu above, but its own state so the two
  // never collide.
  const [pdfMenuOpen, setPdfMenuOpen] = useState(false);
  const pdfMenuTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pdfMenuWrapRef = useRef<HTMLDivElement>(null);
  const armPdfMenuTimeout = useCallback(() => {
    if (pdfMenuTimerRef.current) clearTimeout(pdfMenuTimerRef.current);
    pdfMenuTimerRef.current = setTimeout(() => setPdfMenuOpen(false), SOURCE_MENU_MS);
  }, []);
  const closePdfMenu = useCallback(() => {
    if (pdfMenuTimerRef.current) clearTimeout(pdfMenuTimerRef.current);
    setPdfMenuOpen(false);
  }, []);
  useEffect(() => {
    if (!pdfMenuOpen) return;
    const onDown = (e: MouseEvent) => {
      if (pdfMenuWrapRef.current && !pdfMenuWrapRef.current.contains(e.target as Node)) closePdfMenu();
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [pdfMenuOpen, closePdfMenu]);
  useEffect(() => () => { if (pdfMenuTimerRef.current) clearTimeout(pdfMenuTimerRef.current); }, []);
  // Focus targets so switching tabs drops the caret into the relevant field.
  const filterInputRef = useRef<HTMLInputElement>(null);
  const pdfSearchInputRef = useRef<HTMLInputElement>(null);

  // Active tree's collapse-all fn registered into this ref by whichever view
  // is currently rendered (FolderView / MetadataView / ModelView). The chrome
  // button below dispatches through it so the affordance lives in a fixed
  // panel-chrome position instead of floating inside the scrolling tree.
  const treeCollapseAllRef = useRef<(() => void) | null>(null);
  const [treeHasExpanded, setTreeHasExpanded] = useState(false);
  const registerTreeCollapseAll = useCallback((
    fn: (() => void) | null,
    hasExpanded: boolean,
  ) => {
    treeCollapseAllRef.current = fn;
    setTreeHasExpanded(hasExpanded);
  }, []);

  const showFailedList = useCallback(async () => {
    setFailedListLoading(true);
    const list = await pdfIndexClient.failed();
    setFailedList(list ?? []);
    setFailedListLoading(false);
  }, []);

  const handleRetryFailed = useCallback(async () => {
    setRetrying(true);
    await pdfIndexClient.reindex('failed');
    databankStore.startPdfIndexPolling();
    setFailedList(null);
    setRetrying(false);
  }, []);

  // Register external setter
  useEffect(() => {
    _externalSearchSetter = setLocalSearch;
    return () => { if (_externalSearchSetter === setLocalSearch) _externalSearchSetter = null; };
  }, []);
  // PDF Search tab state
  const [pdfQuery, setPdfQuery] = useState('');
  const [pdfScope, setPdfScope] = useState<'all' | 'donor'>('all');
  const [pdfResults, setPdfResults] = useState<SearchResult[]>([]);
  const [pdfSearching, setPdfSearching] = useState(false);
  // How the last search ended — null while one runs or before the first.
  // "No results" is only ever said for a search that finished.
  const [pdfOutcome, setPdfOutcome] = useState<PdfSearchOutcome | null>(null);
  // Tracks the in-flight stream so a new search can abort the previous one.
  const pdfSearchAbort = useRef<AbortController | null>(null);
  // Buffer + flush plumbing: incoming results accumulate here and are flushed
  // to React state on a ~80ms interval so a query yielding hundreds of rows
  // re-renders the list a handful of times instead of once per line.
  const pdfBufferRef = useRef<SearchResult[]>([]);
  const pdfFlushTimer = useRef<ReturnType<typeof setInterval> | null>(null);

  // Shared streaming runner used by both the manual Search button and the
  // context-menu "Search in donors/PDFs" pending-search path.
  const streamPdfSearch = useCallback((query: string, scope: 'all' | 'donor') => {
    if (!query.trim()) return;
    // Abort any in-flight stream; the new run takes ownership of pdfSearching.
    pdfSearchAbort.current?.abort();
    const controller = new AbortController();
    pdfSearchAbort.current = controller;

    pdfBufferRef.current = [];
    setPdfResults([]);
    setPdfSearching(true);
    setPdfOutcome(null);

    const flush = () => {
      if (pdfBufferRef.current.length === 0) return;
      const batch = pdfBufferRef.current;
      pdfBufferRef.current = [];
      setPdfResults(prev => [...prev, ...batch]);
    };
    if (pdfFlushTimer.current) clearInterval(pdfFlushTimer.current);
    pdfFlushTimer.current = setInterval(flush, 80);

    const stopFlush = () => {
      if (pdfFlushTimer.current) { clearInterval(pdfFlushTimer.current); pdfFlushTimer.current = null; }
      flush();
    };

    databankStore.searchPdfsStream(
      query,
      scope,
      {
        onResult: (r) => { pdfBufferRef.current.push(r); },
        onCounts: (counts) => {
          // Patch hit_count for already-rendered + still-buffered results,
          // then order by it: the server streams files in the order it finds
          // them (it no longer ranks pages), so the files with the most
          // matching pages move to the top once the counts are in.
          stopFlush();
          const withCount = (r: SearchResult) =>
            counts[r.file_id] != null ? { ...r, hit_count: counts[r.file_id] } : r;
          setPdfResults(prev => prev.map(withCount)
            .sort((a, b) => (b.hit_count ?? 1) - (a.hit_count ?? 1)));
        },
      },
      controller.signal,
    ).then((outcome) => {
      if (pdfSearchAbort.current === controller) setPdfOutcome(outcome);
    }).finally(() => {
      stopFlush();
      // Only the run that still owns the controller clears searching — a
      // superseded run (whose controller was replaced) leaves it to the new run.
      if (pdfSearchAbort.current === controller) {
        pdfSearchAbort.current = null;
        setPdfSearching(false);
      }
    });
  }, []);

  const cancelPdfSearch = useCallback(() => {
    pdfSearchAbort.current?.abort();
    pdfSearchAbort.current = null;
    setPdfSearching(false);
    setPdfOutcome({ kind: 'failed', reason: 'cancelled', code: 'cancelled' });
  }, []);

  const runPdfSearch = useCallback((scopeOverride?: 'all' | 'donor') => {
    streamPdfSearch(pdfQuery, scopeOverride ?? pdfScope);
  }, [pdfQuery, pdfScope, streamPdfSearch]);

  // Clean up the flush interval + abort the stream on unmount.
  useEffect(() => () => {
    pdfSearchAbort.current?.abort();
    if (pdfFlushTimer.current) clearInterval(pdfFlushTimer.current);
  }, []);
  const donorResults = useMemo(() => pdfResults.filter(r => r.is_donor), [pdfResults]);
  const otherResults = useMemo(() => pdfResults.filter(r => !r.is_donor), [pdfResults]);

  // Bench tab — donor management state.
  const [donorList, setDonorList] = useState<DonorEntry[]>([]);
  const [donorBackups, setDonorBackups] = useState<DonorBackupInfo[]>([]);

  const refreshDonorList = useCallback(() => {
    databankStore.listDonors().then(setDonorList);
  }, []);

  // Load donor list + backups when the Bench tab is shown.
  useEffect(() => {
    if (viewMode !== 'bench') return;
    refreshDonorList();
    databankStore.listDonorBackups().then(setDonorBackups);
  }, [viewMode, refreshDonorList]);

  // Poll while any donor is still indexing/pending so the badge advances to its terminal state.
  useEffect(() => {
    if (viewMode !== 'bench') return;
    const pending = donorList.some(d => d.index_status === 'pending' || d.index_status === 'indexing');
    if (!pending) return;
    const timer = setInterval(refreshDonorList, 2000);
    return () => clearInterval(timer);
  }, [viewMode, donorList, refreshDonorList]);

  // Pick up a pending PDF search set by ContextMenu "Search in donors/PDFs".
  // Keyed on the reactive `pendingPdfSearch` snapshot value (not viewMode), so
  // it fires even when the Library is already on the search tab — the sidebar
  // keeps LibraryPanel mounted (display:none), so a viewMode no-op wouldn't
  // re-run an effect keyed on viewMode.
  useEffect(() => {
    if (!pendingPdfSearch) return;
    const { query, scope } = pendingPdfSearch;
    databankStore.clearPendingPdfSearch();
    // Defer the state updates off the synchronous effect pass (avoids the
    // cascading-render lint and keeps the store mutation cleanly separated).
    queueMicrotask(() => {
      setPdfQuery(query);
      setPdfScope(scope);
      streamPdfSearch(query, scope);
    });
  }, [pendingPdfSearch, streamPdfSearch]);

  // Debounced mirror of `localSearch` driving the actual filter pipeline. The
  // input itself uses `localSearch` so typing stays responsive; everything
  // downstream (filterFile, view re-renders) keys off `debouncedSearch` so
  // large libraries don't re-filter on every keystroke. Cleared values
  // short-circuit the delay since "x" is meant to feel instant.
  const debouncedSearch = useDebouncedValue(localSearch, 200);

  // Client-side filter: free-text search across ALL file metadata — folder
  // path, filename, board number, manufacturer, model, extension, file type.
  // The identifier a user types (e.g. an Apple A-number like "A2991") often
  // lives only in the folder PATH — the A2991 boardview is named
  // "820-02935-05.brd" but sits in ".../A2991 820-02935/" — so path must be
  // searched or the board is missed. Each whitespace-separated token must
  // match (AND); space/dash-insensitive so "820-02935" == "82002935".
  const searchFilter = debouncedSearch.trim().toLowerCase();
  const filterFile = useCallback((f: DatabankFile) => {
    if (!searchFilter) return true;
    const norm = (s: string) => s.replace(/[\s-]/g, '');
    const hay = norm(
      `${f.path} ${f.filename} ${f.board_number ?? ''} ${f.model ?? ''} ${f.manufacturer ?? ''} ${f.board_manufacturer ?? ''} ${f.extension ?? ''} ${f.file_type ?? ''}`.toLowerCase(),
    );
    return searchFilter.split(/\s+/).every((tok) => {
      const needle = norm(tok);
      return !needle || hay.includes(needle);
    });
  }, [searchFilter]);

  // Load data on mount.
  //
  // The actual data fetch is kicked off at app boot via App.tsx →
  // databankStore.ensureLoaded(). Here we just refresh the scan-progress
  // status so an in-flight scan started in a previous session shows its
  // current progress on the first render of this panel. checkScanStatus
  // is cheap and idempotent.
  useEffect(() => {
    databankStore.checkScanStatus();
  }, []);

  // When the user switches to a tab that needs the full file list, hydrate
  // it now (no-op if already complete). Idempotent and coalesced upstream.
  useEffect(() => {
    if (localLibrary || filesComplete) return;
    if (viewMode === 'history') return;
    databankStore.fetchFiles();
  }, [viewMode, filesComplete, localLibrary]);

  // Fetch folder tree only the first time the user opens the Folders tab
  // in database mode. For Electron mode the tree is built during _electronScan
  // and folderTree is already populated — no fetch needed.
  useEffect(() => {
    if (localLibrary) return;
    if (viewMode !== 'folders' || browseMode !== 'database') return;
    if (folderTree) return;
    databankStore.fetchTree();
  }, [viewMode, browseMode, folderTree, localLibrary]);

  const handleSetViewMode = useCallback((mode: ViewMode, focusInput = true) => {
    databankStore.setViewMode(mode);
    // Entering Folders (incl. re-clicking the already-active tab) briefly pops
    // the DB/Live source dropdown so it can be switched, then auto-dismisses.
    if (mode === 'folders') {
      setSourceMenuOpen(true);
      armSourceMenuTimeout();
    } else {
      closeSourceMenu();
    }
    // PDF and Donor boards are sub-views of the PDF tab; close its menu when
    // navigating away to any other tab.
    if (mode !== 'search' && mode !== 'bench') closePdfMenu();
    if (!focusInput) return;
    // Focus the relevant search field on an explicit tab switch so the user can
    // type-to-filter / search immediately. rAF: the target input for the new
    // tab may not be mounted until after this render commits.
    requestAnimationFrame(() => {
      if (mode === 'search') pdfSearchInputRef.current?.focus();
      else if (mode !== 'bench') filterInputRef.current?.focus();
    });
    // armSourceMenuTimeout/closeSourceMenu are stable useCallback refs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Model tab is hidden (Board# now groups by model). If a user's persisted
  // viewMode is the now-unreachable 'model', fall back to Board# once on mount
  // so they aren't stuck on a view with no tab to leave it.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { if (viewMode === 'model') handleSetViewMode('metadata', false); }, []);

  const handleOpenFile = useCallback(async (file: DatabankFile, pageNum?: number) => {
    databankStore.selectFile(file.id);
    databankStore.addToHistory(file);
    let pdfFailed: ((err: unknown) => void) | null = null;
    try {
      // BIOS and image assets use a dedicated read-only viewer; never route
      // firmware bytes into the board or PDF parser.
      if (file.file_type === 'bios' || file.file_type === 'image') {
        const asset = await databankStore.fetchFileBuffer(file);
        setAssetPreview({ file: asset, kind: file.file_type });
        log.ui.log(`Opened ${file.file_type} in the read-only Library viewer: ${file.filename}`);
        return;
      }
      // A board or PDF that is already cached opens without the folder —
      // which is the difference between "pick the folder again" once per
      // session and once per file.
      if (await openFolderFileFromCache(file)) return;
      // A PDF's panel and load state start before the download.
      if (file.file_type === 'pdf') pdfFailed = beginPdfOpen(file.filename, { downloading: true });
      const fileObj = await databankStore.fetchFileBuffer(file);
      if (file.file_type === 'board') {
        // Split .asc deliveries open as one board — see loadLibraryBoard.
        await loadLibraryBoard(file, fileObj);

        // Fetch bindings and auto-load bound PDFs (if enabled)
        if (autoPdf) {
          const detail = await databankStore.fetchFileDetail(file.id);
          if (detail?.bindings) {
            for (const binding of detail.bindings) {
              if (!binding.auto_open) continue;
              try {
                const pdfFile = databankStore.fileById(binding.pdf_file_id);
                if (!pdfFile) continue;
                const failed = beginPdfOpen(pdfFile.filename, { panel: false, downloading: true });
                try {
                  const pdfObj = await databankStore.fetchFileBuffer(pdfFile);
                  boardStore.addPdf(pdfObj);
                  boardStore.addPdfBinding(boardStore.activeTabId!, pdfObj.name);
                  await pdfStore.loadFile(pdfObj, pdfFile.id);
                  ensurePdfPanel(pdfObj.name);
                } catch (err) {
                  failed(err);
                  throw err;
                }
              } catch (err) {
                log.ui.error('Failed to load bound PDF:', err);
              }
            }
            // Re-activate the board panel so auto-loaded PDFs don't steal focus
            const activeTab = boardStore.activeTabId;
            if (activeTab != null) {
              // The tab's own name — a merged .asc board is named after the
              // board rather than the section that was clicked.
              ensureBoardPanel(activeTab, boardStore.activeTab?.fileName ?? fileObj.name);
            }
          }
        }
      } else if (file.file_type === 'pdf') {
        boardStore.addPdf(fileObj);
        const matchedBoardName = boardStore.autoBindPdf(fileObj.name);
        // Promote a strong match (filename or metadata) to a persistent DB
        // binding when both files are in the databank and no binding yet
        // exists. This is what makes "open board, open matching PDF →
        // they're permanently linked" actually work without the user
        // touching the + button.
        let promoteBoardDbFile: DatabankFile | null = null;
        if (matchedBoardName) {
          // Filename-based match (Apple 820-XXXXX heuristic via boardStore).
          promoteBoardDbFile = databankStore.fileByFilename(matchedBoardName) ?? null;
        }
        if (!promoteBoardDbFile) {
          // Metadata-based match: any open board tab whose file shares
          // board_number or manufacturer+model with this PDF. Pick the best
          // metadata match across open tabs.
          let bestScore = 0;
          for (const tab of boardStore.tabs) {
            const tabDb = databankStore.fileByFilename(tab.fileName);
            if (!tabDb) continue;
            const s = metadataMatchScore(tabDb, file);
            if (s > bestScore) {
              bestScore = s;
              promoteBoardDbFile = tabDb;
            }
          }
          if (bestScore < 60) promoteBoardDbFile = null;
        }
        if (promoteBoardDbFile) {
          try {
            const detail = await databankStore.fetchFileDetail(promoteBoardDbFile.id);
            const alreadyBound = detail?.bindings.some(b => b.pdf_file_id === file.id) ?? false;
            if (!alreadyBound) {
              await databankStore.createBinding(promoteBoardDbFile.id, file.id, 'schematic', true);
              // Read selectedFileId off the store rather than the closure
              // — the FileRow memoization comment below explains why we
              // keep `selectedFileId` out of this useCallback's deps.
              const sel = databankStore.selectedFileId;
              if (sel) databankStore.fetchFileDetail(sel);
            }
          } catch (err) {
            log.ui.error('Failed to promote match to DB binding:', err);
          }
        }
        await pdfStore.loadFile(fileObj, file.id);
        ensurePdfPanel(fileObj.name);
        pdfStore.switchTo(fileObj.name);
        // Navigate to the specific page from the search result
        if (pageNum) {
          pdfStore.goToPage(pageNum);
        }
      }
    } catch (err) {
      log.ui.error('Failed to open file:', err);
      pdfFailed?.(err);
      // A local-folder library whose index outlived its file access fails
      // here and nowhere else — the Debug panel is not where the user is
      // looking, so say it where they clicked.
      if (databankStore.folderMode) {
        boardStore.addToast(err instanceof Error ? err.message : t('toast.library.couldNotOpen', 'Could not open "{file}"', { file: file.filename }), 'error');
      }
    }
    // `files` is intentionally absent: the binding lookup goes through
    // `databankStore.fileById` (always current). Re-creating this callback
    // on every store notify would invalidate FileRow memoization and cost
    // more than the current binding-resolution Map lookup saves.
  }, [autoPdf, t]);

  /** Opens a PDF Search hit at its page, then fires the in-document search so
   *  the matching text is highlighted.
   *
   *  Robust open: we don't depend on `databankStore.fileById(r.file_id)` being
   *  populated (it isn't when the session jumped straight to the PDF-search
   *  tab without loading the full file list). A SearchResult already carries
   *  the only fields the open path reads — `id`, `path`, `filename`, and the
   *  fact that PDF-search hits are always PDFs — so we synthesize a minimal
   *  DatabankFile when the cached object is missing.
   *
   *  Reliable auto-find: instead of a fixed 300 ms timeout (which raced text
   *  extraction on large PDFs and found nothing), we await
   *  pdfStore.whenTextReady(fileName, pageNum) so searchText runs only once the
   *  target page's text is actually in memory. */
  const handleOpenSearchHit = useCallback(async (r: SearchResult) => {
    const file: DatabankFile = databankStore.fileById(r.file_id) ?? ({
      id: r.file_id,
      path: r.path,
      filename: r.filename,
      file_type: 'pdf',
      // mod_time gates the File.lastModified fed to pdf.js / cache keys; 0 is
      // a safe sentinel for a synthesized entry (the real value, if any, is
      // irrelevant to opening + searching this hit).
      mod_time: 0,
    } as DatabankFile);
    await handleOpenFile(file, r.page_num);
    const query = pdfQuery;
    if (query.trim()) {
      // The doc is now the active PDF (handleOpenFile switched to it). Wait for
      // its text pages to be ready (up to ~10 s) before searching.
      await pdfStore.whenTextReady(file.filename, r.page_num ?? 1);
      pdfStore.searchText(query, 'lookup');
    }
  }, [handleOpenFile, pdfQuery]);

  /** Single-click a PDF-search result: select it + load its detail so the
   *  shared FileDetailPane info section appears (same model as the tree
   *  views' handleSelectFile). */
  const handleSelectResult = useCallback((fileId: number) => {
    databankStore.selectFile(fileId);
    databankStore.fetchFileDetail(fileId);
  }, []);

  const handleSelectFile = useCallback((file: DatabankFile) => {
    databankStore.selectFile(file.id);
    databankStore.fetchFileDetail(file.id);
  }, []);

  /** Open a donor PDF (double-click / Enter). Synthesizes a DatabankFile when
   *  the donor isn't in the loaded file list, mirroring handleOpenSearchHit. */
  const handleOpenDonor = useCallback(async (d: DonorEntry) => {
    const file: DatabankFile = databankStore.fileById(d.file_id) ?? ({
      id: d.file_id, path: d.path, filename: d.filename, file_type: 'pdf', mod_time: 0,
    } as DatabankFile);
    await handleOpenFile(file);
  }, [handleOpenFile]);

  const handleCreateBinding = useCallback(async (
    boardFileId: number,
    pdfFileId: number,
    category?: string,
    autoOpen?: boolean,
  ) => {
    await databankStore.createBinding(boardFileId, pdfFileId, category, autoOpen);
    if (selectedFileId) databankStore.fetchFileDetail(selectedFileId);
  }, [selectedFileId]);

  const handleUpdateBinding = useCallback(async (
    bindingId: number,
    patch: { category?: string; auto_open?: boolean },
  ) => {
    await databankStore.updateBinding(bindingId, patch);
    if (selectedFileId) databankStore.fetchFileDetail(selectedFileId);
  }, [selectedFileId]);

  const handleDeleteBinding = useCallback(async (bindingId: number) => {
    await databankStore.deleteBinding(bindingId);
    if (selectedFileId) databankStore.fetchFileDetail(selectedFileId);
  }, [selectedFileId]);

  // Guards against rapid double-clicks on the index buttons: without it each
  // click fires an independent request and every one that comes back 409 pops
  // its own blocking confirm() dialog, stacking one prompt per click.
  const indexInFlightRef = useRef(false);
  const handleIndexFolder = useCallback(async (folderPath: string) => {
    if (indexInFlightRef.current) return;
    indexInFlightRef.current = true;
    try {
      const res = await pdfIndexClient.indexFolder(folderPath);
      if (res.status === 409) {
        if (confirm(t('library.index.alreadyRunning', 'An index is already running. Stop it and index this folder instead?'))) {
          await pdfIndexClient.stop();
          await new Promise(r => setTimeout(r, 600));
          await pdfIndexClient.indexFolder(folderPath);
          databankStore.startPdfIndexPolling();
        }
        return;
      }
      if (res.ok) {
        databankStore.startPdfIndexPolling();
      }
    } finally {
      indexInFlightRef.current = false;
    }
  }, [t]);

  const scanning = scanStatus?.running ?? false;
  const { boardCount, pdfCount } = useMemo(() => {
    // Stats are authoritative — they reflect the full database even when we
    // only loaded a partial subset of files (History fast path). Fall back
    // to counting `files` when stats haven't arrived yet (cold load).
    if (stats) return { boardCount: stats.boards, pdfCount: stats.pdfs };
    let b = 0, p = 0;
    for (const f of files) { if (f.file_type === 'board') b++; else if (f.file_type === 'pdf') p++; }
    return { boardCount: b, pdfCount: p };
    // `files` is read in the body but mutated in place during streaming, so
    // its reference is stable — key on `filesVersion` to re-count each batch.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filesVersion, stats]);

  // Stats bar — moved to the panel bottom for visual consistency with
  // SettingsPanel and to keep the tabs row at the natural top of the view.
  const showLoadStrip =
    libraryLoad.phase !== 'idle' && libraryLoad.phase !== 'done';
  const loadStripPct = libraryLoad.total > 0
    ? Math.min(100, Math.round((libraryLoad.done / libraryLoad.total) * 100))
    : 0;
  // i18n: phase labels of the library load progress strip
  const loadStripLabel =
    libraryLoad.phase === 'connecting' ? t('library.load.connecting', 'Connecting')
    : libraryLoad.phase === 'cache' ? t('library.load.cache', 'Restoring cache')
    : libraryLoad.phase === 'streaming' ? t('library.load.streaming', 'Streaming database from server')
    : libraryLoad.phase === 'finalizing' ? t('library.load.finalizing', 'Indexing')
    : libraryLoad.phase === 'error' ? t('library.load.error', 'Load failed')
    : '';
  const loadStrip = showLoadStrip && (
    <div className={`library-loadstrip ${libraryLoad.phase}`} role="status" aria-live="polite">
      <div className="library-loadstrip-bar">
        <div
          className="library-loadstrip-fill"
          style={{ width: `${loadStripPct}%` }}
        />
      </div>
      <div className="library-loadstrip-text">
        <span className="library-loadstrip-phase">{loadStripLabel}</span>
        {libraryLoad.total > 0 ? (
          <span className="library-loadstrip-counter">
            {libraryLoad.done.toLocaleString()} / {libraryLoad.total.toLocaleString()} ({loadStripPct}%)
          </span>
        ) : libraryLoad.done > 0 ? (
          <span className="library-loadstrip-counter">{t('library.load.filesSoFar', '{n, plural, one {# file} other {# files}}', { n: libraryLoad.done })}</span>
        ) : null}
        {/* a failed load's note is the step it was on, not what is happening now */}
        {libraryLoad.note && libraryLoad.phase !== 'error' && (
          <span className="library-loadstrip-note">{libraryLoad.note}</span>
        )}
        {libraryLoad.phase === 'error' && libraryLoad.error && (
          <button
            className="library-scan-btn"
            style={{ marginLeft: 8, padding: '0 6px', fontSize: 10 }}
            onClick={() => { void databankStore.fetchFiles(); }}
            title={libraryLoad.error}
          >
            {t('library.load.retry', 'Retry')}
          </button>
        )}
      </div>
    </div>
  );

  // Completeness guard: after the strip is done (phase==='done'), compare the
  // in-memory file count to the backend stats. A mismatch means the stream
  // truncated mid-flight, IDB returned a torn cache, or a post-scan refetch
  // got skipped — none of which the strip alone surfaces. Show a sticky chip
  // with a one-click reload until the counts agree. Allow a tiny slack in case
  // the scanner adds a row between the stats call and the stream finishing.
  const expectedTotal = stats ? stats.boards + stats.pdfs : 0;
  const loadedTotal = files.length;
  const isIncomplete =
    libraryLoad.phase === 'done'
    && filesComplete
    && expectedTotal > 0
    && loadedTotal + 16 < expectedTotal; // 16 = small slack window
  const incompleteFillPct = expectedTotal > 0
    ? Math.min(100, Math.round((loadedTotal / expectedTotal) * 100))
    : 0;
  // Visually identical to loadStrip so the layout/density doesn't suddenly
  // change between "loading" and "incomplete" — only the fill color shifts.
  const incompleteStrip = isIncomplete && (
    <div className="library-loadstrip error" role="alert">
      <div className="library-loadstrip-bar">
        <div
          className="library-loadstrip-fill"
          style={{ width: `${incompleteFillPct}%` }}
        />
      </div>
      <div className="library-loadstrip-text">
        <span className="library-loadstrip-phase">{t('library.load.incomplete', 'Library load incomplete')}</span>
        <span className="library-loadstrip-counter">
          {loadedTotal.toLocaleString()} / {expectedTotal.toLocaleString()} ({incompleteFillPct}%)
        </span>
        <span className="library-loadstrip-note">{/* i18n: why the load is incomplete: the server's file list stream ended before every row arrived */ t('library.load.streamStopped', 'stream stopped early')}</span>
        <button
          className="library-scan-btn"
          style={{ marginLeft: 8, padding: '0 6px', fontSize: 10 }}
          onClick={() => { void databankStore.fetchFiles({ force: true }); }}
        >
          {t('library.load.reload', 'Reload')}
        </button>
      </div>
    </div>
  );

  // Single-row status by default; auto-expands to the verbose breakdown while a
  // scan / PDF-index / dedup / library-load is in flight, or when the user
  // clicks the summary. The "N failed" button stays reachable in either state.
  const opPending =
    scanning
    || !!pdfIndexProgress?.running
    || !!dedupProgress?.running
    || showLoadStrip
    || isIncomplete;
  const statusExpanded = opPending || statusOpen;
  const summaryText = scanning
    // i18n: status line while the library scan runs; {progress} is "scanned/total" or empty, {phase} the scanner's phase name or empty
    ? t('library.status.scanning', 'Indexing {progress}{phase, select, none {…} other { — {phase}}}', {
        progress: scanStatus && scanStatus.total > 0 ? `${scanStatus.scanned}/${scanStatus.total}` : '',
        phase: scanStatus?.phase || 'none',
      })
    : dedupProgress?.running
      // i18n: status line while the duplicate finder runs; {progress} is "done/total" or empty
      ? t('library.status.dedup', 'Finding duplicates {progress}', { progress: dedupProgress.total > 0 ? `${dedupProgress.done}/${dedupProgress.total}` : '' })
      : pdfIndexProgress?.running
        ? (pdfIndexProgress.total === 0 && pdfIndexProgress.done === 0
          ? t('library.status.pdfIndexCounting', 'Indexing PDFs — counting files…')
          : t('library.status.pdfIndexing', 'Indexing PDFs {done}/{total}', { done: pdfIndexProgress.done, total: pdfIndexProgress.total }))
        // i18n: collapsed library status line; {indexed} is the count of text-indexed PDFs, shown only when known
        : t('library.status.summary', '{boards} boards · {pdfs} PDFs{indexed, select, none {} other { · {indexed} indexed}}', {
            boards: boardCount, pdfs: pdfCount, indexed: pdfIndexStats ? String(pdfIndexStats.indexed) : 'none',
          });
  const statsBar = (
    <div className={`library-statsbar ${statusExpanded ? 'expanded' : 'collapsed'}`}>
      {statusExpanded && loadStrip}
      {statusExpanded && incompleteStrip}
      <div className="library-statsbar-main">
        <button
          type="button"
          className="library-statsbar-summary"
          onClick={() => { if (!opPending) setStatusOpen(o => !o); }}
          disabled={opPending}
          aria-expanded={statusExpanded}
          title={opPending ? undefined : (statusOpen ? t('library.status.hideDetails', 'Hide details') : t('library.status.showDetails', 'Show details'))}
        >
          {!opPending && (
            <IconChevronDown size={13} className={`library-statsbar-caret ${statusOpen ? 'open' : ''}`} />
          )}
          <span className="library-statsbar-summary-text">{summaryText}</span>
        </button>
        {/* Failed PDFs — reachable even when the status is collapsed. */}
        {!pdfIndexProgress?.running && pdfIndexStats && pdfIndexStats.failed > 0 && (
          <button
            className="library-scan-btn"
            style={{ padding: '0 5px', fontSize: 10 }}
            onClick={failedListLoading ? undefined : showFailedList}
            disabled={failedListLoading}
            title={t('library.status.showFailedTitle', 'Show failed PDF files')}
          >
            {failedListLoading ? '…' : /* i18n: button in the status bar: how many PDFs the text indexer could not read */ t('library.status.failedCount', '{n} failed', { n: pdfIndexStats.failed })}
          </button>
        )}
        <div className="library-statsbar-actions">
          {treeHasExpanded && (
            <button
              className="library-scan-btn library-scan-icon"
              onClick={() => treeCollapseAllRef.current?.()}
              title={t('library.status.collapseAll', 'Collapse all open folders in the current view')}
            >
              <IconChevronsUp size={14} />
            </button>
          )}
          <button
            className="library-scan-btn library-scan-icon"
            onClick={() => showSidebarTab('settings')}
            title={t('library.status.openSettings', 'Open Library settings (scan, index, …)')}
          >
            <IconSettings size={14} />
          </button>
        </div>
      </div>
      {statusExpanded && (
        <div className="library-statsbar-detail">
          {scanning ? (
            scanStatus?.last_file && (
              <div className="library-indexing-file" title={scanStatus.last_file}>
                {tailTruncate(scanStatus.last_file)}
              </div>
            )
          ) : (
            <>
              {scanStatus && scanStatus.duration_ms > 0 && (
                <div className="library-scan-result">
                  {/* i18n: result of the last library scan: files added (+), deleted (-) and updated (~) */ t('library.status.lastScan', 'Last scan: +{added} -{deleted} ~{updated} ({scanned}/{total}, {ms}ms)', {
                    added: scanStatus.added, deleted: scanStatus.deleted, updated: scanStatus.updated,
                    scanned: scanStatus.scanned, total: scanStatus.total, ms: scanStatus.duration_ms,
                  })}
                </div>
              )}
              {pdfIndexProgress?.running && (
                <div className="library-indexing">
                  {pdfIndexProgress.total === 0 && pdfIndexProgress.done === 0
                    ? t('library.status.indexCounting', 'Indexing — counting files…')
                    // i18n: PDF text-indexer progress; {threads} is "active/total threads" or empty, {errors} the error count (0 hides it), {eta} a rate and remaining time or empty
                    : t('library.status.indexProgress', 'Indexing {done}/{total}{threads, select, none {} other { · {threads} threads}}{errors, plural, =0 {} other { (# err)}}{eta, select, none {} other { · {eta}}}', {
                        done: pdfIndexProgress.done, total: pdfIndexProgress.total,
                        threads: pdfIndexProgress.workers > 0 ? `${pdfIndexProgress.active_workers}/${pdfIndexProgress.workers}` : 'none',
                        errors: pdfIndexProgress.errors,
                        eta: fmtIndexEta(pdfIndexProgress) || 'none',
                      })}
                </div>
              )}
              {pdfIndexProgress?.running && pdfIndexProgress.current_file && (
                <div className="library-indexing-file" title={pdfIndexProgress.current_file}>
                  {tailTruncate(pdfIndexProgress.current_file)}
                </div>
              )}
              {dedupProgress?.running && (
                <div className="library-indexing">
                  {t('library.status.dedupProgress', 'Finding duplicates {done}/{total}{errors, plural, =0 {} other { (# err)}}', {
                    done: dedupProgress.done, total: dedupProgress.total, errors: dedupProgress.errors,
                  })}
                </div>
              )}
              {!pdfIndexProgress?.running && pdfIndexStats && (
                <div className="library-scan-result">
                  {/* i18n: PDF text index totals: indexed PDFs and their pages */ t('library.status.indexTotals', '{indexed} indexed · {pages} pages', { indexed: pdfIndexStats.indexed, pages: pdfIndexStats.pages })}
                </div>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );

  // Folder-source dropdown (DB / Live) — the popup content only. It renders
  // under the Folders tab (see the tab row) while sourceMenuOpen, and is
  // dismissed by the auto-timeout, an outside click, or a selection. Hovering
  // pauses the auto-dismiss so there's time to pick.
  const folderSourceMenu = (
    <div
      className="library-source-popup"
      role="menu"
      onMouseEnter={() => { if (sourceMenuTimerRef.current) clearTimeout(sourceMenuTimerRef.current); }}
      onMouseLeave={armSourceMenuTimeout}
    >
      <button
        type="button"
        role="menuitemradio"
        aria-checked={browseMode === 'database'}
        className={`library-source-item ${browseMode === 'database' ? 'active' : ''}`}
        onClick={() => { databankStore.setBrowseMode('database'); closeSourceMenu(); }}
      >
        <IconDatabase size={14} />
        <span>{/* i18n: folder source: the scanned library database */ t('library.source.database', 'Database')}</span>
        {browseMode === 'database' && <IconCheck size={13} className="library-source-check" />}
      </button>
      <button
        type="button"
        role="menuitemradio"
        aria-checked={browseMode === 'live'}
        className={`library-source-item ${browseMode === 'live' ? 'active' : ''}`}
        onClick={() => { databankStore.setBrowseMode('live'); closeSourceMenu(); }}
      >
        <IconDeviceDesktop size={14} />
        <span>{/* i18n: folder source: browse the server's disk directly */ t('library.source.live', 'Live filesystem')}</span>
        {browseMode === 'live' && <IconCheck size={13} className="library-source-check" />}
      </button>
    </div>
  );

  // PDF-tab sub-menu (PDF text search / Donor boards) — same popup as the
  // folder source menu, under the PDF tab while pdfMenuOpen.
  const pdfSourceMenu = (
    <div
      className="library-source-popup"
      role="menu"
      onMouseEnter={() => { if (pdfMenuTimerRef.current) clearTimeout(pdfMenuTimerRef.current); }}
      onMouseLeave={armPdfMenuTimeout}
    >
      <button
        type="button"
        role="menuitemradio"
        aria-checked={viewMode === 'search'}
        className={`library-source-item ${viewMode === 'search' ? 'active' : ''}`}
        onClick={() => { handleSetViewMode('search'); closePdfMenu(); }}
      >
        <IconFileText size={14} />
        <span>{t('library.source.pdfSearch', 'PDF search')}</span>
        {viewMode === 'search' && <IconCheck size={13} className="library-source-check" />}
      </button>
      <button
        type="button"
        role="menuitemradio"
        aria-checked={viewMode === 'bench'}
        className={`library-source-item ${viewMode === 'bench' ? 'active' : ''}`}
        onClick={() => { handleSetViewMode('bench'); closePdfMenu(); }}
      >
        <IconStack2 size={14} />
        <span>{/* i18n: PDFs of boards kept for parts — "donor" as in organ donor */ t('library.source.donors', 'Donor boards')}</span>
        {viewMode === 'bench' && <IconCheck size={13} className="library-source-check" />}
      </button>
    </div>
  );

  const failedModal = failedList !== null && (
    <div className="library-modal-backdrop" onClick={() => setFailedList(null)}>
      <div className="library-modal library-modal-wide" onClick={e => e.stopPropagation()}>
        <div className="library-modal-title">{t('library.failed.title', 'PDF indexing failures ({n})', { n: failedList.length })}</div>
        {failedList.length === 0 ? (
          <div className="library-modal-filename">{t('library.failed.none', 'No failed files.')}</div>
        ) : (
          <div style={{ maxHeight: 420, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 8 }}>
            {failedList.map(f => (
              <div key={f.file_id} className="library-failed-row">
                <div className="library-failed-filename" title={f.filename || `ID ${f.file_id}`} translate="no">
                  {f.filename || t('library.failed.deletedFile', '(deleted file — id {id})', { id: f.file_id })}
                </div>
                {f.path && (
                  <div className="library-failed-path" title={f.path}>{f.path}</div>
                )}
                <div className="library-failed-error">
                  {f.error || t('library.failed.noMessage', '(no error message returned by the indexer — likely a worker crash; check container logs for a panic / SIGSEGV around this file)')}
                </div>
                {(f.attempts ?? 0) >= 3 && (
                  <div className="library-failed-path">{t('library.failed.attempts', 'Tried {n} times — no longer retried automatically.', { n: f.attempts })}</div>
                )}
              </div>
            ))}
          </div>
        )}
        <div className="library-modal-actions">
          {failedList.length > 0 && (
            <button
              className="library-scan-btn"
              onClick={handleRetryFailed}
              disabled={retrying}
              title={t('library.failed.retryTitle', 'Reset only the failed rows back to pending and re-run the indexer — already-indexed files are NOT touched')}
            >
              {retrying ? t('library.failed.retrying', 'Retrying…') : t('library.failed.retry', 'Retry {n} failed (does not re-index the rest)', { n: failedList.length })}
            </button>
          )}
          <button className="library-scan-btn" onClick={() => setFailedList(null)}>{t('common.close', 'Close')}</button>
        </div>
      </div>
    </div>
  );

  return (
    <div className="library-panel">
      {failedModal}
      {assetPreview && <LibraryAssetViewer file={assetPreview.file} kind={assetPreview.kind} onClose={() => setAssetPreview(null)} />}
      {/* Tab strip (row 1) — the shared `icon-tab` cell also used by Settings:
          fixed-width cells, icon at a fixed spot, the open tab's name centred
          underneath. Tests locate tabs by data-library-tab, never by text. */}
      <div className="library-tabs-row">
        <div className="library-tabs">
          <button type="button" className={`library-tab icon-tab ${workspaceMode ? 'active' : ''}`} data-library-tab="workspace"
            onClick={() => setWorkspaceMode(value => !value)} data-title="Intelligent Library Workspace" aria-label="Intelligent Library Workspace">
            <IconFolderOpen size={14} />
            {workspaceMode && <span className="icon-tab-caption">Explorer</span>}
          </button>
          <button
            className={`library-tab icon-tab ${viewMode === 'history' ? 'active' : ''}`}
            data-library-tab="history"
            onClick={() => handleSetViewMode('history')}
            data-title={t('library.tab.recentTitle', 'Recently opened')}
            aria-label={t('library.tab.recentTitle', 'Recently opened')}
          >
            <IconHistory size={14} />
            {viewMode === 'history' && <span className="icon-tab-caption">{/* i18n: library tab caption, one short word: recently opened files */ t('library.tab.recent', 'Recent')}</span>}
          </button>
          <button
            className={`library-tab icon-tab ${viewMode === 'metadata' ? 'active' : ''}`}
            data-library-tab="metadata"
            onClick={() => handleSetViewMode('metadata')}
            data-title={t('library.tab.boards', 'Board #')}
            aria-label={t('library.tab.boards', 'Board #')}
          >
            <IconHash size={14} />
            {viewMode === 'metadata' && <span className="icon-tab-caption">{/* i18n: library tab caption: files grouped by board number */ t('library.tab.boards', 'Board #')}</span>}
          </button>
          <div className="library-tab-folder-wrap" ref={sourceMenuWrapRef}>
            <button
              className={`library-tab icon-tab ${viewMode === 'folders' ? 'active' : ''}`}
              data-library-tab="folders"
              onClick={() => handleSetViewMode('folders')}
              data-title={t('library.tab.foldersTitle', 'Browse folders')}
              aria-label={t('library.tab.foldersTitle', 'Browse folders')}
            >
              <IconFolder size={14} />
              {viewMode === 'folders' && <span className="icon-tab-caption">{t('library.tab.folders', 'Folders')}</span>}
            </button>
            {sourceMenuOpen && viewMode === 'folders' && folderSourceMenu}
          </div>
          {/* Model tab hidden — Board# now groups by model. Code kept (ModelView/modelTree) for future re-enable.
          <button
            className={`library-tab icon-tab ${viewMode === 'model' ? 'active' : ''}`}
            data-library-tab="model"
            onClick={() => handleSetViewMode('model')}
          >
            <IconDeviceLaptop size={14} />
            {viewMode === 'model' && <span className="icon-tab-caption">Model</span>}
          </button>
          */}
          <div className="library-tab-folder-wrap" ref={pdfMenuWrapRef}>
            <button
              className={`library-tab icon-tab ${(viewMode === 'search' || viewMode === 'bench') ? 'active' : ''}`}
              data-testid="pdf-tab"
              data-library-tab="pdf"
              onClick={() => {
                if (viewMode !== 'search' && viewMode !== 'bench') handleSetViewMode('search');
                setPdfMenuOpen(true);
                armPdfMenuTimeout();
              }}
              data-title={t('library.tab.pdfTitle', 'PDF text search · Donor boards')}
              aria-label={t('library.tab.pdf', 'PDF')}
            >
              <IconFileText size={14} />
              {(viewMode === 'search' || viewMode === 'bench') && <span className="icon-tab-caption">{t('library.tab.pdf', 'PDF')}</span>}
            </button>
            {pdfMenuOpen && (viewMode === 'search' || viewMode === 'bench') && pdfSourceMenu}
          </div>
        </div>
      </div>

      {/* Filter (all tabs except PDF and Bench, which have their own content) */}
      {viewMode !== 'search' && viewMode !== 'bench' && (
        <div className="library-search">
          <input
            ref={filterInputRef}
            type="text"
            placeholder={t('library.filter.placeholder', 'Filter files...')}
            className="library-search-input"
            value={localSearch}
            onChange={(e) => {
              setLocalSearch(e.target.value);
            }}
          />
          {localSearch && (
            <button
              className="library-search-clear"
              onClick={() => {
                setLocalSearch('');
              }}
              title={t('library.filter.clear', 'Clear search')}
            >
              x
            </button>
          )}
        </div>
      )}

      {/* Electron library folder picker */}
      {isElectron() && (
        <div className="library-folder-bar">
          <button
            className="library-folder-btn"
            onClick={() => databankStore.selectLibraryFolder()}
          >
            {libraryPath ? t('library.folder.change', 'Change Folder') : t('library.folder.set', 'Set Library Folder')}
          </button>
          {libraryPath && (
            <span className="library-folder-path" title={libraryPath} translate="no">
              {libraryPath.length > 40 ? '...' + libraryPath.slice(-37) : libraryPath}
            </span>
          )}
        </div>
      )}

      {/* Backend warning (web mode only). Shown for a CONFIRMED failure only —
          `unknown` is the first contact still in flight, and a notice there
          would flash on every load. The promise in the text is kept by the
          store's reconnect timer; the button skips its current wait. */}
      {!isElectron() && backendState === 'down' && (
        <div className="library-backend-warn" role="status">
          <span>{t('library.notice.backendDown', 'Backend unreachable — is the BoardRipper server running? Retrying every {seconds} s.', { seconds: backendRetryDelaySec })}</span>
          <button
            className="library-backend-retry"
            onClick={() => { void databankStore.retryBackendNow(); }}
          >
            {t('library.notice.retryNow', 'Retry now')}
          </button>
        </div>
      )}

      {/* Content */}
      <div className={`library-content${workspaceMode ? ' library-content-workspace' : ''}`}>
        {workspaceMode ? <IntelligentLibraryWorkspace searchFilter={localSearch} /> : viewMode === 'bench' ? (
          <div className="library-bench">
            <div className="library-bench-header">{t('library.donors.header', 'Donor boards ({n})', { n: donorList.length })}</div>
            <div className="library-donor-list">
              {donorList.length === 0
                ? <div className="library-empty">{t('library.donors.empty', 'No donor boards yet. Mark a PDF as a donor from its details to add it here.')}</div>
                : donorList.map(d => (
                    <div
                      key={d.file_id}
                      className={`library-donor-row${selectedFileId === d.file_id ? ' selected' : ''}`}
                      data-testid="donor-row"
                      role="button"
                      tabIndex={0}
                      title={t('library.donors.rowTitle', 'Click to show its linked board · double-click to open the PDF')}
                      onClick={() => handleSelectResult(d.file_id)}
                      onDoubleClick={() => handleOpenDonor(d)}
                      onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); handleOpenDonor(d); } }}
                    >
                      <span className="library-donor-name" title={d.path || d.filename} translate="no">{d.filename}</span>
                      <span
                        className={`library-donor-status status-${d.index_status ?? 'unknown'}`}
                        data-testid="donor-status"
                      >
                        {donorStatusLabel(t, d.index_status)}
                      </span>
                      <button
                        className="library-donor-remove"
                        title={t('library.donors.remove', 'Remove from donor list')}
                        onClick={async (e) => { e.stopPropagation(); await databankStore.removeDonor(d.file_id); refreshDonorList(); }}
                      >×</button>
                    </div>
                  ))}
            </div>
            <div className="library-bench-actions">
              <a
                className="library-bench-btn"
                data-testid="donor-export-link"
                href="/api/databank/donors/export"
                title={t('library.donors.exportTitle', 'Download the donor list as a JSON backup')}
              >
                {t('library.donors.export', 'Export')}
              </a>
              <label className="library-bench-btn" title={t('library.donors.importTitle', 'Import a donor backup JSON')}>
                {t('library.donors.import', 'Import')}
                <input
                  type="file"
                  accept="application/json,.json"
                  data-testid="donor-import-input"
                  style={{ display: 'none' }}
                  onChange={async e => {
                    const f = e.target.files?.[0];
                    if (f) {
                      try {
                        const snap = JSON.parse(await f.text()) as unknown;
                        await databankStore.importDonors(snap);
                        refreshDonorList();
                      } catch (err) {
                        log.ui.warn('donor import failed', err);
                      }
                    }
                    e.target.value = '';
                  }}
                />
              </label>
              {donorBackups.length > 0 && (
                <button
                  className="library-bench-btn"
                  data-testid="donor-restore-btn"
                  onClick={async () => {
                    await databankStore.restoreDonors();
                    setDonorBackups(await databankStore.listDonorBackups());
                    refreshDonorList();
                  }}
                  title={t('library.donors.restoreTitle', 'Restore {n, plural, one {# donor} other {# donors}} from the latest backup', { n: donorBackups[0].count })}
                >
                  {t('library.donors.restore', 'Restore ({n})', { n: donorBackups[0].count })}
                </button>
              )}
            </div>
          </div>
        ) : viewMode === 'search' ? (
          <div className="library-pdf-search">
            <div className="library-search" style={{ borderBottom: 'none', padding: '6px 8px 4px' }}>
              <input
                ref={pdfSearchInputRef}
                className="library-search-input"
                placeholder={t('library.pdfSearch.placeholder', 'Search PDF text (e.g. 10UF 25V)…')}
                value={pdfQuery}
                onChange={e => setPdfQuery(e.target.value)}
                onKeyDown={e => { if (e.key === 'Enter') runPdfSearch(); }}
              />
              <label className="library-pdf-search-toggle" title={t('library.pdfSearch.donorsOnlyTitle', 'Restrict search to donor PDFs only')}>
                <input
                  type="checkbox"
                  checked={pdfScope === 'donor'}
                  onChange={e => setPdfScope(e.target.checked ? 'donor' : 'all')}
                />
                {t('library.pdfSearch.donorsOnly', 'Donors only')}
              </label>
              <button
                className="library-search-btn"
                data-testid="pdf-search-btn"
                onClick={() => (pdfSearching ? cancelPdfSearch() : runPdfSearch())}
              >
                {pdfSearching ? t('library.pdfSearch.cancel', 'Cancel') : t('library.pdfSearch.search', 'Search')}
              </button>
              {pdfResults.length > 0 && (
                <button
                  className="library-search-clear"
                  onClick={() => { setPdfResults([]); setPdfQuery(''); setPdfOutcome(null); }}
                  title={t('library.pdfSearch.clear', 'Clear')}
                >x</button>
              )}
            </div>
            <PdfSearchStatus
              outcome={pdfOutcome}
              shown={pdfResults.length}
              indexState={pdfIndexState}
              indexReason={pdfIndexReason}
              onRetry={() => runPdfSearch()}
            />
            <>
              {donorResults.length > 0 && (
                <details className="library-donor-spoiler" open>
                  <summary>{/* i18n: fold header over the search hits that are donor PDFs */ t('library.pdfSearch.donorsGroup', 'Donors ({n})', { n: donorResults.length })}</summary>
                  <SearchResultsView
                    results={donorResults}
                    selectedFileId={selectedFileId}
                    onSelectResult={handleSelectResult}
                    onOpenResult={handleOpenSearchHit}
                    searching={pdfSearching}
                  />
                </details>
              )}
              {otherResults.length > 0 && (
                <SearchResultsView
                  results={otherResults}
                  selectedFileId={selectedFileId}
                  onSelectResult={handleSelectResult}
                  onOpenResult={handleOpenSearchHit}
                  searching={pdfSearching}
                />
              )}
              {pdfResults.length === 0 && pdfSearching && (
                <div className="library-search-results-header">
                  {t('library.pdfSearch.searching', 'Searching…')} <span className="library-search-spinner" aria-hidden />
                </div>
              )}
              {pdfResults.length === 0 && !pdfSearching && pdfOutcome?.kind === 'done' && (
                <div className="library-empty" data-testid="pdf-search-empty">
                  <span translate="no">{t('library.pdfSearch.noResults', 'No results for "{query}"', { query: pdfQuery })}</span>
                </div>
              )}
              {pdfResults.length === 0 && !pdfQuery.trim() && (
                <div className="library-empty">{t('library.pdfSearch.hint', 'Enter a query and press Search or Enter')}</div>
              )}
            </>
          </div>
        ) : loadStatus === 'error' ? (
          <div className="library-empty">
            {/* i18n: {error} is the error message or empty */ t('library.notice.loadFailed', 'Failed to load library{error, select, none {.} other {: {error}}} Open the Debug panel for details.', { error: loadError?.message || 'none' })}
          </div>
        ) : folderLibraryUi && files.length === 0 ? (
          <FolderLibraryEmptyState />
        ) : backendState === 'down' && files.length === 0 ? (
          <div className="library-empty">
            {t('library.notice.waitingForBackend', 'Library will appear once the backend is reachable.')}
          </div>
        ) : files.length === 0 && !filesComplete && (loading || backendState !== 'ok') ? (
          // No answer yet. `filesComplete` is the only proof of an empty
          // library — it is set by the stream's own completion, so a request
          // that is still hanging (a NAS mid-reboot) or a first contact that
          // has not come back reads as waiting, never as "empty". The
          // 2026-09-22 report was the old order of these branches: with the
          // backend silent, `loading` was still false and the panel offered
          // "Library is empty — Open Settings to scan" until the failure came.
          <div className="library-empty">{t('library.notice.loading', 'Loading library…')}</div>
        ) : files.length === 0 && !filesComplete ? (
          // The backend answered but the list stream did not finish (a torn
          // stream, a parse error) — say that, with the way out, instead of
          // either a spinner for ever or a false "empty".
          <div className="library-empty">
            <div>{t('library.notice.listIncomplete', 'The library list did not finish loading.')}</div>
            <button className="library-empty-action" onClick={() => { void databankStore.fetchFiles({ force: true }); }}>
              {t('library.notice.reload', 'Reload')}
            </button>
          </div>
        ) : files.length === 0 ? (
          <div className="library-empty">
            <div>{t('library.notice.empty', 'Library is empty — no files indexed yet.')}</div>
            <button
              className="library-empty-action"
              onClick={() => {
                showSidebarTab('settings');
                window.dispatchEvent(new CustomEvent('settings-focus-section', { detail: 'server' }));
              }}
            >
              {t('library.notice.openSettingsToScan', 'Open Settings ▸ Library to scan')}
            </button>
          </div>
        ) : viewMode === 'history' ? (
          <HistoryView
            onOpenFile={handleOpenFile}
            onSelectFile={handleSelectFile}
            selectedFileId={selectedFileId}
            searchFilter={debouncedSearch}
          />
        ) : viewMode === 'model' ? (
          <ModelView
            groups={modelTree ?? []}
            selectedFileId={selectedFileId}
            filterFile={filterFile}
            onSelectFile={handleSelectFile}
            onOpenFile={handleOpenFile}
            registerCollapseAll={registerTreeCollapseAll}
          />
        ) : viewMode === 'metadata' ? (
          <MetadataView
            groups={metadataTree ?? []}
            unrecognizedTree={unrecognizedFolderTree}
            selectedFileId={selectedFileId}
            filterFile={filterFile}
            searchFilter={debouncedSearch}
            onSelectFile={handleSelectFile}
            onOpenFile={handleOpenFile}
            registerCollapseAll={registerTreeCollapseAll}
          />
        ) : viewMode === 'folders' && browseMode === 'live' ? (
          /* Folders — source (DB / Live) chosen via the dropdown under the Folders tab. */
          <LiveBrowser browseResult={browseResult} browsing={browsing} searchFilter={debouncedSearch} onIndexFolder={handleIndexFolder} />
        ) : (
          <FolderView
            tree={folderTree}
            treeLoading={folderTreeLoading}
            selectedFileId={selectedFileId}
            filterFile={filterFile}
            searchFilter={debouncedSearch}
            onSelectFile={handleSelectFile}
            onOpenFile={handleOpenFile}
            onIndexFolder={handleIndexFolder}
            registerCollapseAll={registerTreeCollapseAll}
          />
        )}
      </div>

      {/* File Detail Pane */}
      {selectedFileDetail && (
        <FileDetailPane
          detail={selectedFileDetail}
          files={files}
          onOpen={handleOpenFile}
          onCreateBinding={handleCreateBinding}
          onUpdateBinding={handleUpdateBinding}
          onDeleteBinding={handleDeleteBinding}
        />
      )}

      {/* Status bar — pinned at the bottom (single row; expands while an
       *  operation is pending or on click). Scan/index actions live under
       *  Settings ▸ Library; the gear icon jumps there. */}
      {folderLibraryUi && <FolderLibraryChip />}
      {statsBar}
    </div>
  );
}

// --- Live Browser ---

function LiveBrowser({ browseResult, browsing, searchFilter, onIndexFolder }: {
  browseResult: import('../store/databank-store').BrowseResult | null;
  browsing: boolean;
  searchFilter: string;
  onIndexFolder?: (folderPath: string) => void;
}) {
  const t = useT();
  const lang = useLanguage();
  const [currentPath, setCurrentPath] = useState('');

  useEffect(() => {
    databankStore.browse(currentPath);
  }, [currentPath]);

  const navigateTo = useCallback((dir: string) => {
    if (currentPath) {
      setCurrentPath(currentPath + '/' + dir);
    } else {
      setCurrentPath(dir);
    }
  }, [currentPath]);

  const navigateUp = useCallback(() => {
    const idx = currentPath.lastIndexOf('/');
    setCurrentPath(idx > 0 ? currentPath.slice(0, idx) : '');
  }, [currentPath]);

  /** Read one file of the browsed directory. Cloud-storage retries and the
   *  503 codes are handled here, so both the clicked file and any `.asc`
   *  siblings pulled in beside it get the same treatment. */
  const readLiveFile = useCallback(async (name: string, modTime?: number): Promise<File> => {
    const fullPath = currentPath ? currentPath + '/' + name : name;
    const res = await fetchWithCloudRetry(
      `/api/files/path/${encodeURIComponent(fullPath)}`,
      undefined,
      {
        label: name,
        onRetry: (attempt) => {
          if (attempt === 2) {
            boardStore.addToast(t('toast.library.cloudDownloading', 'Downloading "{file}" from cloud storage…', { file: name }), 'info');
          }
        },
      },
    );
    if (!res.ok) {
      if (res.status === 503) {
        const { code, message } = await readCloudError(res);
        boardStore.addToast(formatCloudErrorToast(name, code, message), 'error');
        throw new Error(`HTTP 503${code ? ` (${code})` : ''}`);
      }
      throw new Error(`HTTP ${res.status}`);
    }
    const buffer = await res.arrayBuffer();
    return new File([buffer], name, { lastModified: modTime ? modTime * 1000 : Date.now() });
  }, [currentPath, t]);

  const handleOpenLiveFile = useCallback(async (entry: import('../store/databank-store').BrowseEntry) => {
    try {
      const fileObj = await readLiveFile(entry.name, entry.mod_time);

      const ext = entry.name.split('.').pop()?.toLowerCase() ?? '';
      if (ext === 'pdf') {
        boardStore.addPdf(fileObj);
        boardStore.autoBindPdf(fileObj.name);
        await pdfStore.loadFile(fileObj);
        ensurePdfPanel(fileObj.name);
        pdfStore.switchTo(fileObj.name);
      } else {
        // A split .asc board opens whole: the directory listing is already
        // on screen, so its sibling sections need no extra round trip to find.
        const listed = (browseResult?.entries ?? []).filter(e => !e.is_dir);
        await loadBoardWithAscSiblings(fileObj, {
          siblingNames: async () => listed.map(e => e.name),
          read: (name) => readLiveFile(name, listed.find(e => e.name === name)?.mod_time),
        });
      }
    } catch (err) {
      log.ui.error('Failed to open live file:', err);
    }
  }, [browseResult, readLiveFile]);

  if (browsing && !browseResult) return <div className="library-empty">{t('library.live.loading', 'Loading...')}</div>;
  if (!browseResult) return <div className="library-empty">{t('library.live.intro', 'Browse the live filesystem')}</div>;

  const entries = browseResult.entries || [];
  // Client-side filter on the current directory's listing. Cheap — the
  // backend already returns the full directory; we just hide non-matching
  // entries pre-render. Both directories and files are filtered: a directory
  // whose name matches stays visible so the user can navigate toward
  // something they remember the parent name of.
  const f = searchFilter.trim().toLowerCase();
  const matches = (e: import('../store/databank-store').BrowseEntry) => !f || e.name.toLowerCase().includes(f);
  const dirs = entries.filter(e => e.is_dir && matches(e)).sort((a, b) => a.name.localeCompare(b.name));
  const files = entries.filter(e => !e.is_dir && matches(e)).sort((a, b) => a.name.localeCompare(b.name));

  return (
    <div className="library-tree">
      {onIndexFolder && (
        <div className="library-live-index-header">
          <button
            className="library-scan-btn"
            title={currentPath ? t('library.live.indexFolderTitle', 'Index PDFs in "{folder}"', { folder: currentPath }) : t('library.live.indexRootTitle', 'Index all PDFs in library root')}
            onClick={() => onIndexFolder(currentPath)}
          >
            {currentPath ? t('library.live.indexFolder', 'Index "{folder}"', { folder: currentPath.split('/').pop() ?? '' }) : t('library.live.indexRoot', 'Index root')}
          </button>
        </div>
      )}
      {currentPath && (
        <div className="library-tree-node" onClick={navigateUp} style={{ cursor: 'pointer' }}>
          <span className="library-tree-arrow">▶</span>
          <span className="library-tree-folder">..</span>
        </div>
      )}
      {dirs.map(d => {
        const dirPath = currentPath ? currentPath + '/' + d.name : d.name;
        return (
          <div key={d.name} className="library-tree-node" onClick={() => navigateTo(d.name)} style={{ cursor: 'pointer' }}>
            <span className="library-tree-arrow">▶</span>
            <span className="library-tree-folder" translate="no">{d.name}</span>
            {onIndexFolder && (
              <button
                className="library-live-index-btn"
                title={t('library.live.indexFolderTitle', 'Index PDFs in "{folder}"', { folder: d.name })}
                onClick={(e) => { e.stopPropagation(); onIndexFolder(dirPath); }}
              >
                {/* i18n: tiny button beside a folder: run the PDF text indexer on it; keep to three or four letters */ t('library.tree.idx', 'idx')}
              </button>
            )}
          </div>
        );
      })}
      {files.map(f => {
        const icon = f.file_type === 'pdf' ? 'P' : 'B';
        const iconClass = f.file_type === 'pdf' ? 'library-icon-pdf' : 'library-icon-board';
        return (
          <div
            key={f.name}
            className="library-file-row"
            style={{ paddingLeft: 20, cursor: 'pointer' }}
            onDoubleClick={() => handleOpenLiveFile(f)}
            title={`${f.name}\n${f.size != null ? fmtBytes(f.size, lang) : ''}`}
          >
            <span className={`library-file-icon ${iconClass}`}>{icon}</span>
            <span className="library-file-name" translate="no">{f.name}</span>
            {f.size != null && <span className="library-file-meta">{fmtBytes(f.size, lang)}</span>}
          </div>
        );
      })}
      {dirs.length === 0 && files.length === 0 && (
        <div className="library-empty">{t('library.live.emptyDir', 'Empty directory')}</div>
      )}
    </div>
  );
}

// --- File Detail Pane ---

const BINDING_CATEGORIES = ['schematic', 'datasheet', 'other'] as const;
type BindingCategory = (typeof BINDING_CATEGORIES)[number];
// i18n: what a PDF bound to a board is
const CATEGORY_LABEL: Record<string, MessageRef> = {
  schematic: msg('library.binding.category.schematic', 'Schematic'),
  datasheet: msg('library.binding.category.datasheet', 'Datasheet'),
  other: msg('library.binding.category.other', 'Other'),
};
/** Auto-open default per category. Schematics open with their board;
 *  everything else is listed-only. The user can override per-binding via
 *  the pin button. */
function autoOpenDefault(category: string): boolean {
  return category === 'schematic';
}
function normalizeCategory(c: string): BindingCategory {
  return (BINDING_CATEGORIES as readonly string[]).includes(c) ? (c as BindingCategory) : 'other';
}

const APPLE_BOARD_RE = /820-\d{5}(?:-\d+)?/i;

function stripExt(filename: string): string {
  const i = filename.lastIndexOf('.');
  return (i > 0 ? filename.slice(0, i) : filename).toLowerCase();
}

/** Shared metadata suggests the two files belong to the same board even when
 *  filenames don't match cleanly (e.g. a TVW with an obfuscated revision-coded
 *  name vs. a PDF labelled by manufacturer/model). The library's own grouping
 *  logic uses the same fields, so anything that shows up in the same Model
 *  group should also rank highly here. */
function metadataMatchScore(a: DatabankFile, b: DatabankFile): number {
  if (a.board_number && b.board_number && a.board_number === b.board_number) return 70;
  if (a.manufacturer && b.manufacturer
      && a.manufacturer.toLowerCase() === b.manufacturer.toLowerCase()
      && a.model && b.model
      && a.model.toLowerCase() === b.model.toLowerCase()) return 60;
  return 0;
}

/** Mirror of backend `MatchScore` (src/backend/databank/metadata.go).
 *  Returns 0–100; ≥50 implies a strong likelihood the PDF is the schematic
 *  for the board. Used to sort the bind-picker so the obvious match floats
 *  to the top instead of alphabetically far away. */
function nameMatchScore(boardFilename: string, pdfFilename: string): number {
  const boardBase = stripExt(boardFilename);
  const pdfBase = stripExt(pdfFilename);
  if (boardBase === pdfBase) return 100;

  const appleMatch = boardFilename.match(APPLE_BOARD_RE);
  if (appleMatch && pdfBase.includes(appleMatch[0].toLowerCase())) return 80;

  if (pdfBase.includes(boardBase) || boardBase.includes(pdfBase)) return 50;

  const tokenize = (s: string) => s.replace(/[-_]/g, ' ').split(/\s+/).filter(w => w.length >= 3);
  const boardTokens = new Set(tokenize(boardBase));
  let overlap = 0;
  for (const pt of tokenize(pdfBase)) if (boardTokens.has(pt)) overlap++;
  return overlap > 0 ? overlap * 20 : 0;
}

/** A binding row as rendered. v1 only emits 'binding' rows from the
 *  `bindings` table. The 'derived' arm is a forward hook for a future
 *  board↔datasheet many-to-many lookup populated from external data —
 *  see docs/superpowers/specs/2026-04-27-binding-categorization-design.md. */
type RenderedBinding =
  | (DatabankBinding & { source: 'binding' })
  | { source: 'derived'; pdf_file_id: number; pdf_filename: string; category: string };

/** Toggle button for adding/removing a PDF from the pdf_donors list. */
function DonorToggle({ fileId }: { fileId: number }) {
  const t = useT();
  const { donorIds } = useDatabank();
  const isDonor = donorIds.has(fileId);
  const [busy, setBusy] = useState(false);
  const [indexing, setIndexing] = useState(false);

  // While this PDF is a donor but not yet terminally indexed, poll its index
  // status so the button reads "Indexing…" until extraction finishes, then
  // settles to "Remove donor". Bounded so a stuck/disabled indexer can't spin
  // forever.
  useEffect(() => {
    if (!isDonor) { setIndexing(false); return; }
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let tries = 0;
    const terminal = new Set(['indexed', 'empty', 'failed', 'duplicate']);
    const poll = async () => {
      const st = await pdfIndexClient.status(fileId);
      if (cancelled) return;
      if (!st || terminal.has(st.status) || tries >= 40) {
        setIndexing(false);
      } else {
        setIndexing(true);
        tries++;
        timer = setTimeout(poll, 1500);
      }
    };
    void poll();
    return () => { cancelled = true; if (timer) clearTimeout(timer); };
  }, [isDonor, fileId]);

  const handleToggle = async () => {
    setBusy(true);
    try {
      if (isDonor) {
        await databankStore.removeDonor(fileId);
      } else {
        await databankStore.addDonor(fileId);
        setIndexing(true); // optimistic — the poll effect confirms/clears it
      }
    } finally {
      setBusy(false);
    }
  };

  const label = busy
    ? (isDonor ? t('library.donors.toggle.removing', 'Removing…') : t('library.donors.toggle.marking', 'Marking…'))
    : indexing
      ? t('library.donors.toggle.indexing', 'Indexing…')
      : isDonor ? t('library.donors.toggle.remove', 'Remove donor') : t('library.donors.toggle.mark', 'Mark as donor');

  return (
    <button
      className={`library-donor-toggle-btn${isDonor ? ' is-donor' : ''}${indexing ? ' is-indexing' : ''}`}
      onClick={handleToggle}
      disabled={busy}
      title={isDonor
        ? (indexing
            ? t('library.donors.toggle.indexingTitle', 'Indexing this donor PDF… (click to remove it from the donor pool)')
            : t('library.donors.toggle.removeTitle', 'Remove this PDF from the donor pool (will no longer appear in donor searches)'))
        : t('library.donors.toggle.markTitle', 'Mark this PDF as a donor (makes it appear in donor-scoped searches)')}
    >
      {label}
    </button>
  );
}

function useRevealLabel(t: TFn): string {
  const [platform, setPlatform] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    window.electronAPI?.platform().then(p => { if (!cancelled) setPlatform(p); });
    return () => { cancelled = true; };
  }, []);
  // i18n: reveal the file in the OS file manager; Finder / Explorer are product names
  if (platform === 'darwin') return t('library.reveal.finder', 'Show in Finder');
  if (platform === 'win32') return t('library.reveal.explorer', 'Show in Explorer');
  return t('library.reveal.folder', 'Show in folder');
}

function RevealButton({ path }: { path: string }) {
  const t = useT();
  const label = useRevealLabel(t);
  return (
    <button
      className="library-detail-icon"
      onClick={() => { void window.electronAPI?.showItemInFolder(path); }}
      title={label}
      aria-label={label}
    >
      <IconFolderOpen size={15} />
    </button>
  );
}

/** Render the library-relative filesystem path of a file in the info pane.
 *  Long paths are middle-truncated to a single line by default (so the parent
 *  folder is visible AND the filename stays readable); clicking the row
 *  expands the spoiler so the full path is selectable for copy. The whole
 *  row is monospace so directory separators line up across files. */
function FileDetailPath({ path }: { path: string }) {
  const t = useT();
  const [expanded, setExpanded] = useState(false);
  if (!path) return null;
  // Keep the head + tail visible, ellipse the middle. The 22-char chunks
  // comfortably fit ~60 chars total on the typical sidebar width — the
  // detail pane wraps anything wider, and the spoiler removes the cap.
  const MAX = 60;
  const truncated = path.length > MAX
    ? `${path.slice(0, 22)}…${path.slice(-(MAX - 22 - 1))}`
    : path;
  return (
    <div
      className={`library-detail-path${expanded ? ' expanded' : ''}`}
      title={expanded ? '' : path}
      onClick={() => setExpanded(v => !v)}
      role="button"
      tabIndex={0}
      onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setExpanded(v => !v); } }}
    >
      <span className="library-detail-path-label">{/* i18n: label before the file's folder path in the file details; lower case, with the colon */ t('library.detail.pathLabel', 'path:')}</span>
      <span className="library-detail-path-value" translate="no">{expanded ? path : truncated}</span>
    </div>
  );
}

const DETAIL_OPEN_KEY = 'boardripper-library-detail-open';

function FileDetailPane({ detail, files, onOpen, onCreateBinding, onUpdateBinding, onDeleteBinding }: {
  detail: FileDetail;
  files: DatabankFile[];
  onOpen: (f: DatabankFile) => void;
  onCreateBinding: (boardId: number, pdfId: number, category?: string, autoOpen?: boolean) => void;
  onUpdateBinding: (bindingId: number, patch: { category?: string; auto_open?: boolean }) => void;
  onDeleteBinding: (bindingId: number) => void;
}) {
  const t = useT();
  const lang = useLanguage();
  const [showBindPicker, setShowBindPicker] = useState(false);
  const [showEditModal, setShowEditModal] = useState(false);

  const isBoard = detail.file_type === 'board';

  // Available files to bind (opposite type, not already bound).
  // Both Set construction and the .filter are O(N) — without memoization
  // they'd re-run on every keystroke / store notify, scanning 100k rows
  // every time the user types in the metadata-edit modal.
  const boundIds = useMemo(
    () => new Set(detail.bindings.map(b => isBoard ? b.pdf_file_id : b.board_file_id)),
    [detail.bindings, isBoard],
  );
  const bindCandidates = useMemo(
    () => files.filter(f =>
      f.file_type === (isBoard ? 'pdf' : 'board') && !boundIds.has(f.id)
    ),
    [files, isBoard, boundIds],
  );

  // The full info is a spoiler; open or closed is remembered across files.
  const [detailsOpen, setDetailsOpen] = useState(() => {
    try { return localStorage.getItem(DETAIL_OPEN_KEY) === '1'; } catch { return false; }
  });
  const toggleDetails = () => setDetailsOpen(v => {
    try { localStorage.setItem(DETAIL_OPEN_KEY, v ? '0' : '1'); } catch { /* ignore */ }
    return !v;
  });

  const resolved = detail.board_number ? lookupBoard(detail.board_number) : undefined;
  // One line, always visible: what the file is, at a glance.
  const partsText = detail.part_count != null ? t('library.detail.parts', '{n, plural, one {# part} other {# parts}}', { n: detail.part_count }) : '';
  const netsText = detail.net_count != null ? t('library.detail.nets', '{n, plural, one {# net} other {# nets}}', { n: detail.net_count }) : '';
  const summary = [
    resolved ? `${resolved.a_number} ${resolved.model}` : (detail.model || detail.board_number || ''),
    isBoard ? partsText : '',
    fmtBytes(detail.size, lang),
  ].filter(Boolean).join(' · ');
  // [stable key, label, value]
  const facts: Array<[string, string, React.ReactNode]> = [];
  // i18n: fact labels in the file details, one or two words each
  if (detail.board_number) facts.push(['board', t('library.detail.factBoard', 'Board'), <span translate="no">{detail.board_number}</span>]);
  if (resolved) facts.push(['device', t('library.detail.factDevice', 'Device'), <span translate="no"><span className="library-detail-model-resolved">{`${resolved.a_number} ${resolved.model}`}</span>{resolved.info ? <span className="library-detail-model-info">{` · ${resolved.info}`}</span> : null}</span>]);
  if (detail.model) facts.push(['model', t('library.detail.factModel', 'Model'), <span translate="no">{detail.model}</span>]);
  if (detail.manufacturer) facts.push(['maker', t('library.detail.factMaker', 'Maker'), <span translate="no">{detail.manufacturer}</span>]);
  if (detail.board_color) facts.push(['colour', t('library.detail.factColour', 'Colour'), <span>{detail.board_color}</span>]);
  if (detail.part_count != null || detail.net_count != null) {
    facts.push(['contents', t('library.detail.factContents', 'Contents'), <span>{[partsText, netsText].filter(Boolean).join(' · ')}</span>]);
  }
  facts.push(['size', t('library.detail.factSize', 'Size'), <span>{fmtBytes(detail.size, lang)}</span>]);

  return (
    <div className="library-detail library-scroll" data-testid="library-detail">
      {/* Sticky: name, one-line summary and the two everyday actions stay put
          while the rest scrolls. Everything else is behind "Details". */}
      <div className="library-detail-head">
        <div className="library-detail-title">
          <span className={`library-file-icon ${isBoard ? 'library-icon-board' : 'library-icon-pdf'}`}>{isBoard ? 'B' : 'P'}</span>
          <span className="library-detail-filename" title={detail.filename} translate="no">{detail.filename}</span>
          <div className="library-detail-icons">
            <button className="library-detail-icon primary" data-testid="library-detail-open" onClick={() => onOpen(detail)} title={t('library.detail.open', 'Open in viewer')} aria-label={t('library.detail.open', 'Open in viewer')}>
              <IconExternalLink size={15} />
            </button>
            {isElectron() ? (
              <RevealButton path={detail.path} />
            ) : (
              <a
                className="library-detail-icon"
                data-testid="library-detail-download"
                href={`/api/files/path/${detail.path.split('/').map(encodeURIComponent).join('/')}?download=1`}
                download={detail.filename}
                title={t('library.detail.download', 'Download')}
                aria-label={t('library.detail.download', 'Download')}
              >
                <IconDownload size={15} />
              </a>
            )}
          </div>
        </div>
        <div className="library-detail-summary" translate="no">{summary}</div>
      </div>

      <button
        type="button"
        className="library-detail-more"
        data-testid="library-detail-more"
        onClick={toggleDetails}
        aria-expanded={detailsOpen}
      >
        <IconChevronDown size={12} className={`library-statsbar-caret ${detailsOpen ? 'open' : ''}`} />
        <span>{/* i18n: fold button in the file details: show the full facts */ t('library.detail.more', 'Details')}</span>
      </button>

      {detailsOpen && (
        <div className="library-detail-full" data-testid="library-detail-full">
          {detail.has_preview && (
            <div className="library-detail-preview">
              <img src={databankStore.previewUrl(detail)!} alt="" />
            </div>
          )}
          <dl className="library-detail-facts">
            {facts.map(([k, label, v]) => [
              <dt key={`k-${k}`}>{label}</dt>,
              <dd key={`v-${k}`}>{v}</dd>,
            ])}
          </dl>
          <FileDetailPath path={detail.path} />
          <div className="library-detail-actions">
            <button className="library-detail-edit" onClick={() => setShowEditModal(true)} title={t('library.detail.editMetadata', 'Edit metadata')}>
              <IconPencil size={12} /><span>{t('library.detail.editMetadata', 'Edit metadata')}</span>
            </button>
            {detail.file_type === 'pdf' && <DonorToggle fileId={detail.id} />}
          </div>
        </div>
      )}

      {showEditModal && (
        <MetadataEditModal detail={detail} onClose={() => setShowEditModal(false)} />
      )}

      {/* Bindings section. Board side = full editor (group by category,
       *  per-row category dropdown, + bind picker). PDF side = simple
       *  back-reference list of boards this PDF appears on (no category UI,
       *  no manual binding — that's done from the board's side where the
       *  semantics line up). */}
      <div className="library-detail-bindings">
        <div className="library-detail-bindings-header">
          <span>{isBoard
            ? /* i18n: header of a board's list of linked PDFs */ t('library.binding.header', 'Bindings ({n})', { n: detail.bindings.length })
            : /* i18n: header of a PDF's list of boards it is linked to */ t('library.binding.linkedBoards', 'Linked boards ({n})', { n: detail.bindings.length })}</span>
          {isBoard && (
            <button
              className="library-detail-bind-btn"
              onClick={() => setShowBindPicker(!showBindPicker)}
              title={t('library.binding.bindPdf', 'Bind a PDF')}
            >
              +
            </button>
          )}
        </div>

        <BindingsGrouped
          bindings={detail.bindings}
          isBoard={isBoard}
          onOpen={onOpen}
          onUpdateBinding={onUpdateBinding}
          onDeleteBinding={onDeleteBinding}
        />

        {detail.bindings.length === 0 && !showBindPicker && (
          <div className="library-binding-empty">{isBoard ? t('library.binding.none', 'No bindings') : t('library.binding.notLinked', 'Not linked to any board')}</div>
        )}

        {isBoard && showBindPicker && (
          <BindPicker
            isBoard={isBoard}
            focal={detail}
            candidates={bindCandidates}
            onPick={(f) => {
              // New bindings default to 'schematic' — the common case.
              // The user re-categorizes via the row's dropdown after if
              // it's actually a datasheet or other reference doc.
              onCreateBinding(detail.id, f.id, 'schematic', true);
              setShowBindPicker(false);
            }}
          />
        )}
      </div>

      {isBoard && detail.board_number && (
        <ObdSection boardNumber={detail.board_number} />
      )}
    </div>
  );
}

// --- Bindings list ---
//
// Board's detail pane: bindings group by category (Schematic / Datasheet /
// Other) and each row gets a category dropdown — the category describes
// the bound PDF, which is what's shown.
// PDF's detail pane: flat back-reference list of boards. No category UI and
// no grouping; the same PDF can have different categories per-board, but
// labelling a row of "boards" with "Schematic" reads as if the BOARD itself
// were a schematic, which is wrong (a board isn't a schematic, the PDF is).

function BindingsGrouped({ bindings, isBoard, onOpen, onUpdateBinding, onDeleteBinding }: {
  bindings: DatabankBinding[];
  isBoard: boolean;
  onOpen: (f: DatabankFile) => void;
  onUpdateBinding: (bindingId: number, patch: { category?: string; auto_open?: boolean }) => void;
  onDeleteBinding: (bindingId: number) => void;
}) {
  const t = useT();
  // Tag with `source` so future derived rows (board↔datasheet M2M) slot in
  // without restructuring this file. Today only 'binding' is emitted.
  const rendered: RenderedBinding[] = useMemo(
    () => bindings.map(b => ({ ...b, source: 'binding' as const })),
    [bindings],
  );

  const groups = useMemo(() => {
    const buckets: Record<BindingCategory, RenderedBinding[]> = {
      schematic: [], datasheet: [], other: [],
    };
    for (const r of rendered) buckets[normalizeCategory(r.category)].push(r);
    for (const k of BINDING_CATEGORIES) {
      buckets[k].sort((a, b) => {
        const am = a.source === 'binding' ? Number(a.auto_matched) : 0;
        const bm = b.source === 'binding' ? Number(b.auto_matched) : 0;
        if (am !== bm) return am - bm;  // manual (0) before auto-matched (1)
        return a.pdf_filename.localeCompare(b.pdf_filename);
      });
    }
    return buckets;
  }, [rendered]);

  const flatSorted = useMemo(() => {
    const out = [...rendered];
    out.sort((a, b) => {
      const am = a.source === 'binding' ? Number(a.auto_matched) : 0;
      const bm = b.source === 'binding' ? Number(b.auto_matched) : 0;
      if (am !== bm) return am - bm;
      const an = a.source === 'binding' ? a.board_filename : a.pdf_filename;
      const bn = b.source === 'binding' ? b.board_filename : b.pdf_filename;
      return an.localeCompare(bn);
    });
    return out;
  }, [rendered]);

  if (!isBoard) {
    return (
      <>
        {flatSorted.map(r => (
          <BindingRow
            key={r.source === 'binding' ? `b-${r.id}` : `d-${r.pdf_file_id}`}
            row={r}
            isBoard={isBoard}
            onOpen={onOpen}
            onUpdateBinding={onUpdateBinding}
            onDeleteBinding={onDeleteBinding}
          />
        ))}
      </>
    );
  }

  const visibleGroups = BINDING_CATEGORIES.filter(c => groups[c].length > 0);

  return (
    <>
      {visibleGroups.map((cat, i) => (
        <div key={cat}>
          {i > 0 && <div className="library-history-divider" aria-hidden="true" />}
          <div className="library-binding-group-header">{t(CATEGORY_LABEL[cat])}</div>
          {groups[cat].map(r => (
            <BindingRow
              key={r.source === 'binding' ? `b-${r.id}` : `d-${r.pdf_file_id}`}
              row={r}
              isBoard={isBoard}
              onOpen={onOpen}
              onUpdateBinding={onUpdateBinding}
              onDeleteBinding={onDeleteBinding}
            />
          ))}
        </div>
      ))}
    </>
  );
}

function BindingRow({ row, isBoard, onOpen, onUpdateBinding, onDeleteBinding }: {
  row: RenderedBinding;
  isBoard: boolean;
  onOpen: (f: DatabankFile) => void;
  onUpdateBinding: (bindingId: number, patch: { category?: string; auto_open?: boolean }) => void;
  onDeleteBinding: (bindingId: number) => void;
}) {
  const t = useT();
  const boundFileId = row.source === 'binding'
    ? (isBoard ? row.pdf_file_id : row.board_file_id)
    : row.pdf_file_id;
  const boundFile = databankStore.fileById(boundFileId);
  const filename = row.source === 'binding'
    ? (isBoard ? row.pdf_filename : row.board_filename)
    : row.pdf_filename;

  const handleCategoryChange = (e: React.ChangeEvent<HTMLSelectElement>) => {
    if (row.source !== 'binding') return;
    const newCategory = e.target.value;
    if (newCategory === row.category) return;
    // Auto-open follows the category default. The schema keeps the columns
    // independent for future flexibility, but the UI ties them together —
    // a separate pin override per row was confusing in practice.
    onUpdateBinding(row.id, {
      category: newCategory,
      auto_open: autoOpenDefault(newCategory),
    });
  };

  // Derived rows (future): no controls, no x.
  if (row.source === 'derived') {
    return (
      <div
        className="library-binding-row"
        onDoubleClick={() => { if (boundFile) onOpen(boundFile); }}
        title={boundFile ? t('library.binding.openTitle', 'Double-click to open {file}', { file: filename }) : undefined}
        style={boundFile ? { cursor: 'pointer' } : undefined}
      >
        <span className="library-file-icon library-icon-pdf">P</span>
        <span className="library-binding-name" translate="no">{filename}</span>
        <span className="library-binding-auto" title={t('library.binding.derivedTitle', 'Auto-detected from board metadata')}>D</span>
      </div>
    );
  }

  return (
    <div
      className="library-binding-row"
      onDoubleClick={() => { if (boundFile) onOpen(boundFile); }}
      title={boundFile ? t('library.binding.openTitle', 'Double-click to open {file}', { file: filename }) : undefined}
      style={boundFile ? { cursor: 'pointer' } : undefined}
    >
      <span className={`library-file-icon ${isBoard ? 'library-icon-pdf' : 'library-icon-board'}`}>
        {isBoard ? 'P' : 'B'}
      </span>
      <span className="library-binding-name" translate="no">{filename}</span>
      {/* Category control lives on the board's detail pane only — that's
       *  where "this PDF is a schematic" reads correctly. On the PDF's
       *  pane the bound rows are boards, and putting a category dropdown
       *  next to a board name reads as "this board is a schematic", which
       *  is wrong (a board isn't a schematic, the PDF is). Edits go through
       *  the board side. */}
      {isBoard && (
        <select
          className="library-binding-category"
          value={normalizeCategory(row.category)}
          onChange={handleCategoryChange}
          onClick={(e) => e.stopPropagation()}
          onDoubleClick={(e) => e.stopPropagation()}
          title={row.auto_open ? t('library.binding.autoOpens', 'Auto-opens with board') : t('library.binding.listedOnly', 'Listed only')}
        >
          {BINDING_CATEGORIES.map(c => (
            <option key={c} value={c}>{t(CATEGORY_LABEL[c])}</option>
          ))}
        </select>
      )}
      {row.auto_matched && (
        <span className="library-binding-auto"
          // i18n: {rule} is the auto-bind rule that made the link (lower-case phrase) or empty
          title={t('library.binding.autoLinked', 'Linked automatically{rule, select, none {} other { — {rule}}}', {
            rule: row.source === 'binding' && row.rule ? (AUTOBIND_RULE_LABEL[row.rule] ? t(AUTOBIND_RULE_LABEL[row.rule]) : row.rule) : 'none',
          })}>A</span>
      )}
      <button
        className="library-binding-remove"
        onClick={(e) => { e.stopPropagation(); onDeleteBinding(row.id); }}
        onDoubleClick={(e) => e.stopPropagation()}
        title={t('library.binding.remove', 'Remove binding')}
      >
        x
      </button>
    </div>
  );
}

function BindPicker({ isBoard, focal, candidates, onPick }: {
  isBoard: boolean;
  focal: DatabankFile;
  candidates: DatabankFile[];
  onPick: (file: DatabankFile) => void;
}) {
  const t = useT();
  const [filter, setFilter] = useState('');
  // Debounced: with thousands of PDFs a synchronous re-filter per keystroke
  // blocked the input (66–98 ms at 7.5 k candidates, linear in library size).
  const debouncedFilter = useDebouncedValue(filter, 150);
  const [showAll, setShowAll] = useState(false);
  useEffect(() => { setShowAll(false); }, [debouncedFilter]);

  // Score each candidate against the focal file. Filename match handles the
  // 820-XXXXX-style cases; metadata match handles cases where the file
  // names diverge but the board_number / manufacturer+model align (e.g. a
  // Lenovo TVW with a revision-coded filename vs. a PDF labelled by model
  // — the library's Model-tab already groups them, so the picker should too).
  // Take the max of the two signals.
  const scored = useMemo(() => {
    return candidates
      .map(f => {
        const board = isBoard ? focal : f;
        const pdf = isBoard ? f : focal;
        const nm = nameMatchScore(board.filename, pdf.filename);
        const mm = metadataMatchScore(board, pdf);
        return { f, score: Math.max(nm, mm) };
      })
      .sort((a, b) => b.score - a.score || a.f.filename.localeCompare(b.f.filename));
  }, [candidates, focal, isBoard]);

  // Substring filter — case-insensitive — so the user can narrow a long
  // candidate list. Matches filename and the metadata fields the library's
  // own search uses (board_number, manufacturer, model).
  const filtered = useMemo(() => {
    const q = debouncedFilter.trim().toLowerCase();
    if (!q) return scored;
    return scored.filter(({ f }) =>
      f.filename.toLowerCase().includes(q) ||
      f.board_number?.toLowerCase().includes(q) ||
      f.manufacturer?.toLowerCase().includes(q) ||
      f.model?.toLowerCase().includes(q)
    );
  }, [scored, debouncedFilter]);
  // Never render the whole library as rows: 200 fit in one frame, the filter
  // is the navigation. "Show all" stays for the user who wants to scroll.
  const visible = showAll ? filtered : filtered.slice(0, BIND_PICKER_VISIBLE);
  const hidden = filtered.length - visible.length;

  return (
    <div className="library-bind-picker">
      <div className="library-bind-picker-toolbar">
        <input
          type="text"
          className="library-bind-picker-filter"
          placeholder={isBoard ? t('library.bindPicker.filterPdfs', 'Filter PDFs…') : t('library.bindPicker.filterBoards', 'Filter boards…')}
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          autoFocus
        />
      </div>
      {filtered.length === 0 ? (
        <div className="library-binding-empty">
          {scored.length === 0
            ? (isBoard ? t('library.bindPicker.noPdfs', 'No PDFs available to bind') : t('library.bindPicker.noBoards', 'No boards available to bind'))
            : t('library.bindPicker.noMatches', 'No matches for "{query}"', { query: filter })}
        </div>
      ) : (
        visible.map(({ f, score }) => (
          <div
            key={f.id}
            className="library-bind-candidate"
            onClick={() => onPick(f)}
            title={score >= 50 ? t('library.bindPicker.likelyMatch', 'Likely match (score {score})', { score }) : undefined}
          >
            <span className={`library-file-icon ${f.file_type === 'board' ? 'library-icon-board' : 'library-icon-pdf'}`}>
              {f.file_type === 'board' ? 'B' : 'P'}
            </span>
            <span translate="no">{f.filename}</span>
            {score >= 50 && (
              <span
                className="library-bind-match-badge"
                title={t('library.bindPicker.likelyMatch', 'Likely match (score {score})', { score })}
              >
                {/* i18n: tiny badge on a bind candidate whose name fits the board; one short word */ t('library.bindPicker.matchBadge', 'match')}
              </span>
            )}
          </div>
        ))
      )}
      {hidden > 0 && (
        <div className="library-bind-more" data-testid="bind-picker-more">
          {/* i18n: under a capped candidate list; {n} is the number of rows not shown */}
          {t('library.bindPicker.more', '… {n, number} more — type to narrow', { n: hidden })}{' '}
          <button type="button" onClick={() => setShowAll(true)}>{t('library.bindPicker.showAll', 'Show all')}</button>
        </div>
      )}
    </div>
  );
}

// --- History View ---

function HistoryView({ onOpenFile, onSelectFile, selectedFileId, searchFilter }: {
  onOpenFile: (f: DatabankFile) => void;
  onSelectFile: (f: DatabankFile) => void;
  selectedFileId: number | null;
  searchFilter: string;
}) {
  const t = useT();
  const lang = useLanguage();
  // Subscribe to `files` so the row resolution re-runs after a hydrate, but
  // do path lookups via the store's Map<path,file> instead of rebuilding
  // a per-component Map. With 100k entries the rebuild was ~10–30ms.
  const { recentItems, files, favoritePaths } = useDatabank();

  const formatTime = (ts: number) => {
    const d = new Date(ts);
    const now = new Date();
    const sameDay = d.toDateString() === now.toDateString();
    if (sameDay) return fmtDate(d, lang, { hour: '2-digit', minute: '2-digit' });
    const yesterday = new Date(now);
    yesterday.setDate(yesterday.getDate() - 1);
    if (d.toDateString() === yesterday.toDateString()) return t('library.recent.yesterday', 'Yesterday');
    return fmtDate(d, lang, { month: 'short', day: 'numeric' });
  };

  const filteredItems = useMemo(() => {
    const q = searchFilter.trim().toLowerCase();
    if (!q) return recentItems;
    return recentItems.filter(item => {
      if (item.fileName.toLowerCase().includes(q)) return true;
      if (item.path.toLowerCase().includes(q)) return true;
      const dbFile = databankStore.fileByPath(item.path);
      if (!dbFile) return false;
      return (
        dbFile.board_number?.toLowerCase().includes(q) ||
        dbFile.manufacturer?.toLowerCase().includes(q) ||
        dbFile.model?.toLowerCase().includes(q)
      ) ?? false;
    });
  }, [recentItems, searchFilter]);

  const { pinned, recent } = useMemo(() => {
    const pinned: typeof filteredItems = [];
    const recent: typeof filteredItems = [];
    for (const item of filteredItems) {
      (favoritePaths.has(item.path) ? pinned : recent).push(item);
    }
    return { pinned, recent };
  }, [filteredItems, favoritePaths]);

  const renderRow = (item: (typeof filteredItems)[number], idx: number) => {
    const dbFile = databankStore.fileByPath(item.path);
    const isPinned = favoritePaths.has(item.path);
    const selected = dbFile != null && dbFile.id === selectedFileId;
    return (
      <div
        key={`${item.path}-${idx}`}
        className={`library-file-row${dbFile ? '' : ' library-file-missing'}${selected ? ' selected' : ''}`}
        onClick={() => { if (dbFile) onSelectFile(dbFile); }}
        onDoubleClick={() => { if (dbFile) onOpenFile(dbFile); }}
        title={dbFile ? item.path : t('library.recent.notInLibrary', '{path} (not in library)', { path: item.path })}
      >
        <span className={`library-file-icon ${item.fileType === 'pdf' ? 'library-icon-pdf' : 'library-icon-board'}`}>
          {item.fileType === 'pdf' ? 'P' : 'B'}
        </span>
        <span className="library-file-name" translate="no">{item.fileName}</span>
        <span className="library-history-time">{formatTime(item.openedAt)}</span>
        <button
          className={`library-history-pin${isPinned ? ' is-pinned' : ''}`}
          onClick={(e) => { e.stopPropagation(); databankStore.toggleFavorite(item.path); }}
          title={isPinned ? t('library.recent.unpin', 'Unpin from top') : t('library.recent.pin', 'Pin to top')}
          aria-label={isPinned ? t('library.recent.unpin', 'Unpin from top') : t('library.recent.pin', 'Pin to top')}
        >
          {isPinned ? <IconPinFilled size={14} /> : <IconPin size={14} />}
        </button>
      </div>
    );
  };

  const drops = useRecentDrops();
  const added = useMemo(
    () => recentlyAdded(files, databankStore.localLibrary, searchFilter, drops),
    [files, searchFilter, drops],
  );
  const { height: addedHeight, rootRef, onSplitterDown } = useAddedSplit();

  return (
    <div className="library-history" ref={rootRef}>
      <div className="library-history-opened">
        {recentItems.length === 0 ? (
          <div className="library-empty">{t('library.recent.none', 'No recently opened files.')}</div>
        ) : filteredItems.length === 0 ? (
          <div className="library-empty" translate="no">{t('library.recent.noMatch', 'No recent files match "{query}".', { query: searchFilter })}</div>
        ) : (
          <div className="library-tree-children">
            {pinned.map((item, i) => renderRow(item, i))}
            {pinned.length > 0 && recent.length > 0 && (
              <div className="library-history-divider" aria-hidden="true" />
            )}
            {recent.map((item, i) => renderRow(item, pinned.length + i))}
          </div>
        )}
      </div>
      <div
        className="library-history-splitter"
        data-testid="library-added-splitter"
        role="separator"
        aria-orientation="horizontal"
        onPointerDown={onSplitterDown}
      >
        <span>{/* i18n: header of the pane listing the newest library files */ t('library.recent.addedHeader', 'Recently added')}</span>
      </div>
      <div className="library-history-added" data-testid="library-added" style={{ height: addedHeight }}>
        {added.length === 0 ? (
          <div className="library-empty" translate="no">
            {searchFilter.trim() ? t('library.recent.addedNoMatch', 'No added files match "{query}".', { query: searchFilter }) : t('library.recent.addedNone', 'No files in the library yet.')}
          </div>
        ) : (
          <div className="library-tree-children">
            {added.map(({ file, at, dropped }) => (
              <div
                key={file.id}
                className={`library-file-row${file.id === selectedFileId ? ' selected' : ''}`}
                onClick={() => onSelectFile(file)}
                onDoubleClick={() => onOpenFile(file)}
                // i18n: {dropped} is the name the file was dropped under (archive › entry), {path} where the library already had it
                title={dropped ? t('library.recent.droppedExisting', 'Dropped as {dropped}\nAlready in the library: {path}', { dropped, path: file.path }) : file.path}
                data-dropped-existing={dropped ? 'true' : undefined}
              >
                <span className={`library-file-icon ${file.file_type === 'pdf' ? 'library-icon-pdf' : 'library-icon-board'}`}>
                  {file.file_type === 'pdf' ? 'P' : 'B'}
                </span>
                <span className="library-file-name" translate="no">{file.filename}</span>
                {dropped && <span className="library-added-existing">{/* i18n: tag on a dropped file the library already had; lower case, short */ t('library.recent.alreadyInLibrary', 'already in library')}</span>}
                <span className="library-history-time">{formatTime(at)}</span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}


const ADDED_HEIGHT_KEY = 'boardripper-library-added-height';
const ADDED_MIN = 48;

/** Height of the "Recently added" pane, set by dragging the separator above
 *  it and remembered across sessions. */
function useAddedSplit() {
  const [height, setHeight] = useState<number>(() => {
    try {
      const v = Number(localStorage.getItem(ADDED_HEIGHT_KEY));
      if (Number.isFinite(v) && v >= ADDED_MIN) return v;
    } catch { /* storage unavailable */ }
    return 200;
  });
  const rootRef = useRef<HTMLDivElement>(null);
  const onSplitterDown = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const handle = e.currentTarget;
    try { handle.setPointerCapture(e.pointerId); } catch { /* pointer gone */ }
    const startY = e.clientY;
    const startH = height;
    // clientY is in unzoomed viewport px, layout heights are in zoomed CSS px.
    const zoom = uiZoom();
    const total = rootRef.current?.clientHeight ?? 0;
    let last = startH;
    const move = (ev: PointerEvent) => {
      const max = Math.max(ADDED_MIN, total - 80);
      last = Math.round(Math.min(max, Math.max(ADDED_MIN, startH - (ev.clientY - startY) / zoom)));
      setHeight(last);
    };
    const up = () => {
      handle.removeEventListener('pointermove', move);
      handle.removeEventListener('pointerup', up);
      handle.removeEventListener('pointercancel', up);
      try { localStorage.setItem(ADDED_HEIGHT_KEY, String(last)); } catch { /* storage unavailable */ }
    };
    handle.addEventListener('pointermove', move);
    handle.addEventListener('pointerup', up);
    handle.addEventListener('pointercancel', up);
  }, [height]);
  return { height, rootRef, onSplitterDown };
}

// --- Search Results View ---

function SearchResultsView({ results, selectedFileId, onSelectResult, onOpenResult, searching }: {
  results: import('../store/databank-store').SearchResult[];
  selectedFileId: number | null;
  onSelectResult: (fileId: number) => void;
  onOpenResult: (r: SearchResult) => void;
  searching: boolean;
}) {
  const t = useT();
  return (
    <div className="library-search-results">
      <div className="library-search-results-header">
        {searching
          ? <>{t('library.results.searchingFound', 'Searching… {n} found', { n: results.length })} <span className="library-search-spinner" aria-hidden /></>
          : t('library.results.count', '{n, plural, one {# result} other {# results}}', { n: results.length })}
      </div>
      {results.map((r, i) => (
        <div
          key={`${r.file_id}-${i}`}
          className={`library-search-result${r.file_id === selectedFileId ? ' selected' : ''}`}
          tabIndex={0}
          title={t('library.results.openTitle', 'Double-click or press Enter to open')}
          onClick={() => onSelectResult(r.file_id)}
          onDoubleClick={() => onOpenResult(r)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') { e.preventDefault(); onOpenResult(r); }
          }}
        >
          <div className="library-search-result-header">
            <span className="library-file-icon library-icon-pdf">P</span>
            <span className="library-search-result-file" translate="no">{r.filename}</span>
            <span className="library-search-result-hits">
              {/* i18n: how many pages of the PDF match */ t('library.results.hits', '{n, plural, one {# hit} other {# hits}}', { n: r.hit_count ?? 1 })}
            </span>
            <span className="library-search-result-page">{/* i18n: page number of the first match, as short as possible */ t('library.results.page', 'p{n}', { n: r.page_num })}</span>
            <button
              className="library-search-result-open"
              title={t('library.results.openPdfTitle', 'Open this PDF')}
              onClick={(e) => { e.stopPropagation(); onOpenResult(r); }}
            >
              {t('library.results.open', 'Open')}
            </button>
          </div>
          {r.snippet && (
            <div className="library-search-result-snippet">
              {renderSnippet(r.snippet)}
            </div>
          )}
          {r.copies && r.copies.length > 0 && (
            <details
              className="library-copies-spoiler"
              onClick={(e) => e.stopPropagation()}
            >
              <summary>
                {/* i18n: fold header: byte-identical copies of this PDF elsewhere in the library */ t('library.results.copies', '+{n, plural, one {# copy} other {# copies}}', { n: r.copies.length })}
              </summary>
              {r.copies.map((p) => (
                <div key={p} className="library-copies-path" title={p} translate="no">
                  {tailTruncate(p)}
                </div>
              ))}
            </details>
          )}
          {r.board_bindings && r.board_bindings.length > 0 && (
            <div className="library-search-result-boards">
              {r.board_bindings.map(bb => (
                <span key={bb.board_file_id} className="library-search-result-board" translate="no">
                  {bb.board_filename}
                  {bb.donor_pool && <span className="library-donor-badge">D</span>}
                </span>
              ))}
            </div>
          )}
        </div>
      ))}
    </div>
  );
}

// --- Metadata Tree View ---

// View-only cleanup for the Board# tree: within a single leaf list, files that
// share the same filename (from different source folders, NOT byte-identical —
// those are already collapsed by contentCollapsePlan) are folded into one head
// row plus a native <details> spoiler holding the rest. This is purely layout;
// it never touches the dedup pass, content hashing, or the per-file byte-copy
// ×N badge (copyCount/copyPaths still flow through to each row independently).
// Files arrive already content-collapsed: each carries the byte-copy ×N info
// merged in by MetadataView's `take()`, so we keep that shape here.
type CollapsedDatabankFile = DatabankFile & CollapsedFileInfo;

function NameGroupedFileRows({ files, indent, selectedFileId, onSelectFile, onOpenFile }: {
  files: CollapsedDatabankFile[];
  /** Base indent for the head rows (variants render at indent + 1). */
  indent: number;
  selectedFileId: number | null;
  onSelectFile: (f: DatabankFile) => void;
  onOpenFile: (f: DatabankFile) => void;
}) {
  const t = useT();
  // Group by lowercased filename, preserving first-seen order.
  const groups: CollapsedDatabankFile[][] = [];
  const byName = new Map<string, CollapsedDatabankFile[]>();
  for (const f of files) {
    const key = f.filename.toLowerCase();
    let g = byName.get(key);
    if (!g) {
      g = [];
      byName.set(key, g);
      groups.push(g);
    }
    g.push(f);
  }

  return (
    <>
      {groups.map(group => {
        const head = group[0];
        if (group.length === 1) {
          return (
            <FileRow
              key={head.id}
              file={head}
              copyCount={head.copyCount}
              copyPaths={head.copyPaths}
              selected={head.id === selectedFileId}
              indent={indent}
              showPreview={head.file_type === 'pdf'}
              onSelect={onSelectFile}
              onOpen={onOpenFile}
            />
          );
        }
        const extra = group.length - 1;
        return (
          <div key={head.id} className="library-name-group">
            <FileRow
              file={head}
              copyCount={head.copyCount}
              copyPaths={head.copyPaths}
              selected={head.id === selectedFileId}
              indent={indent}
              showPreview={head.file_type === 'pdf'}
              onSelect={onSelectFile}
              onOpen={onOpenFile}
            />
            <details
              className="library-variants-spoiler"
              style={{ paddingLeft: indent * 16 + 20 }}
              onClick={e => e.stopPropagation()}
            >
              <summary>{/* i18n: fold header: other files with the same name in other folders */ t('library.tree.sameNameVariants', '+{n, plural, one {# same-name variant} other {# same-name variants}}', { n: extra })}</summary>
              {group.slice(1).map(v => (
                <FileRow
                  key={v.id}
                  file={v}
                  copyCount={v.copyCount}
                  copyPaths={v.copyPaths}
                  selected={v.id === selectedFileId}
                  indent={indent + 1}
                  showPreview={v.file_type === 'pdf'}
                  onSelect={onSelectFile}
                  onOpen={onOpenFile}
                />
              ))}
            </details>
          </div>
        );
      })}
    </>
  );
}

function MetadataView({ groups, unrecognizedTree, selectedFileId, filterFile, searchFilter, onSelectFile, onOpenFile, registerCollapseAll }: {
  groups: MetadataGroup[];
  /** Filesystem-shaped tree of files the resolver couldn't categorise.
   *  Rendered after the brand groups under a "---unrecognized---" divider so
   *  the user can still navigate them by their real on-disk path. */
  unrecognizedTree: FolderNode | null;
  selectedFileId: number | null;
  filterFile: (f: DatabankFile) => boolean;
  searchFilter: string;
  onSelectFile: (f: DatabankFile) => void;
  onOpenFile: (f: DatabankFile) => void;
  /** Bound by LibraryPanel — receives the view's collapseAll fn + whether
   *  anything is currently expanded so the chrome can show / hide and
   *  invoke a single global "collapse all" button. */
  registerCollapseAll?: (fn: (() => void) | null, hasExpanded: boolean) => void;
}) {
  const t = useT();
  const [expanded, toggle, collapseAll] = usePersistedExpanded('boardripper-tree-metadata');

  // Collapse byte-identical duplicates across the WHOLE view (after filtering)
  // so each content group shows once (canonical row + ×N chip), even when the
  // copies sit under different board numbers (e.g. 820-00165 vs 820-00165-A)
  // or different models. Folder views never collapse — they list every copy.
  const filteredGroups = useMemo(() => {
    const all: DatabankFile[] = [];
    for (const g of groups) {
      for (const m of g.models) {
        for (const bn of m.boardNumbers) for (const f of bn.files) if (filterFile(f)) all.push(f);
        for (const f of m.ungrouped) if (filterFile(f)) all.push(f);
      }
    }
    const plan = contentCollapsePlan(all);
    const take = (files: DatabankFile[]) =>
      files
        .filter(f => filterFile(f) && plan.keep.has(f.id))
        .map(f => ({ ...f, ...(plan.info.get(f.id) ?? { copyCount: 0, copyPaths: [] }) }));
    return groups.map(g => ({
      ...g,
      models: g.models.map(m => ({
        ...m,
        boardNumbers: m.boardNumbers.map(bn => ({ ...bn, files: take(bn.files) })).filter(bn => bn.files.length > 0),
        ungrouped: take(m.ungrouped),
      })).filter(m => m.boardNumbers.length > 0 || m.ungrouped.length > 0),
    })).filter(g => g.models.length > 0);
  }, [groups, filterFile]);

  // Hand the collapse-all up to the panel chrome so the user sees a static
  // affordance instead of an absolute-positioned button that scrolls away.
  useEffect(() => {
    registerCollapseAll?.(collapseAll, expanded.size > 0);
    return () => registerCollapseAll?.(null, false);
  }, [registerCollapseAll, collapseAll, expanded.size]);

  return (
    <div className="library-tree">
      {filteredGroups.map(group => {
        const mfrKey = `mfr:${group.manufacturer}`;
        const isExpanded = expanded.has(mfrKey);
        const brandTotal = group.models.reduce(
          (n, m) => n + m.boardNumbers.reduce((bn, b) => bn + b.files.length, 0) + m.ungrouped.length,
          0,
        );

        return (
          <div key={mfrKey} className="library-tree-group">
            <div className="library-tree-node" onClick={() => toggle(mfrKey)}>
              <span className="library-tree-arrow">{isExpanded ? '▼' : '▶'}</span>
              <span className="library-tree-mfr" translate="no">{group.manufacturer}</span>
              <span className="library-tree-count">{brandTotal}</span>
            </div>
            {isExpanded && (
              <div className="library-tree-children">
                {group.models.map(model => {
                  const mdlKey = `mdl:${group.manufacturer} ${model.model}`;
                  const mdlExpanded = expanded.has(mdlKey);
                  const modelTotal = model.boardNumbers.reduce((n, bn) => n + bn.files.length, 0) + model.ungrouped.length;
                  return (
                    <div key={mdlKey} className="library-tree-group">
                      <div className="library-tree-node library-tree-indent" onClick={() => toggle(mdlKey)}>
                        <span className="library-tree-arrow">{mdlExpanded ? '▼' : '▶'}</span>
                        <span className="library-tree-model" translate="no">{model.model}</span>
                        <span className="library-tree-count">{modelTotal}</span>
                      </div>
                      {mdlExpanded && (
                        <div className="library-tree-children">
                          {model.boardNumbers.map(bn => {
                            const bnKey = `bn:${group.manufacturer} ${model.model} ${bn.boardNumber}`;
                            const bnExpanded = expanded.has(bnKey);
                            return (
                              <div key={bnKey} className="library-tree-group">
                                <div className="library-tree-node library-tree-indent-2" onClick={() => toggle(bnKey)}>
                                  <span className="library-tree-arrow">{bnExpanded ? '▼' : '▶'}</span>
                                  <span className="library-tree-board-num" translate="no">{bn.boardNumber}</span>
                                  <span className="library-tree-count">{bn.files.length}</span>
                                </div>
                                {bnExpanded && (
                                  <div className="library-tree-children">
                                    <NameGroupedFileRows
                                      files={bn.files}
                                      indent={3}
                                      selectedFileId={selectedFileId}
                                      onSelectFile={onSelectFile}
                                      onOpenFile={onOpenFile}
                                    />
                                  </div>
                                )}
                              </div>
                            );
                          })}
                          <NameGroupedFileRows
                            files={model.ungrouped}
                            indent={2}
                            selectedFileId={selectedFileId}
                            onSelectFile={onSelectFile}
                            onOpenFile={onOpenFile}
                          />
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        );
      })}
      {unrecognizedTree && (() => {
        // Mirror FolderView's filter behaviour: when the user is actively
        // searching, prune empty subdirs so the unrecognised section
        // shrinks to the matches; otherwise keep the full structure.
        const visible = searchFilter.trim()
          ? pruneEmptyFolders(unrecognizedTree, filterFile)
          : unrecognizedTree;
        if (!visible) return null;
        // Skip the synthetic root "/" node — render its children + any files
        // it directly contains at depth 0 so the user lands on the real
        // top-level folders without an extra expand click.
        const rootChildren = visible.children ?? [];
        const rootFiles = (visible.files ?? []).filter(filterFile);
        if (rootChildren.length === 0 && rootFiles.length === 0) return null;
        return (
          <>
            <div className="library-tree-separator"><span>{/* i18n: divider in the Board # tree above files no brand or model could be read from; lower case */ t('library.tree.unrecognized', 'unrecognized')}</span></div>
            {rootChildren.map(child => (
              <FolderNodeView
                key={child.path}
                node={child}
                depth={0}
                expanded={expanded}
                selectedFileId={selectedFileId}
                filterFile={filterFile}
                filtering={searchFilter.trim() !== ''}
                onToggleExpand={toggle}
                onSelectFile={onSelectFile}
                onOpenFile={onOpenFile}
              />
            ))}
            {rootFiles.map(f => (
              <FileRow
                key={f.id}
                file={f}
                selected={f.id === selectedFileId}
                indent={0}
                showPreview={f.file_type === 'pdf'}
                onSelect={onSelectFile}
                onOpen={onOpenFile}
              />
            ))}
          </>
        );
      })()}
    </div>
  );
}

// --- Model Tree View ---

function ModelView({ groups, selectedFileId, filterFile, onSelectFile, onOpenFile, registerCollapseAll }: {
  groups: ModelGroup[];
  selectedFileId: number | null;
  filterFile: (f: DatabankFile) => boolean;
  onSelectFile: (f: DatabankFile) => void;
  onOpenFile: (f: DatabankFile) => void;
  registerCollapseAll?: (fn: (() => void) | null, hasExpanded: boolean) => void;
}) {
  const [expanded, toggle, collapseAll] = usePersistedExpanded('boardripper-tree-model');
  useEffect(() => {
    registerCollapseAll?.(collapseAll, expanded.size > 0);
    return () => registerCollapseAll?.(null, false);
  }, [registerCollapseAll, collapseAll, expanded.size]);

  // Collapse byte-identical duplicates across the WHOLE view — see MetadataView
  // note. A content group spanning model variants (board# revisions) folds to
  // one canonical row.
  const filteredGroups = useMemo(() => {
    const all: DatabankFile[] = [];
    for (const g of groups) {
      for (const v of g.variants) for (const f of v.files) if (filterFile(f)) all.push(f);
      for (const f of g.unresolved) if (filterFile(f)) all.push(f);
    }
    const plan = contentCollapsePlan(all);
    const take = (files: DatabankFile[]) =>
      files
        .filter(f => filterFile(f) && plan.keep.has(f.id))
        .map(f => ({ ...f, ...(plan.info.get(f.id) ?? { copyCount: 0, copyPaths: [] }) }));
    return groups.map(g => ({
      ...g,
      variants: g.variants.map(v => ({ ...v, files: take(v.files) })).filter(v => v.files.length > 0),
      unresolved: take(g.unresolved),
    })).filter(g => g.variants.length > 0 || g.unresolved.length > 0);
  }, [groups, filterFile]);

  return (
    <div className="library-tree">
      {filteredGroups.map(group => {
        const modelKey = `model:${group.modelLine}`;
        const isExpanded = expanded.has(modelKey);
        const totalFiles = group.variants.reduce((n, v) => n + v.files.length, 0) + group.unresolved.length;

        return (
          <div key={modelKey} className="library-tree-group">
            <div className="library-tree-node" onClick={() => toggle(modelKey)}>
              <span className="library-tree-arrow">{isExpanded ? '▼' : '▶'}</span>
              <span className="library-tree-model-line">{group.modelLine}</span>
              <span className="library-tree-count">{totalFiles}</span>
            </div>
            {isExpanded && (
              <div className="library-tree-children">
                {group.variants.map(variant => {
                  const varKey = `var:${variant.boardNumber}`;
                  const varExpanded = expanded.has(varKey);
                  return (
                    <div key={varKey} className="library-tree-group">
                      <div className="library-tree-node library-tree-indent" onClick={() => toggle(varKey)}>
                        <span className="library-tree-arrow">{varExpanded ? '▼' : '▶'}</span>
                        <span className="library-tree-variant-info">
                          <span className="library-tree-a-number">{variant.aNumber}</span>
                          {' '}
                          <span className="library-tree-board-num">{variant.boardNumber}</span>
                        </span>
                        <span className="library-tree-count">{variant.files.length}</span>
                      </div>
                      {varExpanded && (
                        <div className="library-tree-children">
                          <div className="library-tree-variant-detail">{variant.info}</div>
                          {variant.files.map(f => (
                            <FileRow
                              key={f.id}
                              file={f}
                              copyCount={f.copyCount}
                              copyPaths={f.copyPaths}
                              selected={f.id === selectedFileId}
                              indent={2}
                              showPreview={f.file_type === 'pdf'}
                              onSelect={onSelectFile}
                              onOpen={onOpenFile}
                            />
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })}
                {group.unresolved.map(f => (
                  <FileRow
                    key={f.id}
                    file={f}
                    copyCount={f.copyCount}
                    copyPaths={f.copyPaths}
                    selected={f.id === selectedFileId}
                    indent={1}
                    showPreview={f.file_type === 'pdf'}
                    onSelect={onSelectFile}
                    onOpen={onOpenFile}
                  />
                ))}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

// --- Folder Tree View ---

/** Resolve a folder node's files into DatabankFile records. Database mode
 *  ships only IDs (cheap wire payload); Electron mode keeps embedding full
 *  records so we read either shape. */
function resolveNodeFiles(node: FolderNode): DatabankFile[] {
  if (node.files && node.files.length > 0) return node.files;
  if (!node.file_ids || node.file_ids.length === 0) return [];
  const out: DatabankFile[] = [];
  for (const id of node.file_ids) {
    const f = databankStore.fileById(id);
    if (f) out.push(f);
  }
  return out;
}

/** Recursively remove folders with no hit in them or below them. Used when a
 *  filter is active so empty directories disappear from the tree.
 *
 *  A folder that holds a hit keeps ALL its files, not only the hits: a board
 *  that matched usually sits next to its schematic, datasheets and photos,
 *  whose names say nothing the search could match. FolderNodeView shows them
 *  as the hit's neighbours, behind a toggle when there are many. */
function pruneEmptyFolders(node: FolderNode, filter: (f: DatabankFile) => boolean): FolderNode | null {
  const all = resolveNodeFiles(node);
  const hasHit = all.some(filter);
  const children = (node.children ?? [])
    .map(c => pruneEmptyFolders(c, filter))
    .filter((c): c is FolderNode => c !== null);
  if (!hasHit && children.length === 0) return null;
  // Strip file_ids — pruning has materialized files into the `files` field.
  return { ...node, files: hasHit ? all : [], file_ids: undefined, children };
}

interface LibraryHit { file: DatabankFile; folder: string; ancestors: string[] }

/** Every hit in a pruned tree, with the folder keys that have to be open for
 *  the tree to show it. Tree order (folder by folder), so the list reads like
 *  the tree it jumps into. */
function collectHits(root: FolderNode, filter: (f: DatabankFile) => boolean): LibraryHit[] {
  const out: LibraryHit[] = [];
  const walk = (n: FolderNode, chain: string[]) => {
    const here = [...chain, n.path];
    for (const c of n.children ?? []) walk(c, here);
    for (const f of resolveNodeFiles(n)) if (filter(f)) out.push({ file: f, folder: n.path, ancestors: here });
  };
  walk(root, []);
  return out;
}

const HIT_LIST_CAP = 100;

/** "Found N files" above the tree while a search is active. A click opens the
 *  branch the file lives in, selects it and scrolls it into view; a double
 *  click opens it — the same as a row in the tree. */
function LibraryHitList({ hits, selectedFileId, onReveal, onOpen }: {
  hits: LibraryHit[];
  selectedFileId: number | null;
  onReveal: (h: LibraryHit) => void;
  onOpen: (f: DatabankFile) => void;
}) {
  const t = useT();
  const [open, setOpen] = useState(true);
  const [showAll, setShowAll] = useState(false);
  // Fade the bottom edge only while there is more to scroll to.
  const [moreBelow, setMoreBelow] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);
  const measure = useCallback(() => {
    const el = listRef.current;
    setMoreBelow(!!el && el.scrollHeight - el.scrollTop - el.clientHeight > 2);
  }, []);
  useEffect(() => {
    const el = listRef.current;
    if (!el) return;
    // The observer reports once on observe(), which is the first measure.
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [measure, open, showAll, hits.length]);
  if (hits.length === 0) return null;
  const shown = showAll ? hits : hits.slice(0, HIT_LIST_CAP);
  return (
    <div className={`library-hits ${open ? 'open' : 'closed'}`} data-testid="library-hits">
      <button
        type="button"
        className="library-hits-head"
        onClick={() => setOpen(o => !o)}
        aria-expanded={open}
        title={open ? t('library.hits.hideTitle', 'Hide the list') : t('library.hits.showTitle', 'Show the list')}
      >
        <IconChevronDown size={13} className={`library-statsbar-caret ${open ? 'open' : ''}`} />
        <span className="library-hits-count">{t('library.hits.count', '{n, plural, one {# file found} other {# files found}}', { n: hits.length })}</span>
        <span className="library-hits-hint">{open ? /* i18n: one lower-case word on the fold toggle of the found-files list */ t('library.hits.hide', 'hide') : /* i18n: one lower-case word on the fold toggle of the found-files list */ t('library.hits.show', 'show')}</span>
      </button>
      {open && (
        <div
          ref={listRef}
          className={`library-hits-list library-scroll ${moreBelow ? 'more-below' : ''}`}
          onScroll={measure}
        >
          {shown.map(h => (
            <div
              key={h.file.id}
              className={`library-hit ${h.file.id === selectedFileId ? 'selected' : ''}`}
              data-testid="library-hit"
              onClick={() => onReveal(h)}
              onDoubleClick={() => onOpen(h.file)}
              title={`${h.file.path}\n${t('library.hits.rowTitle', 'Click to show it in the tree, double-click to open')}`}
            >
              <span className={`library-file-icon ${h.file.file_type === 'board' ? 'library-icon-board' : 'library-icon-pdf'}`}>
                {h.file.file_type === 'board' ? 'B' : 'P'}
              </span>
              <span className="library-hit-text">
                <span className="library-hit-name" translate="no">{h.file.filename}</span>
                <span className="library-hit-folder" translate="no">{h.folder || '/'}</span>
              </span>
            </div>
          ))}
          {!showAll && hits.length > HIT_LIST_CAP && (
            <button type="button" className="library-hits-more" onClick={() => setShowAll(true)}>
              {t('library.hits.showAll', 'Show all {n}', { n: hits.length })}
            </button>
          )}
        </div>
      )}
    </div>
  );
}

function FolderView({ tree, treeLoading, selectedFileId, filterFile, searchFilter, onSelectFile, onOpenFile, onIndexFolder, registerCollapseAll }: {
  tree: FolderNode | null;
  treeLoading: boolean;
  selectedFileId: number | null;
  filterFile: (f: DatabankFile) => boolean;
  searchFilter: string;
  onSelectFile: (f: DatabankFile) => void;
  onOpenFile: (f: DatabankFile) => void;
  /** Fired when the user clicks the "idx" button next to a folder. The
   *  handler runs the PDF text-indexer over that subtree only. */
  onIndexFolder?: (folderPath: string) => void;
  registerCollapseAll?: (fn: (() => void) | null, hasExpanded: boolean) => void;
}) {
  const t = useT();
  const [expanded, toggle, collapseAll, expandPaths] = usePersistedExpanded('boardripper-tree-folders', ['']);
  const treeRef = useRef<HTMLDivElement>(null);
  const pendingRevealRef = useRef<number | null>(null);
  useEffect(() => {
    registerCollapseAll?.(collapseAll, expanded.size > 0);
    return () => registerCollapseAll?.(null, false);
  }, [registerCollapseAll, collapseAll, expanded.size]);

  // Only prune when the user is actively filtering — otherwise let empty
  // directories stay visible (browsing a fresh library should show structure).
  const filtering = searchFilter.trim() !== '';
  const visibleTree = useMemo(
    () => (filtering && tree ? pruneEmptyFolders(tree, filterFile) : tree),
    [filtering, tree, filterFile],
  );
  const hits = useMemo(
    () => (filtering && visibleTree ? collectHits(visibleTree, filterFile) : []),
    [filtering, visibleTree, filterFile],
  );

  const reveal = useCallback((h: LibraryHit) => {
    expandPaths(h.ancestors);
    onSelectFile(h.file);
    pendingRevealRef.current = h.file.id;
  }, [expandPaths, onSelectFile]);

  // After the branch has rendered open, bring the row into view.
  useEffect(() => {
    const id = pendingRevealRef.current;
    if (id == null) return;
    const el = treeRef.current?.querySelector<HTMLElement>(`[data-file-id="${id}"]`);
    if (!el) return;
    pendingRevealRef.current = null;
    el.scrollIntoView({ block: 'center' });
  });

  // First-paint loading: render the same bar+text strip the library load uses,
  // with an indeterminate fill (no progress signal — fetchTree is one HTTP
  // call). Once `tree` lands we drop the strip and render the live tree.
  if (!visibleTree) {
    if (treeLoading || !tree) {
      return (
        <div className="library-tree">
          <div className="library-loadstrip" role="status" aria-live="polite">
            <div className="library-loadstrip-bar">
              <div className="library-loadstrip-fill indeterminate" />
            </div>
            <div className="library-loadstrip-text">
              <span className="library-loadstrip-phase">{t('library.tree.loading', 'Loading folder tree')}</span>
              <span className="library-loadstrip-note">{t('library.tree.loadingNote', '~2 MB · one moment')}</span>
            </div>
          </div>
        </div>
      );
    }
    return <div className="library-empty" translate="no">
      {searchFilter.trim() ? t('library.tree.noMatch', 'No folders match "{query}".', { query: searchFilter }) : t('library.tree.loadingDots', 'Loading folder tree...')}
    </div>;
  }

  return (
    <div className="library-tree" ref={treeRef}>
      {filtering && (
        <LibraryHitList hits={hits} selectedFileId={selectedFileId} onReveal={reveal} onOpen={onOpenFile} />
      )}
      <FolderNodeView
        node={visibleTree}
        depth={0}
        expanded={expanded}
        selectedFileId={selectedFileId}
        filterFile={filterFile}
        filtering={filtering}
        onIndexFolder={onIndexFolder}
        onToggleExpand={toggle}
        onSelectFile={onSelectFile}
        onOpenFile={onOpenFile}
      />
    </div>
  );
}

function FolderNodeView({ node, depth, expanded, selectedFileId, filterFile, filtering = false, onToggleExpand, onSelectFile, onOpenFile, onIndexFolder }: {
  node: FolderNode;
  depth: number;
  expanded: Set<string>;
  selectedFileId: number | null;
  filterFile: (f: DatabankFile) => boolean;
  /** A search is active: files that matched are listed first, the rest of the
   *  folder after them (muted, behind a toggle past NEIGHBOUR_LIMIT). */
  filtering?: boolean;
  onToggleExpand: (path: string) => void;
  onSelectFile: (f: DatabankFile) => void;
  onOpenFile: (f: DatabankFile) => void;
  onIndexFolder?: (folderPath: string) => void;
}) {
  const t = useT();
  const isExpanded = expanded.has(node.path);
  const nodeFiles = resolveNodeFiles(node);
  const hasChildren = (node.children && node.children.length > 0) || nodeFiles.length > 0;

  const filteredFiles = nodeFiles.filter(filterFile);
  // While searching, the rest of a hit's folder: likely its schematic and
  // documents. Collapsed when there are more than a handful.
  const neighbours = filtering && filteredFiles.length > 0 ? nodeFiles.filter(f => !filterFile(f)) : [];
  const [showNeighbours, setShowNeighbours] = useState(false);
  const neighboursOpen = neighbours.length <= NEIGHBOUR_LIMIT || showNeighbours;

  // Skip the idx button on the synthetic root node (node.path === '') — the
  // existing global "index all PDFs" toolbar button already covers that, and
  // a duplicate at the very top of the tree feels noisy.
  const showIdxBtn = onIndexFolder && node.path !== '';

  return (
    <div className="library-tree-group">
      <div
        className="library-tree-node"
        style={{ paddingLeft: depth * 16 + 4 }}
        onClick={() => hasChildren && onToggleExpand(node.path)}
      >
        {hasChildren && (
          <span className="library-tree-arrow">{isExpanded ? '▼' : '▶'}</span>
        )}
        <span className="library-tree-folder" translate="no">{node.name || '/'}</span>
        {showIdxBtn && (
          <button
            className="library-live-index-btn"
            title={t('library.tree.reindexTitle', 'Re-index PDFs in "{folder}"', { folder: node.path })}
            onClick={(e) => { e.stopPropagation(); onIndexFolder!(node.path); }}
          >
            {t('library.tree.idx', 'idx')}
          </button>
        )}
      </div>
      {isExpanded && (
        <div className="library-tree-children">
          {node.children?.map(child => (
            <FolderNodeView
              key={child.path}
              node={child}
              depth={depth + 1}
              expanded={expanded}
              selectedFileId={selectedFileId}
              filterFile={filterFile}
              filtering={filtering}
              onToggleExpand={onToggleExpand}
              onSelectFile={onSelectFile}
              onOpenFile={onOpenFile}
              onIndexFolder={onIndexFolder}
            />
          ))}
          {filteredFiles.map(f => (
            <FileRow
              key={f.id}
              file={f}
              selected={f.id === selectedFileId}
              indent={depth + 1}
              showPreview={f.file_type === 'pdf'}
              hit={filtering}
              onSelect={onSelectFile}
              onOpen={onOpenFile}
            />
          ))}
          {neighbours.length > NEIGHBOUR_LIMIT && (
            <button
              type="button"
              className={`library-neighbours-toggle ${showNeighbours ? 'open' : ''}`}
              data-testid="library-neighbours-toggle"
              style={{ marginLeft: (depth + 1) * 16 + 20 }}
              onClick={() => setShowNeighbours(v => !v)}
              aria-expanded={showNeighbours}
            >
              <IconChevronDown size={12} className={`library-statsbar-caret ${showNeighbours ? 'open' : ''}`} />
              <span>{showNeighbours
                ? t('library.tree.hideNeighbours', 'Hide the other {n} files in this folder', { n: neighbours.length })
                : t('library.tree.moreNeighbours', '{n, plural, one {# more file} other {# more files}} in this folder', { n: neighbours.length })}</span>
            </button>
          )}
          {neighboursOpen && neighbours.map(f => (
            <FileRow
              key={f.id}
              file={f}
              selected={f.id === selectedFileId}
              indent={depth + 1}
              showPreview={f.file_type === 'pdf'}
              neighbour
              onSelect={onSelectFile}
              onOpen={onOpenFile}
            />
          ))}
        </div>
      )}
    </div>
  );
}

// --- File Row ---

const NEIGHBOUR_LIMIT = 5;

function FileRow({ file, selected, indent, showPreview, hit = false, neighbour = false, copyCount = 0, copyPaths, onSelect, onOpen }: {
  file: DatabankFile;
  selected: boolean;
  indent: number;
  showPreview?: boolean;
  /** Matched the active search. */
  hit?: boolean;
  /** In the folder of a hit but did not match it (shown muted). */
  neighbour?: boolean;
  /** When > 0, this row stands in for a byte-identical content group and the
   *  badge reports how many redundant copies were collapsed away. */
  copyCount?: number;
  /** Paths of the folded-away copies (shown on the badge tooltip). */
  copyPaths?: string[];
  onSelect?: (f: DatabankFile) => void;
  onOpen: (f: DatabankFile) => void;
}) {
  const t = useT();
  const lang = useLanguage();
  const icon = file.file_type === 'board' ? 'B' : file.file_type === 'pdf' ? 'P' : file.file_type === 'bios' ? 'BIOS' : 'IMG';
  const iconClass = file.file_type === 'board' ? 'library-icon-board' : file.file_type === 'pdf' ? 'library-icon-pdf' : file.file_type === 'bios' ? 'library-icon-bios' : 'library-icon-image';
  const previewEnabled = showPreview && databankStore.showPreviews;

  return (
    <div
      className={`library-file-row ${selected ? 'selected' : ''} ${hit ? 'hit' : ''} ${neighbour ? 'neighbour' : ''}`}
      data-file-id={file.id}
      data-testid={neighbour ? 'library-neighbour' : undefined}
      style={{ paddingLeft: indent * 16 + 20 }}
      onClick={() => onSelect ? onSelect(file) : onOpen(file)}
      onDoubleClick={() => onOpen(file)}
      title={`${file.filename}\n${file.path}\n${fmtBytes(file.size, lang)}`}
    >
      {previewEnabled && <PreviewThumbnail file={file} />}
      <span className={`library-file-icon ${iconClass}`}>{icon}</span>
      {file.file_type === 'board' && (
        MULTILAYER_FORMATS.has(file.format_id) ||
        MULTILAYER_EXTENSIONS.has(('.' + file.extension).toLowerCase())
      ) && (
        <IconStack2 size={14} className="library-multilayer-icon" />
      )}
      <span className="library-file-name" translate="no">{file.filename}</span>
      {copyCount > 0 && (
        <span
          className="library-copies-chip"
          title={
            copyPaths && copyPaths.length
              ? t('library.row.copiesAt', '{n, plural, one {# byte-identical copy} other {# byte-identical copies}} also at:\n{paths}', { n: copyCount, paths: copyPaths.join('\n') })
              : t('library.row.copiesCollapsed', '{n, plural, one {# byte-identical copy} other {# byte-identical copies}} collapsed', { n: copyCount })
          }
        >
          ×{copyCount + 1}
        </span>
      )}
      {file.part_count != null && (
        <span className="library-file-meta">{/* i18n: compact part count on a board row, e.g. "1234p"; keep it to one letter after the number */ t('library.row.partsShort', '{n}p', { n: file.part_count })}</span>
      )}
    </div>
  );
}

// --- Preview Thumbnail (lazy via IntersectionObserver) ---

function PreviewThumbnail({ file }: { file: DatabankFile }) {
  const ref = useRef<HTMLDivElement>(null);
  const [src, setSrc] = useState<string | null>(null);
  const [generating, setGenerating] = useState(false);
  const triggered = useRef(false);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;

    const observer = new IntersectionObserver(
      ([entry]) => {
        if (!entry.isIntersecting || triggered.current) return;
        triggered.current = true;

        const url = databankStore.previewUrl(file);
        if (url) {
          setSrc(url);
        } else if (file.file_type === 'pdf' && !generating) {
          setGenerating(true);
          databankStore.generatePdfPreview(file).then((ok) => {
            setGenerating(false);
            if (ok) setSrc(databankStore.previewUrl(file));
          });
        }
      },
      { threshold: 0.1 },
    );

    observer.observe(el);
    return () => observer.disconnect();
  }, [file, generating]);

  return (
    <div ref={ref} className="library-preview-thumb">
      {src ? (
        <img src={src} alt="" loading="lazy" />
      ) : generating ? (
        <span className="library-preview-loading" />
      ) : (
        <span className="library-preview-placeholder">
          {file.file_type === 'board' ? 'B' : 'P'}
        </span>
      )}
    </div>
  );
}

// --- Metadata Edit Modal ---

/** Read-only indicator shown above the editable fields in the metadata modal.
 *  Surfaces whether the boards.db resolver match has a populated colors.hex —
 *  so the user knows whether "Use board metadata color" will affect this file. */
function PcbColorRow({ detail }: { detail: FileDetail }) {
  const t = useT();
  const colorName = detail.board_color || '';
  const colorHex = detail.board_color_hex || '';

  let dotColor: string;
  let labelText: string;
  if (!colorName) {
    dotColor = '#666';
    // i18n: the board reference database knows no colour for this board
    labelText = t('library.pcbColor.noMatch', '— (no resolver match)');
  } else if (!colorHex) {
    dotColor = '#666';
    // i18n: the colour name is known but its hex value is not yet in the database
    labelText = t('library.pcbColor.noHex', '{color} (no hex yet)', { color: colorName });
  } else {
    dotColor = colorHex;
    labelText = t('library.pcbColor.hexSet', '{color} (hex set)', { color: colorName });
  }

  return (
    <div className="library-modal-pcb-color">
      <span>{t('library.pcbColor.label', 'PCB Color:')}</span>
      <span className="library-modal-pcb-color-dot" style={{ background: dotColor }} aria-hidden="true" />
      <span className="library-modal-pcb-color-text">{labelText}</span>
    </div>
  );
}

function MetadataEditModal({ detail, onClose }: {
  detail: FileDetail;
  onClose: () => void;
}) {
  const t = useT();
  const [boardNumber, setBoardNumber] = useState(detail.board_number || '');
  const [manufacturer, setManufacturer] = useState(detail.manufacturer || '');
  const [model, setModel] = useState(detail.model || '');
  const [saving, setSaving] = useState(false);

  const handleSave = async () => {
    setSaving(true);
    await databankStore.updateFile(detail.id, {
      board_number: boardNumber,
      manufacturer,
      model,
    });
    // Refresh detail
    await databankStore.fetchFileDetail(detail.id);
    setSaving(false);
    onClose();
  };

  return (
    <div className="library-modal-backdrop" onClick={onClose}>
      <div className="library-modal" onClick={(e) => e.stopPropagation()}>
        <div className="library-modal-title">{t('library.edit.title', 'Edit Metadata')}</div>
        <div className="library-modal-filename" translate="no">{detail.filename}</div>

        <PcbColorRow detail={detail} />

        <label className="library-modal-field">
          <span>{t('library.edit.boardNumber', 'Board Number')}</span>
          <input
            type="text"
            value={boardNumber}
            onChange={(e) => setBoardNumber(e.target.value)}
            placeholder={t('library.edit.boardNumberExample', 'e.g. 820-02020')}
          />
        </label>

        <label className="library-modal-field">
          <span>{t('library.edit.manufacturer', 'Manufacturer')}</span>
          <input
            type="text"
            value={manufacturer}
            onChange={(e) => setManufacturer(e.target.value)}
            placeholder={t('library.edit.manufacturerExample', 'e.g. Apple')}
          />
        </label>

        <label className="library-modal-field">
          <span>{t('library.edit.model', 'Model')}</span>
          <input
            type="text"
            value={model}
            onChange={(e) => setModel(e.target.value)}
            placeholder={t('library.edit.modelExample', 'e.g. MacBook Pro 16')}
          />
        </label>

        <div className="library-modal-actions">
          <button onClick={onClose} disabled={saving}>{t('library.edit.cancel', 'Cancel')}</button>
          <button className="library-modal-save" onClick={handleSave} disabled={saving}>
            {saving ? t('library.edit.saving', 'Saving...') : t('library.edit.save', 'Save')}
          </button>
        </div>
      </div>
    </div>
  );
}
