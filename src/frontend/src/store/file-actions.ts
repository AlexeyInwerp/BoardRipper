import { boardStore } from './board-store';
import { boardEditStore } from './board-edit-store';
import { pdfStore } from './pdf-store';
import { databankStore, type DatabankFile } from './databank-store';
import { ensurePdfPanel, ensureBoardPanel } from './dockview-api';
import { loadBoardWithAscSiblings } from './asc-open';
import { log } from './log-store';
import { boardCache } from './board-cache';
import { folderLibrary } from './folder-library';
import { pinDisplayId } from '../parsers/types';
import { hasHttpBackend } from './build-mode';
import { lookupBoards, type BoardLookup, type LookupQuery } from './board-lookup';
import { requestGlobalSearch } from './global-search-bus';
import { t } from '../i18n';

/**
 * Open a local-folder file from what is already in the browser, without
 * touching the folder.
 *
 * This is what keeps a backend-free library from asking for the folder on
 * every run. The parsed-board cache and the PDF byte cache are keyed on
 * `name:size:lastModified`, and the folder index carries all three — so a
 * board opened once reopens for good, even when the folder itself is out of
 * reach (Safari and the iPad cannot persist a directory handle at all, and
 * Chromium drops the grant when the last tab closes).
 *
 * Only used while the folder is NOT readable: with access in hand, reading
 * the file is cheap and cannot serve a stale copy.
 */
export async function openFolderFileFromCache(file: DatabankFile): Promise<boolean> {
  if (!databankStore.folderMode || folderLibrary.readable) return false;
  const ms = file.mod_time_ms ?? file.mod_time * 1000;

  if (file.file_type === 'board') {
    if (file.edited_copy && await boardEditStore.openByStamp(file.edited_copy, file)) return true;
    const opened = await boardStore.loadFromCache(file.filename, file.size, ms);
    if (!opened) return false;
    const tabId = boardStore.activeTabId;
    if (tabId != null) ensureBoardPanel(tabId, boardStore.activeTab?.fileName ?? file.filename);
    log.ui.log(`opened "${file.filename}" from the board cache — the folder was not needed`);
    return true;
  }

  const bytes = await boardCache.getPdfBytes(file.filename, file.size, ms);
  if (!bytes) return false;
  await openPdfFiles([new File([bytes], file.filename, { lastModified: ms })]);
  log.ui.log(`opened "${file.filename}" from the PDF cache — the folder was not needed`);
  return true;
}

/**
 * Start a PDF open's visible state: its panel (unless `panel: false`, for
 * background auto-loads that must not take focus) and its load phase, so the
 * user sees the file and what is happening from the click on — before the
 * download, the read and the parse, which used to show nothing at all
 * (PDF performance review 2026-10-03, section 4). A file already open shows
 * no indicator. Returns a function that records a failure.
 */
export function beginPdfOpen(
  name: string,
  opts: { panel?: boolean; downloading?: boolean } = {},
): (err: unknown) => void {
  const already = pdfStore.hasDocument(name);
  if (!already) pdfStore.setLoadPhase(name, opts.downloading ? 'downloading' : 'reading');
  if (opts.panel !== false) ensurePdfPanel(name);
  return (err: unknown) => {
    if (!pdfStore.hasDocument(name)) {
      pdfStore.setLoadPhase(name, 'failed', err instanceof Error ? err.message : String(err));
    }
  };
}

/**
 * Open one or more PDF files: register, auto-bind, load into pdf.js, create panels.
 * Shared by Toolbar, App (drag-drop), and LibraryPanel to avoid duplicated logic.
 *
 * @param files   - PDF File objects to open
 * @param options - Optional: activeTabId to bind last PDF to, bindAll to bind each individually
 */
export async function openPdfFiles(
  files: (File | { name: string; arrayBuffer(): Promise<ArrayBuffer> })[],
  options?: {
    activeTabId?: number | null;
    /** If true, bind each PDF to activeTabId (used for explicit user action) */
    bindLastToActive?: boolean;
  },
): Promise<void> {
  if (files.length === 0) return;

  const { activeTabId = boardStore.activeTabId, bindLastToActive = true } = options ?? {};

  // Register and auto-bind all PDFs
  for (const file of files) {
    boardStore.addPdf(file as File);
    boardStore.autoBindPdf(file.name);
  }

  // Explicitly bind the last PDF to the active tab (user intent)
  const lastFile = files[files.length - 1];
  if (bindLastToActive && activeTabId !== null && activeTabId !== undefined) {
    boardStore.addPdfBinding(activeTabId, lastFile.name);
  }

  // Panels first, so every file shows its load state from the start.
  const fail = new Map(files.map(f => [f.name, beginPdfOpen(f.name)] as const));

  // Load each PDF
  for (const file of files) {
    try {
      await pdfStore.loadFile(file as File);
      ensurePdfPanel(file.name);
    } catch (err) {
      log.ui.error(`Failed to load PDF ${file.name}:`, err);
      fail.get(file.name)?.(err);
    }
  }

  // Activate the last PDF's panel
  try {
    pdfStore.switchTo(lastFile.name);
    ensurePdfPanel(lastFile.name);
  } catch (err) {
    log.ui.error(`Failed to activate PDF ${lastFile.name}:`, err);
  }
}

/** Open the PDFs linked to a library board (`auto_open`) beside it, and leave
 *  the board in front: "open the board" also brings its schematic. */
export async function openBoundPdfs(fileId: number, tabId: number | null): Promise<void> {
  const detail = await databankStore.fetchFileDetail(fileId);
  for (const binding of detail?.bindings ?? []) {
    if (!binding.auto_open) continue;
    try {
      const pdfFile =
        databankStore.fileById(binding.pdf_file_id) ??
        (await databankStore.fetchFileRows([binding.pdf_file_id]))[0];
      if (!pdfFile) continue;
      const failed = beginPdfOpen(pdfFile.filename, { panel: false, downloading: true });
      try {
        const pdfObj = await databankStore.fetchFileBuffer(pdfFile);
        boardStore.addPdf(pdfObj);
        if (tabId != null) boardStore.addPdfBinding(tabId, pdfObj.name);
        await pdfStore.loadFile(pdfObj, pdfFile.id);
        ensurePdfPanel(pdfObj.name);
      } catch (err) {
        failed(err);
        throw err;
      }
    } catch (err) {
      log.ui.error('open_file: failed to load bound PDF:', err);
    }
  }
  // Re-activate the board panel so auto-loaded PDFs don't steal focus.
  const tab = tabId != null ? boardStore.getTab(tabId) : null;
  if (tab) ensureBoardPanel(tab.id, boardStore.tabTitle(tab));
}

/**
 * Load a library board, pulling in the rest of its `.asc` sections when it is
 * one file of a split Tebo-ICT delivery. Shared by the Library panel and the
 * MCP `open_file` tool so a click and a tool call open the same board.
 *
 * Announces a merge — quietly opening five files when one was clicked would
 * otherwise look like the app guessed at something.
 */
export async function loadLibraryBoard(file: DatabankFile, fileObj: File): Promise<void> {
  const dir = file.path.includes('/') ? file.path.slice(0, file.path.lastIndexOf('/')) : '';
  await loadBoardWithAscSiblings(fileObj, {
    siblingNames: () => databankStore.listFolderNames(dir),
    read: async (name) => {
      const path = dir ? `${dir}/${name}` : name;
      // A sibling need not be indexed — the folder listing sees files the
      // scanner skipped — so synthesise a row when the index has none.
      const row =
        databankStore.fileByPath(path) ??
        ({ ...file, id: -1, path, filename: name, size: 0 } as DatabankFile);
      return databankStore.fetchFileBuffer(row, { quiet: true });
    },
  });
}

/** Open a library file (board or PDF) by its databank file id — the
 *  bridge-callable core of LibraryPanel.handleOpenFile, so the MCP `open_file`
 *  tool can bring a library file into the live view. Boards auto-load their
 *  bound (auto_open) schematic PDFs. Returns the opened file's name + type. */
export async function openLibraryFileById(
  fileId: number,
  page?: number,
): Promise<{ name: string; file_type: string }> {
  await databankStore.ensureLoaded();
  // ensureLoaded() no longer blocks on the full file stream, so a miss here
  // isn't authoritative — the row may just not have streamed in yet. Fetch it
  // directly (non-mutating, safe mid-stream) before giving up.
  const file =
    databankStore.fileById(fileId) ?? (await databankStore.fetchFileRows([fileId]))[0];
  if (!file) throw new Error(`file id ${fileId} not in the library index`);
  // A cached copy opens with no folder access at all — try that first.
  if (await openFolderFileFromCache(file)) {
    return { name: boardStore.activeTab?.fileName ?? file.filename, file_type: file.file_type };
  }
  // A library PDF's wait starts with the download: show it from there.
  const pdfFailed = file.file_type === 'pdf' ? beginPdfOpen(file.filename, { downloading: true }) : null;
  let fileObj: File;
  try {
    fileObj = await databankStore.fetchFileBuffer(file);
  } catch (err) {
    pdfFailed?.(err);
    throw err;
  }

  if (file.file_type === 'board') {
    await loadLibraryBoard(file, fileObj);
    const tabId = boardStore.activeTabId;
    // The tab's own name, not the clicked file's — a merged .asc board is
    // named after the board, and the panel title has to agree with it.
    if (tabId != null) ensureBoardPanel(tabId, boardStore.activeTab?.fileName ?? fileObj.name);
    await openBoundPdfs(file.id, tabId);
  } else {
    // PDF (or other) — open via the shared PDF path, then jump to a page.
    await openPdfFiles([fileObj]);
    if (page && page > 0) pdfStore.goToPage(page);
  }
  // Report the board that ended up open — merging a split .asc delivery names
  // the tab after the board, not after the section that was asked for.
  const opened = file.file_type === 'board' ? boardStore.activeTab?.fileName : undefined;
  return { name: opened ?? fileObj.name, file_type: file.file_type };
}

/** Fold case and `_`/`-`/whitespace differences so a URL-typed name
 *  matches the board's parsed spelling. Deep-link-local: nothing else in
 *  BoardRipper compares two net-name spellings. */
function normalizeKey(name: string): string {
  return name.trim().toUpperCase().replace(/[_\-\s]+/g, '_');
}

/** Resolve a requested name against the board's names. An unambiguous
 *  case/separator-insensitive match wins; a name matching more than one
 *  distinct spelling is an error, never "take the first". */
function resolveName(
  names: Iterable<string>,
  requested: string,
): { ok: true; name: string } | { ok: false; reason: 'not-found' } | { ok: false; reason: 'ambiguous'; candidates: string[] } {
  const target = normalizeKey(requested);
  const candidates: string[] = [];
  for (const name of names) if (normalizeKey(name) === target) candidates.push(name);
  if (candidates.length === 0) return { ok: false, reason: 'not-found' };
  if (candidates.length > 1) return { ok: false, reason: 'ambiguous', candidates };
  return { ok: true, name: candidates[0] };
}

/** The deep link's parameters, read off `location.search`. */
export interface DeepLink {
  /** Library id of the exact file (`?file=1482`). Wins over `board` and `q`. */
  file?: number;
  /** Exact board key: a board number in any spelling, an alias, a model code
   *  or a library folder (`?board=820-02016`). */
  board?: string;
  /** Free text: model data, a file name, a board number among other words
   *  (`?q=MacBook Pro A2338`). Tried when `board` is absent or finds nothing. */
  q?: string;
  /** The device's brand, a hint for `q` (`&brand=Apple`). */
  brand?: string;
  net?: string;
  part?: string;
  /** Pin name or number on `part`. */
  pin?: string;
  side?: 'top' | 'bottom';
}

export function parseDeepLink(search: string): DeepLink | null {
  const params = new URLSearchParams(search);
  const link: DeepLink = {};
  const file = params.get('file');
  if (file && /^\d+$/.test(file)) link.file = Number(file);
  const board = params.get('board')?.trim();
  if (board) link.board = board;
  const q = params.get('q')?.trim();
  if (q) link.q = q;
  if (link.file === undefined && !link.board && !link.q) return null;
  const brand = params.get('brand')?.trim(); if (brand) link.brand = brand;
  const net = params.get('net')?.trim(); if (net) link.net = net;
  const part = params.get('part')?.trim(); if (part) link.part = part;
  const pin = params.get('pin')?.trim(); if (pin) link.pin = pin;
  const side = params.get('side')?.trim().toLowerCase();
  if (side === 'top' || side === 'bottom') link.side = side;
  return link;
}

const DEEP_LINK_PARAMS = ['file', 'board', 'q', 'brand', 'net', 'part', 'pin', 'side'];

/** Drop the deep-link parameters from the address bar once they have been
 *  acted on, so a reload does not re-open and re-light. */
function consumeDeepLinkParams(): void {
  try {
    const url = new URL(window.location.href);
    for (const k of DEEP_LINK_PARAMS) url.searchParams.delete(k);
    window.history.replaceState(window.history.state, '', url.toString());
  } catch { /* a file:// page or a locked history: the parameters stay */ }
}

/**
 * Deep-link entry point for `/?board=<key>&net=<name>`, `/?q=<model data>`
 * and friends: opens a library board through the same path a Library click
 * uses (`openLibraryFileById` → `loadLibraryBoard`), then lights what the
 * link names through the store's ordinary methods — `highlightNet`,
 * `focusPart`, `selectPin`, the side switch — the ones the MCP drive-UI
 * tools call too.
 *
 * Which file a `board` or `q` means is the server's answer (`GET
 * /api/lookup`, `store/board-lookup.ts`): a board with several files opens
 * its first one and says so; a query that means more than one board, or
 * none, opens nothing and puts the query into the toolbar search, where the
 * candidates are listed. No-op without a backend (the lite build and the
 * desktop app's `file://` page have no library to resolve against) or when
 * none of `file` / `board` / `q` is given. Every failure is a toast naming
 * what was asked, never a blank screen.
 *
 * After rilya888/BoardRipper deae5977 (`board` + `net`); `file`, `part`,
 * `pin`, `side` added 2026-12-03 (docs/specs/2026-12-03-deep-link.md), the
 * lookup, first-file rule and `q` 2026-12-19
 * (docs/specs/2026-12-19-ticket-links-and-board-lookup.md).
 */
export async function openDeepLink(search: string): Promise<void> {
  const link = parseDeepLink(search);
  if (!link) return;
  if (!hasHttpBackend()) {
    log.ui.log(`deep link ignored: no library backend to resolve ${JSON.stringify(link)} against`);
    return;
  }
  consumeDeepLinkParams();
  const asked = link.file !== undefined ? String(link.file) : (link.board ?? link.q ?? '');
  const what = link.file !== undefined ? `file ${link.file}` : `"${asked}"`;
  // The same target as message params: `{kind, select, …}` names it in the toast.
  const target = { kind: link.file !== undefined ? 'file' : 'board', id: asked };

  let fileId: number;
  if (link.file !== undefined) {
    fileId = link.file;
  } else {
    // The exact key first, the free text second; the first that names one
    // file wins.
    const attempts: { term: string; query: LookupQuery }[] = [];
    if (link.board) attempts.push({ term: link.board, query: { board: link.board } });
    if (link.q) attempts.push({ term: link.q, query: { q: link.q, brand: link.brand } });
    let direct: BoardLookup['direct'] = null;
    let listed: { term: string; hits: number } | null = null;
    for (const a of attempts) {
      const found = await lookupBoards(a.query);
      if (found === null) {
        boardStore.addToast(t('toast.link.unreachable', 'Link: could not reach the library to resolve {kind, select, file {file {id}} other {board “{id}”}}.', target));
        return;
      }
      if (found.direct) { direct = found.direct; break; }
      const hits = found.boards.length + found.file_count;
      if (hits > 0 && !listed) listed = { term: a.term, hits };
    }
    if (!direct) {
      // More than one board, or none: the search lists what there is.
      const term = listed?.term ?? attempts[attempts.length - 1].term;
      requestGlobalSearch(term);
      boardStore.addToast(listed
        ? t('toast.link.pick', 'Link: “{id}” matches more than one board — pick one in the search.', { id: term })
        : t('toast.link.nothing', 'Link: nothing in the library matches “{id}”.', { id: term }),
        listed ? 'info' : 'error');
      log.ui.log(`deep link ${what}: ${listed ? `${listed.hits} candidates, search opened` : 'no match'}`);
      return;
    }
    fileId = direct.file.id;
    if (direct.of > 1) {
      const term = direct.board_number ?? asked;
      boardStore.addToast(
        t('toast.link.openedOneOf', 'Link: opened {file} — one of {n} files for {board}.', { file: direct.file.filename, n: direct.of, board: term }),
        'info',
        { label: /* i18n: button on a notice that one of several files was opened; lists the others */ t('toast.link.showAll', 'Show all'), run: () => requestGlobalSearch(term) },
        9000,
      );
    }
  }

  let opened: { name: string; file_type: string };
  try {
    opened = await openLibraryFileById(fileId);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    boardStore.addToast(t('toast.link.openFailed', 'Link: failed to open {kind, select, file {file {id}} other {board “{id}”}}: {error}', { ...target, error: msg }));
    return;
  }
  if (opened.file_type !== 'board') return;
  log.ui.log(`deep link opened ${what} as "${opened.name}"`);

  if (link.side) {
    if (link.side === 'bottom') boardStore.selectBottom(); else boardStore.selectTop();
  }
  if (!link.net && !link.part) return;

  const board = boardStore.activeTab?.board;
  if (!board) {
    boardStore.addToast(t('toast.link.noBoardData', 'Link: {kind, select, file {file {id}} other {board “{id}”}} opened as “{file}” but has no board data to light.', { ...target, file: opened.name }));
    return;
  }

  if (link.part) {
    const r = resolveName(board.parts.map(p => p.name), link.part);
    if (!r.ok) {
      boardStore.addToast(r.reason === 'ambiguous'
        ? t('toast.link.partAmbiguous', 'Link: part “{part}” is ambiguous on {file} — matches {candidates}.', { part: link.part, file: opened.name, candidates: r.candidates.join(', ') })
        : t('toast.link.partMissing', 'Link: part “{part}” not found on {file}.', { part: link.part, file: opened.name }));
    } else {
      const partIndex = board.parts.findIndex(p => p.name === r.name);
      const part = board.parts[partIndex];
      let pinIndex = -1;
      if (link.pin) {
        const want = normalizeKey(link.pin);
        pinIndex = part.pins.findIndex((pin, i) => normalizeKey(pinDisplayId(pin, i)) === want || normalizeKey(pin.number ?? '') === want);
        if (pinIndex < 0) boardStore.addToast(t('toast.link.pinMissing', 'Link: pin “{pin}” not found on {part}.', { pin: link.pin, part: part.name }));
      }
      if (pinIndex >= 0) {
        boardStore.focusPart(part.name, { cause: 'lookup' });
        boardStore.selectPin(partIndex, pinIndex, { cause: 'lookup' });
      } else {
        boardStore.focusPart(part.name, { cause: 'lookup' });
      }
      if (!link.net) return;
    }
  }

  if (link.net) {
    const r = resolveName(board.nets.keys(), link.net);
    if (!r.ok) {
      boardStore.addToast(r.reason === 'ambiguous'
        ? t('toast.link.netAmbiguous', 'Link: net “{net}” is ambiguous on {file} — matches {candidates}.', { net: link.net, file: opened.name, candidates: r.candidates.join(', ') })
        : t('toast.link.netMissing', 'Link: net “{net}” not found on {file}.', { net: link.net, file: opened.name }));
      return;
    }
    if (link.part) boardStore.highlightNet(r.name, { cause: 'lookup' });
    else boardStore.focusNet(r.name, { cause: 'lookup' });
  }
}
