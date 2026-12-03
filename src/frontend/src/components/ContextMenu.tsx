import React, { useEffect, useRef, useSyncExternalStore, useState } from 'react';
import { addWatermarkTerm } from '../store/pdf-filter-actions';
import { IconCopy, IconWorld, IconPin, IconPinFilled, IconShieldPlus, IconSearch, IconMapPin } from '@tabler/icons-react';
import { uiZoom } from '../store/ui-zoom';
import { contextMenuStore } from '../store/context-menu-store';
import type { ContextMenuState } from '../store/context-menu-store';
import { boardStore } from '../store/board-store';
import { pdfStore } from '../store/pdf-store';
import { databankStore, hasBackend } from '../store/databank-store';
import { isLiteBuild } from '../store/build-mode';
import { askAssistant } from '../store/assistant-store';
import { renderSettingsStore } from '../store/render-settings';
import { ensurePdfPanel } from '../store/dockview-api';
import { openBoardSidebarTab } from '../panels/board-viewer-bridge';
import { showSidebarTab } from './Sidebar.utils';
import { openPartCompare } from '../panels/tools/part-compare-open';
import { worklistStore } from '../store/worklist-store';
import { fileInputRefs } from '../store/file-inputs';
import { findInBoardTab, countInBoardTab, findInPdf } from '../store/cross-target-search';
import { SearchScopeBadge } from './SearchScopeBadge';
import { copyText } from '../clipboard';
import { useT } from '../i18n/react';

/** The translator a component gets from `useT()`; helpers outside a component take it as a parameter. */
type TFn = ReturnType<typeof useT>;

/**
 * ============================================================================
 *  KEEP IN SYNC — renderBoardBody() and renderPdfBody() share a UI contract:
 *    • Groups render under muted .context-menu-group-header labels with
 *      separators. Group headers are non-interactive — purely informative.
 *    • Donor rows are one per donor. Row format:
 *          [scope-badge] <donor-short-name> | <default-query> (<default-count>)   [▸]
 *      Clicking the row triggers the default query lookup (component name
 *      in board mode, cursor text in PDF mode). A ▸ spoiler arrow appears
 *      only when extra query variants exist; clicking it expands inline
 *      indented variant rows below.
 *    • Variant rows (only in board mode with pin+net context) render
 *      <queryLabel> (<count>) — no badge; the donor row's badge covers
 *      the whole group.
 *    • Zero-count rows stay clickable — users may jump to a target and
 *      tweak the query there. Do not add `disabled` based on count.
 *    • Spoiler expansion state resets each time the menu reopens.
 *    • PDF donor counts are computed asynchronously via
 *      pdfStore.countTextMatchesAsync — the menu opens immediately
 *      with "(…)" placeholders for any uncomputed count, and React
 *      state updates each row as its promise resolves. Board counts
 *      (countInBoardTab) stay sync. The cache is keyed by
 *      (fileName, lowercased query) and cleared when the menu closes.
 *
 *  Board right-click:
 *      • Default query = componentName.
 *      • Extra variants (under spoiler, PDF donors only): chip@pin, net.
 *      • Extra variants (under spoiler, board donors): net.
 *      • When neither chip@pin nor net applies, no spoiler arrow shows.
 *
 *  PDF right-click:
 *      • Default query = cursor text item. No extra variants. Ever.
 *      • Donor rows never carry a spoiler arrow — always flat click-to-go.
 *
 *  When changing one body (row format, group structure, badge placement,
 *  spoiler rules, click behavior) update the other so the two right-click
 *  modes stay consistent.
 *    • The header (.context-menu-header) renders the part / pin / net under
 *      the cursor as inline chips — each chip carries a copy-on-click value
 *      plus optional search-on-web and worklist-pin actions. Replaces the
 *      older separate quick-action strip; everything an action could target
 *      now lives in one row next to its name.
 *    • PDF mode header renders the cursor text as a single chip (copy +
 *      search-on-web). A separate "Hide as watermark" item lives inside
 *      renderPdfBody above the donor groups.
 * ============================================================================
 */

let version = 0;
let lastVer = -1;
let cached: ContextMenuState | null = null;

contextMenuStore.subscribe(() => { version++; });

function getSnapshot() {
  if (lastVer !== version || !cached) {
    cached = contextMenuStore.state;
    lastVer = version;
  }
  return cached;
}

function subscribe(cb: () => void) {
  return contextMenuStore.subscribe(cb);
}

/** Strip extension for shorter display labels */
function shortPdfName(fileName: string): string {
  return fileName.replace(/\.pdf$/i, '');
}

/** Strip extension for shorter board display labels */
function shortBoardName(fileName: string): string {
  return fileName.replace(/\.[^.]+$/, '');
}

/** "Ask the assistant" rows for a part (and its pin's net). Shown wherever the
 *  assistant exists (a build with a server); an assistant that is not set up
 *  yet keeps the question in its composer. */
function assistantItems(t: TFn, part: string, pin: string | null | undefined, net: string | null | undefined): React.ReactNode {
  if (isLiteBuild() || !hasBackend()) return null;
  const ask = (q: string) => { contextMenuStore.hide(); void askAssistant(q); };
  // The questions handed to the assistant (the `ask(…)` arguments) are
  // model-facing prompts and stay English on purpose; only the row labels
  // are translated.
  return (
    <>
      <div className="context-menu-label">{t('menu.assistant.header', 'Ask the assistant')}</div>
      <div className="context-menu-item" data-testid="ctx-ai-describe" translate="no" onClick={() => ask(`Describe [p:${part}]: what is it, what does it do on this board, and what should I check on it?`)}>
        {t('menu.assistant.describe', 'Describe {part}', { part })}
      </div>
      <div className="context-menu-item" data-testid="ctx-ai-datasheet" onClick={() => ask(`Find the datasheet for [p:${part}]. Identify the exact part number from the board data and the schematic first, and say how sure you are.`)}>
        {t('menu.assistant.datasheet', 'Find the datasheet')}
      </div>
      <div className="context-menu-item" data-testid="ctx-ai-equivalent" onClick={() => ask(`Find replacement parts for [p:${part}]: same package and pinout, compatible ratings. Say what to double-check before using one.`)}>
        {t('menu.assistant.equivalent', 'Find an equivalent')}
      </div>
      {net && (
        <div className="context-menu-item" data-testid="ctx-ai-net-source" translate="no" onClick={() => ask(`Where does [n:${net}] come from${pin ? ` (seen on [p:${part}:${pin}])` : ''}? Trace it back to its source and tell me what to measure on the way.`)}>
          {t('menu.assistant.netSource', 'Where does {net} come from?', { net })}
        </div>
      )}
      <div className="context-menu-separator" />
    </>
  );
}

export function ContextMenu() {
  const t = useT();
  const state = useSyncExternalStore(subscribe, getSnapshot);
  const menuRef = useRef<HTMLDivElement>(null);
  const [expandedSpoilers, setExpandedSpoilers] = useState<Set<string>>(new Set());
  const toggleSpoiler = (key: string) => {
    setExpandedSpoilers(prev => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key); else next.add(key);
      return next;
    });
  };

  // Async PDF count cache: rowKey -> count (-1 = pending placeholder).
  // Populated on menu open by a useEffect that dispatches countTextMatchesAsync
  // for each unique (fileName, query) the rendered rows need.
  const [pdfCounts, setPdfCounts] = useState<Map<string, number>>(new Map());

  const pdfCountKey = (fileName: string, query: string) => `${fileName} ${query.toLowerCase()}`;
  const lookupPdfCount = (fileName: string, query: string): number | null => {
    const v = pdfCounts.get(pdfCountKey(fileName, query));
    return v === undefined ? null : v;
  };

  // Clamp menu position to viewport after render
  useEffect(() => {
    const el = menuRef.current;
    if (!el || !state.visible) return;
    const rect = el.getBoundingClientRect();
    const maxX = window.innerWidth - 8;
    const maxY = window.innerHeight - 8;
    if (rect.right > maxX) el.style.left = `${state.screenX - (rect.right - maxX)}px`;
    if (rect.bottom > maxY) el.style.top = `${state.screenY - (rect.bottom - maxY)}px`;
  }, [state.visible, state.screenX, state.screenY]);

  // Reset spoiler state each time the menu opens — default-collapsed UX.
  const [trackedVisible, setTrackedVisible] = useState(false);
  if (state.visible !== trackedVisible) {
    setTrackedVisible(state.visible);
    if (state.visible && expandedSpoilers.size > 0) setExpandedSpoilers(new Set());
  }

  useEffect(() => {
    if (!state.visible) return;
    const handleClick = () => contextMenuStore.hide();
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') contextMenuStore.hide();
    };
    // A touch anywhere outside closes it too. iOS Safari dispatches no
    // `click` for a tap on a non-interactive area, and a pan or pinch on the
    // board produces none anywhere, so on a tablet the click listener alone
    // left the menu open over the board (2026-10-02). Capture phase, so it
    // closes before the board starts its own gesture. Mouse and pen keep the
    // click behaviour they had.
    const handlePointerDown = (e: PointerEvent) => {
      if (e.pointerType !== 'touch') return;
      if (menuRef.current && menuRef.current.contains(e.target as Node)) return;
      contextMenuStore.hide();
    };
    document.addEventListener('click', handleClick);
    document.addEventListener('keydown', handleKey);
    document.addEventListener('pointerdown', handlePointerDown, true);
    return () => {
      document.removeEventListener('click', handleClick);
      document.removeEventListener('keydown', handleKey);
      document.removeEventListener('pointerdown', handlePointerDown, true);
    };
  }, [state.visible]);

  useEffect(() => {
    if (!state.visible) {
      // Menu closed — let inflight requests cancel via the cleanup below;
      // the cache stays warm. Cache entries are keyed by (fileName, query)
      // so they remain valid across reopens. Calling setPdfCounts here
      // would synchronously update state inside the effect — banned by
      // react-x/no-set-state-in-effect — and is unnecessary anyway.
      return;
    }
    const controller = new AbortController();
    const needs: Array<{ fileName: string; query: string }> = [];
    if (state.source === 'board') {
      const compName = state.componentName;
      const pinId = state.pinId;
      const netName = state.netName;
      const chipPinQuery = pinId ? `${pinId}@${compName}` : null;
      const allOpenPdfs = pdfStore.loadedFileNames;
      for (const fileName of allOpenPdfs) {
        if (compName) needs.push({ fileName, query: compName });
        if (chipPinQuery) needs.push({ fileName, query: chipPinQuery });
        if (netName) needs.push({ fileName, query: netName });
      }
    } else {
      // PDF mode: scan all OTHER open PDFs for the cursor query.
      const originPdf = state.originPdfFileName;
      const allOpenPdfs = pdfStore.loadedFileNames;
      for (const fileName of allOpenPdfs) {
        if (fileName !== originPdf && state.query) {
          needs.push({ fileName, query: state.query });
        }
      }
    }
    // Deduplicate
    const seen = new Set<string>();
    const unique = needs.filter(n => {
      const k = pdfCountKey(n.fileName, n.query);
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });
    // Dispatch all in parallel (each yields internally so they interleave).
    for (const { fileName, query } of unique) {
      const k = pdfCountKey(fileName, query);
      pdfStore.countTextMatchesAsync(fileName, query, controller.signal).then(count => {
        if (controller.signal.aborted || count < 0) return;
        setPdfCounts(prev => {
          if (prev.has(k)) return prev; // already set
          const next = new Map(prev);
          next.set(k, count);
          return next;
        });
      });
    }
    return () => controller.abort();
  }, [state.visible, state.source, state.componentName, state.pinId, state.netName, state.query, state.originPdfFileName]);

  if (!state.visible) return null;

  // ── Board-mode derivations ───────────────────────────────────────────────
  const activeTab = boardStore.tabs.find(tab => tab.id === boardStore.activeTabId);
  const boundPdfNames = activeTab?.pdfFileNames ?? [];
  const allOpenPdfNames = pdfStore.loadedFileNames;
  const boundOpen = boundPdfNames.filter(n => allOpenPdfNames.includes(n));
  const otherPdfNames = allOpenPdfNames.filter(n => !boundOpen.includes(n));
  // Split other open PDFs into donor / non-donor based on pdf_donors membership.
  // fileByFilename is an O(N) scan but called only at menu-open time.
  const otherDonorPdfNames = otherPdfNames.filter(n => {
    const f = databankStore.fileByFilename(n);
    return f ? databankStore.isDonor(f.id) : false;
  });
  const otherNonDonorPdfNames = otherPdfNames.filter(n => {
    const f = databankStore.fileByFilename(n);
    return f ? !databankStore.isDonor(f.id) : true; // unknown = keep in non-donor group
  });
  const otherBoardTabs = boardStore.tabs.filter(
    tab => tab.id !== boardStore.activeTabId && tab.board !== null,
  );

  // ── PDF-mode derivations ─────────────────────────────────────────────────
  const originPdf = state.originPdfFileName;
  const boundBoardTabs = boardStore.tabs.filter(
    tab => tab.board !== null && tab.pdfFileNames.includes(originPdf),
  );
  const otherBoardsForPdf = boardStore.tabs.filter(
    tab => tab.board !== null && !tab.pdfFileNames.includes(originPdf),
  );
  const otherPdfsForPdf = allOpenPdfNames.filter(n => n !== originPdf);

  // Auto-expand donor groups when there are few of them. Mirrors the
  // file-tree disclosure pattern: small lists default to open. Threshold
  // chosen so a typical chip with one or two linked PDFs and at most a
  // sibling board tab pre-expands; anything denser stays collapsed. While
  // the auto-expand flag is on, `expandedSpoilers` tracks rows the user
  // has *collapsed*; otherwise it tracks rows the user has *expanded*. The
  // chevron toggle is a plain add/remove either way.
  const totalDonorRows =
    state.source === 'board'
      ? boundOpen.length + otherPdfNames.length + otherBoardTabs.length
      : boundBoardTabs.length + otherBoardsForPdf.length + otherPdfsForPdf.length;

  /** Open the Library PDF Search tab with a donor-scoped query. */
  const doSearchAllDonors = (e: React.MouseEvent) => {
    e.stopPropagation();
    const query = state.source === 'board' ? state.componentName : state.query;
    if (!query.trim()) return;
    // requestPdfSearch sets the pending request + switches to the search view
    // reactively (notify), so LibraryPanel consumes it even when it is already
    // on the PDF tab (where setViewMode would be a no-op). showSidebarTab
    // ensures the sidebar is open + on the Library tab.
    databankStore.requestPdfSearch(query.trim(), 'donor');
    showSidebarTab('library');
    contextMenuStore.hide();
  };
  const autoExpandDonors = totalDonorRows > 0 && totalDonorRows < 5;

  // ── Shared click dispatchers ────────────────────────────────────────────
  const doPdfSearch = (e: React.MouseEvent, pdfFileName: string, query: string) => {
    e.stopPropagation();
    pdfStore.switchTo(pdfFileName);
    pdfStore.searchText(query);
    ensurePdfPanel(pdfFileName);
    contextMenuStore.hide();
    // Activate the PDF panel (ensurePdfPanel already does this) and focus
    // the search input. Wait a tick for the panel's onDidActiveChange effect
    // to register searchInputRef into fileInputRefs.pdfSearch.
    setTimeout(() => {
      const input = fileInputRefs.pdfSearch;
      if (!input) return;
      input.focus();
      input.select();
    }, 0);
  };

  const doBoardSearch = (e: React.MouseEvent, tabId: number, query: string) => {
    e.stopPropagation();
    findInBoardTab(query, tabId);
    contextMenuStore.hide();
  };

  const doPdfDonorFromPdf = (e: React.MouseEvent, fileName: string) => {
    e.stopPropagation();
    findInPdf(state.query, fileName);
    contextMenuStore.hide();
  };

  const copyValue = async (value: string) => {
    contextMenuStore.hide();
    try {
      await copyText(value);
      boardStore.addToast(t('toast.copied', "Copied '{value}'", { value }), 'info');
    } catch (err) {
      boardStore.addToast(t('toast.copyFailed', 'Copy failed: {error}', { error: err instanceof Error ? err.message : String(err) }), 'error');
    }
  };

  const searchValue = (value: string) => {
    contextMenuStore.hide();
    const url = `https://www.google.com/search?q=${encodeURIComponent(value)}`;
    window.open(url, '_blank', 'noopener,noreferrer');
  };

  /** Add the right-clicked PDF text as a new watermark-filter term. Forces
   *  every open PDF to re-parse so the patched worker drops matching glyph
   *  runs at the source. */
  const onAddWatermarkTerm = () => {
    const term = state.query.trim();
    contextMenuStore.hide();
    if (!term) return;
    // Shared with the PDF filter menu: also switches the filter on and pushes
    // the list to the backend indexer.
    if (!addWatermarkTerm(term)) {
      boardStore.addToast(t('toast.watermark.exists', '"{term}" is already a watermark term', { term }), 'info');
      return;
    }
    boardStore.addToast(t('toast.watermark.added', 'Added "{term}" to watermark filter — reparsing', { term }), 'info');
  };

  /** Toggle "hide this part" — the override stays per-tab and survives derive
   *  rebuilds because it's keyed by refdes. Hides the menu either way. */
  const onTogglePartHidden = (refdes: string) => {
    contextMenuStore.hide();
    if (!refdes) return;
    const wasHidden = boardStore.partOverrides.get(refdes)?.hidden === true;
    boardStore.setPartOverride(refdes, 'hide');
    // Hiding removes the part from hit-testing, so the context menu can't
    // reach it again — without feedback the part is just "gone". Toast with
    // Undo + point at the Layers-tab restore row.
    if (!wasHidden) {
      boardStore.addToast(t('toast.part.hidden', "Hidden '{name}' — restore via Layers tab", { name: refdes }), 'info', {
        label: t('toast.undo', 'Undo'),
        run: () => boardStore.setPartOverride(refdes, null),
      });
    }
  };

  /** Toggle "send to back" — skips the body fill so the part stops occluding
   *  smaller components beneath it. Border + pins still draw. */
  const onTogglePartSendToBack = (refdes: string) => {
    contextMenuStore.hide();
    if (!refdes) return;
    boardStore.setPartOverride(refdes, 'sendToBack');
  };

  /** The worklist toasts, shared by the part and the net toggles so each
   *  message is written once. `list` is the worklist's name. */
  const worklistToasts = {
    removed: (name: string, list: string) => t('toast.worklist.removed', "Removed '{name}' from {list}", { name, list }),
    noBoard: (name: string) => t('toast.worklist.noBoard', "Could not add '{name}' to worklist (no active board?)", { name }),
    added: (name: string, list: string) => t('toast.worklist.added', "Added '{name}' to {list}", { name, list }),
    already: (name: string, list: string) => t('toast.worklist.already', "'{name}' already in {list}", { name, list }),
    /** Stands in for the name of a worklist that has none. */
    // i18n: fallback name of a worklist that has no name, inserted into the other worklist toasts
    unnamed: () => t('toast.worklist.unnamed', 'worklist'),
  };

  /** Toggle a refdes in the active worklist. Mirrors shift-click on canvas:
   *  present → remove, absent → add (auto-creates a worklist on first use
   *  via pushRefdesToActive). Hides the menu in either case. */
  const onToggleWorklist = (refdes: string) => {
    contextMenuStore.hide();
    const wl = worklistStore.activeWorklist;
    if (wl?.entries.some(e => e.refdes === refdes)) {
      worklistStore.removeEntry(wl.id, refdes);
      boardStore.addToast(worklistToasts.removed(refdes, wl.name), 'info');
      return;
    }
    const r = worklistStore.pushRefdesToActive(refdes);
    if (!r) {
      boardStore.addToast(worklistToasts.noBoard(refdes), 'error');
      return;
    }
    openBoardSidebarTab('worklist');
    const worklistName = worklistStore.activeWorklist?.name ?? worklistToasts.unnamed();
    if (r.added > 0) {
      boardStore.addToast(worklistToasts.added(refdes, worklistName), 'info');
    } else {
      boardStore.addToast(worklistToasts.already(refdes, worklistName), 'info');
    }
  };

  /** Net-side counterpart of `onToggleWorklist`. Auto-creates a worklist
   *  via pushNetToActive when none exists. */
  const onToggleNetWorklist = (netName: string) => {
    contextMenuStore.hide();
    const wl = worklistStore.activeWorklist;
    if (wl?.netEntries?.some(e => e.netName === netName)) {
      worklistStore.removeNetEntry(wl.id, netName);
      boardStore.addToast(worklistToasts.removed(netName, wl.name), 'info');
      return;
    }
    const r = worklistStore.pushNetToActive(netName);
    if (!r) {
      boardStore.addToast(worklistToasts.noBoard(netName), 'error');
      return;
    }
    openBoardSidebarTab('worklist');
    const worklistName = worklistStore.activeWorklist?.name ?? worklistToasts.unnamed();
    if (r.added > 0) {
      boardStore.addToast(worklistToasts.added(netName, worklistName), 'info');
    } else {
      boardStore.addToast(worklistToasts.already(netName, worklistName), 'info');
    }
  };

  /** Render a value chip: the value text + small action icons (copy /
   *  optional search / optional worklist). Click on the text itself is a
   *  shortcut for Copy. Compresses the previous three-row Copy/Search/
   *  Worklist strip into one inline header row. Worklist pin sits FIRST
   *  inside the chip so its lit/unlit state reads before the value name. */
  const renderValueChip = (
    value: string,
    actions: {
      search?: boolean;
      worklist?: boolean;
      /** When true, the worklist pin renders filled + lit and clicking
       *  *removes* the entry instead of adding (toggle semantics, mirrors
       *  shift-click on the canvas). */
      worklistLit?: boolean;
      /** Find the value in the PDF the menu was opened on (magnifier chip,
       *  after the web search — "the same line as copy and web search"). */
      findInPdf?: (e: React.MouseEvent) => void;
      testKind?: 'part' | 'net' | 'text';
    } = {},
  ): React.ReactElement => {
    const kind = actions.testKind ?? 'text';
    // Net chips toggle the net-side worklist; everything else toggles parts.
    const onWorklistClick = kind === 'net' ? onToggleNetWorklist : onToggleWorklist;
    return (
      <span className="ctxmenu-chip" key={`chip-${kind}-${value}`}>
        {actions.worklist && (
          <button
            className={`ctxmenu-chip-action${actions.worklistLit ? ' is-lit' : ''}`}
            title={actions.worklistLit
              ? t('menu.chip.worklistRemove', "'{value}' is in the active worklist — click to remove", { value })
              : t('menu.chip.worklistAdd', "Add '{value}' to the active worklist", { value })}
            data-testid={kind === 'net' ? 'qa-worklist-net' : 'qa-worklist-part'}
            data-lit={actions.worklistLit ? '1' : '0'}
            onClick={(e) => { e.stopPropagation(); onWorklistClick(value); }}
          >
            {actions.worklistLit
              ? <IconPinFilled size={12} stroke={2} />
              : <IconPin size={12} stroke={2} />}
          </button>
        )}
        <button
          className="ctxmenu-chip-value"
          title={t('menu.chip.copy', "Copy '{value}'", { value })}
          data-testid={`qa-copy-${kind}`}
          translate="no"
          onClick={(e) => { e.stopPropagation(); void copyValue(value); }}
        >
          {value}
          <IconCopy size={11} stroke={2} className="ctxmenu-chip-icon" />
        </button>
        {actions.search && (
          <button
            className="ctxmenu-chip-action"
            title={t('menu.chip.searchWeb', "Search '{value}' on the web", { value })}
            data-testid={`qa-search-${kind}`}
            onClick={(e) => { e.stopPropagation(); searchValue(value); }}
          >
            <IconWorld size={12} stroke={2} />
          </button>
        )}
        {actions.findInPdf && (
          <button
            className="ctxmenu-chip-action"
            title={t('menu.chip.findInPdf', "Find '{value}' in this PDF", { value })}
            data-testid="qa-find-pdf"
            onClick={actions.findInPdf}
          >
            <IconSearch size={12} stroke={2} />
          </button>
        )}
      </span>
    );
  };

  const renderHeader = (): React.ReactElement | null => {
    if (state.source === 'board') {
      const compName = state.componentName.trim();
      if (!compName) return null;
      const pinId = state.pinId?.trim() ?? '';
      const netName = state.netName?.trim() ?? '';
      // Every part under the click, smallest-first. One header row per part so
      // any stacked/overlapping component can be pinned / copied / looked up
      // directly (#23). Non-overlapping menus get a single row as before.
      const overlap = state.overlap.length > 0 ? state.overlap : [compName];
      // Lit iff the part is already in the active worklist for this board.
      // Read synchronously at render — menu re-opens always re-evaluate so
      // the icon state reflects the current store.
      const litFor = (refdes: string) =>
        !!worklistStore.activeWorklist?.entries.some(e => e.refdes === refdes);
      const isNetInActiveWorklist = !!(
        netName && worklistStore.activeWorklist?.netEntries?.some(e => e.netName === netName)
      );
      return (
        <>
          {overlap.map((refdes, i) => (
            <div className="context-menu-header" data-testid="context-menu-header" key={`hdr-${refdes}-${i}`}>
              {renderValueChip(refdes, { search: true, worklist: true, worklistLit: litFor(refdes), testKind: 'part' })}
              {/* Pin + net chips belong to the top hit only (the pin the user
                  actually right-clicked); the stacked parts just expose their
                  own name/pin/copy/search row. */}
              {i === 0 && pinId && (
                <>
                  <span className="ctxmenu-chip-sep">·</span>
                  {renderValueChip(pinId, { testKind: 'text' })}
                </>
              )}
              {i === 0 && netName && (
                <>
                  <span className="ctxmenu-chip-sep">·</span>
                  {renderValueChip(netName, { search: true, worklist: true, worklistLit: isNetInActiveWorklist, testKind: 'net' })}
                </>
              )}
            </div>
          ))}
        </>
      );
    }
    const q = state.query.trim();
    if (!q) return null;
    return (
      <div className="context-menu-header" data-testid="context-menu-header">
        {renderValueChip(q, { search: true, testKind: 'text', findInPdf: (e) => doPdfSearch(e, originPdf, q) })}
      </div>
    );
  };

  // ── Row renderers ────────────────────────────────────────────────────────
  /** Default-action donor row:
   *      [badge] <donorLabel> | <defaultQuery> (<defaultCount>)    [▸]
   *
   *  Clicking the row itself triggers the default lookup (component-name
   *  search in board mode, cursor text in PDF mode). If `extraVariants`
   *  is non-empty, a ▸/▾ spoiler arrow appears; clicking it toggles
   *  inline variant rows below. Row stays clickable regardless of
   *  spoiler state.
   *
   *  Zero-count rows are still clickable — user may want to jump and
   *  tweak. */
  const renderDonorRow = (
    key: string,
    scope: 'board' | 'pdf',
    donorLabel: string,
    defaultQuery: string,
    defaultCount: number | null,
    onDefaultClick: (e: React.MouseEvent) => void,
    extraVariants: React.ReactElement[] = [],
  ): React.ReactElement => {
    const hasVariants = extraVariants.length > 0;
    // Auto-expand mode: `expandedSpoilers` tracks rows the user has
    // explicitly *collapsed*. Otherwise it tracks rows explicitly *expanded*.
    // `toggleSpoiler` is a plain add/remove either way — the user-facing
    // chevron behaviour stays consistent.
    const explicit = expandedSpoilers.has(key);
    const expanded = autoExpandDonors ? !explicit : explicit;
    return (
      <React.Fragment key={key}>
        <div className="context-menu-item context-menu-donor-row" onClick={onDefaultClick}>
          <span
            className={hasVariants ? 'context-menu-donor-row-arrow' : 'context-menu-donor-row-arrow empty'}
            onClick={hasVariants ? (e) => { e.stopPropagation(); toggleSpoiler(key); } : undefined}
            aria-hidden={!hasVariants}
          >
            {hasVariants ? (expanded ? '▾' : '▸') : ''}
          </span>
          <span className="context-menu-donor-row-label" title={t('menu.donor.rowTitle', '{donor} | {query}', { donor: donorLabel, query: defaultQuery })} translate="no">
            <SearchScopeBadge scope={scope} />
            {' '}{t('menu.donor.row', '{donor} | {query} ({count})', { donor: donorLabel, query: defaultQuery, count: defaultCount == null ? '…' : defaultCount })}
          </span>
        </div>
        {hasVariants && expanded && (
          <div className="context-menu-variant-group">{extraVariants}</div>
        )}
      </React.Fragment>
    );
  };

  /** Indented clickable variant row under a donor row's spoiler. No badge
   *  (badge is on the donor row). Zero-count rows stay clickable. */
  const renderVariantRow = (
    key: string,
    queryLabel: string,
    count: number | null,
    onClick: (e: React.MouseEvent) => void,
  ): React.ReactElement => (
    <div
      key={key}
      className="context-menu-item context-menu-variant-row"
      onClick={onClick}
      translate="no"
    >
      {t('menu.donor.variant', '{query} ({count})', { query: queryLabel, count: count == null ? '…' : count })}
    </div>
  );

  /** Group headers both bodies use, so each key is written once. */
  const groupLabels = {
    otherPdfs: /* i18n: context-menu header: other open PDFs, not linked */ t('menu.group.otherPdfs', 'Other PDFs'),
    otherBoards: /* i18n: context-menu header: other open boards, not linked */ t('menu.group.otherBoards', 'Other Boards'),
  };

  /** The "Search all donors" escape hatch — the same row in both bodies. */
  const renderSearchAllDonors = (query: string) => (
    <div
      className="context-menu-item context-menu-search-donors"
      onClick={doSearchAllDonors}
      title={t('menu.donor.searchAllHint', "Search all donor PDFs for '{query}'", { query })}
      translate="no"
    >
      {t('menu.donor.searchAll', "Search all donors for '{query}'", { query })}
    </div>
  );

  /** The "net …" variant row label under a donor row. */
  // i18n: prefix before a net name in a search row ('net PP3V3')
  const netVariantLabel = (net: string) => t('menu.donor.netVariant', 'net {net}', { net });

  // ── Board right-click body ──────────────────────────────────────────────
  // Query variants available from a component right-click:
  //   - componentName (always, e.g. "UF400")
  //   - chipPinQuery  (when pin selected, e.g. "F11@UF400") — PDF-only idiom
  //   - netName       (when pin on a net, e.g. "PP_VCC")
  const renderBoardBody = () => {
    const componentName = state.componentName;
    const chipPinQuery = state.pinId ? `${state.pinId}@${componentName}` : null;
    const netName = state.netName;

    // "Mark this spot": the place under the click becomes a worklist row — a
    // point with a name and a note, kept with the board (worklist spot rows,
    // after ampereFX/BoardRipper's position markers). Named after the part
    // or the net under the pointer when there is one.
    const spot = state.boardSpot;
    const onMarkSpot = (e: React.MouseEvent) => {
      e.stopPropagation();
      if (!spot) return;
      const name = componentName.trim() ? t('menu.spot.nearPart', 'Near {part}', { part: componentName.trim() })
        : (netName?.trim() || t('menu.spot.defaultName', 'Spot'));
      contextMenuStore.hide();
      void worklistStore.addSpot(null, { point: { x: spot.x, y: spot.y }, side: spot.side, name, net: spot.net ?? undefined }).then(r => {
        if (!r) { boardStore.addToast(t('toast.spot.failed', 'Could not mark the spot (no active board?)'), 'error'); return; }
        const list = worklistStore.activeWorklist?.name ?? t('toast.worklist.unnamed', 'worklist');
        boardStore.addToast(t('toast.spot.added', "Marked '{name}' in {list}", { name, list }), 'info');
        openBoardSidebarTab('worklist');
      });
    };
    const spotItem = spot ? (
      <React.Fragment key="mark-spot">
        <div
          className="context-menu-item context-menu-item-spot"
          data-testid="menu-mark-spot"
          onClick={onMarkSpot}
          title={t('menu.spot.hint', 'Add this place on the board to the worklist: a point with a name and a note, kept with the board.')}
        >
          <IconMapPin size={14} stroke={2} />
          <span>{t('menu.spot.mark', '{side, select, top {Mark this spot (top)} bottom {Mark this spot (bottom)} other {Mark this spot}}', { side: spot.side })}</span>
        </div>
        <div className="context-menu-separator" />
      </React.Fragment>
    ) : null;
    if (!componentName.trim()) return spotItem;

    // Part visibility actions — always at the top of the board menu. Computed
    // once here so both the nothing-to-search early return and the regular
    // search-laden flow include them.
    const partVisibilityItems = componentName.trim() ? (() => {
      const override = boardStore.partOverrides.get(componentName);
      const isHidden = override?.hidden === true;
      const isBack   = override?.sendToBack === true;
      return (
        <React.Fragment key="part-visibility">
          <div
            className={`context-menu-item${isBack ? ' context-menu-item-active' : ''}`}
            onClick={() => onTogglePartSendToBack(componentName)}
            title={t('menu.part.sendToBackHint', 'Skip drawing the body fill for this part so smaller components beneath stay visible. Border and pins still render.')}
            translate="no"
          >
            {t('menu.part.sendToBack', "{on, select, yes {✓ Send '{name}' to back} other {Send '{name}' to back}}", { on: isBack ? 'yes' : 'no', name: componentName })}
          </div>
          <div
            className={`context-menu-item${isHidden ? ' context-menu-item-active' : ''}`}
            onClick={() => onTogglePartHidden(componentName)}
            title={t('menu.part.hideHint', 'Remove this part from the board view (filter only — does not delete from file).')}
            translate="no"
          >
            {t('menu.part.hide', "{on, select, yes {✓ Hide '{name}'} other {Hide '{name}'}}", { on: isHidden ? 'yes' : 'no', name: componentName })}
          </div>
          <div className="context-menu-separator" />
          {assistantItems(t, componentName, state.pinId, netName)}
        </React.Fragment>
      );
    })() : null;

    const nothingToSearch =
      boundOpen.length === 0 &&
      otherPdfNames.length === 0 &&
      otherBoardTabs.length === 0;

    if (nothingToSearch) {
      // Still show the "Search all donors" escape hatch when no PDFs are open.
      return (
        <>
          {spotItem}
          {partVisibilityItems}
          <div className="context-menu-item disabled" translate="no">
            {t('menu.pdf.noneOpen', "Search '{part}' in PDF (none open)", { part: componentName })}
          </div>
          {componentName.trim() && (
            <>
              <div className="context-menu-separator" />
              {renderSearchAllDonors(componentName)}
            </>
          )}
        </>
      );
    }

    const sections: React.ReactNode[] = [];
    if (spotItem) sections.push(spotItem);
    if (partVisibilityItems) sections.push(partVisibilityItems);

    // Helper: emit one donor row for a PDF. The row click triggers the
    // default (component-name) search; the ▸ spoiler (if variants exist)
    // reveals chip@pin and net variants below.
    const pdfRowFor = (name: string, keyPrefix: string) => {
      const short = shortPdfName(name);
      const key = `${keyPrefix}:${name}`;
      const compCount = lookupPdfCount(name, componentName);

      const extras: React.ReactElement[] = [];
      if (chipPinQuery) {
        const ccount = lookupPdfCount(name, chipPinQuery);
        extras.push(renderVariantRow(
          `${key}:chip`, chipPinQuery, ccount,
          (e) => doPdfSearch(e, name, chipPinQuery),
        ));
      }
      if (netName) {
        const ncount = lookupPdfCount(name, netName);
        extras.push(renderVariantRow(
          `${key}:net`, netVariantLabel(netName), ncount,
          (e) => doPdfSearch(e, name, netName),
        ));
      }

      return renderDonorRow(
        key, 'pdf', short, componentName, compCount,
        (e) => doPdfSearch(e, name, componentName),
        extras,
      );
    };

    // Helper: emit one donor row for a board. Default click = component
    // search; spoiler variants = net (chip@pin is a PDF-text idiom only).
    const boardRowFor = (tab: { id: number; fileName: string }, keyPrefix: string) => {
      const short = shortBoardName(tab.fileName);
      const key = `${keyPrefix}:${tab.id}`;
      const compCount = countInBoardTab(componentName, tab.id);

      const extras: React.ReactElement[] = [];
      if (netName) {
        const ncount = countInBoardTab(netName, tab.id);
        extras.push(renderVariantRow(
          `${key}:net`, netVariantLabel(netName), ncount,
          (e) => doBoardSearch(e, tab.id, netName),
        ));
      }

      return renderDonorRow(
        key, 'board', short, componentName, compCount,
        (e) => doBoardSearch(e, tab.id, componentName),
        extras,
      );
    };

    const groups: Array<[string, string, React.ReactElement[]]> = [
      // i18n: context-menu header: PDFs linked to this board
      ['bound-pdfs', t('menu.group.boundPdfs', 'Bound PDFs'), boundOpen.map(name => pdfRowFor(name, 'bound-pdf'))],
      ['donor-pdfs', t('menu.group.donorPdfs', 'Search in PDF files'), otherDonorPdfNames.map(name => pdfRowFor(name, 'donor-pdf'))],
      ['other-pdfs', groupLabels.otherPdfs, otherNonDonorPdfNames.map(name => pdfRowFor(name, 'other-pdf'))],
      ['other-boards', groupLabels.otherBoards, otherBoardTabs.map(tab => boardRowFor(tab, 'other-board'))],
    ];
    for (const [key, label, rows] of groups) {
      if (rows.length === 0) continue;
      sections.push(
        <React.Fragment key={key}>
          <div className="context-menu-separator" />
          <div className="context-menu-group-header">{label}</div>
          {rows}
        </React.Fragment>,
      );
    }

    // ── Compare pins ──────────────────────────────────────────────────────
    // Shortcut into Tools ▸ Part comparison. Rows that name a board carrying
    // the same refdes fill both sides in; the last row fills only this side so
    // the user can compare against a differently named component.
    if (componentName.trim() && activeTab && otherBoardTabs.length > 0) {
      const upper = componentName.trim().toUpperCase();
      const here = activeTab.board?.parts.find(p => p.name.trim().toUpperCase() === upper);
      const rows = otherBoardTabs.map(tab => {
        const there = tab.board?.parts.find(p => p.name.trim().toUpperCase() === upper);
        const label = shortBoardName(tab.fileName);
        if (!there) {
          return (
            <div
              key={`cmp:${tab.id}`}
              className="context-menu-item disabled"
              title={t('menu.compare.missingHint', '{file} has no {part}', { file: tab.fileName, part: componentName })}
              translate="no"
            >
              {t('menu.compare.missing', '{board} — no {part}', { board: label, part: componentName })}
            </div>
          );
        }
        return (
          <div
            key={`cmp:${tab.id}`}
            className="context-menu-item"
            data-testid="compare-pins-entry"
            title={t('menu.compare.rowHint', 'Compare {part} pin by pin against {file}', { part: componentName, file: tab.fileName })}
            translate="no"
            onClick={(e) => {
              e.stopPropagation();
              openPartCompare(
                { tabId: activeTab.id, partName: componentName },
                { tabId: tab.id, partName: componentName },
              );
              contextMenuStore.hide();
            }}
          >
            {t('menu.compare.row', '{board} — {part} · {here} ↔ {there, plural, one {{there} pin} other {{there} pins}}', { board: label, part: componentName, here: here?.pins.length ?? '?', there: there.pins.length })}
          </div>
        );
      });
      sections.push(
        <React.Fragment key="compare-pins">
          <div className="context-menu-separator" />
          <div className="context-menu-group-header">{t('menu.compare.header', 'Compare pins')}</div>
          {rows}
          <div
            className="context-menu-item"
            data-testid="compare-pins-open"
            title={t('menu.compare.openHint', 'Open Part comparison with this component on one side')}
            translate="no"
            onClick={(e) => {
              e.stopPropagation();
              openPartCompare({ tabId: activeTab.id, partName: componentName }, null);
              contextMenuStore.hide();
            }}
          >
            {t('menu.compare.open', "Compare '{part}' with…", { part: componentName })}
          </div>
        </React.Fragment>,
      );
    }

    // "Search all donors" escape hatch — opens Library PDF Search with donor scope.
    if (state.componentName.trim()) {
      sections.push(
        <React.Fragment key="search-all-donors">
          <div className="context-menu-separator" />
          {renderSearchAllDonors(state.componentName)}
        </React.Fragment>,
      );
    }

    return <>{sections}</>;
  };

  // ── PDF right-click body ────────────────────────────────────────────────
  // Only one query available: the text item under the cursor.
  const renderPdfBody = () => {
    if (!state.query) {
      return <div className="context-menu-item disabled">{t('menu.pdf.noText', 'No text at this point')}</div>;
    }

    // Watermark-filter shortcut. Always shown above the donor-search groups
    // — turns "right-click on the watermark, hide it" into one click.
    const wmFilter = renderSettingsStore.globalSettings.pdfWatermarkFilter ?? [];
    const alreadyWatermark = wmFilter.some(term => term === state.query.trim());
    const wmItem = (
      <div
        key="add-watermark"
        className={`context-menu-item${alreadyWatermark ? ' disabled' : ''}`}
        onClick={alreadyWatermark ? undefined : onAddWatermarkTerm}
        title={alreadyWatermark
          ? t('menu.pdf.watermarkExistsHint', 'This text is already a watermark term')
          : t('menu.pdf.watermarkHint', 'Hide every occurrence of this text in every open PDF (reparses)')}
      >
        <IconShieldPlus size={14} stroke={1.8} />
        <span style={{ marginLeft: 6 }} translate="no">
          {alreadyWatermark
            ? t('menu.pdf.watermarkExists', 'Watermark filter already includes "{text}"', { text: state.query })
            : t('menu.pdf.watermark', 'Hide as watermark — "{text}"', { text: state.query })}
        </span>
      </div>
    );

    // Note: even with no boards/PDFs open to search locally, we still fall
    // through to the "Search all donors" escape hatch below — donor search is
    // a library-wide action, independent of what's currently open.
    const sections: React.ReactNode[] = [wmItem];

    // PDF mode has exactly one query per right-click, so donor rows are
    // flat (no spoiler, no variants). Each row = click = jump + search.
    const groups: Array<[string, string, React.ReactElement[]]> = [
      // i18n: context-menu header: boards linked to this PDF
      ['bound-boards', t('menu.group.boundBoards', 'Bound Boards'), boundBoardTabs.map(tab => renderDonorRow(
        `pdf-bound:${tab.id}`, 'board',
        shortBoardName(tab.fileName),
        state.query,
        countInBoardTab(state.query, tab.id),
        (e) => doBoardSearch(e, tab.id, state.query),
      ))],
      ['other-boards', groupLabels.otherBoards, otherBoardsForPdf.map(tab => renderDonorRow(
        `pdf-other-board:${tab.id}`, 'board',
        shortBoardName(tab.fileName),
        state.query,
        countInBoardTab(state.query, tab.id),
        (e) => doBoardSearch(e, tab.id, state.query),
      ))],
      ['other-pdfs', groupLabels.otherPdfs, otherPdfsForPdf.map(name => renderDonorRow(
        `pdf-other-pdf:${name}`, 'pdf',
        shortPdfName(name),
        state.query,
        lookupPdfCount(name, state.query),
        (e) => doPdfDonorFromPdf(e, name),
      ))],
    ];
    for (const [key, label, rows] of groups) {
      if (rows.length === 0) continue;
      sections.push(
        <React.Fragment key={key}>
          <div className="context-menu-separator" />
          <div className="context-menu-group-header">{label}</div>
          {rows}
        </React.Fragment>,
      );
    }

    // "Search all donors" escape hatch — opens Library PDF Search with donor scope.
    if (state.query.trim()) {
      sections.push(
        <React.Fragment key="search-all-donors">
          <div className="context-menu-separator" />
          {renderSearchAllDonors(state.query)}
        </React.Fragment>,
      );
    }

    return <>{sections}</>;
  };

  const header = renderHeader();
  return (
    <div
      className="context-menu"
      ref={menuRef}
      style={{ left: state.screenX / uiZoom(), top: state.screenY / uiZoom() }}
      onClick={(e) => e.stopPropagation()}
    >
      {header}
      {header && <div className="context-menu-separator" />}
      {state.source === 'board' ? renderBoardBody() : renderPdfBody()}
    </div>
  );
}
