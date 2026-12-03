import * as pdfjsLib from 'pdfjs-dist';
import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist/types/src/pdf';
import type { TextItem } from 'pdfjs-dist/types/src/display/api';
import { boardCache } from './board-cache';
import type { PDFDict as PDFDictT, PDFRef as PDFRefT } from 'pdf-lib';
import { Emitter } from './emitter';
import { t, msg, type MessageRef } from '../i18n';
import { PdfLinks } from './pdf-links';
import { log } from './log-store';
import { ensureIndexed, pdfIndexClient } from '../pdf/pdf-index-client';
import { scoreLookupCandidates, type LookupCandidate, type LookupContextHit } from './pdf-lookup-score';
import { isOfflineBuild } from './build-mode';
import { navHistoryStore } from './nav-history-store';
import { renderSettingsStore } from './render-settings';
import type { PdfPlace, PdfMatchRef } from './nav-history';

// ES2025 shims that pdf.js calls on the main thread live in src/polyfills.ts
// (imported first in main.tsx); the worker's copies are in the patch.

// Configure pdf.js worker.
// In Electron (file:// protocol), try dynamic import first (sets globalThis.pdfjsWorker
// for main-thread execution). If that fails, fall back to workerSrc with file:// URL.
// In normal web mode, use workerSrc for a real Web Worker.
//
// NOTE — we deliberately use the *unminified* `pdf.worker.mjs` (not `.min.mjs`)
// because BoardRipper patches the worker to support a parse-time watermark
// filter (`src/frontend/patches/pdfjs-dist+<version>.patch`, applied via the
// `postinstall` script). The patch targets readable source. Vite still minifies
// the worker chunk for production. See `src/frontend/patches/README.md`.
const _workerUrl = new URL(
  'pdfjs-dist/build/pdf.worker.mjs',
  import.meta.url,
).toString();

// CMap + standard-font assets shipped with pdfjs-dist. Required when a PDF
// references a CJK / vendor CMap or relies on the standard 14 PDF fonts —
// without these, pdf.js's font loader fails with "Ensure that the cMapUrl
// and cMapPacked API parameters are provided", and the resulting glyphs
// arrive at the operator stream with no `.unicode`, so BoardRipper's
// watermark filter (which matches on reconstructed glyph strings) can't
// see them. cmaps in pdfjs-dist are pre-packed .bcmap files.
//
// They are served at `<base>/pdfjs/{cmaps,standard_fonts,wasm}/` by the
// `pdfjsAssets` plugin in vite.config.ts (dev middleware + emitted into every
// build). The URLs must be ABSOLUTE: with `useWorkerFetch` the worker fetches
// them itself, and a relative URL would resolve against the worker script in
// `assets/`. Before 2026-09 they were derived from the worker asset's hashed
// name and resolved to nothing in every production build. The offline single
// file ships no directory (see the plugin) and keeps pdf.js's own fallbacks.
const _pdfjsBase = isOfflineBuild() ? null : new URL(import.meta.env.BASE_URL + 'pdfjs/', document.baseURI).href;
const _getDocOpts = _pdfjsBase
  ? {
      cMapUrl: _pdfjsBase + 'cmaps/',
      cMapPacked: true,
      standardFontDataUrl: _pdfjsBase + 'standard_fonts/',
      // Switches on OpenJPEG (JPX images), the jbig2 wasm decoder and qcms
      // (ICC colour). Without it pdf.js throws on JPX and skips ICC.
      wasmUrl: _pdfjsBase + 'wasm/',
    }
  : {};

/** Parse-time options a document is opened with — global render settings,
 *  read at open time. A document remembers the values it was parsed under
 *  (`parsedWith`) so the filter menu can offer a reload when they change. */
interface PdfParseOptions { prune: boolean; stripImages: boolean }
function currentParseOptions(): PdfParseOptions {
  const g = renderSettingsStore.globalSettings;
  return { prune: g.pdfPruneInvisible !== false, stripImages: g.pdfStripWatermarkImages === true };
}
/** getDocument() options: the asset URLs plus the patched worker's
 *  `brPruneInvisible` switch (see patches/README.md). Cast because the
 *  option is ours, not part of pdf.js's typed parameters. */
function docOpts(prune: boolean): object {
  return { ..._getDocOpts, brPruneInvisible: prune };
}

let _workerReady: Promise<void> = Promise.resolve();
// The dynamic import below makes Vite emit a SECOND, minified copy of the
// worker as a lazy chunk (1.19 MB) next to the `new URL()` asset above — dead
// weight on http(s), where only the asset is ever fetched, and precached by
// the lite service worker on top. The lite build can never run from file://
// (that is what the `offline` mode is for), so the branch is compiled out
// there; Electron and the offline single file still need it.
if (import.meta.env.MODE !== 'lite' && window.location.protocol === 'file:') {
  _workerReady = import('pdfjs-dist/build/pdf.worker.mjs').then(() => {
    log.pdf.log('pdf.js worker loaded via dynamic import (main-thread mode)');
  }).catch((err) => {
    log.pdf.warn('pdf.js worker dynamic import failed, setting workerSrc fallback:', err);
    pdfjsLib.GlobalWorkerOptions.workerSrc = _workerUrl;
  });
} else {
  pdfjsLib.GlobalWorkerOptions.workerSrc = _workerUrl;
}

export interface PdfTextItem {
  str: string;
  transform: number[];
  width: number;
  height: number;
  fontName: string;
}

/** Extract font size from a PDF text transform matrix */
export function pdfFontSize(t: number[]): number {
  return Math.sqrt(t[2] * t[2] + t[3] * t[3]);
}

export interface PdfTextMatch {
  pageIndex: number;   // 0-based
  itemIndex: number;
  charStart: number;
  charEnd: number;
  item: PdfTextItem;
}

/** A merged text line — adjacent items concatenated for cross-item search */
interface MergedLine {
  text: string;
  /** For each character in `text`, which original item index produced it */
  charToItem: number[];
  /** For each character in `text`, offset within that item's str */
  charToOffset: number[];
  /** Dense text — same as `text` but with no synthetic gap-spaces inserted
   *  between items. Lets whitespace-free identifier searches like
   *  "-PWRSW_EC" match even when pdf.js splits the glyph run across items
   *  with wide reported gaps (e.g. "-" as its own item with an under-
   *  reported width). `denseCharToItem` / `denseCharToOffset` map back to
   *  the original items just like the whitespace-preserving maps. */
  denseText: string;
  denseCharToItem: number[];
  denseCharToOffset: number[];
  /** The item indices in this line (in order) */
  itemIndices: number[];
  /** Average Y position of the line (for multi-term spatial search) */
  y: number;
  /** X position of line start */
  x: number;
  /** Average font size */
  fontSize: number;
}

/**
 * Merge adjacent PdfTextItems into logical lines for cross-item search.
 * Items on the same row (similar Y within font-size tolerance) are concatenated.
 * A space is inserted between items that have a horizontal gap.
 */
function mergeItemsIntoLines(items: PdfTextItem[]): MergedLine[] {
  if (items.length === 0) return [];

  // Build indexed items with spatial info
  const indexed = items.map((item, idx) => {
    const fs = pdfFontSize(item.transform);
    return { item, idx, x: item.transform[4], y: item.transform[5], fontSize: fs || 10 };
  });

  // Sort by Y descending (PDF coords: top of page = high Y), then X ascending
  indexed.sort((a, b) => {
    const yDiff = b.y - a.y;
    if (Math.abs(yDiff) > Math.min(a.fontSize, b.fontSize) * 0.3) return yDiff;
    return a.x - b.x;
  });

  const lines: MergedLine[] = [];
  let lineItems = [indexed[0]];

  for (let i = 1; i < indexed.length; i++) {
    const cur = indexed[i];
    const prev = lineItems[lineItems.length - 1];
    const yTol = Math.min(cur.fontSize, prev.fontSize) * 0.5;

    if (Math.abs(cur.y - prev.y) <= yTol) {
      lineItems.push(cur);
    } else {
      lines.push(buildLine(lineItems));
      lineItems = [cur];
    }
  }
  lines.push(buildLine(lineItems));
  return lines;
}

/** Memoized merged-lines accessor keyed off the page's items-array REFERENCE.
 *  `textPages[pageIndex]` arrays are immutable once extracted, so the merged
 *  result is stable and safe to cache. Search/count/navigate re-run this for
 *  every page on every query; without memoization each is an O(n log n) sort +
 *  dense-map rebuild. The WeakMap key is the items array itself: when a page is
 *  re-extracted its array is replaced (new reference) so this misses and
 *  recomputes, and a dropped page array is collected together with its cached
 *  lines (no leak). */
const _mergedLineCache = new WeakMap<PdfTextItem[], MergedLine[]>();
function getMergedLines(items: PdfTextItem[]): MergedLine[] {
  let cached = _mergedLineCache.get(items);
  if (!cached) {
    cached = mergeItemsIntoLines(items);
    _mergedLineCache.set(items, cached);
  }
  return cached;
}

function buildLine(lineItems: { item: PdfTextItem; idx: number; x: number; y: number; fontSize: number }[]): MergedLine {
  // Sort by X within line
  lineItems.sort((a, b) => a.x - b.x);

  let text = '';
  const charToItem: number[] = [];
  const charToOffset: number[] = [];
  let denseText = '';
  const denseCharToItem: number[] = [];
  const denseCharToOffset: number[] = [];
  const itemIndices: number[] = [];
  let totalY = 0;
  let totalFontSize = 0;

  for (let i = 0; i < lineItems.length; i++) {
    const li = lineItems[i];
    itemIndices.push(li.idx);
    totalY += li.y;
    totalFontSize += li.fontSize;

    // Insert space between items if there's a horizontal gap
    if (i > 0) {
      const prevLi = lineItems[i - 1];
      const prevEnd = prevLi.x + prevLi.item.width;
      const gap = li.x - prevEnd;
      if (gap > li.fontSize * 0.15) {
        // Significant gap — insert space in the whitespace-preserving text
        // but NOT in the dense text, so identifier searches like "-PWRSW_EC"
        // still match when pdf.js splits the glyph run.
        text += ' ';
        charToItem.push(-1); // space doesn't belong to any item
        charToOffset.push(-1);
      }
    }

    for (let c = 0; c < li.item.str.length; c++) {
      text += li.item.str[c];
      charToItem.push(li.idx);
      charToOffset.push(c);
      denseText += li.item.str[c];
      denseCharToItem.push(li.idx);
      denseCharToOffset.push(c);
    }
  }

  return {
    text,
    charToItem,
    charToOffset,
    denseText,
    denseCharToItem,
    denseCharToOffset,
    itemIndices,
    y: totalY / lineItems.length,
    x: lineItems[0].x,
    fontSize: totalFontSize / lineItems.length,
  };
}

export interface PdfBookmark {
  id: string;
  page: number;    // 1-based
  zoom: number;
  panX: number;
  panY: number;
  label: string;   // user-editable, defaults to "p{page}"
}

const BOOKMARKS_KEY_PREFIX = 'boardripper-pdf-bookmarks-';

/** UUID generator that works in insecure contexts (HTTP on LAN IPs).
 *  `crypto.randomUUID()` is only exposed on secure origins, so the NAS
 *  deploy over http://<ip>:8081 would throw on it. */
function bookmarkId(): string {
  const c = (globalThis as { crypto?: Crypto }).crypto;
  if (c && typeof c.randomUUID === 'function') return c.randomUUID();
  // Fallback: 16 random bytes formatted as a v4-style UUID.
  const buf = new Uint8Array(16);
  if (c?.getRandomValues) c.getRandomValues(buf);
  else for (let i = 0; i < 16; i++) buf[i] = Math.floor(Math.random() * 256);
  buf[6] = (buf[6] & 0x0f) | 0x40;
  buf[8] = (buf[8] & 0x3f) | 0x80;
  const hex = Array.from(buf, b => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function loadBookmarks(fileName: string): PdfBookmark[] {
  try {
    const raw = localStorage.getItem(BOOKMARKS_KEY_PREFIX + fileName);
    return raw ? JSON.parse(raw) : [];
  } catch { return []; }
}

function saveBookmarks(fileName: string, bookmarks: PdfBookmark[]) {
  try {
    localStorage.setItem(BOOKMARKS_KEY_PREFIX + fileName, JSON.stringify(bookmarks));
  } catch { /* ignore quota */ }
}

/** A parsed q/Q block tree node */
interface QBlock { items: (string | QBlock)[]; }

/** Check if a q/Q block tree contains ONLY watermark-related operators */
function isWatermarkOnly(block: QBlock, names: Set<string>): boolean {
  for (const item of block.items) {
    if (typeof item !== 'string') {
      if (!isWatermarkOnly(item, names)) return false;
      continue;
    }
    const t = item.trim();
    if (!t) continue;
    // Watermark Do → allowed only if it's a known watermark image
    const doMatch = t.match(/^\/(\w+)\s+Do$/);
    if (doMatch) { if (!names.has(doMatch[1])) return false; continue; }
    // Transform, graphics state, clipping setup → neutral (allowed in watermark blocks)
    if (/^[\d.\s-]+cm$/.test(t)) continue;
    if (/^\/\w+\s+gs$/.test(t)) continue;
    if (/^[\d.\s-]+re$/.test(t)) continue;
    if (t === 'W n' || t === 'W' || t === 'n') continue;
    // Anything else (text, stroke, fill, non-watermark Do) → real content
    return false;
  }
  return true;
}

/** Emit non-watermark content from a parsed block tree */
function emitClean(block: QBlock, names: Set<string>, out: string[]): void {
  for (const item of block.items) {
    if (typeof item !== 'string') {
      if (!isWatermarkOnly(item, names)) {
        out.push('q');
        emitClean(item, names, out);
        out.push('Q');
      }
    } else {
      out.push(item);
    }
  }
}

/**
 * Strip small tiled watermark images from a PDF.
 * 1. Identifies image XObjects < maxDim px (the watermark letter tiles)
 * 2. Removes them from Resources/XObject
 * 3. Parses the content stream into a q/Q block tree and strips any subtree
 *    that contains only watermark Do/cm/gs/clip ops — eliminates ~96% of
 *    the stream for heavily watermarked files
 */
async function stripWatermarkImages(buffer: ArrayBuffer, maxDim = 50): Promise<Uint8Array> {
  // pdf-lib (+ its bundled standard fonts and upng) is ~511 KB minified and
  // this function is its only consumer. Loaded on the first Clean toggle
  // rather than on every page load — measured at 16% of the main chunk.
  const { PDFDocument, PDFName, PDFDict, PDFStream, PDFNumber, PDFRef, PDFArray, PDFRawStream, decodePDFRawStream } = await import('pdf-lib');
  const doc = await PDFDocument.load(buffer, { ignoreEncryption: true });
  const pages = doc.getPages();
  let totalRemoved = 0;

  for (const page of pages) {
    const resources = page.node.get(PDFName.of('Resources'));
    if (!(resources instanceof PDFDict)) continue;

    const xObjectRef = resources.get(PDFName.of('XObject'));
    const xObject = (xObjectRef instanceof PDFRef
      ? doc.context.lookup(xObjectRef)
      : xObjectRef) as PDFDictT | undefined;
    if (!(xObject instanceof PDFDict)) continue;

    // 1. Find small watermark image names
    const watermarkNames = new Set<string>();
    for (const [name, ref] of xObject.entries()) {
      const obj = ref instanceof PDFRef ? doc.context.lookup(ref) : ref;
      if (!(obj instanceof PDFStream)) continue;
      const subtype = obj.dict.get(PDFName.of('Subtype'));
      if (!subtype || subtype.toString() !== '/Image') continue;
      const w = obj.dict.get(PDFName.of('Width'));
      const h = obj.dict.get(PDFName.of('Height'));
      if (w instanceof PDFNumber && h instanceof PDFNumber &&
          w.asNumber() < maxDim && h.asNumber() < maxDim) {
        watermarkNames.add(name.toString().slice(1)); // "/Im0" → "Im0"
        xObject.delete(name);
      }
    }
    if (watermarkNames.size === 0) continue;
    totalRemoved += watermarkNames.size;

    // 2. Strip watermark operator blocks from content stream(s)
    const contentsRef = page.node.get(PDFName.of('Contents'));
    if (!contentsRef) continue;
    const contentsObj = contentsRef instanceof PDFRef
      ? doc.context.lookup(contentsRef)
      : contentsRef;

    const streamRefs: PDFRefT[] = [];
    if (contentsObj instanceof PDFArray) {
      for (let i = 0; i < contentsObj.size(); i++) {
        const r = contentsObj.get(i);
        if (r instanceof PDFRef) streamRefs.push(r);
      }
    } else if (contentsRef instanceof PDFRef) {
      streamRefs.push(contentsRef);
    }

    for (const ref of streamRefs) {
      const stream = doc.context.lookup(ref);
      if (!(stream instanceof PDFRawStream)) continue;

      const decoded = decodePDFRawStream(stream);
      const bytes = decoded.decode();
      const text = new TextDecoder('latin1').decode(bytes);

      // Parse into q/Q block tree
      const root: QBlock = { items: [] };
      const stack: QBlock[] = [root];
      for (const line of text.split('\n')) {
        const t = line.trim();
        if (t === 'q') {
          const child: QBlock = { items: [] };
          stack[stack.length - 1].items.push(child);
          stack.push(child);
        } else if (t === 'Q') {
          if (stack.length > 1) stack.pop();
        } else {
          stack[stack.length - 1].items.push(line);
        }
      }

      // Emit only non-watermark blocks
      const out: string[] = [];
      emitClean(root, watermarkNames, out);
      const cleaned = out.join('\n');

      if (cleaned.length >= text.length) continue;

      const cleanedBytes = new TextEncoder().encode(cleaned);
      const newStream = doc.context.stream(cleanedBytes);
      doc.context.assign(ref, newStream);

      log.pdf.log(`Content stream: ${text.length} → ${cleaned.length} bytes (−${Math.round((1 - cleaned.length / text.length) * 100)}%)`);
    }
  }

  if (totalRemoved > 0) {
    log.pdf.log(`Stripped ${totalRemoved} watermark image XObject(s)`);
  }
  return doc.save();
}

/** Per-document state kept in memory for instant switching */
interface PdfDocument {
  doc: PDFDocumentProxy;
  fileName: string;
  fileSize: number;
  fileLastModified: number;
  originalBuffer: ArrayBuffer;
  strippedDoc: PDFDocumentProxy | null;
  cleanMode: boolean;
  /** Parse-time options `doc` (and `strippedDoc`) were opened with. */
  parsedWith: PdfParseOptions;
  /** Bumped when `reparse` swaps in freshly opened documents — the panel
   *  drops its bitmap/tile caches on a change. */
  parseGen: number;
  pageCount: number;
  currentPage: number;
  /** User rotation applied on top of each page's intrinsic rotation: 0/90/180/270 (CW degrees). */
  rotation: number;
  /** Page layout mode. 'continuous' = stacked scrollable pages (default);
   *  'single' = one page at a time, pan locked to it. Forced to 'single' while rotated. */
  pageMode: 'single' | 'continuous';
  /** Horizontal mirror (left↔right flip), for aligning a schematic with a
   *  bottom-side board view. Independent of rotation and page mode. */
  mirror: boolean;
  textPages: PdfTextItem[][];
  searchQuery: string;
  matches: PdfTextMatch[];
  activeMatchIndex: number;
  matchGroups: number[][];
  activeGroupIndex: number;
  activeMatchIndicesCache: Set<number>;
  matchesByPage: Map<number, PdfTextMatch[]>;
  bookmarks: PdfBookmark[];
  /** Who last filled the search field: 'user' (typed/word-click), 'lookup' (board follow), or null (empty). */
  searchSource: 'user' | 'lookup' | null;
  /** Component name pending double-click confirmation — shown as tooltip when user search would be overwritten. */
  lookupHint: string | null;
  /** Databank file ID when the PDF was opened from the library. Undefined for
   *  ad-hoc opens (drag-drop). Used to trigger the fast-path backend index. */
  fileId?: number;
  /** Transient cross-lookup status shown verbatim on the SOURCE doc (e.g. "No match…"). */
  crossProbeHint: string | null;
  /** Bumped on every explicit match navigation (Enter, ↑↓, ⌘F, cross-probe),
   *  even when the index does not change — a single hit stepped to "again"
   *  must still re-centre after the user panned away. */
  matchNavSeq: number;
}

/** Follow target: a location to zoom to without highlighting */
export interface FollowTarget {
  pageIndex: number;     // 0-based page index
  items: PdfTextItem[];  // text items to zoom to (bounding box)
}

/** One disambiguating context term for a heuristic lookup — a net name on the
 *  component's pins, or a pin number/name (or, for a net lookup, a connected
 *  component designator). Used by `lookupEntity` to pick the occurrence with
 *  the most context AROUND it (the schematic symbol placement). */
export interface LookupContextTerm {
  text: string;
  kind: 'net' | 'pin';
}

export type PdfLoadPhase = 'downloading' | 'reading' | 'parsing' | 'rendering' | 'failed';
export interface PdfLoad { name: string; phase: PdfLoadPhase; error?: string }
export interface PdfLoadsSnapshot { count: number; names: string[]; byName: Record<string, PdfLoad> }

/** What a load phase says to a user — resolve with `t(ref)`; the banner puts the file name after it. */
export const PDF_LOAD_PHASE_TEXT: Record<PdfLoadPhase, MessageRef> = {
  // i18n: PDF load phase, shown before the file name: "Downloading board.pdf…"
  downloading: msg('load.pdfPhase.downloading', 'Downloading'),
  reading: msg('load.pdfPhase.reading', 'Reading the file'),
  parsing: msg('load.pdfPhase.parsing', 'Opening'),
  rendering: msg('load.pdfPhase.rendering', 'Drawing the first page'),
  failed: msg('load.pdfPhase.failed', 'Could not open'),
};

/** The toast when the image-strip pass fails and the document is shown as parsed. */
function stripFailedMessage(fileName: string): string {
  return t('toast.pdf.stripFailed', 'Could not strip images from {file} — shown unstripped.', { file: fileName });
}

class PdfStore extends Emitter {
  private _documents: Map<string, PdfDocument> = new Map();
  /** Text extraction waits on these: the panel's first painted page (markFirstPaint). */
  private _firstPaintWaiters = new Map<string, () => void>();

  /** The panel has a page on screen for this file. Starts the deferred text
   *  extraction (loadFile) and ends the file's load indicator. */
  markFirstPaint(fileName: string): void {
    const w = this._firstPaintWaiters.get(fileName);
    if (w) { this._firstPaintWaiters.delete(fileName); w(); }
    if (this._loads.has(fileName)) this.endLoad(fileName);
  }

  /** Per-file debounce timers for idle page-resource cleanup (see scheduleIdleCleanup). */
  private _cleanupTimers: Map<string, ReturnType<typeof setTimeout>> = new Map();
  private _links = new PdfLinks();
  private _activeFileName: string | null = null;
  /** Vertical distance multiplier for multi-term search (fontSize × this) */
  private _multiTermYGap = 4;
  /** Horizontal tolerance multiplier for multi-term search (fontSize × this) */
  private _multiTermXGap = 3;
  /** Context-lookup proximity window (fontSize × this) — how far AROUND a
   *  designator/net occurrence to look for its context terms. Generous on
   *  purpose so a symbol's radiating net labels / pin numbers count; tunable
   *  against real schematics. */
  private _lookupXGap = 18;
  private _lookupYGap = 14;
  /** Max occurrences of one context term scanned per page (pathological-table guard). */
  private _lookupTermCap = 20;
  private _loading = false;
  /** Consumable follow target — PDF viewer zooms to this location without highlighting */
  private _followTarget: FollowTarget | null = null;
  /** Last word clicked in any PDF panel — read by Cmd+F handler when a PDF is focused */
  private _lastClickedWord: string | null = null;
  /** True from a click until the find shortcut takes the word. A second ⌘F
   *  with no click in between must not re-apply the old word over whatever
   *  the field holds now (2026-10-20: "pan to another page, ⌘F again, the
   *  search box is overwritten"). */
  private _clickedWordPending = false;
  /** Location of the last clicked word — used by searchText to pick the exact
   *  match under the click rather than heuristic "nearest page". */
  private _lastClickedLocation: { fileName: string; pageIndex: number; itemIndex: number } | null = null;

  get lastClickedWord(): string | null { return this._lastClickedWord; }
  setLastClickedWord(word: string | null): void {
    this._lastClickedWord = word;
    this._clickedWordPending = word != null;
  }
  /** The word clicked since the find shortcut last took one, or null.
   *  Consumes it: the next call answers null until another click. */
  takeClickedWordForFind(): string | null {
    if (!this._clickedWordPending) return null;
    this._clickedWordPending = false;
    return this._lastClickedWord;
  }
  setLastClickedLocation(loc: { fileName: string; pageIndex: number; itemIndex: number } | null): void {
    this._lastClickedLocation = loc;
  }

  private get _active(): PdfDocument | null {
    return this._activeFileName ? this._documents.get(this._activeFileName) ?? null : null;
  }

  /** The focused document (or null if none open) — for consumers outside this
   *  module that need the full `PdfDocument` (e.g. the MCP live-board bridge
   *  reading `textPages`/`currentPage` for pdf_page_text / pdf_search_open). */
  get activeDoc(): PdfDocument | null { return this._active; }

  get fileName(): string { return this._active?.fileName ?? ''; }
  get pageCount(): number { return this._active?.pageCount ?? 0; }
  get currentPage(): number { return this._active?.currentPage ?? 1; }
  get rotation(): number { return this._active?.rotation ?? 0; }
  get pageMode(): 'single' | 'continuous' { return this._active?.pageMode ?? 'continuous'; }
  get mirror(): boolean { return this._active?.mirror ?? false; }
  get searchQuery(): string { return this._active?.searchQuery ?? ''; }
  get matches(): PdfTextMatch[] { return this._active?.matches ?? []; }
  get activeMatchIndex(): number { return this._active?.activeMatchIndex ?? -1; }
  get matchGroups(): number[][] { return this._active?.matchGroups ?? []; }
  get activeGroupIndex(): number { return this._active?.activeGroupIndex ?? -1; }
  get multiTermYGap(): number { return this._multiTermYGap; }
  get multiTermXGap(): number { return this._multiTermXGap; }
  get isMultiTerm(): boolean {
    const q = this._active?.searchQuery ?? '';
    return !q.includes('@') && q.split(/\s+/).filter(t => t.length > 0).length > 1;
  }
  /** True when query uses TERM1@TERM2 whole-page co-occurrence syntax */
  get isAtSyntax(): boolean {
    return (this._active?.searchQuery ?? '').includes('@');
  }
  get isLoaded(): boolean { return this._active?.doc != null; }
  get loading(): boolean { return this._loading; }

  // ── Load indicator ────────────────────────────────────────────────────
  // Per file, from the moment an open starts until its first page is on
  // screen. Opening a PDF used to show nothing for 0.3–1.2 s locally and the
  // whole download from a NAS (review 2026-10-03, section 4): `_loading` is
  // one boolean nobody read, and the panel only existed once the load was done.
  private _loads = new Map<string, PdfLoad>();
  private _loadsSnapshot: PdfLoadsSnapshot = { count: 0, names: [], byName: {} };

  hasDocument(fileName: string): boolean { return this._documents.has(fileName); }

  /** Loads in progress (failed ones are listed in `byName` but not counted). */
  get loads(): PdfLoadsSnapshot { return this._loadsSnapshot; }

  /** Begin or advance a file's load phase. */
  setLoadPhase(fileName: string, phase: PdfLoadPhase, error?: string): void {
    const cur = this._loads.get(fileName);
    if (cur && cur.phase === phase && cur.error === error) return;
    this._loads.set(fileName, { name: fileName, phase, error });
    this._rebuildLoads();
  }

  /** The file's load is over (first page painted, panel closed, gave up). */
  endLoad(fileName: string): void {
    if (this._loads.delete(fileName)) this._rebuildLoads();
  }

  private _rebuildLoads(): void {
    const byName: Record<string, PdfLoad> = {};
    const names: string[] = [];
    for (const l of this._loads.values()) {
      byName[l.name] = l;
      if (l.phase !== 'failed') names.push(l.name);
    }
    this._loadsSnapshot = { count: names.length, names, byName };
    this.notify();
  }
  /** True while background text extraction is still running (search may return partial results). */
  get textExtracting(): boolean {
    const d = this._active;
    return d != null && d.textPages.length < d.pageCount;
  }
  /** Text extraction progress 0–1 for the active document. */
  get textExtractProgress(): number {
    const d = this._active;
    if (!d || d.pageCount === 0) return 1;
    return d.textPages.length / d.pageCount;
  }
  get bookmarks(): PdfBookmark[] { return this._active?.bookmarks ?? []; }
  get activeMatchIndices(): Set<number> { return this._active?.activeMatchIndicesCache ?? new Set(); }

  /** All loaded PDF filenames */
  get loadedFileNames(): string[] { return [...this._documents.keys()]; }
  /** An open document by its file name (MCP: render a page of a PDF other than the active one). */
  documentByName(fileName: string): PdfDocument | null { return this._documents.get(fileName) ?? null; }

  /** Identity of every open PDF document, for session persistence. */
  openPdfEntries(): { fileName: string; fileSize: number; fileLastModified: number; fileId?: number }[] {
    return [...this._documents.values()].map(d => ({
      fileName: d.fileName,
      fileSize: d.fileSize,
      fileLastModified: d.fileLastModified,
      fileId: d.fileId,
    }));
  }

  /** Current page / page count for the MCP bridge descriptor (board_overview,
   *  board_active). `null` when the doc isn't loaded — distinct from
   *  getDocCurrentPage/getDocPageCount's UI-facing 1/0 defaults. */
  pageOf(fileName: string): number | null { return this._documents.get(fileName)?.currentPage ?? null; }
  pageCountOf(fileName: string): number | null { return this._documents.get(fileName)?.pageCount ?? null; }

  /** Tag an open PDF doc with its databank file id (after a drop is ingested).
   *  A drop is opened before the upload returns, so both fast-path index
   *  sites in `_extractText` already ran with no id and skipped; tagging is
   *  therefore also the moment to (re)arm the fast path. Extraction may
   *  still be running — `_indexWhenTextReady` waits for it. */
  setDocFileId(fileName: string, fileId: number): void {
    const d = this._documents.get(fileName);
    if (!d || d.fileId === fileId) return;
    d.fileId = fileId;
    this.notify();
    void this._indexWhenTextReady(d);
  }

  /** Upload the doc's pdf.js-extracted text to the backend index once every
   *  page is in (`ensureIndexed` is idempotent per id and a no-op when the
   *  backend already has the file). Generous cap: a 500-page schematic can
   *  take a while on a slow machine; on timeout the backend's own pdfium
   *  pass — queued by the upload — still covers the file. */
  private async _indexWhenTextReady(d: PdfDocument): Promise<void> {
    if (d.fileId == null) return;
    const ok = await this.whenTextReady(d.fileName, Number.MAX_SAFE_INTEGER, 180_000);
    const doc = this._documents.get(d.fileName);
    if (!ok || !doc || doc.fileId == null || doc.textPages.length !== doc.pageCount) return;
    void ensureIndexed(doc.fileId, () =>
      doc.textPages.map((page) => page.map((item) => item.str)),
    );
  }

  /** Per-document accessors — allow panels to render without being the "active" doc */
  getDocPageCount(fileName: string): number { return this._documents.get(fileName)?.pageCount ?? 0; }
  getDocCurrentPage(fileName: string): number { return this._documents.get(fileName)?.currentPage ?? 1; }
  hasDoc(fileName: string): boolean { return this._documents.has(fileName); }

  /** Where this document is right now, as a navigation-history place. */
  navPlaceFor(fileName: string): PdfPlace | null {
    const d = this._documents.get(fileName);
    if (!d) return null;
    const m = d.activeMatchIndex >= 0 ? d.matches[d.activeMatchIndex] : undefined;
    return {
      kind: 'pdf', fileName, fileId: d.fileId, page: d.currentPage,
      match: m ? { pageIndex: m.pageIndex, itemIndex: m.itemIndex, charStart: m.charStart, charEnd: m.charEnd } : undefined,
    };
  }

  /**
   * Navigation-history restore: re-run a query on a document (source `user`,
   * so the field shows it as the user's own) and land on the recorded match
   * when it still exists. Never records — the caller holds `isRestoring`.
   */
  restoreSearch(fileName: string, query: string, match: PdfMatchRef | null) {
    const doc = this._documents.get(fileName);
    if (!doc) return;
    if (doc.searchQuery.toUpperCase() !== query.toUpperCase() || doc.matches.length === 0) {
      this._runSearch(doc, query, 'user', false);
    }
    if (!match) return;
    const idx = doc.matches.findIndex(m => m.pageIndex === match.pageIndex && m.itemIndex === match.itemIndex && m.charStart === match.charStart);
    if (idx >= 0 && idx !== doc.activeMatchIndex) this._setActiveMatchInDoc(doc, idx);
  }
  getDocRotation(fileName: string): number { return this._documents.get(fileName)?.rotation ?? 0; }
  getDocPageMode(fileName: string): 'single' | 'continuous' { return this._documents.get(fileName)?.pageMode ?? 'continuous'; }
  getDocMirror(fileName: string): boolean { return this._documents.get(fileName)?.mirror ?? false; }
  /** Effective single-page: explicit single mode OR forced single while rotated. */
  isDocSinglePage(fileName: string): boolean {
    const d = this._documents.get(fileName);
    if (!d) return false;
    return d.pageMode === 'single' || d.rotation !== 0;
  }
  getDocSearchQuery(fileName: string): string { return this._documents.get(fileName)?.searchQuery ?? ''; }
  getDocMatches(fileName: string): PdfTextMatch[] { return this._documents.get(fileName)?.matches ?? []; }
  getDocActiveMatchIndex(fileName: string): number { return this._documents.get(fileName)?.activeMatchIndex ?? -1; }
  getDocMatchNavSeq(fileName: string): number { return this._documents.get(fileName)?.matchNavSeq ?? 0; }
  getDocMatchGroups(fileName: string): number[][] { return this._documents.get(fileName)?.matchGroups ?? []; }
  getDocActiveGroupIndex(fileName: string): number { return this._documents.get(fileName)?.activeGroupIndex ?? -1; }
  getDocBookmarks(fileName: string): PdfBookmark[] { return this._documents.get(fileName)?.bookmarks ?? []; }
  getDocActiveMatchIndices(fileName: string): Set<number> { return this._documents.get(fileName)?.activeMatchIndicesCache ?? new Set(); }
  isDocLoaded(fileName: string): boolean { return this._documents.has(fileName); }
  isDocMultiTerm(fileName: string): boolean {
    const q = this._documents.get(fileName)?.searchQuery ?? '';
    return !q.includes('@') && q.split(/\s+/).filter(t => t.length > 0).length > 1;
  }
  isDocAtSyntax(fileName: string): boolean {
    return (this._documents.get(fileName)?.searchQuery ?? '').includes('@');
  }
  getDocSearchSource(fileName: string): 'user' | 'lookup' | null { return this._documents.get(fileName)?.searchSource ?? null; }
  getDocLookupHint(fileName: string): string | null { return this._documents.get(fileName)?.lookupHint ?? null; }
  getDocCrossProbeHint(fileName: string): string | null { return this._documents.get(fileName)?.crossProbeHint ?? null; }
  getDocTextExtracting(fileName: string): boolean {
    const d = this._documents.get(fileName);
    return d != null && d.textPages.length < d.pageCount;
  }
  getDocTextExtractProgress(fileName: string): number {
    const d = this._documents.get(fileName);
    if (!d || d.pageCount === 0) return 1;
    return d.textPages.length / d.pageCount;
  }

  /** Resolve once the named document's text is searchable for the given page.
   *
   *  searchText() runs synchronously against the in-memory `textPages` array,
   *  which `_extractText` fills page-by-page in the background (or in one shot
   *  on an IndexedDB cache hit). A fixed timeout after loadFile() therefore
   *  races extraction and often searches an empty `textPages` on large PDFs.
   *
   *  Readiness predicate: the requested 1-based page's text slot exists
   *  (`textPages.length >= pageNum`), OR full extraction has completed
   *  (`textPages.length >= pageCount`). We poll because `_extractText` only
   *  notify()s every few pages, so subscribing to notify wouldn't be reliably
   *  finer-grained than a short poll — and polling also covers the
   *  cache-hit fast path. Resolves `false` if the doc unloads or the cap
   *  (~10 s) elapses; `true` once text is ready. */
  whenTextReady(fileName: string, pageNum = 1, timeoutMs = 10000): Promise<boolean> {
    const ready = (d: PdfDocument): boolean =>
      d.textPages.length >= pageNum || d.textPages.length >= d.pageCount;
    const d0 = this._documents.get(fileName);
    if (d0 && ready(d0)) return Promise.resolve(true);
    return new Promise<boolean>((resolve) => {
      const start = Date.now();
      const tick = () => {
        const d = this._documents.get(fileName);
        if (!d) { resolve(false); return; }          // doc closed/unloaded
        if (ready(d)) { resolve(true); return; }
        if (Date.now() - start >= timeoutMs) { resolve(false); return; }
        setTimeout(tick, 100);
      };
      setTimeout(tick, 100);
    });
  }

  /** Switch to an already-loaded PDF instantly (no I/O). */
  switchTo(fileName: string | null) {
    if (fileName === this._activeFileName) return;
    if (fileName && !this._documents.has(fileName)) return;
    this._activeFileName = fileName;
    this.notify();
  }

  /** Load a PDF into memory (or switch to it if already loaded).
   *  Pass `fileId` when the PDF originates from the databank library so the
   *  backend full-text index can be updated via the fast-path after extraction. */
  async loadFile(file: File, fileId?: number) {
    // Already loaded? Just switch.
    if (this._documents.has(file.name)) {
      this._activeFileName = file.name;
      this.endLoad(file.name);   // a caller's "downloading" for a doc we already have
      this.notify();
      return;
    }

    this._loading = true;
    this._activeFileName = file.name;
    this.setLoadPhase(file.name, 'reading');   // notifies

    try {
      // Ensure the worker module is loaded before first getDocument() call (Electron/file://)
      await _workerReady;
      const buffer = await file.arrayBuffer();
      // Copy buffer before passing to pdf.js — getDocument() transfers/detaches the original
      const bufferCopy = buffer.slice(0);
      // A PDF with no databank row came from the picker or a drop. Keep its
      // bytes so restoreSession can reopen it after a reload — the board
      // cache already does this for boards; PDFs used to just vanish.
      if (fileId == null) {
        boardCache.putPdfBytes(file.name, file.size, file.lastModified, buffer.slice(0)).catch(() => {});
      }
      const parseOpts = currentParseOptions();
      this.setLoadPhase(file.name, 'parsing');
      const doc = await pdfjsLib.getDocument({ data: bufferCopy, ...docOpts(parseOpts.prune) }).promise;
      // Cleared by markFirstPaint when the panel has the first page on screen —
      // or here, after a while, for a panel that is not on screen to paint
      // (Dockview unmounts inactive tabs) and would otherwise hold the banner up.
      this._loads.set(file.name, { name: file.name, phase: 'rendering' });
      this._rebuildLoads();
      setTimeout(() => {
        if (this._loads.get(file.name)?.phase === 'rendering') this.endLoad(file.name);
      }, PdfStore.RENDERING_PHASE_MAX_MS);

      // Make the document available immediately — text is extracted in the background.
      const pdfDoc: PdfDocument = {
        doc,
        fileName: file.name,
        fileSize: file.size,
        fileLastModified: file.lastModified,
        originalBuffer: buffer,
        strippedDoc: null,
        cleanMode: false,
        // stripImages is recorded as applied now: the strip that follows is
        // part of this open, and a reload offered meanwhile would only race it.
        parsedWith: { prune: parseOpts.prune, stripImages: parseOpts.stripImages },
        parseGen: 0,
        pageCount: doc.numPages,
        currentPage: 1,
        rotation: 0,
        pageMode: 'continuous',
        mirror: false,
        textPages: [],
        searchQuery: '',
        searchSource: null,
        matchNavSeq: 0,
        lookupHint: null,
        crossProbeHint: null,
        matches: [],
        activeMatchIndex: -1,
        matchGroups: [],
        activeGroupIndex: -1,
        activeMatchIndicesCache: new Set(),
        matchesByPage: new Map(),
        bookmarks: loadBookmarks(file.name),
        fileId,
      };
      this._documents.set(file.name, pdfDoc);
      this._links.restore(file.name);
      this._activeFileName = file.name;
      this._loading = false;
      this.notify();

      // Extract text from all pages in the background so search becomes
      // available — but only once the first page is on screen: the one pdf.js
      // worker interleaves text streaming with the first page's operator
      // list, which made the first render 1.8–3x slower (review 2026-10-03,
      // 2.3). A panel that never paints (opened hidden) starts it after 1.5 s.
      const name = file.name;
      void new Promise<void>(resolve => {
        this._firstPaintWaiters.set(name, resolve);
        setTimeout(resolve, 1500);
      }).then(() => {
        if (this._firstPaintWaiters.get(name)) this._firstPaintWaiters.delete(name);
        if (this._documents.get(name) === pdfDoc) this._extractText(pdfDoc);
      });
      if (parseOpts.stripImages) void this.toggleClean(file.name, true);
    } catch (err) {
      log.pdf.error('loadFile failed:', err instanceof Error ? err.message : JSON.stringify(err));
      this._activeFileName = null;
      this._loading = false;
      // Kept (as failed) so a panel opened for this file can say what happened
      // instead of sitting on "Loading…"; the panel ends it when it closes.
      this.setLoadPhase(file.name, 'failed', err instanceof Error ? err.message : String(err));
      throw err;
    }
  }

  /** Background text extraction — tries IndexedDB cache first, then extracts from PDF. */
  private async _extractText(pdfDoc: PdfDocument) {
    // Try cache first.
    try {
      const cached = await boardCache.getPdfText(pdfDoc.fileName, pdfDoc.fileSize, pdfDoc.fileLastModified);
      if (cached && cached.length === pdfDoc.pageCount) {
        // Ensure cached items have fontName (may be missing from older caches)
        // Also filter degenerate whitespace items that slipped into older caches,
        // and fix pdf.js false word breaks from kerning artifacts
        pdfDoc.textPages = cached.map(page =>
          page
            .filter(item => item.str.trim() || item.width <= 100)
            .map(item => ({
              ...item,
              str: item.str.replace(/(?<=\w) (?=\w)/g, ''),
              // Older cached entries may predate the fontName field; widen
              // through unknown to read it tolerantly before re-asserting type.
              fontName: (item as unknown as { fontName?: string }).fontName ?? '',
            }))
        );
        this.notify();
        // Fast-path index even on a cache hit: ensureIndexed checks status
        // first and is a no-op if the backend already has this file indexed.
        if (pdfDoc.fileId != null) {
          void ensureIndexed(pdfDoc.fileId, () =>
            pdfDoc.textPages.map((page) => page.map((item) => item.str)),
          );
        }
        return;
      }
    } catch { /* cache miss — fall through to extraction */ }

    // Extract from PDF, notifying periodically for the progress bar.
    // We drive streamTextContent() with a reader instead of calling
    // page.getTextContent(): pdf.js v5 implements getTextContent() with
    // `for await (const v of readableStream)`, which needs the
    // ReadableStream async-iterator protocol — absent on Safari before 17.4
    // (March 2024). The reader-loop form works on every browser that
    // ships ReadableStream.
    try {
      // Progress notifies re-render every subscriber; at most four a second.
      const NOTIFY_MIN_MS = 250;
      let lastNotify = performance.now();
      for (let i = 1; i <= pdfDoc.pageCount; i++) {
        if (!this._documents.has(pdfDoc.fileName)) return; // closed
        // A reparse swaps `pdfDoc.doc` and destroys the old proxy two
        // seconds later; a page read still streaming from it then rejects.
        // That is a swap, not a broken page: read it again from the new one.
        const collected: TextItem[] = [];
        for (;;) {
          const doc = pdfDoc.doc;
          try {
            const page = await doc.getPage(i);
            const reader = page.streamTextContent().getReader();
            try {
              for (;;) {
                const { done, value } = await reader.read();
                if (done) break;
                for (const it of value.items) collected.push(it as TextItem);
              }
            } finally {
              reader.releaseLock();
            }
            break;
          } catch (err) {
            if (!this._documents.has(pdfDoc.fileName)) return;   // closed
            if (pdfDoc.doc === doc) throw err;
            collected.length = 0;
          }
        }
        const items: PdfTextItem[] = [];
        for (const ti of collected) {
          if (!ti.str) continue;
          // Skip degenerate whitespace-only items with absurd widths — pdf.js emits
          // these as inter-column spacers in some PDFs and they cover the entire page,
          // blocking click detection and polluting search results.
          if (!ti.str.trim() && ti.width > 100) continue;
          // Fix pdf.js false word breaks: large kerning adjustments (e.g. W→R, W→M)
          // trigger pdf.js's word-break heuristic, inserting spaces into single text
          // runs like "CPU_PWROK" → "CPU_PW ROK". Strip spaces between word chars
          // within a single item — real word boundaries are between separate items.
          // EXCEPTION: keep a space between two digits, so a designator immediately
          // followed by adjacent pin numbers ("R5960 1 3") is not fused into one
          // un-lookup-able token ("R596013"). Kerning false-breaks are alphabetic;
          // designator↔pin boundaries are digit↔digit.
          const str = ti.str.replace(/(\w) (?=(\w))/g, (m, l, r) =>
            /\d/.test(l) && /\d/.test(r) ? m : l);
          items.push({
            str,
            transform: ti.transform,
            width: ti.width,
            height: ti.height,
            // pdf.js TextItem from getTextContent({includeMarkedContent:false})
            // does not declare fontName in its public type, but the runtime
            // value is present (worker fills it). Narrow at this boundary.
            fontName: (ti as unknown as { fontName?: string }).fontName ?? '',
          });
        }
        pdfDoc.textPages.push(items);
        const now = performance.now();
        if (now - lastNotify >= NOTIFY_MIN_MS) { lastNotify = now; this.notify(); } // progress update
      }
    } catch (err) {
      const detail = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
      log.pdf.error('text extraction failed:', detail, err);
    }

    this.notify();

    // Persist to IndexedDB for next time.
    if (pdfDoc.textPages.length === pdfDoc.pageCount) {
      boardCache.putPdfText(pdfDoc.fileName, pdfDoc.fileSize, pdfDoc.fileLastModified, pdfDoc.textPages).catch(() => {});

      // Trigger fast-path backend indexing when the doc has a databank file ID
      // (i.e. it was opened from the library). Ad-hoc opens (drag-drop) have no
      // fileId and are skipped — the backend never gets those files anyway.
      if (pdfDoc.fileId != null) {
        void ensureIndexed(pdfDoc.fileId, () =>
          pdfDoc.textPages.map((page) => page.map((item) => item.str)),
        );
      }
    } else if (pdfDoc.fileId != null && this._documents.get(pdfDoc.fileName) === pdfDoc) {
      // pdf.js stopped part-way and the document is still open: nothing will
      // upload this file's text, so ask the server's own extractor for it
      // (a no-op there when the file is already indexed).
      void pdfIndexClient.priorityIndex(pdfDoc.fileId);
    }

    // Watermark sizes are computed lazily per page on first render — the
    // calculation is just an iteration over textPages[pageIndex], cheap
    // enough to do on demand without a background prewarm.
  }

  /** Return the effective PDFDocumentProxy (stripped if clean mode is on). */
  private _effectiveDoc(d: PdfDocument): PDFDocumentProxy {
    return (d.cleanMode && d.strippedDoc) ? d.strippedDoc : d.doc;
  }

  async getPage(pageNum: number): Promise<PDFPageProxy> {
    const active = this._active;
    if (!active) throw new Error('No PDF loaded');
    return this._effectiveDoc(active).getPage(pageNum);
  }

  /** Get a page from a specific document (does not require it to be active). */
  async getPageFor(fileName: string, pageNum: number): Promise<PDFPageProxy> {
    const d = this._documents.get(fileName);
    if (!d) throw new Error(`PDF not loaded: ${fileName}`);
    let used = this._pagesUsed.get(fileName);
    if (!used) { used = new Set(); this._pagesUsed.set(fileName, used); }
    used.add(pageNum);
    return this._effectiveDoc(d).getPage(pageNum);
  }

  /** Reload a PDF with fontExtraProperties enabled (for glyph debug). Returns the new doc proxy. */
  async reloadWithFontData(fileName: string): Promise<PDFDocumentProxy | null> {
    const pdfDoc = this._documents.get(fileName);
    if (!pdfDoc) return null;
    const buffer = pdfDoc.originalBuffer.slice(0);
    const oldDoc = pdfDoc.doc;
    const doc = await pdfjsLib.getDocument({
      data: buffer,
      fontExtraProperties: true,
      ...docOpts(pdfDoc.parsedWith.prune),
    }).promise;
    pdfDoc.doc = doc;
    // Clean up old proxy (safe — only tears down worker connection)
    oldDoc.destroy().catch(() => {});
    this.notify();
    return doc;
  }

  /** Get the effective PDFDocumentProxy for a loaded document. */
  getDocProxy(fileName: string): PDFDocumentProxy | null {
    const d = this._documents.get(fileName);
    return d ? (d.cleanMode && d.strippedDoc ? d.strippedDoc : d.doc) : null;
  }

  /** Flush pdf.js's per-page `intentStates` so the next render re-parses
   *  the content stream. Needed when the watermark filter changes: pdf.js
   *  keys `intentStates` only on rendering intent + annotation hash, so a
   *  filter toggle alone doesn't invalidate the cached operator list.
   *  Called from the filter-change subscription in PdfViewerPanel. */
  flushOperatorListCache(fileName?: string): void {
    const docs = fileName
      ? ([this._documents.get(fileName)].filter(Boolean) as PdfDocument[])
      : Array.from(this._documents.values());
    for (const doc of docs) {
      // Keep loaded fonts — they're expensive to re-fetch and don't depend
      // on watermark filtering.
      doc.doc?.cleanup(true).catch(() => { /* in-flight render — fine */ });
      doc.strippedDoc?.cleanup(true).catch(() => { /* same */ });
    }
  }

  /**
   * Debounced idle cleanup of pdf.js per-page resources. `PDFDocumentProxy`
   * memoises a `PDFPageProxy` (operator list, decoded images, font resources)
   * for every page visited via `getPage`, and never trims it while the doc
   * stays open — so scrolling a long schematic accumulates hundreds of parsed
   * pages' worth of heap. After navigation settles, pages more than
   * CLEANUP_KEEP_RADIUS from the current one drop their operator lists and
   * image resources (`PDFPageProxy.cleanup()`); the pages being read keep
   * theirs. Above CLEANUP_DOC_WIDE_PAGES parsed pages it falls back to the
   * document-wide `doc.cleanup(true)` (keep fonts). Debounced per file so it
   * never fires mid-gesture.
   */
  scheduleIdleCleanup(fileName: string, delayMs = 4000): void {
    const existing = this._cleanupTimers.get(fileName);
    if (existing) clearTimeout(existing);
    this._cleanupTimers.set(fileName, setTimeout(() => {
      this._cleanupTimers.delete(fileName);
      const d = this._documents.get(fileName);
      if (!d) return;
      const used = this._pagesUsed.get(fileName);
      // Memory pressure only: past this many parsed pages, the document-wide
      // cleanup (fonts and all) is worth a re-parse of what is on screen.
      if (used && used.size > PdfStore.CLEANUP_DOC_WIDE_PAGES) {
        used.clear();
        d.doc?.cleanup(true).catch(() => { /* in-flight render — retry next idle */ });
        d.strippedDoc?.cleanup(true).catch(() => { /* same */ });
        return;
      }
      // Otherwise drop only pages away from the one being read. The
      // document-wide cleanup also threw away the current page, its
      // neighbours and the worker's fonts, so the first zoom after four
      // seconds of reading re-parsed five pages (review 2026-10-03, 2.2).
      // PDFPageProxy.cleanup() is per page and sends the worker nothing; it
      // refuses (returns false) while that page is rendering, so the page
      // stays listed and is tried again next idle.
      if (!used) return;
      for (const n of [...used]) {
        if (Math.abs(n - d.currentPage) <= PdfStore.CLEANUP_KEEP_RADIUS) continue;
        const docs = [d.doc, d.strippedDoc].filter(Boolean) as PDFDocumentProxy[];
        Promise.all(docs.map(doc => doc.getPage(n).then(p => p.cleanup())))
          .then(done => { if (done.every(Boolean)) used.delete(n); })
          .catch(() => { /* page gone with a reparse — nothing to free */ });
      }
    }, delayMs));
  }

  /** Longest the 'rendering' load phase stays up without a first paint. */
  private static readonly RENDERING_PHASE_MAX_MS = 8000;
  /** Pages within this distance of the current one keep their parsed state. */
  private static readonly CLEANUP_KEEP_RADIUS = 3;
  /** Parsed pages above which the idle cleanup frees the whole document. */
  private static readonly CLEANUP_DOC_WIDE_PAGES = 40;
  /** Pages of each document handed out by getPageFor since the last cleanup. */
  private _pagesUsed = new Map<string, Set<number>>();

  /** Per-file queue for the operations that swap pdf.js proxies (toggleClean,
   *  reparse): two running at once on one document raced — each read the
   *  proxies the other was replacing and one stripped document leaked. */
  private _docOps = new Map<string, Promise<void>>();
  private _serial(fileName: string, fn: () => Promise<void>): Promise<void> {
    const prev = this._docOps.get(fileName) ?? Promise.resolve();
    const run = prev.catch(() => {}).then(fn);
    const tracked = run.finally(() => { if (this._docOps.get(fileName) === tracked) this._docOps.delete(fileName); });
    this._docOps.set(fileName, tracked);
    return run;
  }

  /** Toggle clean mode: strip small watermark images from the PDF data. */
  toggleClean(fileName: string, enabled: boolean): Promise<void> {
    return this._serial(fileName, () => this._toggleClean(fileName, enabled));
  }

  private async _toggleClean(fileName: string, enabled: boolean) {
    const d = this._documents.get(fileName);
    if (!d) return;
    d.cleanMode = enabled;

    if (enabled && !d.strippedDoc) {
      const t0 = performance.now();
      try {
        const stripped = await stripWatermarkImages(d.originalBuffer);
        const tStrip = performance.now();
        const strippedDoc = await pdfjsLib.getDocument({ data: stripped, ...docOpts(d.parsedWith.prune) }).promise;
        if (this._documents.get(fileName) !== d) { strippedDoc.destroy().catch(() => {}); return; }   // closed meanwhile
        d.strippedDoc = strippedDoc;
        d.parsedWith = { ...d.parsedWith, stripImages: true };
        // The pages the panel drew (and cached under the clean key) while the
        // strip ran came from the unstripped document; parseGen makes it
        // drop them and draw from the stripped one.
        d.parseGen++;
        const tLoad = performance.now();
        const metrics = {
          file: fileName,
          stripMs: Math.round(tStrip - t0),
          reloadMs: Math.round(tLoad - tStrip),
          totalMs: Math.round(tLoad - t0),
          origSize: d.originalBuffer.byteLength,
          strippedSize: stripped.byteLength,
        };
        log.perf.log(JSON.stringify(metrics));
      } catch (err) {
        log.pdf.error('stripWatermarkImages failed:', err);
        d.cleanMode = false;
        // The attempt was made under the current setting: record it as such,
        // or the filter menu offers a reload that only fails the same way.
        d.parsedWith = { ...d.parsedWith, stripImages: currentParseOptions().stripImages };
        void import('./board-store').then(({ boardStore }) =>
          boardStore.addToast(stripFailedMessage(fileName)));
        this.notify();
        return;
      }
    } else if (!enabled && d.strippedDoc) {
      // Clean mode turned off — drop the second (stripped) PDFDocumentProxy so a
      // toggled-off doc doesn't keep a whole duplicate parsed document + worker
      // state resident (near-doubles pdf.js memory for that doc). Rebuilt on
      // re-enable. The panel invalidates its caches + re-renders off d.doc on
      // clean-mode change, so nothing is mid-render against it here.
      const stripped = d.strippedDoc;
      d.strippedDoc = null;
      d.parseGen++;
      // A render in flight against it may still finish.
      setTimeout(() => stripped.destroy().catch(() => {}), 2000);
    }
    if (!enabled) d.parsedWith = { ...d.parsedWith, stripImages: false };

    this.notify();
  }

  /** True when this document was opened under parse-time options that are no
   *  longer the current global ones (see `currentParseOptions`). */
  needsReparse(fileName: string): boolean {
    const d = this._documents.get(fileName);
    if (!d) return false;
    const cur = currentParseOptions();
    return d.parsedWith.prune !== cur.prune || d.parsedWith.stripImages !== cur.stripImages;
  }

  /** Open documents that `needsReparse`. */
  staleDocuments(): string[] {
    return [...this._documents.keys()].filter(n => this.needsReparse(n));
  }

  getDocParseGen(fileName: string): number {
    return this._documents.get(fileName)?.parseGen ?? 0;
  }

  /** Reopen a document under the current parse-time options. Page, search,
   *  rotation, bookmarks and extracted text all stay — only the pdf.js
   *  proxies are swapped, and `parseGen` tells the panel to redraw. The old
   *  proxies are destroyed a moment later so a render already in flight
   *  against them can finish instead of failing. */
  reparse(fileName: string): Promise<void> {
    return this._serial(fileName, () => this._reparse(fileName));
  }

  private async _reparse(fileName: string): Promise<void> {
    const d = this._documents.get(fileName);
    if (!d) return;
    const opts = currentParseOptions();
    if (!this.needsReparse(fileName)) return;                // a queued reload already applied
    if (d.parsedWith.prune === opts.prune) {
      // Only the image strip changed: that is a second proxy added or
      // dropped, not a reopen of the base document.
      await this._toggleClean(fileName, opts.stripImages);
      return;
    }
    const t0 = performance.now();
    try {
      const doc = await pdfjsLib.getDocument({ data: d.originalBuffer.slice(0), ...docOpts(opts.prune) }).promise;
      let stripped: PDFDocumentProxy | null = null;
      if (opts.stripImages) {
        try {
          const bytes = await stripWatermarkImages(d.originalBuffer);
          stripped = await pdfjsLib.getDocument({ data: bytes, ...docOpts(opts.prune) }).promise;
        } catch (err) {
          log.pdf.error('stripWatermarkImages failed:', err);
          void import('./board-store').then(({ boardStore }) =>
            boardStore.addToast(stripFailedMessage(fileName)));
        }
      }
      if (this._documents.get(fileName) !== d) {           // closed meanwhile
        doc.destroy().catch(() => {});
        stripped?.destroy().catch(() => {});
        return;
      }
      const old = [d.doc, d.strippedDoc];
      d.doc = doc;
      d.strippedDoc = stripped;
      d.cleanMode = stripped != null;
      // Recorded as the setting asked for, even when the strip failed: the
      // attempt was made, and a reload would only fail the same way.
      d.parsedWith = { prune: opts.prune, stripImages: opts.stripImages };
      d.parseGen++;
      log.pdf.log(`reparsed ${fileName} (prune=${opts.prune}, stripImages=${stripped != null}) in ${Math.round(performance.now() - t0)} ms`);
      this.notify();
      setTimeout(() => { for (const p of old) p?.destroy().catch(() => {}); }, 2000);
    } catch (err) {
      log.pdf.error('reparse failed:', err instanceof Error ? err.message : String(err));
    }
  }

  isDocClean(fileName: string): boolean {
    return this._documents.get(fileName)?.cleanMode ?? false;
  }

  goToPage(n: number) {
    const active = this._active;
    if (!active) return;
    if (n < 1 || n > active.pageCount) return;
    if (n === active.currentPage) return;
    active.currentPage = n;
    this._scheduleViewNote(active);
    this.notify();
  }

  /** A page turned by hand (keys, scroll-flip, bookmark, agent) is a
   *  viewpoint candidate — committed by the history store only once the user
   *  has stayed on it (flipping through a document leaves one row, for the
   *  page they stopped on). Not a page reached by a search or a history
   *  restore, which set `currentPage` directly. */
  private _scheduleViewNote(d: PdfDocument) {
    if (navHistoryStore.isRestoring) return;
    const cur = navHistoryStore.current;
    if (cur?.place?.kind === 'pdf' && cur.place.fileName === d.fileName && cur.place.page === d.currentPage) return;
    navHistoryStore.recordViewpoint({ cause: 'view', label: `p.${d.currentPage}`, place: { kind: 'pdf', fileName: d.fileName, fileId: d.fileId, page: d.currentPage } });
  }

  /** Rotate the named doc 90° in the given direction. While rotated the layout
   *  is forced single-page (continuous can't stack rotated pages cleanly), but
   *  the user's chosen `pageMode` is preserved — see `isDocSinglePage` — so
   *  returning to 0° restores their continuous-scroll preference. */
  rotate(fileName: string, dir: 'cw' | 'ccw') {
    const d = this._documents.get(fileName);
    if (!d) return;
    const delta = dir === 'cw' ? 90 : -90;
    d.rotation = (((d.rotation + delta) % 360) + 360) % 360;
    this.notify();
  }

  /** Rotate the active doc (keyboard shortcuts). */
  rotateActive(dir: 'cw' | 'ccw') {
    if (this._activeFileName) this.rotate(this._activeFileName, dir);
  }

  /** Toggle the named doc's horizontal mirror. */
  toggleMirror(fileName: string) {
    const d = this._documents.get(fileName);
    if (!d) return;
    d.mirror = !d.mirror;
    this.notify();
  }

  /** Toggle the active doc's mirror (keyboard shortcut). */
  mirrorActive() {
    if (this._activeFileName) this.toggleMirror(this._activeFileName);
  }

  /** Reset the named doc to unrotated. */
  resetRotation(fileName: string) {
    const d = this._documents.get(fileName);
    if (!d || d.rotation === 0) return;
    d.rotation = 0;
    this.notify();
  }

  /** Set the page layout mode. Switching to 'continuous' is ignored while the
   *  doc is rotated — rotation pins the layout to single-page. */
  setPageMode(fileName: string, mode: 'single' | 'continuous') {
    const d = this._documents.get(fileName);
    if (!d) return;
    if (mode === 'continuous' && d.rotation !== 0) return;
    if (d.pageMode === mode) return;
    d.pageMode = mode;
    this.notify();
  }

  togglePageMode(fileName: string) {
    const d = this._documents.get(fileName);
    if (!d) return;
    this.setPageMode(fileName, d.pageMode === 'single' ? 'continuous' : 'single');
  }

  // INVARIANT: in-document search runs entirely on in-memory textPages and must
  // NEVER depend on the backend pdfindex state. See docs/PDF_VIEWER.md#ctrl-f.
  searchText(query: string, source: 'user' | 'lookup' = 'user') {
    if (!this._active) return;
    this._runSearch(this._active, query, source, true);
    if (source === 'user' && query.trim()) {
      const d = this._active;
      navHistoryStore.recordQuery('pdf', query, { results: d.matches.length, place: this.navPlaceFor(d.fileName) ?? undefined });
    }
  }

  /**
   * Heuristic lookup of a component designator or net name into a specific PDF.
   * Searches `primary` (so EVERY occurrence is highlighted), then re-picks the
   * active occurrence by scoring how much of `context` (the entity's nets +
   * pin tokens, or a net's connected designators) sits around each occurrence —
   * the schematic symbol placement wins over BOM / cross-reference rows. Falls
   * back to the plain page-proximity pick when there is no context signal.
   */
  lookupEntity(fileName: string, primary: string, context: LookupContextTerm[], source: 'lookup' = 'lookup') {
    const doc = this._documents.get(fileName);
    if (!doc || !primary.trim()) return;
    this._runSearch(doc, primary, source, false);
    if (doc.matches.length > 1) {
      // Re-pick among occurrences by context proximity + biggest font (the
      // scorer falls back to font, then page-proximity, when context is sparse).
      this._applyContextScoring(doc, context);
    }
  }

  /**
   * Run a search against a specific document (not necessarily the active one).
   * useClickedLocation: when true, prefer the exact match at the last clicked
   * (pageIndex,itemIndex) IF that click was in this same doc — used by in-doc
   * search. Cross-probe passes false (the click was in the *other* doc).
   */
  private _runSearch(
    doc: PdfDocument,
    query: string,
    source: 'user' | 'lookup',
    useClickedLocation: boolean,
  ) {
    const prevPage = doc.currentPage;

    doc.searchQuery = query;
    doc.searchSource = query ? source : null;
    doc.lookupHint = null;
    doc.crossProbeHint = null;
    doc.matches = [];
    doc.matchGroups = [];
    doc.activeMatchIndex = -1;
    doc.activeGroupIndex = -1;

    if (!query) {
      doc.activeMatchIndicesCache = new Set();
      doc.matchesByPage = new Map();
      this.notify();
      return;
    }

    if (query.includes('@')) {
      this._searchAtSyntax(doc, query.split('@').map(t => t.trim()).filter(t => t.length > 0));
    } else {
      const terms = query.split(/\s+/).filter(t => t.length > 0);
      if (terms.length > 1) this._searchMultiTerm(doc, terms);
      else this._searchSingleTerm(doc, query);
    }

    doc.matchesByPage = new Map();
    for (const m of doc.matches) {
      let arr = doc.matchesByPage.get(m.pageIndex);
      if (!arr) { arr = []; doc.matchesByPage.set(m.pageIndex, arr); }
      arr.push(m);
    }

    if (doc.matches.length > 0) {
      let bestIdx = -1;
      if (useClickedLocation) {
        const loc = this._lastClickedLocation;
        if (loc && loc.fileName === doc.fileName) {
          for (let i = 0; i < doc.matches.length; i++) {
            const m = doc.matches[i];
            if (m.pageIndex === loc.pageIndex && m.itemIndex === loc.itemIndex) { bestIdx = i; break; }
          }
          this._lastClickedLocation = null; // consume
        }
      }

      if (bestIdx < 0) {
        const prevPageIdx = prevPage - 1;
        bestIdx = 0;
        let bestDist = Infinity;
        for (let i = 0; i < doc.matches.length; i++) {
          const dist = Math.abs(doc.matches[i].pageIndex - prevPageIdx);
          if (dist < bestDist) { bestDist = dist; bestIdx = i; if (dist === 0) break; }
        }
      }

      if (doc.matchGroups.length > 0) {
        const g = doc.matchGroups.findIndex(group => group.includes(bestIdx));
        doc.activeGroupIndex = g >= 0 ? g : 0;
        doc.activeMatchIndex = doc.matchGroups[doc.activeGroupIndex][0];
      } else {
        doc.activeMatchIndex = bestIdx;
        doc.activeGroupIndex = -1;
      }
      doc.currentPage = doc.matches[doc.activeMatchIndex].pageIndex + 1;
    }

    this._rebuildActiveIndicesCache(doc);
    this.notify();
  }

  private _rebuildActiveIndicesCache(d: PdfDocument) {
    if (d.matchGroups.length > 0 && d.activeGroupIndex >= 0) {
      d.activeMatchIndicesCache = new Set(d.matchGroups[d.activeGroupIndex]);
    } else if (d.activeMatchIndex >= 0) {
      d.activeMatchIndicesCache = new Set([d.activeMatchIndex]);
    } else {
      d.activeMatchIndicesCache = new Set();
    }
  }

  /**
   * Re-pick the active match among already-found `primary` occurrences using
   * the geometric scorer in pdf-lookup-score. Only scans pages that contain a
   * match (few) and a capped number of context-term hits — no extra
   * full-document passes. Nets are matched in cross-item dense text; pin tokens
   * are matched as discrete glyph-run items (their own text items), which also
   * sidesteps dense-text concatenation false-positives like "1"+"2" → "12".
   */
  private _applyContextScoring(doc: PdfDocument, context: LookupContextTerm[]) {
    if (doc.matches.length === 0) return;

    const nets: string[] = [];
    const pins: string[] = [];
    for (const t of context) {
      const norm = t.text.trim().toLowerCase();
      if (!norm) continue;
      if (t.kind === 'net') nets.push(norm);
      // Keep only distinctive pin names (ball coords like "A1"); drop purely
      // numeric pin numbers — they are sequential, non-distinctive, and appear
      // densely in pin/connector tables, biasing the pick toward those tables.
      else if (!/^\d+$/.test(norm)) pins.push(norm);
    }

    const candidates: LookupCandidate[] = doc.matches.map((m, i) => ({
      matchIndex: i,
      page: m.pageIndex,
      x: m.item.transform[4],
      y: m.item.transform[5],
      fontSize: pdfFontSize(m.item.transform) || 10,
    }));

    const pages = new Set<number>();
    for (const m of doc.matches) pages.add(m.pageIndex);

    const pinSet = new Set(pins);
    const contextHits: LookupContextHit[] = [];
    // Skip the page scans entirely when there is no net/pin context — the
    // scorer still runs (below) and falls back to biggest-font / proximity.
    for (const pi of (nets.length || pinSet.size) ? pages : []) {
      const items = doc.textPages[pi];
      if (!items) continue;
      const lines = getMergedLines(items);
      // Nets — cross-item dense-text substring (an identifier may be split).
      for (const net of nets) {
        let count = 0;
        for (const line of lines) {
          if (count >= this._lookupTermCap) break;
          const lower = line.denseText.toLowerCase();
          let pos = 0;
          while ((pos = lower.indexOf(net, pos)) !== -1 && count < this._lookupTermCap) {
            let ii = -1;
            for (let c = pos; c < pos + net.length; c++) {
              if (line.denseCharToItem[c] >= 0) { ii = line.denseCharToItem[c]; break; }
            }
            if (ii >= 0) {
              const it = items[ii];
              contextHits.push({ page: pi, x: it.transform[4], y: it.transform[5], term: 'net:' + net, weight: 2 });
              count++;
            }
            pos += net.length;
          }
        }
      }
      // Pins — discrete glyph-run items (pin numbers are their own text items).
      if (pinSet.size > 0) {
        for (const it of items) {
          const s = it.str.trim().toLowerCase();
          if (s && pinSet.has(s)) {
            contextHits.push({ page: pi, x: it.transform[4], y: it.transform[5], term: 'pin:' + s, weight: 1 });
          }
        }
      }
    }

    const result = scoreLookupCandidates(
      candidates, contextHits,
      { xGapMul: this._lookupXGap, yGapMul: this._lookupYGap },
      doc.currentPage - 1,
    );
    // -1 → no context AND no font signal; keep _runSearch's page-proximity pick.
    if (result.bestMatchIndex < 0) return;

    doc.activeMatchIndex = result.bestMatchIndex;
    doc.activeGroupIndex = -1;
    doc.currentPage = doc.matches[result.bestMatchIndex].pageIndex + 1;
    this._rebuildActiveIndicesCache(doc);
    log.pdf.log(`lookup score: best match #${result.bestMatchIndex} on page ${doc.currentPage} (${contextHits.length} ctx hits)`);
    this.notify();
  }

  /** TERM1@TERM2 syntax: whole-page co-occurrence, one group per page where all terms appear.
   *  No proximity window — any position on the page counts. Zoom fits all terms in view. */
  private _searchAtSyntax(d: PdfDocument, terms: string[]) {
    if (terms.length === 0) return;
    const termsLower = terms.map(t => t.toLowerCase());

    for (let pi = 0; pi < d.textPages.length; pi++) {
      const items = d.textPages[pi];
      const lines = getMergedLines(items);
      const pageMatches: PdfTextMatch[] = [];
      let allFound = true;

      for (const term of termsLower) {
        let found = false;
        for (const line of lines) {
          // Dense text — @-separated terms are whitespace-free identifiers.
          const lower = line.denseText.toLowerCase();
          const pos = lower.indexOf(term);
          if (pos !== -1) {
            // Find the primary item for this match (first contributing item)
            let bestItem = -1;
            let bestCharStart = 0;
            for (let c = pos; c < pos + term.length; c++) {
              if (line.denseCharToItem[c] >= 0) { bestItem = line.denseCharToItem[c]; bestCharStart = line.denseCharToOffset[c]; break; }
            }
            if (bestItem >= 0) {
              pageMatches.push({ pageIndex: pi, itemIndex: bestItem, charStart: bestCharStart, charEnd: Math.min(bestCharStart + term.length, items[bestItem].str.length), item: items[bestItem] });
              found = true;
              break; // first occurrence per term per page
            }
          }
        }
        if (!found) { allFound = false; break; }
      }

      if (allFound && pageMatches.length === terms.length) {
        const groupIndices: number[] = [];
        for (const m of pageMatches) { groupIndices.push(d.matches.length); d.matches.push(m); }
        d.matchGroups.push(groupIndices);
      }
    }
  }

  private _searchSingleTerm(d: PdfDocument, query: string) {
    const qLower = query.toLowerCase();
    // Single-term queries never contain spaces (multi-term branches split on
    // \s+), so search the dense line text — that way identifiers like
    // "-PWRSW_EC" still match when pdf.js splits the glyph run with a wide
    // reported gap between "-" and "PWRSW_EC".
    for (let pi = 0; pi < d.textPages.length; pi++) {
      const items = d.textPages[pi];
      const lines = getMergedLines(items);
      for (const line of lines) {
        const lower = line.denseText.toLowerCase();
        let pos = 0;
        while ((pos = lower.indexOf(qLower, pos)) !== -1) {
          // Map match back to original items — find all items that contribute to this match
          const matchEnd = pos + qLower.length;
          const itemsHit = new Set<number>();
          for (let c = pos; c < matchEnd; c++) {
            if (line.denseCharToItem[c] >= 0) itemsHit.add(line.denseCharToItem[c]);
          }
          // Create a match for each item that contributes (so all get highlighted)
          for (const ii of itemsHit) {
            const item = items[ii];
            // Compute char range within this specific item
            let itemCharStart = item.str.length, itemCharEnd = 0;
            for (let c = pos; c < matchEnd; c++) {
              if (line.denseCharToItem[c] === ii) {
                itemCharStart = Math.min(itemCharStart, line.denseCharToOffset[c]);
                itemCharEnd = Math.max(itemCharEnd, line.denseCharToOffset[c] + 1);
              }
            }
            d.matches.push({
              pageIndex: pi,
              itemIndex: ii,
              charStart: itemCharStart,
              charEnd: itemCharEnd,
              item,
            });
          }
          pos += qLower.length;
        }
      }
    }
  }

  private _searchMultiTerm(d: PdfDocument, terms: string[]) {
    const termsLower = terms.map(t => t.toLowerCase());

    for (let pi = 0; pi < d.textPages.length; pi++) {
      const items = d.textPages[pi];
      const lines = getMergedLines(items);

      // Find all hits per term using dense line text (each term is split on
      // \s+ so it never contains whitespace — identifiers split across items
      // by pdf.js must still match).
      const termHits: { ii: number; charStart: number; charEnd: number; x: number; y: number; fontSize: number }[][] = [];
      for (const term of termsLower) {
        const hits: typeof termHits[0] = [];
        for (const line of lines) {
          const lower = line.denseText.toLowerCase();
          let pos = 0;
          while ((pos = lower.indexOf(term, pos)) !== -1) {
            // Find the primary item for spatial positioning
            let primaryItem = -1;
            let primaryCharStart = 0;
            for (let c = pos; c < pos + term.length; c++) {
              if (line.denseCharToItem[c] >= 0) {
                primaryItem = line.denseCharToItem[c];
                primaryCharStart = line.denseCharToOffset[c];
                break;
              }
            }
            if (primaryItem >= 0) {
              const pItem = items[primaryItem];
              const fs = pdfFontSize(pItem.transform) || line.fontSize;
              hits.push({
                ii: primaryItem,
                charStart: primaryCharStart,
                charEnd: Math.min(primaryCharStart + term.length, pItem.str.length),
                x: pItem.transform[4],
                y: pItem.transform[5],
                fontSize: fs,
              });
            }
            pos += term.length;
          }
        }
        termHits.push(hits);
      }

      if (termHits.some(h => h.length === 0)) continue;

      for (const anchor of termHits[0]) {
        const groupIndices: number[] = [];

        const anchorIdx = d.matches.length;
        d.matches.push({
          pageIndex: pi,
          itemIndex: anchor.ii,
          charStart: anchor.charStart,
          charEnd: anchor.charEnd,
          item: items[anchor.ii],
        });
        groupIndices.push(anchorIdx);

        const xTol = anchor.fontSize * this._multiTermXGap;
        let prevY = anchor.y;
        const maxGap = anchor.fontSize * this._multiTermYGap;
        let chainOk = true;

        for (let ti = 1; ti < termsLower.length; ti++) {
          let best: typeof termHits[0][0] | null = null;
          let bestDist = Infinity;

          for (const hit of termHits[ti]) {
            if (hit.y >= prevY) continue;
            if (Math.abs(hit.x - anchor.x) > xTol) continue;
            const dist = prevY - hit.y;
            if (dist > maxGap) continue;
            if (dist < bestDist) {
              bestDist = dist;
              best = hit;
            }
          }

          if (!best) {
            chainOk = false;
            break;
          }

          const matchIdx = d.matches.length;
          d.matches.push({
            pageIndex: pi,
            itemIndex: best.ii,
            charStart: best.charStart,
            charEnd: best.charEnd,
            item: items[best.ii],
          });
          groupIndices.push(matchIdx);
          prevY = best.y;
        }

        if (chainOk) {
          d.matchGroups.push(groupIndices);
        } else {
          d.matches.length = anchorIdx;
        }
      }
    }
  }

  nextMatch() { this._stepMatch(1); }
  prevMatch() { this._stepMatch(-1); }

  /** Set the active match to a specific index (silent — won't re-trigger nav UI). */
  setActiveMatchIndex(idx: number) {
    const d = this._active;
    if (!d) return;
    this._setActiveMatchInDoc(d, idx);
  }

  private _setActiveMatchInDoc(d: PdfDocument, idx: number) {
    if (idx < 0 || idx >= d.matches.length) return;
    d.activeMatchIndex = idx;
    if (d.matchGroups.length > 0) {
      const g = d.matchGroups.findIndex(group => group.includes(idx));
      if (g >= 0) d.activeGroupIndex = g;
    }
    d.currentPage = d.matches[idx].pageIndex + 1;
    d.matchNavSeq++;
    this._rebuildActiveIndicesCache(d);
    this._touchNavMatch(d);
    this.notify();
  }

  /** Stepping within a query updates the history entry that recorded it (§3.3). */
  private _touchNavMatch(d: PdfDocument) {
    const m = d.activeMatchIndex >= 0 ? d.matches[d.activeMatchIndex] : undefined;
    navHistoryStore.touchPdfMatch(d.fileName, d.currentPage,
      m ? { pageIndex: m.pageIndex, itemIndex: m.itemIndex, charStart: m.charStart, charEnd: m.charEnd } : undefined);
  }

  private _stepMatch(delta: 1 | -1) {
    if (!this._active) return;
    this._stepMatchInDoc(this._active, delta);
  }

  private _stepMatchInDoc(d: PdfDocument, delta: 1 | -1) {
    if (d.matches.length === 0) return;
    if (d.matchGroups.length > 0) {
      d.activeGroupIndex = (d.activeGroupIndex + delta + d.matchGroups.length) % d.matchGroups.length;
      d.activeMatchIndex = d.matchGroups[d.activeGroupIndex][0];
    } else {
      d.activeMatchIndex = (d.activeMatchIndex + delta + d.matches.length) % d.matches.length;
    }
    d.currentPage = d.matches[d.activeMatchIndex].pageIndex + 1;
    d.matchNavSeq++;
    this._rebuildActiveIndicesCache(d);
    this._touchNavMatch(d);
    this.notify();
  }

  // ── PDF↔PDF cross-lookup ──────────────────────────────────────────────
  /** The persisted partner for fileName (open or not), or null. */
  getLinkedDoc(fileName: string): string | null { return this._links.get(fileName); }

  /** The partner only if it is currently open, or null. */
  getLiveLinkedDoc(fileName: string): string | null {
    return this._links.getLive(fileName, (f) => this._documents.has(f));
  }

  /** Establish a symmetric 1:1 link between two open PDFs. */
  linkDocs(a: string, b: string): void {
    this._links.link(a, b);
    this.notify();
  }

  /** Remove the link on a (and its partner). */
  unlinkDoc(a: string): void {
    this._links.unlink(a);
    this.notify();
  }

  /**
   * Drive the linked document's search for `word`:
   *  - first probe (or a different word): run a fresh search, jump to the match
   *    nearest the target's current page;
   *  - re-probing the same word: advance to the next occurrence (cycle).
   * Sets a hint on the SOURCE doc when the partner is closed or has no match.
   * Never changes the active document.
   */
  crossProbe(sourceFileName: string, word: string): void {
    const source = this._documents.get(sourceFileName) ?? null;
    const targetName = this.getLiveLinkedDoc(sourceFileName);
    if (!targetName) {
      if (source && this._links.get(sourceFileName)) {
        source.crossProbeHint = t('toast.pdf.linkedNotOpen', 'Linked PDF not open');
        this.notify();
      }
      return;
    }
    const target = this._documents.get(targetName);
    if (!target) return;

    const q = word.trim();
    if (!q) return;

    const from = source ? `${sourceFileName} · p.${source.currentPage}` : sourceFileName;
    const sameQuery = target.searchQuery.toUpperCase() === q.toUpperCase();
    if (sameQuery && target.searchSource === 'lookup' && target.matches.length > 0) {
      if (source) source.crossProbeHint = null;   // success — clear any stale hint
      this._stepMatchInDoc(target, 1);             // cycle to next occurrence (notifies)
      navHistoryStore.record({ cause: 'lookup', place: this.navPlaceFor(targetName), query: { surface: 'pdf', text: q }, from });
      return;
    }

    this._runSearch(target, q, 'lookup', false);   // fresh search (notifies)
    if (target.matches.length > 0) {
      navHistoryStore.record({ cause: 'lookup', place: this.navPlaceFor(targetName), query: { surface: 'pdf', text: q, results: target.matches.length }, from });
    }
    if (source) {
      source.crossProbeHint = target.matches.length === 0
        ? t('toast.pdf.noMatchIn', 'No match for {term} in {file}', { term: q, file: targetName })
        : null;
      this.notify();
    }
  }

  setMultiTermYGap(value: number) {
    this._multiTermYGap = value;
    this._rerunMultiTerm();
  }

  setMultiTermXGap(value: number) {
    this._multiTermXGap = value;
    this._rerunMultiTerm();
  }

  private _rerunMultiTerm() {
    const active = this._active;
    if (active?.searchQuery && this.isMultiTerm) {
      this.searchText(active.searchQuery, active.searchSource ?? 'user');
    } else {
      this.notify();
    }
  }

  getTextItemsForPage(pageIndex: number): PdfTextItem[] {
    return this._active?.textPages[pageIndex] ?? [];
  }

  getMatchesForPage(pageIndex: number): PdfTextMatch[] {
    return this._active?.matchesByPage.get(pageIndex) ?? [];
  }

  getDocTextItemsForPage(fileName: string, pageIndex: number): PdfTextItem[] {
    return this._documents.get(fileName)?.textPages[pageIndex] ?? [];
  }

  // Watermark filtering used to live here as a `getWatermarkSizes` +
  // `invalidateWatermarkSizes` pair driving a client-side `operationsFilter`
  // callback. That whole machinery is gone — the patched pdf.js worker now
  // drops watermark `showText` ops at parse time, so the operator stream
  // never carries them. See `src/frontend/patches/README.md`.

  /** Count occurrences of `query` across all pages of a loaded document.
   *  Searches merged-line dense text so identifiers split across pdf.js
   *  text items (e.g. "-PWRSW_EC" rendered as "-" + "PWRSW_EC") still count. */
  countTextMatches(fileName: string, query: string): number {
    const doc = this._documents.get(fileName);
    if (!doc?.textPages || !query) return 0;
    const ql = query.toLowerCase();
    let count = 0;
    for (const pageItems of doc.textPages) {
      const lines = getMergedLines(pageItems);
      for (const line of lines) {
        const text = line.denseText.toLowerCase();
        let pos = 0;
        while ((pos = text.indexOf(ql, pos)) !== -1) {
          count++;
          pos += ql.length;
        }
      }
    }
    return count;
  }

  /** Async version of countTextMatches that yields to the event loop every N
   *  pages so it doesn't block the main thread. Used by the right-click
   *  context menu, which opens instantly with placeholder counts and fills
   *  them in as each promise resolves.
   *
   *  Returns -1 if the AbortSignal fires (caller can ignore the result).
   *  Yields every 8 pages — small enough to keep the UI responsive even on
   *  100+ page PDFs, large enough that the per-page cost dominates the
   *  per-yield setTimeout cost. */
  async countTextMatchesAsync(
    fileName: string,
    query: string,
    signal?: AbortSignal,
  ): Promise<number> {
    const doc = this._documents.get(fileName);
    if (!doc?.textPages || !query) return 0;
    const ql = query.toLowerCase();
    let count = 0;
    let pagesSinceYield = 0;
    for (const pageItems of doc.textPages) {
      if (signal?.aborted) return -1;
      const lines = getMergedLines(pageItems);
      for (const line of lines) {
        const text = line.denseText.toLowerCase();
        let pos = 0;
        while ((pos = text.indexOf(ql, pos)) !== -1) {
          count++;
          pos += ql.length;
        }
      }
      if (++pagesSinceYield >= 8) {
        pagesSinceYield = 0;
        await new Promise<void>(resolve => setTimeout(resolve, 0));
      }
    }
    return count;
  }

  getDocMatchesForPage(fileName: string, pageIndex: number): PdfTextMatch[] {
    return this._documents.get(fileName)?.matchesByPage.get(pageIndex) ?? [];
  }

  // --- Follow target (silent navigation, no highlights) ---

  /** Navigate to the first page containing `query` and set a zoom target, without highlighting. */
  navigateToText(query: string): void {
    const d = this._active;
    if (!d || d.textPages.length === 0) {
      log.pdf.log(`navigateToText: no active doc or no text pages`);
      return;
    }

    const terms = query.split('@').map(t => t.trim().toLowerCase()).filter(t => t.length > 0);
    if (terms.length === 0) return;

    // Format: net@component — last term is component (mandatory), preceding are nets (optional)
    const component = terms[terms.length - 1]; // component name — mandatory
    const nets = terms.slice(0, -1); // net names — optional disambiguation

    log.pdf.log(`navigateToText: component="${component}" nets=[${nets.join(', ')}] pages=${d.textPages.length}`);

    let fallbackPage = -1;
    let fallbackItems: PdfTextItem[] = [];

    for (let pi = 0; pi < d.textPages.length; pi++) {
      const items = d.textPages[pi];
      const lines = getMergedLines(items);

      // Check mandatory primary term (component name) first — dense text so
      // identifiers split across items by pdf.js still match.
      let primaryItem: PdfTextItem | null = null;
      for (const line of lines) {
        const pos = line.denseText.toLowerCase().indexOf(component);
        if (pos !== -1) {
          // Find the first contributing item for zoom target
          for (let c = pos; c < pos + component.length; c++) {
            if (line.denseCharToItem[c] >= 0) { primaryItem = items[line.denseCharToItem[c]]; break; }
          }
          if (primaryItem) break;
        }
      }
      if (!primaryItem) continue;

      // Track first page with component name as fallback
      if (fallbackPage === -1) {
        fallbackPage = pi;
        fallbackItems = [primaryItem];
      }

      if (nets.length > 0) {
        // Try to match all net terms on this page for best disambiguation
        const matchedItems: PdfTextItem[] = [primaryItem];
        let allNetsFound = true;
        for (const net of nets) {
          let netItem: PdfTextItem | null = null;
          for (const line of lines) {
            const pos = line.denseText.toLowerCase().indexOf(net);
            if (pos !== -1) {
              for (let c = pos; c < pos + net.length; c++) {
                if (line.denseCharToItem[c] >= 0) { netItem = items[line.denseCharToItem[c]]; break; }
              }
              if (netItem) break;
            }
          }
          if (!netItem) { allNetsFound = false; break; }
          matchedItems.push(netItem);
        }
        if (allNetsFound) {
          log.pdf.log(`navigateToText: full match on page ${pi + 1} (${matchedItems.length} items)`);
          d.currentPage = pi + 1;
          this._followTarget = { pageIndex: pi, items: matchedItems };
          this.notify();
          return;
        }
      } else {
        // No nets — primary-only match is sufficient
        log.pdf.log(`navigateToText: primary-only match on page ${pi + 1}`);
        d.currentPage = pi + 1;
        this._followTarget = { pageIndex: pi, items: [primaryItem] };
        this.notify();
        return;
      }
    }

    // Fallback: navigate to first page with component name
    if (fallbackPage !== -1) {
      log.pdf.log(`navigateToText: fallback to page ${fallbackPage + 1} (primary only, nets not all found)`);
      d.currentPage = fallbackPage + 1;
      this._followTarget = { pageIndex: fallbackPage, items: fallbackItems };
      this.notify();
    } else {
      log.pdf.log(`navigateToText: no match found for "${component}"`);
    }
  }

  /** Show a "double-click to search" tooltip for a specific PDF document. */
  setLookupHint(fileName: string, componentName: string): void {
    const d = this._documents.get(fileName);
    if (!d) return;
    d.lookupHint = componentName;
    this.notify();
  }

  /** Clear the lookup hint (e.g. on timeout or user interaction). */
  clearLookupHint(fileName: string): void {
    const d = this._documents.get(fileName);
    if (!d || !d.lookupHint) return;
    d.lookupHint = null;
    this.notify();
  }

  /** Clear the cross-probe hint (e.g. on timeout). */
  clearCrossProbeHint(fileName: string): void {
    const d = this._documents.get(fileName);
    if (!d || !d.crossProbeHint) return;
    d.crossProbeHint = null;
    this.notify();
  }

  /** Consume the follow target (called by PdfViewerPanel after zooming). */
  consumeFollowTarget(): FollowTarget | null {
    const t = this._followTarget;
    this._followTarget = null;
    return t;
  }

  // --- Bookmarks ---

  addBookmark(page: number, zoom: number, panX: number, panY: number) {
    const d = this._active;
    if (!d) return;
    const bm: PdfBookmark = {
      id: bookmarkId(),
      page, zoom, panX, panY,
      label: `p${page}`,
    };
    d.bookmarks = [...d.bookmarks, bm];
    saveBookmarks(d.fileName, d.bookmarks);
    this.notify();
  }

  updateBookmark(id: string, page: number, zoom: number, panX: number, panY: number) {
    const d = this._active;
    if (!d) return;
    d.bookmarks = d.bookmarks.map(b =>
      b.id === id ? { ...b, page, zoom, panX, panY } : b,
    );
    saveBookmarks(d.fileName, d.bookmarks);
    this.notify();
  }

  renameBookmark(id: string, label: string) {
    const d = this._active;
    if (!d) return;
    d.bookmarks = d.bookmarks.map(b =>
      b.id === id ? { ...b, label: label || `p${b.page}` } : b,
    );
    saveBookmarks(d.fileName, d.bookmarks);
    this.notify();
  }

  removeBookmark(id: string) {
    const d = this._active;
    if (!d) return;
    d.bookmarks = d.bookmarks.filter(b => b.id !== id);
    saveBookmarks(d.fileName, d.bookmarks);
    this.notify();
  }

  /** Close the active document and remove it from memory */
  close() {
    const d = this._active;
    if (d) {
      d.doc.destroy();
      d.strippedDoc?.destroy();
      this._documents.delete(d.fileName);
      this._pagesUsed.delete(d.fileName);
    }
    this._activeFileName = null;
    this.notify();
  }

  /** Debug: dump extracted text to a new browser tab for inspection.
   *  Shows raw items, merged lines, and item boundaries per page. */
  dumpTextToNewTab(fileName?: string) {
    const d = fileName ? this._documents.get(fileName) : this._active;
    if (!d) { log.pdf.warn('dumpText: no document'); return; }

    const lines: string[] = [];
    lines.push('<!DOCTYPE html><html><head><meta charset="utf-8">');
    lines.push(`<title>PDF Text Dump: ${d.fileName}</title>`);
    lines.push('<style>');
    lines.push('body { font-family: monospace; background: #1a1a2e; color: #e0e0e0; margin: 20px; }');
    lines.push('h1 { color: #00d4ff; }');
    lines.push('h2 { color: #ff6b9d; border-bottom: 1px solid #333; padding-bottom: 4px; margin-top: 32px; }');
    lines.push('h3 { color: #ffd93d; margin-top: 16px; }');
    lines.push('.item { background: #16213e; padding: 2px 6px; margin: 1px 0; border-left: 3px solid #0f3460; }');
    lines.push('.merged { background: #1a3a2a; padding: 4px 8px; margin: 2px 0; border-left: 3px solid #00b894; white-space: pre-wrap; word-break: break-all; }');
    lines.push('.meta { color: #888; font-size: 0.85em; }');
    lines.push('.empty { color: #666; font-style: italic; }');
    lines.push('.stats { background: #2d2d44; padding: 8px 12px; border-radius: 4px; margin-bottom: 16px; }');
    lines.push('</style></head><body>');
    lines.push(`<h1>PDF Text Dump: ${this._escHtml(d.fileName)}</h1>`);
    lines.push(`<div class="stats">Pages: ${d.pageCount} | Extracted: ${d.textPages.length} | Total items: ${d.textPages.reduce((s, p) => s + p.length, 0)}</div>`);

    for (let pi = 0; pi < d.textPages.length; pi++) {
      const items = d.textPages[pi];
      const merged = getMergedLines(items);
      lines.push(`<h2>Page ${pi + 1} (${items.length} items → ${merged.length} lines)</h2>`);

      // Merged lines view
      lines.push('<h3>Merged Lines</h3>');
      if (merged.length === 0) {
        lines.push('<div class="empty">No text on this page</div>');
      }
      for (let li = 0; li < merged.length; li++) {
        const ml = merged[li];
        lines.push(`<div class="merged">${this._escHtml(ml.text)} <span class="meta">[y=${ml.y.toFixed(1)} x=${ml.x.toFixed(1)} fs=${ml.fontSize.toFixed(1)} items=${ml.itemIndices.length}]</span></div>`);
      }

      // Raw items view
      lines.push('<h3>Raw Items</h3>');
      for (let ii = 0; ii < items.length; ii++) {
        const item = items[ii];
        const t = item.transform;
        lines.push(`<div class="item">[${ii}] "${this._escHtml(item.str)}" <span class="meta">x=${t[4].toFixed(1)} y=${t[5].toFixed(1)} w=${item.width.toFixed(1)} h=${item.height.toFixed(1)} font=${item.fontName}</span></div>`);
      }
    }

    lines.push('</body></html>');
    const blob = new Blob([lines.join('\n')], { type: 'text/html' });
    const url = URL.createObjectURL(blob);
    window.open(url, '_blank');
    // Clean up after a delay
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  }

  private _escHtml(s: string): string {
    return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  /** Close a specific document by filename */
  closeFile(fileName: string) {
    this.endLoad(fileName);   // a failed or half-finished load ends with its panel
    const d = this._documents.get(fileName);
    if (!d) return;
    const t = this._cleanupTimers.get(fileName);
    if (t) { clearTimeout(t); this._cleanupTimers.delete(fileName); }
    this._pagesUsed.delete(fileName);
    d.doc.destroy();
    d.strippedDoc?.destroy();
    this._documents.delete(fileName);
    if (this._activeFileName === fileName) {
      this._activeFileName = null;
    }
    this.notify();
  }
}

export const pdfStore = new PdfStore();

// Expose for integration tests (Playwright) — DEV builds only
if (typeof window !== 'undefined' && import.meta.env.DEV) {
  (window as { __pdfStore?: typeof pdfStore }).__pdfStore = pdfStore;
}
