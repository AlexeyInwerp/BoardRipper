import { lookupBoard } from './apple-boards';
import { log } from './log-store';
import { Emitter } from './emitter';
import { isLiteBuild, hasHttpBackend } from './build-mode';
import { folderLibrary, folderPickMode, captureDroppedFolder } from './folder-library';
import type { CapturedDrop, FolderLibraryState, FolderScan, PickResult, ScanProgress } from './folder-library';
export { captureDroppedFolder };
export type { CapturedDrop };
import { libraryCache } from './library-cache';
import { libraryLoadStore } from './library-load-store';
import { updateStore } from './update-store';
import { boardStore } from './board-store';
import { fetchWithCloudRetry, readCloudError, formatCloudErrorToast } from './fetch-with-cloud-retry';
import { loadProgressStore } from './load-progress-store';
import { pdfIndexClient } from '../pdf/pdf-index-client';
import type { PdfIndexProgress, PdfIndexStats } from '../pdf/pdf-index-client';
import { t, msg, type MessageRef } from '../i18n';

export type { PdfIndexProgress, PdfIndexStats };

/** Are we running inside Electron with library APIs available? */
export function isElectron(): boolean {
  return typeof window !== 'undefined' && !!window.electronAPI?.scanLibrary;
}

/** True whenever a real Go backend is reachable at the current origin. Always
 *  true for the web/NAS build. True for Electron only once the mcpEnabled
 *  sidecar has taken over the page load (loadURL to http://127.0.0.1:<port>/
 *  instead of loadFile's file:// origin) — see docs/specs/
 *  2026-07-15-desktop-mcp-backend-sidecar-design.md §4. */
export function hasBackend(): boolean {
  return hasHttpBackend();
}


/** `unknown` = no answer yet (render as waiting); `ok` = the last request
 *  succeeded; `down` = the last request failed at the transport or with a
 *  non-JSON / non-2xx answer (a proxy's 502 counts — the server behind it is
 *  not there). */
export type BackendState = 'unknown' | 'ok' | 'down';

/** Reconnect back-off while the backend is down: quick at first (a restart
 *  takes a few seconds), then every 30 s so a laptop left open on a dead
 *  bookmark does not hammer anything. */
const BACKEND_RETRY_DELAYS_MS = [2000, 4000, 8000, 15000, 30000] as const;

export interface DatabankFile {
  id: number;
  path: string;
  filename: string;
  extension: string;
  file_type: 'board' | 'pdf';
  size: number;
  mod_time: number;
  scan_time: number;
  board_number: string;
  manufacturer: string;
  model: string;
  format_id: string;
  part_count: number | null;
  net_count: number | null;
  donor_pool: boolean;
  has_preview: boolean;
  board_manufacturer: string;
  resolution_status: 'resolved' | 'pattern_matched' | 'unresolved' | '';
  board_uuid?: string;
  board_color?: string;
  board_color_hex?: string;
  /** Hex content hash shared by byte-identical duplicates. Omitted/absent for
   *  unique-size singletons (the dedup pass only hashes size-collisions). */
  content_hash?: string;
  /** Boards saved by the board editor: the file name they were made from, and
   *  "<copy id> <edits> <last edit id>" (editor/edit-trail.ts). */
  edited_from?: string;
  edited_copy?: string;
  /** Desktop app only: where the file is on this computer. */
  fullPath?: string;
  /** Millisecond mtime, written only by the local-folder producer. `mod_time`
   *  is seconds, and the parsed-board cache is keyed on `File.lastModified`,
   *  which is milliseconds — rounding would miss the cache on every file
   *  whose mtime is not a whole second. */
  mod_time_ms?: number;
}

/** Live progress of a "Find duplicates" content-hash pass. */
export interface DedupProgress {
  running: boolean;
  total: number;
  done: number;
  errors: number;
  current_file: string;
  started_at: number;
}

/** Summary counts after a dedup pass. */
export interface DedupStats {
  groups: number;
  duplicate_files: number;
  bytes_dedupable: number;
}

export interface CollapsedFileInfo {
  /** Number of byte-identical copies folded into this row (group size − 1). */
  copyCount: number;
  /** Paths of those folded-away copies (for the ×N badge tooltip). */
  copyPaths: string[];
}

/**
 * Build a plan for collapsing byte-identical files across a WHOLE content view
 * (Board#/Model), not just within one board#/variant subgroup — a content group
 * can span board numbers (e.g. 820-00165 vs 820-00165-A). Pass every (filtered)
 * file in the view.
 *
 * `keep` is the set of file ids to render: each unhashed singleton plus the
 * lowest-id member ("canonical") of each content group. `info` maps a canonical
 * id to its folded copies. Non-canonical duplicates are absent from `keep`, so
 * they drop out of whichever subgroup they sit in. Folder views never call this.
 */
export function contentCollapsePlan(
  files: Array<{ id: number; content_hash?: string | null; path: string }>,
): { keep: Set<number>; info: Map<number, CollapsedFileInfo> } {
  const byHash = new Map<string, Array<{ id: number; path: string }>>();
  const keep = new Set<number>();
  for (const f of files) {
    if (f.content_hash) {
      const a = byHash.get(f.content_hash) ?? [];
      a.push({ id: f.id, path: f.path });
      byHash.set(f.content_hash, a);
    } else {
      keep.add(f.id);
    }
  }
  const info = new Map<number, CollapsedFileInfo>();
  for (const group of byHash.values()) {
    group.sort((a, b) => a.id - b.id);
    keep.add(group[0].id);
    if (group.length > 1) {
      info.set(group[0].id, { copyCount: group.length - 1, copyPaths: group.slice(1).map(g => g.path) });
    }
  }
  return { keep, info };
}

export interface DatabankBinding {
  id: number;
  board_file_id: number;
  pdf_file_id: number;
  auto_matched: boolean;
  /** Open vocabulary; v1 dropdown: 'schematic' | 'datasheet' | 'other'.
   *  Stored as plain text so future curated sources can introduce richer
   *  labels without a schema migration. */
  category: string;
  /** Filters the Auto-PDF flow: only bindings with auto_open=true open with
   *  the board. Independent of category so a user can pin a datasheet to
   *  auto-open or keep a schematic listed-only. */
  auto_open: boolean;
  /** Auto-bind rule that made the link (`exact` / `number` / `fuzzy` /
   *  `lone` / `legacy`); empty for links a person made. */
  rule: string;
  board_filename: string;
  board_path: string;
  pdf_filename: string;
  pdf_path: string;
}

export interface FileDetail extends DatabankFile {
  bindings: DatabankBinding[];
}

/** Auto-bind rule ladder (mirrors databank.AutoBindRules on the backend).
 *  Fixed order — exact, number, fuzzy, lone — the user tunes, never reorders. */
export interface AutoBindRules {
  exact: boolean;
  number: boolean;
  fuzzy: { on: boolean; min: number; radius: number };
  lone: { on: boolean; radius: number; require_one_board: boolean };
}

export const DEFAULT_AUTOBIND_RULES: AutoBindRules = {
  exact: true,
  number: true,
  fuzzy: { on: true, min: 75, radius: 0 },
  lone: { on: true, radius: 0, require_one_board: true },
};

/** The automatic-linking rules by id — lower-case phrases, inserted into sentences ("the links made by …"). */
export const AUTOBIND_RULE_LABEL: Record<string, MessageRef> = {
  // i18n: an automatic-linking rule: board and PDF share one file name
  exact: msg('autobind.rule.exact', 'same name'),
  number: msg('autobind.rule.number', 'board number in the PDF name'),
  fuzzy: msg('autobind.rule.fuzzy', 'similar name'),
  lone: msg('autobind.rule.lone', 'only PDF in the folder'),
  legacy: msg('autobind.rule.legacy', 'auto-matched before rules had names'),
};

/** Folder distance a loose rule may reach: 0 / 1 / 2 levels up. */
export const AUTOBIND_RADIUS_LABEL: Record<number, MessageRef> = {
  0: msg('autobind.radius.same', 'same folder'),
  1: msg('autobind.radius.parent', 'share a parent folder'),
  2: msg('autobind.radius.grandparent', 'share a grandparent folder'),
};

export interface AutoBindCandidate {
  board_id: number;
  pdf_id: number;
  rule: string;
  score: number;
  board_name: string;
  board_path: string;
  pdf_name: string;
  pdf_path: string;
  shared?: string[];
}

export interface AutoBindReport {
  rules: AutoBindRules;
  boards: number;
  pdfs: number;
  total: number;
  counts: Record<string, number>;
  samples: Record<string, AutoBindCandidate[]>;
  inserted: number;
  existing: Record<string, number>;
}

export interface FolderNode {
  name: string;
  path: string;
  children?: FolderNode[];
  /** Database mode (Go backend): IDs of files in this directory. The
   *  client resolves them via the store's id->file Map so the wire payload
   *  doesn't duplicate the file list (which already shipped via /files). */
  file_ids?: number[];
  /** Electron mode legacy shape — full FileRecord objects, embedded by
   *  desktop/main.js. Kept so the same FolderView component renders in
   *  both modes without an extra adapter. */
  files?: DatabankFile[];
}

/** How a streamed PDF search ended. `partial`: the server stopped at a cap
 *  (`reason` "files" | "pages" | "time") — more matches exist. `ignored`:
 *  query terms dropped as too short. */
export type PdfSearchOutcome =
  | { kind: 'done'; total: number; partial: boolean; reason: string; ignored: string[] }
  | { kind: 'failed'; reason: string; code: string }
  | { kind: 'aborted' };

/** Silence after which a PDF search stream is given up on. */
const STREAM_IDLE_MS = 30_000;

export interface SearchResult {
  file_id: number;
  filename: string;
  path: string;
  page_num: number;
  snippet: string;
  /** True when the PDF file is in the donor pool (backend v2 field). */
  is_donor?: boolean;
  /** Number of pages the term matched in this file (from the backend). */
  hit_count?: number;
  /** Paths of OTHER byte-identical files in the same content group. Empty
   *  array (or absent) when this result has no duplicates. */
  copies?: string[];
  board_bindings: {
    board_file_id: number;
    board_filename: string;
    donor_pool: boolean;
  }[];
}

/** The order of the file list: manufacturer, board number, file name, compared
 *  as plain strings — what `GET /api/databank/files` sorts by in SQL. */
export function compareListing(a: DatabankFile, b: DatabankFile): number {
  const cmp = (x: string | undefined, y: string | undefined) => { const p = x ?? '', q = y ?? ''; return p < q ? -1 : p > q ? 1 : 0; };
  return cmp(a.manufacturer, b.manufacturer) || cmp(a.board_number, b.board_number) || cmp(a.filename, b.filename);
}

export interface ScanStatus {
  running: boolean;
  scanned: number;
  total: number;
  added: number;
  updated: number;
  deleted: number;
  errors: number;
  duration_ms: number;
  /** Files met so far while the scan walks the folders; `total` is still 0 then. */
  found?: number;
  phase?: string;
  last_file?: string;
  completed_at?: number;
  pdf_completed_at?: number;
}

export interface DatabankStats {
  boards: number;
  pdfs: number;
  bindings: number;
  db_size_bytes: number;
  /** Free-list bytes recoverable by Optimize (VACUUM). */
  reclaimable_bytes?: number;
  last_file_scan_at: number;
  /** Rows changed since, without a scan: a file saved over its last version. */
  files_rev?: number;
}

export interface BrowseEntry {
  name: string;
  is_dir: boolean;
  size?: number;
  mod_time?: number;
  file_type?: string;
}

export interface BrowseResult {
  path: string;
  entries: BrowseEntry[];
}

export type LoadStatus = 'idle' | 'loading' | 'loaded' | 'error';
export type ViewMode = 'history' | 'metadata' | 'folders' | 'model' | 'search' | 'bench';

/** Entry in the recently-opened history */
export interface RecentItem {
  fileName: string;
  fileType: 'board' | 'pdf';
  path: string;
  openedAt: number;
  /** Databank file ID (if available) */
  fileId?: number;
}

/** Metadata tree node for foobar2000-style grouping — Brand → Model → Board# */
export interface MetadataGroup {
  manufacturer: string; // brand
  models: {
    model: string; // device model; "Unknown model" when unresolved/empty
    boardNumbers: {
      boardNumber: string;
      files: DatabankFile[];
    }[];
    ungrouped: DatabankFile[]; // files in this model with no board_number
  }[];
}

/** Model tree node — groups by resolved Apple model name */
export interface ModelGroup {
  /** Display model line, e.g. "MacBook Pro 16\"" */
  modelLine: string;
  variants: {
    /** e.g. "MacBook Pro 16\" M3 Pro/Max 2023, EMC 8408" */
    info: string;
    aNumber: string;
    boardNumber: string;
    files: DatabankFile[];
  }[];
  /** Files whose board_number didn't resolve to a known model */
  unresolved: DatabankFile[];
}

/** Entry returned by GET /api/databank/donors */
export interface DonorEntry {
  file_id: number;
  filename: string;
  path: string;
  added_at: string;
  index_status?: string;
}

export interface DonorBackupInfo {
  name: string;
  created_at: number;
  count: number;
}

/**
 * Canonical display forms for common brand / ODM names. Keys are
 * lowercased; values preserve the conventional capitalisation users expect
 * to see in the library tree (HP all-caps, Asus title-case, etc.). The
 * metadataTree builder consults this map after lowercasing the brand so
 * "ASUS" / "Asus" / "asus" all collapse into one display bucket. Brands
 * not in the map fall back to whichever value the resolver / scrape source
 * happened to produce first for that lowercased key.
 */
const BRAND_CANONICAL: Record<string, string> = {
  apple: 'Apple', asus: 'Asus', acer: 'Acer', dell: 'Dell',
  lenovo: 'Lenovo', hp: 'HP', msi: 'MSI', ibm: 'IBM',
  amd: 'AMD', intel: 'Intel', samsung: 'Samsung', lg: 'LG',
  toshiba: 'Toshiba', fujitsu: 'Fujitsu', sony: 'Sony',
  google: 'Google', microsoft: 'Microsoft', xiaomi: 'Xiaomi',
  huawei: 'Huawei', oppo: 'Oppo', oneplus: 'OnePlus',
  razer: 'Razer', gigabyte: 'Gigabyte', biostar: 'Biostar',
  asrock: 'ASRock', evga: 'EVGA', nvidia: 'NVIDIA',
  // ODMs (used inside [ODM] X labels)
  quanta: 'Quanta', compal: 'Compal', wistron: 'Wistron',
  inventec: 'Inventec', pegatron: 'Pegatron', foxconn: 'Foxconn',
};

/** Map any spelling of a known brand/ODM to its canonical display form;
 *  return the raw value untouched for anything we don't recognise. */
function canonicalBrand(raw: string): string {
  const key = raw.trim().toLowerCase();
  return BRAND_CANONICAL[key] ?? raw;
}

class DatabankStore extends Emitter {
  // ── Load lifecycle (added 2026-05-09) ───────────────────────────────
  /** Tracks the app-startup load orchestrated by ensureLoaded(). */
  private _loadStatus: LoadStatus = 'idle';
  /** When status === 'loading', the inflight promise so concurrent
   *  callers share work instead of re-firing the chain. */
  private _loadInflight: Promise<void> | null = null;
  /** Most recent error from a failed load attempt; cleared on next ensureLoaded(). */
  private _loadError: Error | null = null;

  private _files: DatabankFile[] = [];
  private _filesVersion = 0;
  /** Transport for the full file list. 'stream' = progressive NDJSON (now
   *  gzipped server-side); 'bulk' = one gzipped JSON GET — smaller/faster on
   *  slow links but no progressive rows. Persisted; a change reloads via the
   *  new transport. The `stream` path auto-falls-back to `bulk` on failure. */
  private _libraryLoadMode: 'stream' | 'bulk' =
    (typeof localStorage !== 'undefined' && localStorage.getItem('br.libraryLoadMode') === 'bulk')
      ? 'bulk' : 'stream';
  /** True once the full file list has been fetched. False while we're showing
   *  a partial subset (e.g. only the files referenced by the History tab). */
  private _filesComplete = false;
  /** Inflight promise for the full file fetch — coalesces concurrent requests. */
  private _filesInflight: Promise<void> | null = null;
  /** Cache signature corresponding to the current `_files` payload. */
  private _filesSignature: string | null = null;
  /** O(1) lookup tables rebuilt whenever `_files` changes. Hot consumers
   *  (binding resolution, search-result expansion) used to do `files.find`
   *  per item — quadratic at 100k entries. */
  private _filesById = new Map<number, DatabankFile>();
  private _filesByPath = new Map<string, DatabankFile>();
  private _metadataCache: { version: number; tree: MetadataGroup[] } | null = null;
  private _modelCache: { version: number; tree: ModelGroup[] } | null = null;
  private _unrecognizedTreeCache: { version: number; tree: FolderNode | null } | null = null;

  /** Single mutation point for `_files`. Bumps the version so memoized
   *  getters (metadataTree/modelTree) know to recompute. */
  private _setFiles(files: DatabankFile[], opts: { complete?: boolean; signature?: string | null } = {}) {
    this._files = files;
    this._filesVersion++;
    this._metadataCache = null;
    this._modelCache = null;
    this._unrecognizedTreeCache = null;
    // Build both lookup tables in a single pass — `new Map(files.map(...))`
    // allocates 2N intermediate tuple arrays per Map (4N total at 100k rows).
    const byId = new Map<number, DatabankFile>();
    const byPath = new Map<string, DatabankFile>();
    for (const f of files) {
      byId.set(f.id, f);
      byPath.set(f.path, f);
    }
    this._filesById = byId;
    this._filesByPath = byPath;
    if (opts.complete !== undefined) this._filesComplete = opts.complete;
    if (opts.signature !== undefined) this._filesSignature = opts.signature;
  }

  fileById(id: number): DatabankFile | undefined { return this._filesById.get(id); }
  fileByPath(path: string): DatabankFile | undefined { return this._filesByPath.get(path); }

  /** Linear-scan lookup by basename. Used by the renderer for per-board
   *  metadata-color resolution — called once per scene rebuild, so O(N) is fine. */
  fileByFilename(name: string): DatabankFile | undefined {
    if (!name) return undefined;
    for (const f of this._files) if (f.filename === name) return f;
    return undefined;
  }

  /** Find a loaded databank file by exact filename, disambiguating same-name
   *  files by size when provided. Used by session restore to resolve a file
   *  (incl. a dropped one now living under incoming/) back to a fetchable entry. */
  findFileByName(fileName: string, fileSize?: number): DatabankFile | null {
    const matches = this._files.filter(f => f.filename === fileName);
    if (matches.length === 0) return null;
    if (fileSize != null) {
      const exact = matches.find(f => f.size === fileSize);
      if (exact) return exact;
    }
    return matches[0];
  }

  private _folderTree: FolderNode | null = null;
  private _scanStatus: ScanStatus | null = (() => {
    try {
      const stored = localStorage.getItem('boardripper-scan-status');
      return stored ? JSON.parse(stored) : null;
    } catch { return null; }
  })();
  /** `_stats` doubles as the persistent header counter — restoring the last
   *  observed value from localStorage at construction lets the panel render
   *  "N boards, M PDFs" at t=0 instead of waiting for /api/databank/stats. */
  private _stats: DatabankStats | null = (() => {
    try {
      const raw = localStorage.getItem('boardripper-stats');
      return raw ? (JSON.parse(raw) as DatabankStats) : null;
    } catch { return null; }
  })();

  private _persistStats() {
    try {
      if (this._stats) {
        localStorage.setItem('boardripper-stats', JSON.stringify(this._stats));
      }
    } catch { /* ignore */ }
  }
  private _browseMode: 'database' | 'live' = (() => {
    try { return (localStorage.getItem('boardripper-library-browse-mode') as 'database' | 'live') || 'database'; }
    catch { return 'database' as const; }
  })();
  private _browseResult: BrowseResult | null = null;
  private _browsing = false;
  private _searchResults: SearchResult[] = [];
  private _searchQuery = '';
  private _autoPdf = (() => { try { return localStorage.getItem('boardripper-library-autopdf') !== '0'; } catch { return true; } })();
  private _verboseScan = (() => { try { return localStorage.getItem('boardripper-library-verbose') === '1'; } catch { return false; } })();
  private _showPreviews = (() => { try { return localStorage.getItem('boardripper-library-previews') === '1'; } catch { return false; } })();
  private _viewMode: ViewMode = 'history';
  private _selectedFileId: number | null = null;
  private _recentItems: RecentItem[] = (() => {
    try {
      const raw = localStorage.getItem('boardripper-history');
      return raw ? JSON.parse(raw) : [];
    } catch { return []; }
  })();
  private _historyDepth: number = (() => {
    try {
      const v = localStorage.getItem('boardripper-history-depth');
      // Migration: the previous product default was 20. Bump legacy-default users
      // to the new default of 100, but leave any other stored value (including
      // values below 100 a user has explicitly chosen) untouched.
      if (v === '20') {
        localStorage.setItem('boardripper-history-depth', '100');
        return 100;
      }
      return v ? Math.min(100, Math.max(1, Number(v))) : 100;
    } catch { return 100; }
  })();
  private _selectedFileDetail: FileDetail | null = null;
  private _loading = false;
  private _backendAvailable = true; // `_backendState !== 'down'` — kept for the many feature gates
  /** What we actually know about the backend. `unknown` until the first
   *  answer: a panel must render that as *waiting*, never as a fact ("the
   *  library is empty") — the 2026-09-22 report was exactly that claim,
   *  shown for the seconds a request to a rebooting NAS hangs. */
  private _backendState: BackendState = 'unknown';
  private _backendRetryTimer: ReturnType<typeof setTimeout> | null = null;
  private _backendRetryDelay: number = BACKEND_RETRY_DELAYS_MS[0];
  private _libraryPath: string | null = null;
  private _electronMode = false;
  /** Local-folder library (lite / offline builds) — see folder-library.ts. */
  private _folderState: FolderLibraryState = { kind: 'none' };
  /** Set by the folder-library UI, which owns the hidden `webkitdirectory`
   *  input — the store cannot open a file dialog by itself. Lets an open
   *  that is missing its folder ask for it instead of failing. */
  private _folderRepick: (() => Promise<boolean>) | null = null;
  /** Set of file IDs currently in the pdf_donors list. Loaded at startup
   *  and refreshed after every add/remove. */
  private _donorIds = new Set<number>();
  /** Pending PDF search request set by ContextMenu "Search all donors" and
   *  consumed by LibraryPanel's search tab on mount. Cleared after pickup. */
  pendingPdfSearch: { query: string; scope: 'all' | 'donor' } | null = null;
  // Pinned-to-top entries in History. Keyed by `path` (matches RecentItem
  // identity) so a pin survives databank rescans that change file IDs.
  // Stored separately from history so `clearHistory` doesn't drop pins.
  private _favoritePaths: Set<string> = (() => {
    try {
      const raw = localStorage.getItem('boardripper-favorites');
      return raw ? new Set(JSON.parse(raw) as string[]) : new Set();
    } catch { return new Set(); }
  })();

  get files() { return this._files; }
  /** Monotonic counter bumped on every `_files` mutation (append / reset /
   *  finalize / replace). Because streaming appends push into `_files`
   *  in place, the array *reference* is stable across a load — consumers that
   *  need to react to content changes (memoised trees, count strips) must key
   *  on this version, not on the array identity. */
  get filesVersion() { return this._filesVersion; }
  get filesComplete() { return this._filesComplete; }
  get libraryLoadMode(): 'stream' | 'bulk' { return this._libraryLoadMode; }
  /** Switch the full-list transport and reload via it immediately (force skips
   *  the cache so the new mode is actually exercised). */
  setLibraryLoadMode(mode: 'stream' | 'bulk') {
    if (mode === this._libraryLoadMode) return;
    this._libraryLoadMode = mode;
    try { localStorage.setItem('br.libraryLoadMode', mode); } catch { /* ignore */ }
    this.notify();
    void this.fetchFiles({ force: true });
  }
  get folderTree() { return this._folderTree; }
  get scanStatus() { return this._scanStatus; }
  get stats() { return this._stats; }
  get browseMode() { return this._browseMode; }
  get browseResult() { return this._browseResult; }
  get browsing() { return this._browsing; }
  get searchResults() { return this._searchResults; }
  get searchQuery() { return this._searchQuery; }
  get autoPdf() { return this._autoPdf; }
  get verboseScan() { return this._verboseScan; }
  get showPreviews() { return this._showPreviews; }
  get viewMode() { return this._viewMode; }
  get selectedFileId() { return this._selectedFileId; }
  get selectedFileDetail() { return this._selectedFileDetail; }
  get loading() { return this._loading; }
  get backendAvailable() { return this._backendAvailable; }
  get backendState(): BackendState { return this._backendState; }
  /** Seconds until the next automatic reconnect attempt (while `down`). */
  get backendRetryDelaySec(): number { return Math.round(this._backendRetryDelay / 1000); }
  get libraryPath() { return this._libraryPath; }
  get electronMode() { return this._electronMode; }
  get folderState(): FolderLibraryState { return this._folderState; }
  /** True once a local folder has been picked (or its index restored). */
  get folderMode(): boolean { return this._folderState.kind !== 'none'; }
  /** The library index came from this machine, not from an HTTP backend:
   *  no /api endpoints to stream, no tree to fetch, no server-side scan. */
  get localLibrary(): boolean { return this._electronMode || this.folderMode; }
  get recentItems() { return this._recentItems; }
  get historyDepth() { return this._historyDepth; }
  get favoritePaths() { return this._favoritePaths; }
  get loadStatus(): LoadStatus { return this._loadStatus; }
  get loadError(): Error | null { return this._loadError; }
  get donorIds(): ReadonlySet<number> { return this._donorIds; }

  isFavorite(path: string): boolean {
    return this._favoritePaths.has(path);
  }

  toggleFavorite(path: string): void {
    const next = new Set(this._favoritePaths);
    if (next.has(path)) next.delete(path);
    else next.add(path);
    this._favoritePaths = next;
    try { localStorage.setItem('boardripper-favorites', JSON.stringify([...next])); } catch { /* ignore */ }
    this.notify();
  }

  isDonor(fileId: number): boolean { return this._donorIds.has(fileId); }

  async addDonor(fileId: number): Promise<void> {
    await this.apiFetch(`/api/databank/donors/${fileId}`, { method: 'PUT' });
    await this.refreshDonors();
  }

  async removeDonor(fileId: number): Promise<void> {
    await this.apiFetch(`/api/databank/donors/${fileId}`, { method: 'DELETE' });
    await this.refreshDonors();
  }

  async refreshDonors(): Promise<void> {
    const list = await this.apiFetch<DonorEntry[]>('/api/databank/donors');
    // Anything but an array (a proxy's error page, an older backend) is "no donors",
    // not a failed library load.
    this._donorIds = new Set((Array.isArray(list) ? list : []).map(d => d.file_id));
    this.notify();
  }

  /** Return the full donor list. Does NOT mutate store state. */
  async listDonors(): Promise<DonorEntry[]> {
    const list = await this.apiFetch<DonorEntry[]>('/api/databank/donors');
    return list ?? [];
  }

  async importDonors(snapshot: unknown): Promise<{ restored: number; skipped: string[] }> {
    const r = await this.apiFetch<{ restored: number; skipped: string[] }>(
      '/api/databank/donors/import',
      { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(snapshot) },
    );
    await this.refreshDonors();
    return r ?? { restored: 0, skipped: [] };
  }

  async listDonorBackups(): Promise<DonorBackupInfo[]> {
    return (await this.apiFetch<DonorBackupInfo[]>('/api/databank/donors/backups')) ?? [];
  }

  async restoreDonors(name?: string): Promise<{ restored: number; skipped: string[] }> {
    const r = await this.apiFetch<{ restored: number; skipped: string[] }>(
      '/api/databank/donors/restore',
      { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: name ?? '' }) },
    );
    await this.refreshDonors();
    return r ?? { restored: 0, skipped: [] };
  }

  get metadataTree(): MetadataGroup[] {
    if (this._metadataCache && this._metadataCache.version === this._filesVersion) {
      return this._metadataCache.tree;
    }
    // Brand → Model → (board_number ? boardNumbers[board#] : model.ungrouped).
    // Bucket key is the lowercased brand so "ASUS" / "Asus" / "asus" collapse
    // into the same group; display name comes from BRAND_CANONICAL when known
    // (so HP / MSI / IBM stay all-caps and Asus/Apple/etc. stay title-case)
    // and falls back to the first non-empty value we see for unknown brands.
    interface ModelAcc {
      boardMap: Map<string, DatabankFile[]>;
      ungrouped: DatabankFile[];
    }
    const brandKeyToDisplay = new Map<string, string>();
    const brandKeyToModelMap = new Map<string, Map<string, ModelAcc>>();

    for (const f of this._files) {
      // The sorted section is for files we know enough about to place
      // precisely — i.e. both a brand AND a model. boards.db-resolved
      // rows always satisfy this; pattern_matched rows do too when the
      // keyword resolver found both (e.g. "ASUS UX310UV ..." picks up
      // brand from the ASUS keyword and model from asusModelRe). Files
      // with only a brand (and no model) drop into the unrecognized
      // folder-tree section so they remain navigable by their real path
      // instead of being lumped under "Unknown model".
      if (!f.manufacturer || !f.model) continue;

      const brand = canonicalBrand(f.manufacturer);
      const brandKey = brand.toLowerCase();

      // Display name picks: known-canonical wins, then first-seen value, then
      // the raw brand. Re-assigning per row so a canonical entry seen later
      // replaces an earlier first-seen value.
      const display = BRAND_CANONICAL[brandKey]
        ?? brandKeyToDisplay.get(brandKey)
        ?? brand;
      brandKeyToDisplay.set(brandKey, display);

      const model = f.model || 'Unknown model';

      if (!brandKeyToModelMap.has(brandKey)) brandKeyToModelMap.set(brandKey, new Map());
      const modelMap = brandKeyToModelMap.get(brandKey)!;
      if (!modelMap.has(model)) modelMap.set(model, { boardMap: new Map(), ungrouped: [] });
      const acc = modelMap.get(model)!;

      if (f.board_number) {
        if (!acc.boardMap.has(f.board_number)) acc.boardMap.set(f.board_number, []);
        acc.boardMap.get(f.board_number)!.push(f);
      } else {
        acc.ungrouped.push(f);
      }
    }

    // Sort: brands alphabetically by their display name with 'Unknown' last;
    // models alphabetically with 'Unknown model' last; board numbers via
    // localeCompare. Keys are lowercased — we sort the display, not the key.
    const sortBrandKeys = (a: string, b: string) => {
      const ad = brandKeyToDisplay.get(a)!;
      const bd = brandKeyToDisplay.get(b)!;
      if (ad === 'Unknown') return bd === 'Unknown' ? 0 : 1;
      if (bd === 'Unknown') return -1;
      return ad.localeCompare(bd);
    };
    const sortModels = (a: string, b: string) => {
      if (a === 'Unknown model') return b === 'Unknown model' ? 0 : 1;
      if (b === 'Unknown model') return -1;
      return a.localeCompare(b);
    };

    const groups: MetadataGroup[] = [];
    for (const brandKey of [...brandKeyToModelMap.keys()].sort(sortBrandKeys)) {
      const display = brandKeyToDisplay.get(brandKey)!;
      const modelMap = brandKeyToModelMap.get(brandKey)!;
      const models: MetadataGroup['models'] = [];
      for (const model of [...modelMap.keys()].sort(sortModels)) {
        const acc = modelMap.get(model)!;
        const boardNumbers = [...acc.boardMap.entries()]
          .sort((a, b) => a[0].localeCompare(b[0]))
          .map(([boardNumber, files]) => ({ boardNumber, files }));
        models.push({ model, boardNumbers, ungrouped: acc.ungrouped });
      }
      groups.push({ manufacturer: display, models });
    }

    this._metadataCache = { version: this._filesVersion, tree: groups };
    return groups;
  }

  /** Filesystem-shaped tree of files the resolver couldn't pin to a brand
   *  (whether or not we know the ODM). Rendered under the
   *  "---unrecognized---" separator in the Board# tab so the user can still
   *  navigate them by their real on-disk path. Returns null when every file
   *  has a brand. */
  get unrecognizedFolderTree(): FolderNode | null {
    if (this._unrecognizedTreeCache && this._unrecognizedTreeCache.version === this._filesVersion) {
      return this._unrecognizedTreeCache.tree;
    }
    const unknownFiles: DatabankFile[] = [];
    for (const f of this._files) {
      // Mirror of metadataTree's gate: anything that doesn't have BOTH
      // brand and model goes here, including brand-only pattern_matched
      // rows we can't safely lump under "Unknown model" in the brand tree.
      if (!f.manufacturer || !f.model) unknownFiles.push(f);
    }
    if (unknownFiles.length === 0) {
      this._unrecognizedTreeCache = { version: this._filesVersion, tree: null };
      return null;
    }

    const root: FolderNode = { name: '/', path: '', children: [], files: [] };
    const nodeMap = new Map<string, FolderNode>([['', root]]);

    const ensureDir = (dir: string): FolderNode => {
      if (dir === '') return root;
      const cached = nodeMap.get(dir);
      if (cached) return cached;
      const lastSlash = dir.lastIndexOf('/');
      const parent = lastSlash >= 0 ? dir.substring(0, lastSlash) : '';
      const parentNode = ensureDir(parent);
      const name = lastSlash >= 0 ? dir.substring(lastSlash + 1) : dir;
      const node: FolderNode = { name, path: dir, children: [], files: [] };
      (parentNode.children ||= []).push(node);
      nodeMap.set(dir, node);
      return node;
    };

    for (const f of unknownFiles) {
      const lastSlash = f.path.lastIndexOf('/');
      const dir = lastSlash >= 0 ? f.path.substring(0, lastSlash) : '';
      const node = ensureDir(dir);
      (node.files ||= []).push(f);
    }

    this._unrecognizedTreeCache = { version: this._filesVersion, tree: root };
    return root;
  }

  get modelTree(): ModelGroup[] {
    if (this._modelCache && this._modelCache.version === this._filesVersion) {
      return this._modelCache.tree;
    }
    // Group files by brand → model → board_number
    // Uses backend-enriched model/manufacturer fields (from Board DB resolution)
    // Falls back to client-side Apple lookup for files without backend resolution
    const lineMap = new Map<string, Map<string, { info: string; aNumber: string; boardNumber: string; files: DatabankFile[] }>>();
    const unresolved: DatabankFile[] = [];

    for (const f of this._files) {
      // Prefer backend-resolved model (works for all brands)
      if (f.resolution_status === 'resolved' && f.model && f.manufacturer) {
        const modelLine = `${f.manufacturer} — ${f.model}`;
        if (!lineMap.has(modelLine)) lineMap.set(modelLine, new Map());
        const variants = lineMap.get(modelLine)!;
        const key = f.board_number;
        if (!variants.has(key)) {
          const odm = f.board_manufacturer ? ` [${f.board_manufacturer}]` : '';
          variants.set(key, { info: `${f.model}${odm}`, aNumber: '', boardNumber: f.board_number, files: [] });
        }
        variants.get(key)!.files.push(f);
        continue;
      }

      // Fallback: client-side Apple lookup (for existing DBs not yet re-scanned)
      const entry = f.board_number ? lookupBoard(f.board_number) : undefined;
      if (entry) {
        if (!lineMap.has(entry.model)) lineMap.set(entry.model, new Map());
        const variants = lineMap.get(entry.model)!;
        const key = entry.board_number;
        if (!variants.has(key)) {
          variants.set(key, { info: entry.info, aNumber: entry.a_number, boardNumber: entry.board_number, files: [] });
        }
        variants.get(key)!.files.push(f);
        continue;
      }

      unresolved.push(f);
    }

    const groups: ModelGroup[] = [];

    for (const [modelLine, variants] of [...lineMap.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
      groups.push({
        modelLine,
        variants: [...variants.values()].sort((a, b) => a.boardNumber.localeCompare(b.boardNumber)),
        unresolved: [],
      });
    }

    if (unresolved.length > 0) {
      groups.push({
        modelLine: 'Other',
        variants: [],
        unresolved,
      });
    }

    this._modelCache = { version: this._filesVersion, tree: groups };
    return groups;
  }

  // --- API calls ---

  private _backendWarned = false;

  /** Safely fetch JSON from the backend, returning null if unavailable. */
  private async apiFetch<T>(url: string, init?: RequestInit): Promise<T | null> {
    // No backend, no request. Every caller already treats null as "not
    // available", but a fired-and-failed request is not the same as no
    // request: the lite build asserts zero /api traffic, and on Electron
    // without the sidecar these resolve against file:// for nothing. The
    // per-call hasBackend() guards elsewhere stay — this is the backstop for
    // the ones that slip through (fetchFileDetail on every file click).
    if (!hasBackend()) return null;
    const method = init?.method ?? 'GET';
    // During the post-update settle window the proxy → new container handoff
    // routinely produces 502/503 for a few seconds; treat those as expected
    // and demote to a debug log so the user doesn't read them as a broken
    // update in the Debug panel.
    const settling = updateStore.isPostRestartSettling;
    try {
      const res = await fetch(url, init);
      if (!res.ok) {
        // Surface the status + URL on every failure so a stale backend
        // (e.g. missing the PATCH /api/databank/bindings/{id} route) shows
        // up in devtools instead of silently leaving the UI unchanged.
        if (settling) log.scan.log(`API ${method} ${url} → HTTP ${res.status} (post-restart settle)`);
        else log.scan.warn(`API ${method} ${url} → HTTP ${res.status}`);
        throw new Error(`HTTP ${res.status}`);
      }
      const contentType = res.headers.get('content-type') || '';
      if (!contentType.includes('application/json')) {
        log.scan.warn(`API ${method} ${url} → unexpected content-type: ${contentType}`);
        throw new Error('Expected JSON, got ' + contentType);
      }
      this._backendWarned = false;
      this._setBackendState('ok');
      return await res.json();
    } catch {
      if (!this._backendWarned && !settling) {
        log.scan.warn('Backend unavailable — is the BoardRipper server running? (dev: go backend on :1336)');
        this._backendWarned = true;
      }
      this._setBackendState('down');
      return null;
    }
  }

  /** The one writer of `_backendState`. `down` arms the reconnect timer the
   *  Library's notice promises ("retrying automatically" was text with no
   *  code behind it until 2026-09-22); the first `ok` after a `down` re-runs
   *  the startup load, because every fetch in it returned null and the store
   *  reported `loaded` with nothing in it. `unknown → ok` does nothing: that
   *  is the ordinary first contact. */
  private _setBackendState(next: BackendState) {
    const prev = this._backendState;
    if (prev === next) return;
    this._backendState = next;
    this._backendAvailable = next !== 'down';
    if (next === 'down') {
      this._scheduleBackendRetry();
    } else {
      this._clearBackendRetry();
      this._backendRetryDelay = BACKEND_RETRY_DELAYS_MS[0];
      if (prev === 'down') {
        log.scan.log('Backend reachable again — reloading the library');
        this._loadStatus = 'idle';
        void this.ensureLoaded();
      }
    }
    this.notify();
  }

  private _clearBackendRetry() {
    if (this._backendRetryTimer) { clearTimeout(this._backendRetryTimer); this._backendRetryTimer = null; }
  }

  private _scheduleBackendRetry() {
    this._clearBackendRetry();
    if (!hasBackend()) return;
    this._backendRetryTimer = setTimeout(() => { void this._retryBackend(); }, this._backendRetryDelay);
  }

  /** One reconnect probe against /api/health (cheap, never touches the
   *  library DB). Success flips the state through `_setBackendState`, which
   *  reloads; failure backs off along BACKEND_RETRY_DELAYS_MS and re-arms. */
  private async _retryBackend(): Promise<boolean> {
    this._backendRetryTimer = null;
    let ok = false;
    try {
      const res = await fetch('/api/health', { cache: 'no-store' });
      ok = res.ok;
    } catch { ok = false; }
    if (ok) {
      this._setBackendState('ok');
      return true;
    }
    const i = (BACKEND_RETRY_DELAYS_MS as readonly number[]).indexOf(this._backendRetryDelay);
    this._backendRetryDelay = BACKEND_RETRY_DELAYS_MS[Math.min(i + 1, BACKEND_RETRY_DELAYS_MS.length - 1)];
    this.notify();
    this._scheduleBackendRetry();
    return false;
  }

  /** The notice's "Retry now" button: probe immediately instead of waiting
   *  out the current back-off. */
  retryBackendNow(): Promise<boolean> {
    this._clearBackendRetry();
    return this._retryBackend();
  }

  private _persistScanStatus() {
    try {
      if (this._scanStatus) {
        localStorage.setItem('boardripper-scan-status', JSON.stringify(this._scanStatus));
      }
    } catch { /* ignore */ }
  }

  /** Check if a scan or PDF extraction is already in progress and start polling if so. */
  async checkScanStatus(): Promise<void> {
    if (!hasBackend()) return;
    const status = await this.apiFetch<ScanStatus>('/api/databank/scan/status');
    if (status) {
      this._scanStatus = status;
      this._persistScanStatus();
      this.notify();
      if (status.running) {
        log.scan.log('Resuming scan polling — scan still in progress');
        this._startScanPolling();
      }
    }
  }

  /** App-startup orchestrator. Idempotent: returns immediately if already
   *  loaded; returns the inflight promise if a previous call is in flight;
   *  otherwise runs the full load chain in the background and resolves when
   *  done. Must NOT be called from React component bodies — call it from
   *  App.tsx's mount effect (or any one-shot top-level lifecycle hook). */
  async ensureLoaded(): Promise<void> {
    if (this._loadStatus === 'loaded') return;
    if (this._loadInflight) return this._loadInflight;
    this._loadStatus = 'loading';
    this._loadError = null;
    this.notify();
    this._loadInflight = this._runStartupLoad();
    try {
      await this._loadInflight;
    } finally {
      this._loadInflight = null;
    }
  }

  /** Internal: actually walks the load chain. Wrapped in a try/catch so
   *  ensureLoaded can transition to 'error' on any thrown failure. */
  private async _runStartupLoad(): Promise<void> {
    try {
      // First contact: an empty History tab is a dead-end — a new user with a
      // mounted library would see nothing. Boot to the Board# view instead;
      // History stays the default once the user has actually opened files.
      if (this._viewMode === 'history' && this._recentItems.length === 0) {
        this._viewMode = 'metadata';
      }

      // Lite web build: no HTTP backend and no Electron IPC — there is
      // nothing to load. Present an empty, ready library so the UI (which
      // hides backend surfaces via isLiteBuild) never spins or fires dead
      // /api calls.
      if (isLiteBuild()) {
        // Not nothing, though: a folder the user handed over earlier is
        // restored from IndexedDB — the index immediately, the bytes too
        // when the browser kept the permission (Chromium).
        await this.restoreFolderLibrary();
        this._loadStatus = 'loaded';
        this.notify();
        return;
      }

      // Electron with NO backend sidecar: IPC-only path, unchanged. When a
      // sidecar IS running (mcpEnabled), fall through to the backend chain
      // below and leave electronMode false so backend-gated UI renders.
      if (isElectron() && !hasBackend()) {
        await this.initElectron();
        this._loadStatus = 'loaded';
        this.notify();
        return;
      }

      // Browser / backend branch: matches the order in today's LibraryPanel
      // useEffect (which this method is replacing). Also used by Electron once
      // a backend sidecar is running.
      await this.loadConfig();
      this.checkScanStatus();
      void this.fetchPdfIndexStats();

      const recentIds = this._recentItems
        .map(r => r.fileId)
        .filter((v): v is number => typeof v === 'number');

      if (this._viewMode === 'history' && recentIds.length > 0) {
        // History tab is the default; first paint only needs the referenced
        // file rows. Stats run in parallel for the totals badge. Then the
        // full file list hydrates in the background.
        await Promise.all([
          this.fetchStats(),
          this.fetchFilesByIds(recentIds),
          this.refreshDonors(),
        ]);
        const hydrate = () => { void this.fetchFiles(); };
        if (typeof window !== 'undefined' && 'requestIdleCallback' in window) {
          (window as Window & { requestIdleCallback: (cb: () => void, opts?: { timeout: number }) => void })
            .requestIdleCallback(hydrate, { timeout: 5000 });
        } else {
          setTimeout(hydrate, 500);
        }
      } else {
        // Cold load: await only the cheap essentials (stats badge + donor
        // membership), then kick off the full file stream in the BACKGROUND.
        // ensureLoaded() must NOT block on the multi-MB, ~80k-row stream — on
        // a slow link that would stall every awaiter (session restore,
        // open-file-by-id) for the entire download, which reads as "the
        // library is locked". The panel renders rows progressively as they
        // stream (gated on `filesComplete`, not `loadStatus`), and
        // `_filesComplete` flips true when the stream finishes. Mirrors the
        // History fast-path above.
        await Promise.all([this.fetchStats(), this.refreshDonors()]);
        void this.fetchFiles();
      }

      this._loadStatus = 'loaded';
      this.notify();
    } catch (err) {
      this._loadStatus = 'error';
      this._loadError = err instanceof Error ? err : new Error(String(err));
      this.notify();
    }
  }

  /** `opts.force` skips the IDB cache + in-memory shortcut, forcing a
   *  fresh network stream. Used by the LibraryPanel's "Reload" button on
   *  the completeness chip so a torn cache can recover even when its
   *  signature still matches the backend. */
  async fetchFiles(opts: { force?: boolean } = {}): Promise<void> {
    if (opts.force) {
      // A forced refresh must never be swallowed by an in-flight load: the
      // old ordering awaited the running stream and returned, so a force
      // fired while the boot stream was still going (the common case right
      // after a drop) silently did nothing. Let the old stream finish, then
      // wipe the cache + in-memory match so neither shortcut can fire.
      await this._drainFilesInflight();
      this._filesComplete = false;
      this._filesSignature = null;
      await libraryCache.clear();
    } else if (this._filesInflight) {
      await this._filesInflight;
      return;
    }
    this._filesInflight = this._doFetchFiles().finally(() => {
      this._filesInflight = null;
    });
    await this._filesInflight;
    // Pre-fetch the folder tree in the background so the first visit to the
    // Folders tab is instant instead of "wait 1–2 s with no feedback".
    // Coalesced inside fetchTree so a manual Folders-tab click that races us
    // doesn't double-fetch the multi-MB body.
    void this.fetchTree();
  }

  /** Throttled notify gate used while a stream is in flight. React re-render
   *  + downstream useMemo invalidation on every batch (50+ per load) would
   *  spend more time re-rendering than streaming, so we coalesce to ~10 Hz.
   *  Timer presence == "notify is scheduled" — no separate dirty flag. */
  private _streamNotifyTimer: ReturnType<typeof setTimeout> | null = null;
  private _scheduleStreamNotify() {
    if (this._streamNotifyTimer) return;
    this._streamNotifyTimer = setTimeout(() => {
      this._streamNotifyTimer = null;
      this.notify();
    }, 100);
  }

  /** Append a streamed batch to `_files` / `_filesById` / `_filesByPath`
   *  without reallocating the full Maps. Bumps `_filesVersion` so memoised
   *  trees (metadata/model) know to recompute on next read. */
  private _appendFiles(batch: DatabankFile[]) {
    if (batch.length === 0) return;
    // Push in-place — `_files` is already private; consumers read it through
    // getters and never mutate. Avoids an N-allocation per batch.
    for (const f of batch) {
      this._files.push(f);
      this._filesById.set(f.id, f);
      this._filesByPath.set(f.path, f);
    }
    this._filesVersion++;
    this._metadataCache = null;
    this._modelCache = null;
    this._unrecognizedTreeCache = null;
  }

  /** Mark the streamed load as complete and persist the signature. Called
   *  once per stream after the final batch. */
  private _finalizeFiles(signature: string | null) {
    this._filesComplete = true;
    this._filesSignature = signature;
    this._filesVersion++;
    this._metadataCache = null;
    this._modelCache = null;
    this._unrecognizedTreeCache = null;
  }

  /** Reset the in-memory file list before a fresh stream. Called when the
   *  signature changed (cache+memory both stale). */
  private _resetFilesForStream() {
    this._files = [];
    this._filesById = new Map();
    this._filesByPath = new Map();
    this._filesComplete = false;
    this._filesSignature = null;
    this._filesVersion++;
    this._metadataCache = null;
    this._modelCache = null;
    this._unrecognizedTreeCache = null;
  }

  private async _doFetchFiles(): Promise<void> {
    this._loading = true;
    this.notify();

    if (!hasBackend()) {
      libraryLoadStore.begin(t('library.load.desktopScan', 'Scanning the library folder…'));
      libraryLoadStore.setPhase('streaming');
      await this._electronScan();
      libraryLoadStore.advance(this._files.length, this._files.length);
      libraryLoadStore.finish();
      this._loading = false;
      this.notify();
      return;
    }

    libraryLoadStore.begin(t('library.load.stats', 'Reading library stats…'));
    libraryLoadStore.setPhase('connecting');

    // Fire stats + IDB meta in parallel — both add 50–300 ms; their results
    // are independent (we just compare signatures after). Saves one RTT on
    // the warm-cache TTFB.
    const [stats, cachedMeta] = await Promise.all([
      this.apiFetch<DatabankStats>('/api/databank/stats'),
      libraryCache.getMeta(),
    ]);
    if (stats) {
      this._stats = stats;
      this._persistStats();
    }
    const signature = stats ? libraryCache.signatureFor(stats) : null;

    // In-memory hit — nothing to do.
    if (signature && this._filesComplete && this._filesSignature === signature) {
      libraryLoadStore.advance(this._files.length, this._files.length);
      libraryLoadStore.finish();
      this._loading = false;
      this.notify();
      return;
    }

    // IDB chunked cache hit. Walk chunks via cursor and hand each batch to
    // _appendFiles, yielding the main thread between batches so the search
    // input remains responsive.
    if (signature) {
      libraryLoadStore.setPhase('cache', t('library.load.checkingCache', 'Checking local cache…'));
      const meta = cachedMeta;
      if (meta && meta.signature === signature) {
        log.scan.log(`Library cache hit (${meta.total} files, sig ${signature}, chunked)`);
        this._resetFilesForStream();
        libraryLoadStore.advance(0, meta.total);
        libraryLoadStore.setPhase('streaming', t('library.load.restoringCache', 'Restoring from cache…'));
        // SYNC callback only — see streamChunks doc-comment. The whole walk
        // runs inside one IDB tx; any await here would auto-commit it and
        // silently truncate the cache restore at chunkSize files. The
        // 100 ms `_scheduleStreamNotify` debounce coalesces re-renders;
        // when the tx finishes, libraryLoadStore.finish() fires a notify
        // too. UI sees one final update with the full file set.
        const result = await libraryCache.streamChunks(signature, (chunk, _idx, _count) => {
          this._appendFiles(chunk);
          libraryLoadStore.advance(this._files.length, meta.total);
          this._scheduleStreamNotify();
        });
        if (result.ok) {
          libraryLoadStore.setPhase('finalizing');
          this._finalizeFiles(signature);
          libraryLoadStore.advance(this._files.length, this._files.length);
          libraryLoadStore.finish();
          this._loading = false;
          this.notify();
          return;
        }
        // Cache was torn (missing chunk) — fall through to network stream
        // with whatever partial data we accumulated.
        log.scan.warn('Library cache chunks torn — falling back to network');
      }
    }

    // Network path. Transport chosen by `_libraryLoadMode`; both share the
    // in-memory + IDB short-circuits above, so this only runs on a cold or
    // changed library. `stream` = progressive NDJSON (now gzipped server-side);
    // `bulk` = one gzipped JSON GET. `stream` auto-falls-back to `bulk`.
    const t0 = performance.now();
    if (this._libraryLoadMode === 'bulk') {
      await this._fetchFilesBulk(signature, t0);
    } else {
      const ok = await this._streamFilesFromNetwork(signature, t0);
      if (!ok) {
        log.scan.warn('library load: stream path failed — falling back to bulk API (GET /api/databank/files)');
        libraryLoadStore.setPhase('streaming', t('library.load.retryingBulk', 'Retrying with a single request…'));
        await this._fetchFilesBulk(signature, t0);
      }
    }

    this._loading = false;
    this.notify();
  }

  /** Bulk transport: one gzipped GET /api/databank/files returning the whole
   *  board+pdf list as a JSON array, already in the list's order. No
   *  progressive rows, but a single compressed body — smaller/faster than the
   *  stream on slow links, and the auto-fallback when the stream fails. */
  private async _fetchFilesBulk(signature: string | null, startedAt: number): Promise<void> {
    this._resetFilesForStream();
    libraryLoadStore.setPhase('streaming', t('library.load.bulk', 'Loading library…'));
    try {
      const res = await fetch('/api/databank/files');
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      // Read as bytes first so we can report decoded size + throughput; one
      // decode + parse, same cost as res.json().
      const buf = await res.arrayBuffer();
      const data = JSON.parse(new TextDecoder().decode(buf)) as DatabankFile[];
      this._setFiles(data, { complete: true, signature });
      libraryLoadStore.advance(data.length, data.length);
      libraryLoadStore.finish();
      if (signature) void libraryCache.writeChunked(signature, this._files);
      const elapsed = Math.round(performance.now() - startedAt);
      const kib = Math.round(buf.byteLength / 1024);
      const rate = elapsed > 0 ? Math.round(data.length / (elapsed / 1000)) : 0;
      const mbps = elapsed > 0 ? ((buf.byteLength / 1048576) / (elapsed / 1000)).toFixed(1) : '0';
      log.scan.log(`library load [bulk]: ${data.length} files · ${kib} KiB decoded · ${mbps} MB/s · ${elapsed}ms · ${rate} rows/s (gzip on wire) sig=${signature ?? 'unknown'}`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      log.scan.warn(`library load [bulk] failed after ${this._files.length} files: ${msg}`);
      libraryLoadStore.error(msg);
    }
  }

  /** Stream the file list from /api/databank/files/stream (gzipped NDJSON).
   *  Returns true on a clean finalize, false on failure — the caller then
   *  auto-falls-back to the bulk API. Byte counts are post-decompression
   *  (the browser inflates transparently); the gzip win shows as reduced
   *  wall-clock, logged verbosely for the Debug panel. */
  private async _streamFilesFromNetwork(signature: string | null, startedAt: number): Promise<boolean> {
    this._resetFilesForStream();
    libraryLoadStore.setPhase('streaming', t('library.load.streamingFiles', 'Streaming files…'));

    let total = 0;
    let bytes = 0;
    let ttfb = 0;
    let serverSig = signature;
    const batchAll: DatabankFile[] = [];
    let flushedAt = 0;
    const flushBatch = () => {
      if (batchAll.length === 0) return;
      flushedAt = performance.now();
      this._appendFiles(batchAll);
      libraryLoadStore.advance(this._files.length, total || this._files.length);
      this._scheduleStreamNotify();
      batchAll.length = 0;
      // No explicit setTimeout(0) yield here — the next `reader.read()` is
      // already an async boundary that yields to the event loop, and the
      // 100 ms notify throttle already keeps re-render pressure bounded.
    };

    try {
      const res = await fetch('/api/databank/files/stream');
      if (!res.ok || !res.body) {
        throw new Error(`HTTP ${res.status}`);
      }
      const reader = res.body.getReader();
      const dec = new TextDecoder();
      let buf = '';
      const BATCH = 2048;

      // eslint-disable-next-line no-constant-condition
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        if (ttfb === 0) ttfb = performance.now() - startedAt;
        if (value) bytes += value.byteLength;
        buf += dec.decode(value, { stream: true });
        let nl;
        while ((nl = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, nl).trim();
          buf = buf.slice(nl + 1);
          if (!line) continue;
          let msg: { type?: string; total?: number; signature?: string; error?: string; count?: number } & Partial<DatabankFile>;
          try { msg = JSON.parse(line); } catch { continue; }
          if (msg.type === 'begin') {
            total = msg.total ?? 0;
            if (msg.signature) serverSig = msg.signature;
            libraryLoadStore.advance(0, total);
          } else if (msg.type === 'file') {
            // `delete` mutates in place — one operation instead of a full
            // {...rest} rebuild per row (saves ~N object allocations on a
            // 100 k-file stream).
            delete (msg as { type?: string }).type;
            batchAll.push(msg as DatabankFile);
            if (batchAll.length >= BATCH) flushBatch();
          } else if (msg.type === 'error') {
            throw new Error(msg.error || 'stream error');
          } else if (msg.type === 'done') {
            flushBatch();
          }
        }
        // A slow disk sends rows long before it fills a batch: show them.
        if (performance.now() - flushedAt > 250) flushBatch();
      }
      // Drain anything still pending — partial final batch, or backend that
      // omitted the `done` envelope.
      flushBatch();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const elapsed = Math.round(performance.now() - startedAt);
      // Verbose so the Debug panel shows exactly where the stream died before
      // the caller retries via the bulk API.
      log.scan.warn(`library load [stream] FAILED after ${this._files.length} files · ${Math.round(bytes / 1024)} KiB · ${elapsed}ms: ${msg}`);
      libraryLoadStore.error(msg);
      return false;
    }

    libraryLoadStore.setPhase('finalizing', t('library.load.indexing', 'Indexing…'));
    // The stream comes in disk order so its first rows need no sorting on the
    // server; the list, its trees and the local cache want this one.
    this._files.sort(compareListing);
    this._finalizeFiles(serverSig);
    libraryLoadStore.advance(this._files.length, this._files.length);
    libraryLoadStore.finish();

    // Cache write is async + tx-isolated; never blocks the UI.
    if (serverSig) void libraryCache.writeChunked(serverSig, this._files);
    const got = this._files.length;
    const elapsed = Math.round(performance.now() - startedAt);
    const kib = Math.round(bytes / 1024);
    const rate = elapsed > 0 ? Math.round(got / (elapsed / 1000)) : 0;
    // Effective content throughput: decoded bytes / wall-clock. The on-wire
    // (gzipped) rate is smaller — the browser inflates transparently and fetch
    // only exposes decoded bytes — so this reads as "how fast the library came
    // down" rather than raw link speed.
    const mbps = elapsed > 0 ? ((bytes / 1048576) / (elapsed / 1000)).toFixed(1) : '0';
    if (total > 0 && got + 16 < total) {
      // Stream advertised more rows than it delivered. Loudly log so the
      // Debug panel surfaces it next to the completeness chip in the panel.
      log.scan.warn(`library load [stream] SHORT: ${got} delivered, ${total} advertised · ${kib} KiB decoded · ${elapsed}ms (sig ${serverSig ?? 'unknown'})`);
    } else {
      log.scan.log(`library load [stream]: ${got} files · ${kib} KiB decoded · ${mbps} MB/s · TTFB ${Math.round(ttfb)}ms · ${elapsed}ms · ${rate} rows/s (gzip on wire) sig=${serverSig ?? 'unknown'}`);
    }
    return true;
  }

  private _filesByIdsInflight: Promise<void> | null = null;

  /** Fetch only the files referenced by the given IDs. Used for the History
   *  tab fast path so first paint doesn't block on the full 100k-row payload.
   *  Marks `_files` as partial — switching to a full-list view will trigger
   *  `fetchFiles()` to hydrate the remainder.
   *
   *  Coalesced: concurrent callers share the same inflight promise so a
   *  remount during initial load doesn't double-fetch. */
  async fetchFilesByIds(ids: number[]): Promise<void> {
    if (this._filesByIdsInflight) {
      await this._filesByIdsInflight;
      return;
    }
    this._filesByIdsInflight = this._doFetchFilesByIds(ids).finally(() => {
      this._filesByIdsInflight = null;
    });
    await this._filesByIdsInflight;
  }

  private async _doFetchFilesByIds(ids: number[]): Promise<void> {
    if (!hasBackend() || ids.length === 0) return;
    if (this._filesComplete) return; // already have everything
    const params = new URLSearchParams({ ids: ids.join(',') });
    const data = await this.apiFetch<DatabankFile[]>(`/api/databank/files?${params}`);
    if (!data || data.length === 0) return;
    // Only adopt this partial set if we still don't have the complete list.
    if (this._filesComplete) return;
    this._setFiles(data, { complete: false, signature: null });
    this.notify();
  }

  /** Fetch specific file rows by id WITHOUT mutating the shared `_files` list
   *  or its caches. Safe to call while the full library stream is in flight —
   *  used by open-file-by-id and session restore now that ensureLoaded()
   *  returns before the background stream completes. Chunked to the server's
   *  per-request id cap (maxIDsPerRequest = 1024). */
  async fetchFileRows(ids: number[]): Promise<DatabankFile[]> {
    if (!hasBackend() || ids.length === 0) return [];
    const out: DatabankFile[] = [];
    for (let i = 0; i < ids.length; i += 1024) {
      const slice = ids.slice(i, i + 1024);
      const params = new URLSearchParams({ ids: slice.join(',') });
      const data = await this.apiFetch<DatabankFile[]>(`/api/databank/files?${params}`);
      if (data) out.push(...data);
    }
    return out;
  }

  /** Merge freshly ingested rows (e.g. a drop-to-library upload) into the
   *  in-memory list by id, without re-streaming the whole library. Rows
   *  already present are replaced in place; new ones are appended. The
   *  metadata/model trees invalidate through `_filesVersion`; the folder
   *  tree is dropped and re-fetched so the rows land in their real folder.
   *
   *  The IDB snapshot and the persisted signature are left alone on
   *  purpose: the backend's file count moved, so the stats signature no
   *  longer matches and the next boot re-streams once — the same cost a
   *  forced refresh paid immediately, deferred to a cold start. */
  async mergeFilesById(ids: number[]): Promise<void> {
    if (ids.length === 0 || !hasBackend()) return;
    await this._drainFilesInflight();
    const rows = await this.fetchFileRows(ids);
    if (rows.length === 0) return;
    const fresh: DatabankFile[] = [];
    for (const row of rows) {
      const existing = this._filesById.get(row.id);
      if (existing) {
        Object.assign(existing, row);
      } else {
        fresh.push(row);
      }
    }
    if (fresh.length > 0) {
      this._appendFiles(fresh);
    } else {
      this._filesVersion++;
      this._metadataCache = null;
      this._modelCache = null;
      this._unrecognizedTreeCache = null;
    }
    // Stats (and therefore the tree-cache signature) changed server-side;
    // refresh them so fetchTree misses the IDB tree and hits the network.
    await this.fetchStats();
    this._folderTree = null;
    this.notify();
    void this.fetchTree();
  }

  /** Resolve once the full file list is present. Awaits an in-flight stream if
   *  one is running, otherwise triggers a fetch. Used by callers that must scan
   *  the whole library (e.g. name-only session entries) now that ensureLoaded()
   *  returns before the background stream completes. */
  async whenFilesComplete(): Promise<void> {
    if (this._filesComplete) return;
    if (this._filesInflight) { await this._filesInflight; return; }
    await this.fetchFiles();
  }

  private _folderTreeLoading = false;
  private _folderTreeInflight: Promise<void> | null = null;
  get folderTreeLoading() { return this._folderTreeLoading; }

  async fetchTree(): Promise<void> {
    if (!hasBackend()) {
      // Tree is built during _electronScan
      return;
    }
    // Coalesce — fetchTree is fired both from fetchFiles's pre-fetch and
    // from LibraryPanel's useEffect when the Folders tab opens; without this
    // guard the same multi-MB body would be fetched twice.
    if (this._folderTreeInflight) { await this._folderTreeInflight; return; }
    this._folderTreeLoading = true;
    this.notify();
    this._folderTreeInflight = (async () => {
      // Warm path: IDB cache keyed off the same signature as the file list.
      // If files+tree were last persisted under the current backend
      // signature, the tree is byte-identical to what /api/databank/tree
      // would return now — skip the ~1 s network round-trip + JSON.parse.
      const sig = this._stats ? libraryCache.signatureFor(this._stats) : null;
      if (sig) {
        const cached = await libraryCache.getTree(sig);
        if (cached) {
          this._folderTree = cached as FolderNode;
          return;
        }
      }
      const data = await this.apiFetch<FolderNode>('/api/databank/tree');
      if (data) {
        this._folderTree = data;
        if (sig) void libraryCache.putTree(sig, data);
      }
    })().finally(() => {
      this._folderTreeLoading = false;
      this._folderTreeInflight = null;
      this.notify();
    });
    await this._folderTreeInflight;
  }

  /** Fetch a single file's detail including its bindings. The detail pane
   *  shows the *selected* file, so an answer for any other file is returned
   *  and not shown: answers arrive in any order, and the open paths ask about
   *  files nobody selected (a board's bindings while its PDF is the one
   *  opened) — both used to put another file's details under the selection. */
  async fetchFileDetail(id: number): Promise<FileDetail | null> {
    const data = await this.apiFetch<FileDetail>(`/api/databank/files/${id}`);
    if (this._selectedFileId !== id) return data;
    if (data) this._selectedFileDetail = data;
    // No answer: better no details than the previously selected file's.
    else if (this._selectedFileDetail?.id !== id) this._selectedFileDetail = null;
    this.notify();
    return data;
  }

  /** Get bound PDF files for a board file by its ID */
  async getBoundPdfs(boardFileId: number): Promise<DatabankFile[]> {
    const detail = await this.apiFetch<FileDetail>(`/api/databank/files/${boardFileId}`);
    if (!detail?.bindings) return [];
    const out: DatabankFile[] = [];
    for (const b of detail.bindings) {
      const f = this._filesById.get(b.pdf_file_id);
      if (f) out.push(f);
    }
    return out;
  }

  /** Get a board's binding rows (incl. auto_open) by its file id — non-mutating
   *  (does NOT touch the selected-file detail pane). Used by session restore to
   *  re-establish the runtime board↔PDF link from the durable backend rows. */
  async getBindingsFor(boardFileId: number): Promise<DatabankBinding[]> {
    const detail = await this.apiFetch<FileDetail>(`/api/databank/files/${boardFileId}`);
    return detail?.bindings ?? [];
  }

  private _scanPollTimer: ReturnType<typeof setInterval> | null = null;

  // ── PDF index polling ───────────────────────────────────────────────
  private _pdfIndexTimer: ReturnType<typeof setInterval> | null = null;
  _pdfIndexProgress: PdfIndexProgress | null = null;
  _pdfIndexStats: PdfIndexStats | null = null;
  /** What the PDF-index endpoints last said. `unknown`: no answer yet (render
   *  as waiting). `ok`: they answer. `unavailable`: this server has no index,
   *  its text extractor failed, or it stopped answering — `_pdfIndexReason`
   *  says which. Before, every one of those read as "idle" or "no results". */
  _pdfIndexState: 'unknown' | 'ok' | 'unavailable' = 'unknown';
  _pdfIndexReason = '';
  private _pdfIndexInflight: Promise<void> | null = null;
  private _pdfIndexMisses = 0;
  private _pdfIndexVisibilityHooked = false;

  /** One poll: progress + stats, never two at once. The old 1.5 s interval had
   *  no guard and no timeout, so under a slow server the polls queued up until
   *  the browser's per-host connection limit stalled every other request. */
  private _pdfIndexTick(): Promise<void> {
    if (this._pdfIndexInflight) return this._pdfIndexInflight;
    this._pdfIndexInflight = (async () => {
      const [p, s] = await Promise.all([pdfIndexClient.progressCall(), pdfIndexClient.statsCall()]);
      if (p.ok) {
        this._pdfIndexMisses = 0;
        this._pdfIndexProgress = p.data;
        // Stats can time out on a busy server while progress answers; keep
        // the last good numbers rather than blanking them.
        if (s.ok) this._pdfIndexStats = s.data;
        if (p.data.engine_error) {
          this._pdfIndexState = 'unavailable';
          // i18n: lower-case clause completing "PDF text search is not available: …"
          this._pdfIndexReason = t('library.pdfIndex.extractorDown', "the server's PDF text extractor did not start ({error})", { error: p.data.engine_error });
        } else {
          this._pdfIndexState = 'ok';
          this._pdfIndexReason = '';
        }
        if (!p.data.running && !p.data.compact?.running) this._stopPdfIndexPolling();
      } else {
        this._pdfIndexMisses++;
        // A server that answers without the index (404, or the SPA's HTML
        // for an unknown path) has none — that is decisive at once. A timeout
        // or a refused connection may be a restart: three in a row.
        const noIndexHere = p.status === 404 || p.status === 200 || p.reason === 'no server';
        if (noIndexHere || this._pdfIndexMisses >= 3) {
          const was = this._pdfIndexState;
          this._pdfIndexState = 'unavailable';
          // i18n: lower-case clauses completing "PDF text search is not available: …"
          this._pdfIndexReason = noIndexHere
            ? t('library.pdfIndex.none', 'this server has no PDF text index')
            : t('library.pdfIndex.stoppedAnswering', 'the server stopped answering ({reason})', { reason: p.reason });
          if (was !== 'unavailable') log.scan.warn(`PDF index: ${this._pdfIndexReason}`);
          this._stopPdfIndexPolling();
        }
      }
      this.notify();
    })().finally(() => { this._pdfIndexInflight = null; });
    return this._pdfIndexInflight;
  }

  startPdfIndexPolling() {
    if (!hasBackend()) return;
    this._stopPdfIndexPolling();
    if (!this._pdfIndexVisibilityHooked && typeof document !== 'undefined') {
      this._pdfIndexVisibilityHooked = true;
      // A hidden tab skips its ticks (below); coming back resyncs at once and
      // resumes polling if a sweep is still running.
      document.addEventListener('visibilitychange', () => {
        if (!document.hidden && this._pdfIndexState !== 'unknown') void this.fetchPdfIndexStats();
      });
    }
    void this._pdfIndexTick();
    this._pdfIndexTimer = setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      void this._pdfIndexTick();
    }, 1500);
  }

  _stopPdfIndexPolling() {
    if (this._pdfIndexTimer) {
      clearInterval(this._pdfIndexTimer);
      this._pdfIndexTimer = null;
    }
  }

  async fetchPdfIndexStats(): Promise<void> {
    if (!hasBackend()) return;
    this._pdfIndexMisses = 0;
    await this._pdfIndexTick();
    // If a sweep is running (started here or by the server), follow it.
    const p = this._pdfIndexProgress;
    if ((p?.running || p?.compact?.running) && !this._pdfIndexTimer) this.startPdfIndexPolling();
  }

  /** Start indexing and follow it. Awaits the start before polling: polled
   *  at the same time, the first answer could still say "not running" and
   *  end the poll before the sweep showed. Returns the reason on failure. */
  /** Start compacting the index file and follow it. Returns the reason when
   *  it did not start. */
  async compactPdfIndex(): Promise<string | null> {
    const r = await pdfIndexClient.compact();
    this.startPdfIndexPolling();
    return r.ok ? null : r.reason;
  }

  async runPdfIndex(): Promise<string | null> {
    const r = await pdfIndexClient.run();
    this.startPdfIndexPolling();
    return r.ok ? null : r.reason;
  }

  // ── Dedup (content-hash) polling ────────────────────────────────────
  private _dedupTimer: ReturnType<typeof setInterval> | null = null;
  _dedupProgress: DedupProgress | null = null;
  _dedupStats: DedupStats | null = null;

  /** Start (or restart) the "Find duplicates" content-hash pass and begin
   *  polling progress + stats. Mirrors the PDF-index run/poll pattern. */
  async runDedup(): Promise<void> {
    const progress = await this.apiFetch<DedupProgress>('/api/databank/dedup/run', { method: 'POST' });
    if (progress) {
      this._dedupProgress = progress;
      this.notify();
    }
    this._startDedupPolling();
  }

  /** Cancel an in-flight dedup pass. Polling tears itself down once the
   *  backend reports running === false on the next tick. */
  async stopDedup(): Promise<void> {
    await this.apiFetch('/api/databank/dedup/stop', { method: 'POST' });
  }

  /** One-shot refresh of dedup progress + stats. Resumes polling if a pass is
   *  already running (e.g. the panel was reopened mid-pass). Mirrors
   *  fetchPdfIndexStats. */
  async fetchDedupStats(): Promise<void> {
    const [progress, stats] = await Promise.all([
      this.apiFetch<DedupProgress>('/api/databank/dedup/progress'),
      this.apiFetch<DedupStats>('/api/databank/dedup/stats'),
    ]);
    this._dedupProgress = progress;
    this._dedupStats = stats;
    this.notify();
    if (progress?.running) this._startDedupPolling();
  }

  private _startDedupPolling() {
    this._stopDedupPolling();
    const tick = async () => {
      const [progress, stats] = await Promise.all([
        this.apiFetch<DedupProgress>('/api/databank/dedup/progress'),
        this.apiFetch<DedupStats>('/api/databank/dedup/stats'),
      ]);
      this._dedupProgress = progress;
      this._dedupStats = stats;
      this.notify();
      if (this._dedupProgress && !this._dedupProgress.running) {
        this._stopDedupPolling();
        // One more stats fetch after the pass ends so the final counts show
        // even if the last tick raced the completion.
        const final = await this.apiFetch<DedupStats>('/api/databank/dedup/stats');
        if (final) { this._dedupStats = final; this.notify(); }
        // Belt-and-suspenders: the dedup pass wrote new `content_hash` values
        // server-side, so the client's cached file list is stale and the
        // Board#/Model content-collapse views would keep showing the copies.
        // The backend bumps last_file_scan_at to invalidate caches, but force
        // a re-fetch here too so the collapse shows immediately without a
        // reload. `force` clears _filesComplete/_filesSignature + libraryCache.
        await this.fetchFiles({ force: true });
      }
    };
    void tick();
    this._dedupTimer = setInterval(tick, 1500);
  }

  private _stopDedupPolling() {
    if (this._dedupTimer) {
      clearInterval(this._dedupTimer);
      this._dedupTimer = null;
    }
  }

  async triggerFileScan(): Promise<void> {
    log.scan.log('File scan: starting...');
    this._scanStatus = { running: true, scanned: 0, total: 0, added: 0, updated: 0, deleted: 0, errors: 0, duration_ms: 0 };
    this._persistScanStatus();
    this.notify();

    if (!hasBackend()) {
      await this._electronScan();
      this._scanStatus = {
        running: false, scanned: this._files.length, total: this._files.length,
        added: this._files.length, updated: 0, deleted: 0, errors: 0,
        duration_ms: 0,
      };
      this._persistScanStatus();
      this.notify();
    } else {
      // Fire-and-forget: backend runs scan in background
      await this.apiFetch<ScanStatus>('/api/databank/scan', { method: 'POST' });
      this._startScanPolling();
    }
  }

  async stopScan(): Promise<void> {
    if (!hasBackend()) return;
    await this.apiFetch<ScanStatus>('/api/databank/scan/stop', { method: 'POST' });
    this._stopScanPolling();
    // Fetch final status
    const status = await this.apiFetch<ScanStatus>('/api/databank/scan/status');
    if (status) {
      this._scanStatus = status;
      this._persistScanStatus();
      if (!status.running) {
        // Same invariants as the post-scan branch in _startScanPolling: a
        // partial scan still moves `last_file_scan_at` and may have added
        // rows, so drain any inflight load and invalidate the in-memory
        // signature before re-fetching.
        await this._drainFilesInflight();
        this._filesComplete = false;
        this._filesSignature = null;
        await this.fetchFiles();
        await this.fetchTree();
      }
    }
    this.notify();
  }

  /** Wait until the currently in-flight fetchFiles() promise resolves and
   *  is cleared. Used by scan-completion paths so the next fetchFiles()
   *  call always kicks off fresh work (otherwise the inflight coalescing
   *  in fetchFiles makes the caller wait, then return with stale data). */
  private async _drainFilesInflight(): Promise<void> {
    while (this._filesInflight) {
      try { await this._filesInflight; } catch { /* surface elsewhere */ }
    }
  }

  private _filesFetchedAfterScan = false;

  private _midScanRefreshing = false;

  /** Re-stream the list while a scan is still running. The rows are in the
   *  database long before the scan ends (a 60k-file first index writes its
   *  first batch within a second and takes five minutes), and the old rule
   *  — fetch only once `running` flips false — left a new install staring
   *  at an empty Library for the whole scan. */
  private async _midScanRefresh(): Promise<void> {
    if (this._midScanRefreshing) return;
    this._midScanRefreshing = true;
    try {
      await this._drainFilesInflight();
      this._filesComplete = false;
      this._filesSignature = null;
      await this.fetchFiles();
      await this.fetchTree();
      this.notify();
    } finally {
      this._midScanRefreshing = false;
    }
  }

  private _startScanPolling() {
    this._stopScanPolling();
    this._filesFetchedAfterScan = false;
    // Refresh the list at 5, 10, 20, 40 s and then every 60 s: fast feedback
    // early (the point), cheap later (a 60k-row stream is ~0.6 s).
    const startedAt = Date.now();
    let refreshDelay = 5000;
    let nextRefreshAt = refreshDelay;
    this._scanPollTimer = setInterval(async () => {
      const status = await this.apiFetch<ScanStatus>('/api/databank/scan/status');
      if (status) {
        this._scanStatus = status;
        this._persistScanStatus();
        if (status.running && Date.now() - startedAt >= nextRefreshAt && !this._midScanRefreshing) {
          refreshDelay = refreshDelay < 40000 ? refreshDelay * 2 : 60000;
          nextRefreshAt = (Date.now() - startedAt) + refreshDelay;
          void this._midScanRefresh();
        }
        // Notify every tick while polling. The previous `changed` gate only
        // fired on scanned/running/phase deltas, so during long phases where
        // those don't change tick-to-tick (e.g. "Walking filesystem" /
        // "Comparing with database" on an 80k-file library), the UI froze and
        // only a page reload (which re-runs checkScanStatus) showed the real
        // state. A 500ms re-render during a scan is negligible.
        this.notify();

        // File scan done — fetch files once.
        if (!status.running && !this._filesFetchedAfterScan) {
          this._filesFetchedAfterScan = true;
          // A scan changes the file set; whatever the UI currently shows (or
          // is mid-streaming) is now stale. Two interlocking risks if we just
          // call fetchFiles() directly:
          //   1. fetchFiles() coalesces against `_filesInflight`. If a load
          //      started BEFORE the scan and is still in flight, the new call
          //      would await it and return — the post-scan list never lands.
          //   2. _doFetchFiles() has an in-memory shortcut that no-ops when
          //      the signature matches `_filesSignature`. After a no-op scan
          //      the signature can collide with the pre-scan one (unlikely
          //      but possible) and the load progress strip would never appear.
          // Drain the inflight load, then null out the in-memory match so
          // fetchFiles() always re-streams and the strip is always shown.
          await this._drainFilesInflight();
          this._filesComplete = false;
          this._filesSignature = null;
          await this.fetchFiles();
          await this.fetchTree();
          this.notify();
        }

        // Stop polling when file scan is done
        if (!status.running) {
          this._stopScanPolling();
          // A scan that added or changed PDFs starts an index sweep on the
          // server; without this the Library learned of it only on reload.
          void this.fetchPdfIndexStats();
          if (this._filesFetchedAfterScan) {
            this.notify();
          }
        }
      }
    }, 500);
  }

  private _stopScanPolling() {
    if (this._scanPollTimer) {
      clearInterval(this._scanPollTimer);
      this._scanPollTimer = null;
    }
  }

  async updateFile(id: number, update: Partial<Pick<DatabankFile, 'board_number' | 'manufacturer' | 'model' | 'donor_pool'>>): Promise<void> {
    const data = await this.apiFetch<{ status: string }>(`/api/databank/files/${id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(update),
    });
    if (data) {
      const existing = this._filesById.get(id);
      if (existing) {
        const idx = this._files.indexOf(existing);
        const next = [...this._files];
        next[idx] = { ...existing, ...update };
        // Local edits don't bump the backend's `last_file_scan_at`, so the
        // signature is preserved — patch the cached snapshot in place so
        // the next reload still hits the warm cache instead of paying a
        // full network refetch to recover one changed row.
        this._setFiles(next, { complete: this._filesComplete, signature: this._filesSignature });
        if (this._filesComplete) {
          libraryCache.patchFile(id, update);
        }
        this.notify();
      }
    }
  }

  async toggleDonor(id: number): Promise<void> {
    const file = this._filesById.get(id);
    if (!file) return;
    await this.updateFile(id, { donor_pool: !file.donor_pool });
  }

  async search(query: string): Promise<void> {
    this._searchQuery = query;
    this.notify();

    if (!query.trim()) {
      this._searchResults = [];
      this.notify();
      return;
    }

    const params = new URLSearchParams({ q: query });
    const data = await this.apiFetch<{ results: SearchResult[] }>(`/api/databank/search?${params}`);
    this._searchResults = data?.results || [];
    this.notify();
  }

  /** Full-text PDF search with optional scope filter.
   *  Returns raw results — caller manages state. Does NOT mutate store
   *  `_searchResults` so the old pdfSearchMode flow is unaffected. */
  async searchPdfs(query: string, scope: 'all' | 'donor' = 'all'): Promise<SearchResult[]> {
    if (!query.trim()) return [];
    const params = new URLSearchParams({ q: query, scope });
    const data = await this.apiFetch<{ results: SearchResult[] }>(`/api/databank/search?${params}`);
    return data?.results ?? [];
  }

  /** Streaming variant of {@link searchPdfs}. Consumes the backend NDJSON
   *  stream and dispatches each parsed message to the caller's callbacks so
   *  results render progressively, and resolves with how the search ended.
   *  Every server stream ends with one `done` or one `error` line; a stream
   *  that ends without either was cut (proxy, restart, network) and is a
   *  failure, not "no results". A stream silent for STREAM_IDLE_MS is given
   *  up on: the server's own deadline is 10 s, so that much silence means the
   *  answer is not coming. */
  async searchPdfsStream(
    query: string,
    scope: 'all' | 'donor',
    cb: { onResult: (r: SearchResult) => void; onCounts?: (counts: Record<string, number>) => void },
    signal?: AbortSignal,
  ): Promise<PdfSearchOutcome> {
    if (!query.trim()) return { kind: 'done', total: 0, partial: false, reason: '', ignored: [] };
    // i18n: the clauses below complete "Search failed: …"; lower case
    if (!hasBackend()) return { kind: 'failed', reason: t('library.pdfSearch.reason.noServer', 'PDF text search needs the BoardRipper server'), code: 'no_server' };
    const params = new URLSearchParams({ q: query, scope });
    const ctl = new AbortController();
    const onAbort = () => ctl.abort();
    signal?.addEventListener('abort', onAbort);
    let idle = false;
    let idleTimer: ReturnType<typeof setTimeout> | null = null;
    const armIdle = () => {
      if (idleTimer) clearTimeout(idleTimer);
      idleTimer = setTimeout(() => { idle = true; ctl.abort(); }, STREAM_IDLE_MS);
    };
    try {
      armIdle();
      const res = await fetch(`/api/databank/search/stream?${params}`, { signal: ctl.signal });
      const ct = res.headers.get('content-type') || '';
      if (!res.ok) return { kind: 'failed', reason: t('library.pdfSearch.reason.http', 'the server answered HTTP {status}', { status: res.status }), code: 'http' };
      if (!ct.includes('ndjson') || !res.body) {
        return { kind: 'failed', reason: t('library.pdfIndex.none', 'this server has no PDF text index'), code: 'no_index' };
      }
      const reader = res.body.getReader();
      const dec = new TextDecoder();
      let buf = '';
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        armIdle();
        buf += dec.decode(value, { stream: true });
        let nl;
        while ((nl = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, nl).trim();
          buf = buf.slice(nl + 1);
          if (!line) continue;
          let msg: {
            type?: string; counts?: Record<string, number>; total?: number; error?: string; code?: string;
            partial?: boolean; partial_reason?: string; ignored?: string[];
          };
          try { msg = JSON.parse(line); } catch { continue; }
          if (msg.type === 'result') cb.onResult(msg as unknown as SearchResult);
          else if (msg.type === 'counts') cb.onCounts?.(msg.counts ?? {});
          else if (msg.type === 'done') {
            return {
              kind: 'done', total: msg.total ?? 0, partial: !!msg.partial,
              reason: msg.partial_reason ?? '', ignored: msg.ignored ?? [],
            };
          } else if (msg.type === 'error') {
            log.scan.warn(`PDF search stream error: ${msg.error}`);
            return { kind: 'failed', reason: msg.error ?? t('library.pdfSearch.reason.generic', 'search failed'), code: msg.code ?? 'search' };
          }
        }
      }
      return { kind: 'failed', reason: t('library.pdfSearch.reason.cut', 'the answer was cut off before it finished'), code: 'cut' };
    } catch (err) {
      if (idle) return { kind: 'failed', reason: t('library.pdfSearch.reason.idle', 'no answer for {seconds} s', { seconds: STREAM_IDLE_MS / 1000 }), code: 'idle' };
      // A cancelled fetch (superseded search) throws AbortError — expected, stay quiet.
      if (signal?.aborted) return { kind: 'aborted' };
      log.scan.warn('PDF search stream failed:', err);
      return { kind: 'failed', reason: t('library.pdfSearch.reason.network', 'could not reach the server'), code: 'network' };
    } finally {
      if (idleTimer) clearTimeout(idleTimer);
      signal?.removeEventListener('abort', onAbort);
    }
  }

  async createBinding(
    boardFileId: number,
    pdfFileId: number,
    category?: string,
    autoOpen?: boolean,
  ): Promise<void> {
    const body: Record<string, unknown> = {
      board_file_id: boardFileId,
      pdf_file_id: pdfFileId,
    };
    if (category !== undefined) body.category = category;
    if (autoOpen !== undefined) body.auto_open = autoOpen;
    await this.apiFetch<{ id: number }>('/api/databank/bindings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  }

  async updateBinding(
    id: number,
    patch: { category?: string; auto_open?: boolean },
  ): Promise<void> {
    await this.apiFetch<{ status: string }>(`/api/databank/bindings/${id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    });
  }

  async deleteBinding(id: number): Promise<void> {
    await this.apiFetch<{ status: string }>(`/api/databank/bindings/${id}`, { method: 'DELETE' });
  }

  /** Generic config write (PUT /api/config). Empty value clears a boolean key. */
  async setConfig(key: string, value: string): Promise<boolean> {
    const res = await this.apiFetch<{ status: string }>('/api/config', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ key, value }),
    });
    return !!res;
  }

  private autoBindBody(rules?: AutoBindRules): RequestInit {
    return rules
      ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ rules }) }
      : { method: 'POST' };
  }

  /** Dry run of the auto-bind ladder — what it would link, per rule, with samples. */
  async previewAutoBind(rules?: AutoBindRules): Promise<AutoBindReport | null> {
    return this.apiFetch<AutoBindReport>('/api/databank/autobind/preview', this.autoBindBody(rules));
  }

  /** Link every unbound board the ladder can place, then refresh what the UI shows. */
  async runAutoBind(rules?: AutoBindRules): Promise<AutoBindReport | null> {
    const report = await this.apiFetch<AutoBindReport>('/api/databank/autobind/run', this.autoBindBody(rules));
    if (report) {
      void this.fetchStats();
      if (this.selectedFileId != null) void this.fetchFileDetail(this.selectedFileId);
    }
    return report;
  }

  /** Remove the automatic links one rule made (`*` = every automatic link). */
  async deleteAutoBindings(rule: string): Promise<{ deleted: number; existing: Record<string, number> } | null> {
    const res = await this.apiFetch<{ deleted: number; existing: Record<string, number> }>(
      `/api/databank/autobind?rule=${encodeURIComponent(rule)}`, { method: 'DELETE' });
    if (res) {
      void this.fetchStats();
      if (this.selectedFileId != null) void this.fetchFileDetail(this.selectedFileId);
    }
    return res;
  }

  /** Promote/demote a runtime board↔PDF link to the durable backend `bindings`
   *  table. Always canonical (board, pdf) order, so the same link created from
   *  the board tab ∞ or the PDF tab ∞ resolves to the SAME row — never doubled
   *  (UNIQUE(board_file_id, pdf_file_id) is the backstop). Resolves both sides
   *  by filename against the databank; returns 'local-only' when a side isn't
   *  in the databank yet (e.g. a drop still being ingested) so the caller can
   *  keep the in-memory link for the session. */
  async setBoardPdfBinding(
    boardFileName: string,
    pdfFileName: string,
    linked: boolean,
  ): Promise<'persisted' | 'local-only' | 'noop'> {
    const board = this.fileByFilename(boardFileName);
    const pdf = this.fileByFilename(pdfFileName);
    if (!board || board.file_type !== 'board' || !pdf || pdf.file_type !== 'pdf') return 'local-only';
    // Non-mutating GET (do NOT clobber the Library's selected-file detail pane).
    const detail = await this.apiFetch<FileDetail>(`/api/databank/files/${board.id}`);
    const existing = detail?.bindings.find(b => b.pdf_file_id === pdf.id);
    if (linked) {
      if (!existing) await this.createBinding(board.id, pdf.id, 'schematic', true);
      else if (!existing.auto_open) await this.updateBinding(existing.id, { auto_open: true });
      else return 'noop';
    } else {
      // Demote, don't DELETE: keeps the association, stops auto-open, and prevents
      // the Library re-open from resurrecting the runtime link. Deleting here would
      // destroy the auto_open row that board→PDF auto-open relies on.
      if (!existing || !existing.auto_open) return 'noop';
      await this.updateBinding(existing.id, { auto_open: false });
    }
    // Refresh the Library detail pane only if it's currently showing this board.
    if (this.selectedFileId === board.id) void this.fetchFileDetail(board.id);
    return 'persisted';
  }

  // --- Previews ---

  /** Generate and upload a PDF preview thumbnail for a file */
  async generatePdfPreview(file: DatabankFile): Promise<boolean> {
    if (file.file_type !== 'pdf' || file.has_preview || !hasBackend()) return false;
    try {
      const pdfjsLib = await import('pdfjs-dist');
      const fileObj = await this.fetchFileBuffer(file);
      const buffer = await fileObj.arrayBuffer();
      const doc = await pdfjsLib.getDocument({ data: buffer }).promise;
      const page = await doc.getPage(1);

      const THUMB_WIDTH = 200;
      const viewport = page.getViewport({ scale: 1 });
      const scale = THUMB_WIDTH / viewport.width;
      const scaledViewport = page.getViewport({ scale });

      const canvas = new OffscreenCanvas(
        Math.floor(scaledViewport.width),
        Math.floor(scaledViewport.height),
      );
      const ctx = canvas.getContext('2d')!;
      await page.render({ canvas: canvas as unknown as HTMLCanvasElement, canvasContext: ctx as unknown as CanvasRenderingContext2D, viewport: scaledViewport }).promise;

      const blob = await canvas.convertToBlob({ type: 'image/png' });
      doc.destroy();

      // Upload to backend
      const res = await fetch(`/api/databank/preview/${file.id}`, {
        method: 'PUT',
        body: blob,
      });
      if (!res.ok) return false;

      // Update local state
      const existing = this._filesById.get(file.id);
      if (existing) {
        const idx = this._files.indexOf(existing);
        const next = [...this._files];
        next[idx] = { ...existing, has_preview: true };
        // Same flag-only update as updateFile — preserve the cache
        // signature and patch the cached snapshot in place so warm reloads
        // still skip the network round-trip.
        this._setFiles(next, { complete: this._filesComplete, signature: this._filesSignature });
        if (this._filesComplete) libraryCache.patchFile(file.id, { has_preview: true });
        this.notify();
      }
      return true;
    } catch (err) {
      log.scan.warn('Preview generation failed for', file.filename, err);
      return false;
    }
  }

  /** Get the preview URL for a file (or null if no preview) */
  previewUrl(file: DatabankFile): string | null {
    if (!file.has_preview) return null;
    return `/api/databank/preview/${file.id}`;
  }

  // --- Stats, reset, browse ---

  async fetchStats(): Promise<void> {
    const data = await this.apiFetch<DatabankStats>('/api/databank/stats');
    if (data) { this._stats = data; this._persistStats(); this.notify(); }
  }

  async resetAll(): Promise<boolean> {
    const res = await this.apiFetch<{ status: string }>('/api/databank/reset', { method: 'POST' });
    if (res) {
      log.scan.log('Database reset complete');
      this._setFiles([], { complete: false, signature: null });
      this._folderTree = null; this._scanStatus = null; this._stats = null;
      libraryCache.clear();
      try {
        localStorage.removeItem('boardripper-scan-status');
        localStorage.removeItem('boardripper-stats');
        // The first-run setup must come back after a wipe even if it was
        // dismissed with "Don't show again" (first-run-store keys).
        localStorage.removeItem('boardripper-firstrun-never');
        sessionStorage.removeItem('boardripper-firstrun-skipped');
      } catch { /* ignored */ }
      await this.fetchStats();
      this.notify();
      // A wipe leaves half the in-memory state (folder tree, caches, open
      // detail panes, scan polling) pointing at rows that no longer exist.
      // Reload: the first-run setup then shows again, since the backend
      // reports no scan and no files.
      if (typeof window !== 'undefined') window.setTimeout(() => window.location.reload(), 250);
      return true;
    }
    return false;
  }

  async resetPdf(): Promise<boolean> {
    const res = await this.apiFetch<{ status: string }>('/api/databank/reset-pdf', { method: 'POST' });
    if (res) {
      log.scan.log('PDF text reset complete');
      await this.fetchStats();
      await this.fetchPdfIndexStats(); // reflect the wiped index immediately
      this.notify();
      return true;
    }
    return false;
  }

  /** Compact the databank (VACUUM) to reclaim free-list pages, then refresh
   *  stats so the smaller size + zero reclaimable show immediately. Returns the
   *  before/after/reclaimed byte counts, or null on failure. */
  async optimizeDatabase(): Promise<{ before_bytes: number; after_bytes: number; reclaimed_bytes: number } | null> {
    const res = await this.apiFetch<{ before_bytes: number; after_bytes: number; reclaimed_bytes: number }>(
      '/api/databank/optimize', { method: 'POST' });
    if (res) {
      log.scan.log(`Database optimized: ${(res.reclaimed_bytes / 1048576).toFixed(0)} MB reclaimed`);
      await this.fetchStats();
      this.notify();
    }
    return res;
  }

  async browse(path: string): Promise<void> {
    this._browsing = true;
    this.notify();
    const data = await this.apiFetch<BrowseResult>(`/api/databank/browse?path=${encodeURIComponent(path)}`);
    if (data) this._browseResult = data;
    this._browsing = false;
    this.notify();
  }

  /** File names in one library folder, without touching the Live-browse view
   *  state `browse()` owns. Used to find the sibling sections of a split
   *  `.asc` board. Starts from the index (authoritative in Electron, where the
   *  local scan is complete) and merges the backend's directory listing, which
   *  also sees files the index has not streamed in or indexed yet. */
  async listFolderNames(dirPath: string): Promise<string[]> {
    const prefix = dirPath ? `${dirPath}/` : '';
    const names = new Set<string>();
    for (const f of this._files) {
      if (!f.path.startsWith(prefix)) continue;
      if (f.path.indexOf('/', prefix.length) >= 0) continue;   // deeper than this folder
      names.add(f.filename);
    }
    if (hasBackend()) {
      const data = await this.apiFetch<BrowseResult>(
        `/api/databank/browse?path=${encodeURIComponent(dirPath)}`,
      );
      for (const e of data?.entries ?? []) {
        if (!e.is_dir) names.add(e.name);
      }
    }
    return [...names];
  }

  setBrowseMode(mode: 'database' | 'live') {
    this._browseMode = mode;
    try { localStorage.setItem('boardripper-library-browse-mode', mode); } catch { /* ignored */ }
    if (mode === 'live') this.browse('');
    this.notify();
  }

  // --- Local state ---

  setViewMode(mode: ViewMode) {
    this._viewMode = mode;
    this.notify();
  }

  /** Request the PDF-search tab to run a query (used by the context menu's
   *  "search in donors/PDFs"). Reactive: the request is part of the snapshot
   *  and notify() forces LibraryPanel to re-render and consume it — even when
   *  it is ALREADY on the search tab (so setViewMode would be a no-op). */
  requestPdfSearch(query: string, scope: 'all' | 'donor') {
    this.pendingPdfSearch = { query, scope };
    this._viewMode = 'search';
    this.notify();
  }

  /** Consume the pending request (called by LibraryPanel after it runs). */
  clearPendingPdfSearch() {
    if (this.pendingPdfSearch) {
      this.pendingPdfSearch = null;
      this.notify();
    }
  }

  setAutoPdf(v: boolean) {
    this._autoPdf = v;
    try { localStorage.setItem('boardripper-library-autopdf', v ? '1' : '0'); } catch { /* ignore */ }
    this.notify();
  }

  setVerboseScan(v: boolean) {
    this._verboseScan = v;
    try { localStorage.setItem('boardripper-library-verbose', v ? '1' : '0'); } catch { /* ignore */ }
    this.notify();
  }

  setShowPreviews(v: boolean) {
    this._showPreviews = v;
    try { localStorage.setItem('boardripper-library-previews', v ? '1' : '0'); } catch { /* ignore */ }
    this.notify();
  }

  // --- History ---

  addToHistory(file: DatabankFile) {
    // Remove any existing entry for the same path (move to top)
    this._recentItems = this._recentItems.filter(r => r.path !== file.path);
    this._recentItems.unshift({
      fileName: file.filename,
      fileType: file.file_type,
      path: file.path,
      openedAt: Date.now(),
      fileId: file.id,
    });
    this._recentItems = this._trimHistoryRespectingFavorites(this._recentItems);
    try { localStorage.setItem('boardripper-history', JSON.stringify(this._recentItems)); } catch { /* ignore */ }
    this.notify();
  }

  /** The historyDepth cap applies only to non-favorite entries — pinned
   *  items are explicit user intent and shouldn't silently fall off. Returns
   *  a new array preserving original order, with non-favorites trimmed. */
  private _trimHistoryRespectingFavorites(items: RecentItem[]): RecentItem[] {
    let nonFavCount = 0;
    const out: RecentItem[] = [];
    for (const item of items) {
      if (this._favoritePaths.has(item.path)) {
        out.push(item);
        continue;
      }
      if (nonFavCount >= this._historyDepth) continue;
      out.push(item);
      nonFavCount++;
    }
    return out;
  }

  clearHistory() {
    this._recentItems = [];
    try { localStorage.removeItem('boardripper-history'); } catch { /* ignore */ }
    this.notify();
  }

  setHistoryDepth(n: number) {
    this._historyDepth = Math.min(100, Math.max(1, n));
    const trimmed = this._trimHistoryRespectingFavorites(this._recentItems);
    if (trimmed.length !== this._recentItems.length) {
      this._recentItems = trimmed;
      try { localStorage.setItem('boardripper-history', JSON.stringify(this._recentItems)); } catch { /* ignore */ }
    }
    try { localStorage.setItem('boardripper-history-depth', String(this._historyDepth)); } catch { /* ignore */ }
    this.notify();
  }

  /** Select a file and load its details. The previous file's details stay up
   *  until the answer is in, so the pane does not blink out between clicks. */
  selectFile(id: number | null) {
    this._selectedFileId = id;
    if (id === null) this._selectedFileDetail = null;
    this.notify();
    if (id !== null) void this.fetchFileDetail(id);
  }

  /** Fetch a file's ArrayBuffer from the backend for opening in the viewer.
   *  Surfaces a "Downloading" phase on the load-progress overlay for BOARD
   *  fetches with byte-level progress driven by Content-Length. PDF /
   *  other file types skip the overlay entirely: linked-PDF auto-load
   *  fires this method right after a board fetch completes, and the
   *  earlier blanket `start()` call was overwriting the in-flight board
   *  load state (board "Building scene" phase) with the PDF's
   *  "Downloading" phase — boardStore.loadFile is the only path that
   *  eventually calls finish(), so PDFs left the overlay open until the
   *  watchdog fired 30 s later. */
  async fetchFileBuffer(file: DatabankFile, opts?: { quiet?: boolean }): Promise<File> {
    const f = await this._readLibraryFile(file, opts);
    this._rowOf.set(f, file);
    return f;
  }
  private _rowOf = new WeakMap<File, DatabankFile>();
  /** The library row a File was read from, as it was then. */
  rowOf(f: File | undefined): DatabankFile | undefined { return f && this._rowOf.get(f); }

  private async _readLibraryFile(file: DatabankFile, opts?: { quiet?: boolean }): Promise<File> {
    // `quiet` is for the extra reads that belong to a load already being
    // tracked — the sibling sections of a split .asc board. start() clears
    // the overlay's log, so letting them track would blank the board's own
    // progress and leave it attributed to the last sibling read.
    const trackProgress = file.file_type === 'board' && !opts?.quiet;
    if (trackProgress) {
      loadProgressStore.start(file.filename, file.size);
      loadProgressStore.setPhase(t('load.phase.downloading', 'Downloading'), hasBackend()
        ? t('load.phase.downloadingServer', 'From the library server ({size} MB)', { size: (file.size / 1024 / 1024).toFixed(2) })
        : t('load.phase.downloadingDesktop', 'Reading from the local library folder'));
    }
    if (this.folderMode) {
      if (trackProgress) loadProgressStore.setPhase(t('load.phase.reading', 'Reading'), t('load.phase.readingFolder', 'Local folder “{folder}”', { folder: this._folderState.kind === 'none' ? '' : this._folderState.rootName }));
      // A reload keeps the index but not the access, and which kind of
      // access is missing depends on how the folder arrived:
      //
      //   handle (picker) — the handle is still in IndexedDB, only the grant
      //     was revoked when the last tab closed. requestPermission brings it
      //     back, and it needs a user gesture — which this click is.
      //   input (webkitdirectory) — a `File` cannot be revived and there is
      //     no handle to ask about, so the folder must be chosen again. Also
      //     a gesture, so the picker can open right here.
      //
      // Either way the user clicked a board and gets that board; ids are a
      // hash of the path, so the row survives the rescan that follows.
      if (!folderLibrary.readable) {
        if (folderLibrary.canReconnect) await this.reconnectFolderLibrary();
        else if (this._folderRepick) await this._folderRepick();
      }
      const local = await folderLibrary.getFile(file);
      if (trackProgress) loadProgressStore.pushLog(`Read ${local.size.toLocaleString()} bytes from the local folder`);
      return local;
    }
    if (!hasBackend()) {
      const result = await window.electronAPI!.readLibraryFile(file.path);
      if (trackProgress) loadProgressStore.pushLog(`Read ${result.buffer.byteLength.toLocaleString()} bytes from Electron`);
      return new File([result.buffer], result.name, { lastModified: result.lastModified });
    }
    const res = await fetchWithCloudRetry(
      `/api/files/path/${encodeURIComponent(file.path)}`,
      undefined,
      {
        label: file.filename,
        onRetry: (attempt) => {
          // First retry only — subsequent waits are implied. The toast
          // self-dismisses after a few seconds so the user doesn't get
          // a stack of them on long retries.
          if (attempt === 2) {
            boardStore.addToast(t('toast.library.cloudDownloading', 'Downloading "{file}" from cloud storage…', { file: file.filename }), 'info');
          }
        },
      },
    );
    if (!res.ok) {
      if (res.status === 503) {
        const { code, message } = await readCloudError(res);
        boardStore.addToast(formatCloudErrorToast(file.filename, code, message), 'error');
        if (trackProgress) loadProgressStore.abort(`HTTP 503${code ? ` (${code})` : ''}`);
        throw new Error(`HTTP 503${code ? ` (${code})` : ''}`);
      }
      if (trackProgress) loadProgressStore.abort(`HTTP ${res.status}`);
      throw new Error(`HTTP ${res.status}`);
    }
    // Stream the response so the overlay shows download progress.
    // Falls back to res.arrayBuffer() when the body isn't a ReadableStream
    // (Safari < 14.1, some service-worker shims) — same result, no progress.
    const total = Number(res.headers.get('Content-Length')) || file.size || 0;
    let buffer: ArrayBuffer;
    if (res.body && total > 0) {
      const reader = res.body.getReader();
      const chunks: Uint8Array[] = [];
      let received = 0;
      let lastPushed = 0;
      // eslint-disable-next-line no-constant-condition
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          chunks.push(value);
          received += value.byteLength;
          // Throttle store updates to every ~64 KiB so we don't notify
          // on every TCP packet on fast LANs.
          if (trackProgress && (received - lastPushed > 64 * 1024 || received === total)) {
            lastPushed = received;
            const pct = total > 0 ? Math.round((received / total) * 100) : 0;
            loadProgressStore.setPhaseDetail(`${(received / 1024 / 1024).toFixed(2)} / ${(total / 1024 / 1024).toFixed(2)} MB (${pct}%)`);
          }
        }
      }
      const merged = new Uint8Array(received);
      let off = 0;
      for (const c of chunks) { merged.set(c, off); off += c.byteLength; }
      buffer = merged.buffer;
    } else {
      buffer = await res.arrayBuffer();
    }
    if (trackProgress) loadProgressStore.pushLog(`Downloaded ${buffer.byteLength.toLocaleString()} bytes`);
    return new File([buffer], file.filename, { lastModified: file.mod_time * 1000 });
  }

  // ── Electron-mode methods ──

  /** Initialize Electron mode: load persisted library path */
  async initElectron(): Promise<void> {
    if (!isElectron()) return;
    this._electronMode = true;
    this._libraryPath = await window.electronAPI!.getLibraryPath();
    this.notify();
    if (this._libraryPath) {
      await this._electronScan();
    }
  }

  /** Open native folder picker and set the library folder */
  async selectLibraryFolder(): Promise<string | null> {
    if (!isElectron()) return null;
    const folderPath = await window.electronAPI!.selectLibraryFolder();
    if (folderPath) {
      this._libraryPath = folderPath;
      this.notify();
      if (hasBackend()) {
        // Backend sidecar running: tell it the new root (mirrors the web/NAS
        // setLibraryDir flow) and let it do the real scan.
        await this.setLibraryDir(folderPath);
        await this.triggerFileScan();
      } else {
        await this._electronScan();
      }
    }
    return folderPath;
  }

  // ── Docker/web config methods ──

  /** Load config from backend — picks up library_dir and effective scan root */
  async loadConfig(): Promise<void> {
    if (!hasBackend()) return;
    const cfg = await this.apiFetch<Record<string, string>>('/api/config');
    if (cfg) {
      // Use explicit library_dir config, or the effective _scan_root from env/fallback
      this._libraryPath = cfg.library_dir || cfg._scan_root || null;
      this.notify();
    }
  }

  /** Set the library folder path on the backend (Docker mode) */
  async setLibraryDir(dir: string): Promise<boolean> {
    if (!hasBackend()) return false;
    const res = await this.apiFetch<{ status: string }>('/api/config', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ key: 'library_dir', value: dir }),
    });
    if (res) {
      this._libraryPath = dir || null;
      this.notify();
      return true;
    }
    return false;
  }

  /** Scan the library folder via Electron IPC */
  private async _electronScan(): Promise<void> {
    if (!isElectron()) return;
    const result = await window.electronAPI!.scanLibrary();
    if (result.error) {
      log.scan.warn('Electron scan error:', result.error);
      return;
    }
    this._setFiles(result.files, { complete: true, signature: null });
    this._folderTree = result.tree;
    this._scanStatus = {
      running: false, scanned: result.files.length, total: result.files.length,
      added: result.files.length, updated: 0, deleted: 0, errors: 0,
      duration_ms: result.duration_ms,
    };
    this.notify();
  }

  // ── Local-folder library (lite / offline builds) ──
  //
  // A third producer for _files, after the Go backend and Electron IPC.
  // Everything downstream — the Library panel, the Board#/Folders trees,
  // open-by-id, the IndexedDB board cache — is source-agnostic and reused
  // unchanged; these methods only fill the same fields _electronScan does.

  /** Register the "choose the folder again" gesture (see `_folderRepick`). */
  setFolderRepickHandler(fn: (() => Promise<boolean>) | null): void {
    this._folderRepick = fn;
  }

  /** How this browser can hand over a folder: Chromium's directory picker,
   *  a `webkitdirectory` input, or not at all. */
  get folderPickMode() { return folderPickMode(); }

  /** True where a local folder makes sense: the backend-free browser builds.
   *  Electron has its own native picker and the Docker build has the Go
   *  scanner, so neither offers this. */
  get folderLibrarySupported(): boolean {
    return !hasBackend() && !isElectron() && folderPickMode() !== 'none';
  }

  private _applyFolderScan(scan: FolderScan, opts: { complete?: boolean } = {}): void {
    this._setFiles(scan.files, { complete: opts.complete ?? true, signature: null });
    this._folderTree = scan.tree;
    this._folderState = folderLibrary.state;
    this._libraryPath = scan.rootName;
    const boards = scan.files.reduce((n, f) => n + (f.file_type === 'board' ? 1 : 0), 0);
    this._stats = {
      boards,
      pdfs: scan.files.length - boards,
      bindings: 0,
      db_size_bytes: 0,
      last_file_scan_at: Math.floor(Date.now() / 1000),
    };
    this._scanStatus = {
      running: false, scanned: scan.files.length, total: scan.files.length,
      added: scan.files.length, updated: 0, deleted: 0, errors: 0,
      duration_ms: scan.durationMs,
    };
    this.notify();
  }

  private _folderProgress = (p: ScanProgress): void => {
    this._scanStatus = {
      running: true, scanned: p.scanned, total: 0, added: p.matched,
      updated: 0, deleted: 0, errors: 0, duration_ms: 0,
      phase: 'Scanning folder', last_file: p.current,
    };
    this.notify();
  };

  /** Hand over a folder. Chromium opens the directory picker; every other
   *  browser needs the `webkitdirectory` input, which only the UI can open —
   *  callers check `folderPickMode` and route to `adoptFolderFiles`.
   *  Must run inside a user gesture. */
  async pickLibraryFolder(): Promise<PickResult> {
    if (folderPickMode() !== 'handle') return { ok: false, reason: 'unsupported' };
    const res = await folderLibrary.pickDirectory(this._folderProgress);
    if (!res.ok) { this._scanStatus = null; this.notify(); return res; }
    this._applyFolderScan(res.scan);
    return res;
  }

  /** The `webkitdirectory` path: adopt the FileList the input produced. */
  async adoptFolderFiles(list: FileList | File[]): Promise<boolean> {
    const scan = await folderLibrary.adoptFileList(list, this._folderProgress);
    if (!scan) { this._scanStatus = null; this.notify(); return false; }
    this._applyFolderScan(scan);
    return true;
  }

  /** A folder dropped on the window becomes the library. The caller must
   *  have captured it synchronously in the drop handler
   *  (`captureDroppedFolder`) — `DataTransferItem`s do not survive an await. */
  async adoptDroppedFolder(captured: CapturedDrop): Promise<boolean> {
    const scan = await folderLibrary.adoptDrop(captured, this._folderProgress);
    if (!scan) { this._scanStatus = null; this.notify(); return false; }
    this._applyFolderScan(scan);
    return true;
  }

  /** Re-walk the same folder (Chromium only — an input-mode library has no
   *  live handle and has to be re-picked). */
  async rescanFolderLibrary(): Promise<boolean> {
    const scan = await folderLibrary.rescan(this._folderProgress);
    if (!scan) { this.notify(); return false; }
    this._applyFolderScan(scan);
    return true;
  }

  /** Chromium: re-grant read permission to a folder whose handle survived
   *  the reload, then rescan. Must run inside a user gesture. */
  async reconnectFolderLibrary(): Promise<boolean> {
    const scan = await folderLibrary.reconnect(this._folderProgress);
    if (!scan) { this.notify(); return false; }   // callers report; see below
    this._applyFolderScan(scan);
    return true;
  }

  /** Restore the persisted index at boot. Silent: it never prompts, so a
   *  browser that dropped the permission lands in `detached` — the library
   *  lists, and opening a file asks for the folder. */
  async restoreFolderLibrary(): Promise<boolean> {
    if (!this.folderLibrarySupported) return false;
    try {
      const scan = await folderLibrary.restore({
        onIndex: (stored) => this._applyFolderScan(stored),
        onProgress: this._folderProgress,
      });
      if (!scan) return false;
      this._applyFolderScan(scan);
      return true;
    } catch (err) {
      log.scan.warn('folder library: restore failed:', err);
      return false;
    }
  }

  /** Forget the folder entirely — index, handle and all. */
  async forgetFolderLibrary(): Promise<void> {
    await folderLibrary.forget();
    this._folderState = folderLibrary.state;
    this._setFiles([], { complete: true, signature: null });
    this._folderTree = null;
    this._scanStatus = null;
    this._stats = null;
    this._libraryPath = null;
    this.notify();
  }
}

export const databankStore = new DatabankStore();

// Expose for integration tests (Playwright) — DEV builds only, eliminated
// by Vite's tree-shaking in production.
if (typeof window !== 'undefined' && import.meta.env.DEV) {
  (window as { __databankStore?: typeof databankStore }).__databankStore = databankStore;
}
