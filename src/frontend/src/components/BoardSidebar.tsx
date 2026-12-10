import { useState, useMemo, useEffect, useRef, useCallback, type ReactNode } from 'react';
import { useT } from '../i18n/react';
import {
  IconPin, IconPinFilled, IconChevronRight, IconChevronDown,
  IconInfoCircle, IconStack2, IconEye, IconSearch, IconVersions, IconChecklist, IconBook2,
  IconArrowsSort, IconLayoutGrid,
} from '@tabler/icons-react';
import { IconHistory } from '@tabler/icons-react';
import { useBoardStore } from '../hooks/useBoardStore';
import { useNavHistory } from '../hooks/useNavHistory';
import { useWorklist } from '../hooks/useWorklist';
import { boardStore, ghostPairSig, bomClusterSig } from '../store/board-store';
import { worklistStore } from '../store/worklist-store';
import type { SelectionState } from '../store/board-store';
import { colorToHex, hexToColor } from '../store/layer-store';
import { renderSettingsStore, isNcNet } from '../store/render-settings';
import { useRenderSettings } from '../hooks/useRenderSettings';
import { obdBoardNumberFor } from '../store/obd-store';
import { boardHasDiodeData, diodeMode, cycleDiodeMode, diodeModeTitle } from '../store/diode-readings';
import { ComponentInfoBody } from './ComponentInfoBody';
import { WorklistPanel } from '../panels/WorklistPanel';
import { BoardNotesTab } from './BoardNotesTab';
import { boardKnowledge } from '../store/board-knowledge';
import { bomReasonLabel, type BoardData, type Part } from '../parsers';
import { pinDisplayId } from '../parsers/types';
import { setActiveSearchInput, getActiveSearchInput } from './BoardSidebar.utils';
import { showSidebarTab } from './Sidebar.utils';
import { getFormat } from '../parsers/registry';
import { looseMatcher } from '../store/loose-match';
import { QuickMenu } from './QuickMenu';
import {
  sortParts, groupParts, partField, loadPartListOrder, savePartListOrder,
  PART_SORT_KEYS, PART_GROUP_KEYS, PART_SORT_LABELS, PART_GROUP_LABELS, NO_VALUE_GROUP,
  type PartGroupKey,
} from '../store/part-list-order';

type TFn = ReturnType<typeof useT>;

/** Rows whose name contains the query, then rows only the loose rule finds;
 *  each run keeps the input order. */
function looseOrdered<T>(rows: readonly T[], name: (r: T) => string, query: string): T[] {
  const m = looseMatcher(query);
  const direct: T[] = [];
  const loose: T[] = [];
  for (const r of rows) {
    const k = m.classify(name(r));
    if (k === 'direct') direct.push(r); else if (k === 'loose') loose.push(r);
  }
  return direct.concat(loose);
}

type SidebarTab = 'layers' | 'info' | 'search' | 'revisions' | 'worklist' | 'notes';

const EMPTY_GHOST_SWAPS: ReadonlySet<string> = new Set();
const EMPTY_BOM_SELECTIONS: ReadonlyMap<string, string> = new Map();
const EMPTY_SELECTION: SelectionState = {
  partIndex: null,
  pinIndex: null,
  highlightedNet: null,
  adjacentNets: new Set<string>(),
};

interface BoardSidebarProps {
  visible: boolean;
  /** The board tab this sidebar belongs to */
  tabId: number;
  /** One-shot tab switch request (cleared after applying) */
  requestedTab?: SidebarTab | null;
  onTabApplied?: () => void;
}

const BOARD_SIDEBAR_W_KEY = 'boardripper.boardSidebar.width';
const BOARD_SIDEBAR_MIN = 240;
const BOARD_SIDEBAR_MAX_RATIO = 0.6;
const BOARD_SIDEBAR_DEFAULT = 300;
function loadBoardSidebarWidth(): number {
  const v = parseInt(localStorage.getItem(BOARD_SIDEBAR_W_KEY) || '', 10);
  return Number.isFinite(v) && v >= BOARD_SIDEBAR_MIN ? v : BOARD_SIDEBAR_DEFAULT;
}


/** Human names for the boards of a pack. The file name usually says what the
 *  pack holds (`AP+BB`, `MB+SUB`); the board holding the most-pinned part
 *  (the SoC) takes the first token, the rest follow by size. Falls back to
 *  "Board N". */
function nameBoards(
  t: TFn,
  boards: NonNullable<BoardData['boards']>,
  parts: BoardData['parts'],
  fileName: string,
): string[] {
  // i18n: fallback name of the n-th board in a multi-board file
  const names = boards.map((_, i) => t('sidebar.layers.boardN', 'Board {n}', { n: i + 1 }));
  if (boards.length === 0) return names;
  const tokens = (fileName.match(/\b(AP|BB|MB|SUB|LB|UB|MLB)\b/gi) ?? []).map(tok => tok.toUpperCase());
  const uniq = [...new Set(tokens)];
  if (uniq.length === 0 || uniq.length !== boards.length) return names;
  // SoC board first: the board whose largest part has the most pins.
  const maxPins = boards.map((_, bi) => parts.reduce((m, p) => p.boardIndex === bi && p.pins.length > m ? p.pins.length : m, 0));
  const order = boards.map((_, i) => i).sort((a, b) => maxPins[b] - maxPins[a]);
  order.forEach((bi, k) => { names[bi] = uniq[k]; });
  return names;
}

export function BoardSidebar({ visible, tabId, requestedTab, onTabApplied }: BoardSidebarProps) {
  const t = useT();
  const { tabs } = useBoardStore();
  const tab = tabs.find(tb => tb.id === tabId);
  const board = tab?.board ?? null;
  const layerStates = tab?.layerStates ?? [];
  const hasLayers = layerStates.length > 0;
  const hasRevisions = (board?.revisions?.length ?? 0) > 1;
  const hasGhosts = (board?.ghosts?.length ?? 0) > 0;
  const hasBomClusters = (board?.bomClusters?.length ?? 0) > 0;
  const showRevisionsTab = hasRevisions || hasGhosts || hasBomClusters;
  // Notes appears only when a knowledge source has something for this board
  // (today: an XZZ file's repair tables, notes or net glossary).
  const showNotesTab = boardKnowledge(board).count > 0;
  // LayersTab hosts ALL visibility toggles (Traces, Vias, Silkscreen, Pads,
  // etc.) and not just the per-layer rows. Previously the entire tab was
  // hidden when layerStates was empty (single-layer XZZ / BRD), leaving
  // users with no way to toggle anything. Always show the tab; it's
  // labelled "View" on single-layer boards to set expectations.
  // Per-board default: multilayer boards open on Layers (the layer stack is
  // the primary thing to inspect); single-layer boards open on Info —
  // component detail is what techs reach for first. Lazy init handles the
  // case where the board is already present at mount (no flash); the effect
  // below corrects it once a board finishes loading.
  const [activeTab, setActiveTab] = useState<SidebarTab>(hasLayers ? 'layers' : 'info');
  // True once the user (or an external request) has explicitly chosen a tab,
  // so the per-board default never clobbers a deliberate selection.
  const userPickedTabRef = useRef(false);
  const lastBoardRef = useRef(board);
  const pickTab = (next: SidebarTab) => { userPickedTabRef.current = true; setActiveTab(next); };

  // Apply the per-board default when a board first loads / changes in this panel.
  useEffect(() => {
    if (board !== lastBoardRef.current) {
      lastBoardRef.current = board;
      userPickedTabRef.current = false; // new board → default applies again
    }
    if (!userPickedTabRef.current) {
      setActiveTab(hasLayers ? 'layers' : 'info');
    }
  }, [board, hasLayers]);

  // Apply external tab request (one-shot, rAF defers setState to satisfy lint rule)
  useEffect(() => {
    if (!requestedTab || requestedTab === activeTab) return;
    const frame = requestAnimationFrame(() => {
      userPickedTabRef.current = true; // honour the external pick over the default
      setActiveTab(requestedTab);
      onTabApplied?.();
    });
    return () => cancelAnimationFrame(frame);
  }, [requestedTab]); // eslint-disable-line react-hooks/exhaustive-deps

  // Fall back to Info if the currently selected tab is no longer available
  // (e.g. user switched from a multi-revision board to a clean one). rAF
  // defers the setState to the next frame to avoid cascading renders.
  useEffect(() => {
    // Layers/View tab is always available now; only fall back from
    // Revisions when that tab goes away.
    if ((activeTab === 'revisions' && !showRevisionsTab) || (activeTab === 'notes' && !showNotesTab)) {
      const frame = requestAnimationFrame(() => setActiveTab('info'));
      return () => cancelAnimationFrame(frame);
    }
  }, [activeTab, showRevisionsTab, showNotesTab, hasLayers]);

  // Drag-to-resize for the right-anchored overlay sidebar: dragging the left
  // handle leftward widens it. Width persists to localStorage. Mirrors the
  // main Sidebar's resize pattern.
  const [sbWidth, setSbWidth] = useState(loadBoardSidebarWidth);
  const sbDragging = useRef(false);
  const sbStartX = useRef(0);
  const sbStartW = useRef(0);
  const clampSbWidth = useCallback((raw: number) => {
    const maxPx = Math.round(window.innerWidth * BOARD_SIDEBAR_MAX_RATIO);
    return Math.min(maxPx, Math.max(BOARD_SIDEBAR_MIN, raw));
  }, []);
  const onSbResizeDown = useCallback((e: React.PointerEvent) => {
    e.preventDefault();
    sbDragging.current = true;
    sbStartX.current = e.clientX;
    sbStartW.current = sbWidth;
    (e.target as HTMLElement).setPointerCapture(e.pointerId);
  }, [sbWidth]);
  const onSbResizeMove = useCallback((e: React.PointerEvent) => {
    if (!sbDragging.current) return;
    setSbWidth(clampSbWidth(sbStartW.current + (sbStartX.current - e.clientX)));
  }, [clampSbWidth]);
  const onSbResizeUp = useCallback((e: React.PointerEvent) => {
    if (!sbDragging.current) return;
    sbDragging.current = false;
    (e.target as HTMLElement).releasePointerCapture(e.pointerId);
    const w = clampSbWidth(sbStartW.current + (sbStartX.current - e.clientX));
    setSbWidth(w);
    localStorage.setItem(BOARD_SIDEBAR_W_KEY, String(w));
  }, [clampSbWidth]);

  if (!visible) return null;

  // The tab names: each is the icon's hover title, its accessible name and
  // the caption under the open tab, so one string per tab.
  // i18n: board sidebar tab: details of the selected component
  const infoLabel = t('sidebar.info.tab', 'Info');
  const layersLabel = hasLayers
    ? /* i18n: board sidebar tab: the copper layers and what is drawn */ t('sidebar.layers.tab', 'Layers')
    : /* i18n: board sidebar tab on a board without layers: what is drawn */ t('sidebar.layers.tabView', 'View');
  // i18n: board sidebar tab: find components and nets
  const searchLabel = t('sidebar.search.tab', 'Search');
  // i18n: board sidebar tab: board revisions and overlapping parts found in the file
  const revisionsLabel = t('sidebar.revisions.tab', 'Revisions');
  // i18n: board sidebar tab: repair notes stored in the file
  const notesLabel = t('sidebar.notes.tab', 'Notes');
  const worklistLabel = t('panel.worklist.title', 'Worklist');

  return (
    <div className="board-sidebar" style={{ width: sbWidth }}>
      <div
        className="board-sidebar-resize-handle"
        onPointerDown={onSbResizeDown}
        onPointerMove={onSbResizeMove}
        onPointerUp={onSbResizeUp}
        title={t('sidebar.dragToResize', 'Drag to resize')}
      />
      <div className="board-sidebar-header">
        {/* Same icon-tab cell as the Library and Settings strips: icons stay
            put, the open tab's name sits underneath. Tests use data-board-tab. */}
        <div className="board-sidebar-tabs">
          <button
            className={`library-tab icon-tab ${activeTab === 'info' ? 'active' : ''}`}
            data-board-tab="info"
            onClick={() => pickTab('info')}
            data-title={infoLabel}
            aria-label={infoLabel}
          >
            <IconInfoCircle size={16} />
            {activeTab === 'info' && <span className="icon-tab-caption">{infoLabel}</span>}
          </button>
          <button
            className={`library-tab icon-tab ${activeTab === 'layers' ? 'active' : ''}`}
            data-board-tab="layers"
            onClick={() => pickTab('layers')}
            data-title={layersLabel}
            aria-label={layersLabel}
          >
            {hasLayers ? <IconStack2 size={16} /> : <IconEye size={16} />}
            {activeTab === 'layers' && <span className="icon-tab-caption">{layersLabel}</span>}
          </button>
          <button
            className={`library-tab icon-tab ${activeTab === 'search' ? 'active' : ''}`}
            data-board-tab="search"
            onClick={() => pickTab('search')}
            data-title={searchLabel}
            aria-label={searchLabel}
          >
            <IconSearch size={16} />
            {activeTab === 'search' && <span className="icon-tab-caption">{searchLabel}</span>}
          </button>
          {showRevisionsTab && (
            <button
              className={`library-tab icon-tab ${activeTab === 'revisions' ? 'active' : ''}`}
              data-board-tab="revisions"
              onClick={() => pickTab('revisions')}
              aria-label={revisionsLabel}
              data-title={
                hasRevisions
                  ? t('sidebar.revisions.tabMultiple', 'Multiple board revisions detected in this file')
                  : hasBomClusters
                    ? t('sidebar.revisions.tabBom', 'BOM alternates / suspicious overlaps detected')
                    : t('sidebar.revisions.tabOverlaps', 'Suspicious overlapping components detected')
              }
            >
              <IconVersions size={16} />
              {activeTab === 'revisions' && <span className="icon-tab-caption">{revisionsLabel}</span>}
              {(hasGhosts || hasBomClusters) && <span className="tab-badge">!</span>}
            </button>
          )}
          {showNotesTab && (
            <button
              className={`library-tab icon-tab ${activeTab === 'notes' ? 'active' : ''}`}
              data-board-tab="notes"
              onClick={() => pickTab('notes')}
              aria-label={notesLabel}
              data-title={/* i18n: hover title of the Notes tab in the board sidebar */ t('sidebar.notes.tabTitle', 'Board notes')}
            >
              <IconBook2 size={16} />
              {activeTab === 'notes' && <span className="icon-tab-caption">{notesLabel}</span>}
            </button>
          )}
          <button
            className={`library-tab icon-tab ${activeTab === 'worklist' ? 'active' : ''}`}
            data-board-tab="worklist"
            onClick={() => pickTab('worklist')}
            aria-label={worklistLabel}
            data-title={worklistLabel}
          >
            <IconChecklist size={16} />
            {activeTab === 'worklist' && <span className="icon-tab-caption">{worklistLabel}</span>}
          </button>
        </div>
      </div>
      <div className="board-sidebar-content">
        {activeTab === 'layers' && <LayersTab tabId={tabId} />}
        {activeTab === 'info' && <InfoTab tabId={tabId} />}
        {activeTab === 'search' && <SearchTab tabId={tabId} />}
        {activeTab === 'revisions' && showRevisionsTab && <RevisionsTab tabId={tabId} />}
        {activeTab === 'worklist' && <WorklistPanel />}
        {activeTab === 'notes' && showNotesTab && <NotesTab tabId={tabId} />}
      </div>
    </div>
  );
}

function LayersTab({ tabId }: { tabId: number }) {
  const t = useT(); // also subscribes: diodeModeTitle() calls t()
  const { tabs } = useBoardStore();
  const tab = tabs.find(tb => tb.id === tabId);
  const board = tab?.board ?? null;
  const layerStates = tab?.layerStates ?? [];
  const selectedLayerIndex = tab?.selectedLayerIndex ?? null;
  const fixatedLayerIndex = tab?.fixatedLayerIndex ?? null;
  const showComponents = tab?.showComponents ?? true;
  const showVias = tab?.showVias ?? false;
  const showTraces = tab?.showTraces ?? true;
  const showSilkscreen = tab?.showSilkscreen ?? true;
  const showPads = tab?.showPads ?? true;
  const showCopperDrops = tab?.showCopperDrops ?? false;
  const showSurfaces = tab?.showSurfaces ?? false;
  const showPins = tab?.showPins ?? true;
  const showOutlines = tab?.showOutlines ?? true;
  const showLabels = tab?.showLabels ?? true;
  const rsettings = useRenderSettings();
  const showDiodeValues = rsettings.showDiodeValues;
  const diodeValuesOnly = rsettings.diodeValuesOnly;
  const showPinNumbers = rsettings.showPinNumbers;
  const showNetNames = rsettings.showNetNames;
  const routingFollowsSide = rsettings.routingFollowsSide;
  // Diode-only mode blanks both, board-wide, without touching either setting —
  // show them as forced-off rather than pretending the user's choice changed.
  const labelsForcedOff = showDiodeValues && diodeValuesOnly;
  const diodeBn = obdBoardNumberFor(tab);
  const hasDiodeData = boardHasDiodeData(board, diodeBn ?? undefined);
  const selection = tab?.selection ?? { partIndex: null, pinIndex: null, highlightedNet: null };
  const foldMode = tab?.foldMode ?? 'suggested';
  const selectedBoardIndex = tab?.selectedBoardIndex ?? null;
  const swappedBoards = tab?.swappedBoards ?? new Set<number>();
  const packBoards = board?.boards ?? [];
  const boardNames = nameBoards(t, packBoards, board?.parts ?? [], tab?.fileName ?? '');
  const [componentsExpanded, setComponentsExpanded] = useState(true);
  // Parts removed via the context menu's Hide — they no longer hit-test, so
  // this row is the only discoverable way back besides the undo toast.
  const hiddenParts = [...(tab?.partOverrides ?? new Map<string, { hidden?: boolean }>())]
    .filter(([, o]) => o.hidden === true)
    .map(([name]) => name);

  // Compute which layers have traces for the currently highlighted net.
  // React Compiler memoizes this automatically — manual useMemo was rejected
  // here for narrowing the dep to `board?.traces` instead of `board`.
  const highlightedLayers = (() => {
    const set = new Set<number>();
    if (selection.highlightedNet && board?.traces) {
      for (const trace of board.traces) {
        if (trace.net === selection.highlightedNet && trace.layer != null) {
          set.add(trace.layer);
        }
      }
    }
    return set;
  })();

  return (
    <div className="panel-content layer-list" data-testid="layer-list">
      {board?.format === 'XZZ' && (
        <div className="fold-section">
          <div className="fold-section-title">{/* i18n: section title in the Layers tab for XZZ files: which boards the file holds and which half is the top */ t('sidebar.layers.boardsTitle', 'Boards and sides')}</div>
          <p className="fold-section-desc">
            {t('sidebar.layers.xzzDesc', 'XZZ .pcb files draw each board twice, top and bottom side by side, and can pack several boards into one file. A pack opens the way XZZ shows it, every half where the file draws it. The folded view stacks each board’s halves; which half is the top comes from the copper when the file has traces, otherwise from the exporter’s layout. If a board comes out upside down, swap its sides; the choice is remembered for this file.')}
          </p>
          {packBoards.length > 0 && (
            <div className="fold-boards">
              <div className="fold-boards-label">
                {board.foldComponents
                  ? t('sidebar.layers.boardCountLoops', '{n, plural, one {One board} other {# boards}} from {loops, plural, one {# outline loop} other {# outline loops}}', { n: packBoards.length, loops: board.foldComponents.length })
                  : t('sidebar.layers.boardCount', '{n, plural, one {One board} other {# boards}}', { n: packBoards.length })}
              </div>
              <div className="fold-boards-list">
                {packBoards.length > 1 && (
                  <label className="fold-option">
                    <input
                      type="radio"
                      name="selectedBoard"
                      checked={selectedBoardIndex === null}
                      onChange={() => boardStore.setSelectedBoardIndex(null)}
                    />
                    <span className="fold-option-label">{t('sidebar.layers.allBoards', 'All boards')}</span>
                    <span className="fold-option-hint">{t('sidebar.layers.allBoardsHint', 'Render every board, folded, side by side.')}</span>
                  </label>
                )}
                {packBoards.map((pb, i) => {
                  const dims = t('sidebar.layers.dimsMils', '{w} × {h} mils', { w: Math.round(pb.bounds.maxX - pb.bounds.minX), h: Math.round(pb.bounds.maxY - pb.bounds.minY) });
                  const swapped = swappedBoards.has(i);
                  // i18n: how the board's top side was decided: from the copper layers, from the file's layout, from where the CPU sits, or the board has one side
                  const source = t('sidebar.layers.sideSource', '{source, select, copper {sides from copper} layout {sides from layout} cpu {CPU side on top} other {single-sided}}', { source: pb.sideSource });
                  return (
                    <div key={i} className="fold-option fold-board-row">
                      {packBoards.length > 1 ? (
                        <input
                          type="radio"
                          name="selectedBoard"
                          checked={selectedBoardIndex === i}
                          onChange={() => boardStore.setSelectedBoardIndex(i)}
                        />
                      ) : <span className="fold-option-spacer" />}
                      <span className="fold-option-label" translate="no">{boardNames[i]}</span>
                      <span className="fold-option-hint">
                        {/* i18n: one board's line: its size, how its sides were decided, and whether the user swapped them */ t('sidebar.layers.boardHint', '{dims} · {source}{swapped, select, yes { · swapped} other {}}', { dims, source, swapped: swapped ? 'yes' : 'no' })}
                      </span>
                      {pb.fold && (
                        <button
                          type="button"
                          className={`fold-swap-btn${swapped ? ' active' : ''}`}
                          title={t('sidebar.layers.swapSidesTitle', 'Flip this board top ↔ bottom')}
                          disabled={foldMode !== 'suggested'}
                          onClick={() => boardStore.toggleBoardSideSwap(i)}
                        >
                          {t('sidebar.layers.swapSides', 'Swap sides')}
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}
          {packBoards.length === 0 && board.boardGroups && board.boardGroups.length > 1 && (
            <div className="fold-boards">
              <div className="fold-boards-label">
                {t('sidebar.layers.outlineGroups', 'Detected outline groups: {n}', { n: board.boardGroups.length })}
              </div>
              <div className="fold-boards-list">
                <label className="fold-option">
                  <input
                    type="radio"
                    name="selectedBoard"
                    checked={selectedBoardIndex === null}
                    onChange={() => boardStore.setSelectedBoardIndex(null)}
                  />
                  <span className="fold-option-label">{/* i18n: radio option: show all outline groups of the board, not one */ t('sidebar.layers.allGroups', 'All')}</span>
                </label>
                {board.boardGroups.map((group, i) => (
                  <label key={i} className="fold-option">
                    <input
                      type="radio"
                      name="selectedBoard"
                      checked={selectedBoardIndex === i}
                      onChange={() => boardStore.setSelectedBoardIndex(i)}
                    />
                    <span className="fold-option-label">{/* i18n: the n-th group of board outlines found in the file */ t('sidebar.layers.groupN', 'Group {n}', { n: i + 1 })}</span>
                    <span className="fold-option-hint">C{group.components.join(', C')}</span>
                  </label>
                ))}
              </div>
            </div>
          )}
          {packBoards.length === 0 && !board.foldInfo ? (
            <p className="fold-section-desc">
              {t('sidebar.layers.nothingToFold', 'One outline loop and no mirror-image halves — nothing to fold. Shown as stored.')}
            </p>
          ) : (
          <div className="fold-resolution">
            <label className="fold-option">
              <input
                type="radio"
                name="foldMode"
                checked={foldMode === 'suggested'}
                onChange={() => boardStore.setFoldMode('suggested')}
              />
              <span className="fold-option-label">{/* i18n: radio option: the board's bottom half folded under its top half, as a real board */ t('sidebar.layers.folded', 'Folded')}</span>
              <span className="fold-option-hint">
                {board.foldInfo?.summary ?? (packBoards.length > 0
                  ? t('sidebar.layers.foldedHintPack', 'Each board with its bottom half folded onto the top — Top / Bottom switch sides')
                  : t('sidebar.layers.foldedHintNone', 'No fold applied — rendered as-is'))}
              </span>
            </label>
            <label className="fold-option">
              <input
                type="radio"
                name="foldMode"
                checked={foldMode === 'all-sides'}
                onChange={() => boardStore.setFoldMode('all-sides')}
              />
              <span className="fold-option-label">{packBoards.length > 0
                ? /* i18n: radio option: draw the boards as the XZZ program lays them out */ t('sidebar.layers.xzzLayout', 'XZZ layout')
                : t('sidebar.layers.showAllSides', 'Show all sides')}</span>
              <span className="fold-option-hint">
                {packBoards.length > 0
                  ? t('sidebar.layers.xzzLayoutHint', 'Every half where the file draws it, as XZZ shows it — Top / Bottom show and hide the halves.')
                  : t('sidebar.layers.showAllSidesHint', 'The file’s raw layout, both halves of every board, no mirroring.')}
              </span>
            </label>
          </div>
          )}
        </div>
      )}
      {layerStates.length > 0 && (
        <div className="layer-list-header">
          <span>{t('sidebar.layers.layerCount', '{n, plural, one {# layer} other {# layers}}', { n: layerStates.length })}</span>
        </div>
      )}

      {/* Visibility toggles — unified vertical list */}
      <div className="visibility-toggle-list">
        <button
          className={`visibility-toggle ${showTraces ? '' : 'off'}`}
          onClick={() => boardStore.toggleTraces()}
          title={showTraces ? t('sidebar.layers.tracesHide', 'Hide traces') : t('sidebar.layers.tracesShow', 'Show traces')}
        >
          <span className="toggle-check">{showTraces ? '■' : '□'}</span>{' '}{/* i18n: visibility toggle: copper traces */ t('sidebar.layers.traces', 'Traces')}
        </button>
        {board?.vias && board.vias.length > 0 && (
          <button
            className={`visibility-toggle ${showVias ? '' : 'off'}`}
            onClick={() => boardStore.toggleVias()}
            title={showVias ? t('sidebar.layers.viasHide', 'Hide vias') : t('sidebar.layers.viasShow', 'Show vias')}
          >
            <span className="toggle-check">{showVias ? '■' : '□'}</span>{' '}{/* i18n: visibility toggle: vias (plated holes joining layers) */ t('sidebar.layers.vias', 'Vias')}
          </button>
        )}
        {board?.silkscreen && board.silkscreen.length > 0 && (
          <button
            className={`visibility-toggle ${showSilkscreen ? '' : 'off'}`}
            onClick={() => boardStore.toggleSilkscreen()}
            title={showSilkscreen ? t('sidebar.layers.silkscreenHide', 'Hide silkscreen') : t('sidebar.layers.silkscreenShow', 'Show silkscreen')}
          >
            <span className="toggle-check">{showSilkscreen ? '■' : '□'}</span>{' '}{/* i18n: visibility toggle: the silkscreen print on the board */ t('sidebar.layers.silkscreen', 'Silkscreen')}
          </button>
        )}
        {/* Pad + copper-drop overlays render whenever the parser supplies
            board.pads (TVW, Allegro, XZZ). The pad layer sits below the
            pin layer (see board-scene addChildAt), so net-colored pins
            stay on top and the overlay just adds copper-color halos
            around them. The earlier multi-layer-only gate hid these
            toggles from XZZ users entirely; restored. */}
        {board?.pads && board.pads.length > 0 && (
          <button
            className={`visibility-toggle ${showPads ? '' : 'off'}`}
            onClick={() => boardStore.togglePads()}
            title={showPads ? t('sidebar.layers.padsHide', 'Hide copper pads') : t('sidebar.layers.padsShow', 'Show copper pads')}
          >
            <span className="toggle-check">{showPads ? '■' : '□'}</span>{' '}{/* i18n: visibility toggle: copper pads under the pins */ t('sidebar.layers.pads', 'Pads')}
          </button>
        )}
        {board?.pads && board.pads.some(p => p.attached === false) && (
          <button
            className={`visibility-toggle ${showCopperDrops ? '' : 'off'}`}
            onClick={() => boardStore.toggleCopperDrops()}
            title={showCopperDrops ? t('sidebar.layers.copperDropsHide', 'Hide standalone GND/power copper drops') : t('sidebar.layers.copperDropsShow', 'Show standalone GND/power copper drops')}
          >
            <span className="toggle-check">{showCopperDrops ? '■' : '□'}</span>{' '}{/* i18n: visibility toggle: small standalone copper areas on ground/power nets, not attached to a part */ t('sidebar.layers.copperDrops', 'Copper drops')}
          </button>
        )}
        {/* Pin numbers and net names are global render settings (same as
            Settings ▸ Board ▸ Pins); surfaced here because on a diode-value map
            both compete with the on-pin readings for the same few pixels. */}
        <button
          className={`visibility-toggle ${showPinNumbers && !labelsForcedOff ? '' : 'off'}`}
          onClick={() => renderSettingsStore.applyGlobal({ ...renderSettingsStore.globalSnapshot(), showPinNumbers: !showPinNumbers })}
          title={labelsForcedOff
            ? t('sidebar.layers.labelsForcedOff', 'Hidden by diode-only mode — click the diode row to leave it')
            : showPinNumbers ? t('sidebar.layers.pinNumbersHide', 'Hide pin-number labels') : t('sidebar.layers.pinNumbersShow', 'Show pin-number labels')}
        >
          <span className="toggle-check">{showPinNumbers ? '■' : '□'}</span>{' '}{/* i18n: visibility toggle: the pin-number labels drawn on pins */ t('sidebar.layers.pinNumbers', 'Pin numbers')}
        </button>
        <button
          className={`visibility-toggle ${showNetNames && !labelsForcedOff ? '' : 'off'}`}
          onClick={() => renderSettingsStore.applyGlobal({ ...renderSettingsStore.globalSnapshot(), showNetNames: !showNetNames })}
          title={labelsForcedOff
            ? t('sidebar.layers.labelsForcedOff', 'Hidden by diode-only mode — click the diode row to leave it')
            : showNetNames ? t('sidebar.layers.netNamesHide', 'Hide net-name labels on pins') : t('sidebar.layers.netNamesShow', 'Show net-name labels on pins')}
        >
          <span className="toggle-check">{showNetNames ? '■' : '□'}</span>{' '}{/* i18n: visibility toggle: the net-name labels drawn on pins */ t('sidebar.layers.netNames', 'Net names')}
        </button>
        {hasDiodeData && (
          <button
            className={`visibility-toggle ${showDiodeValues ? '' : 'off'}`}
            onClick={() => renderSettingsStore.applyGlobal({ ...renderSettingsStore.globalSnapshot(), ...cycleDiodeMode(rsettings) })}
            title={diodeModeTitle(diodeMode(rsettings))}
          >
            <span className="toggle-check">{showDiodeValues ? '■' : '□'}</span>{' '}
            {labelsForcedOff
              ? /* i18n: visibility toggle state: diode-mode readings shown instead of every other pin label */ t('sidebar.layers.diodeValuesOnly', 'Diode values only')
              : /* i18n: visibility toggle: diode-mode readings drawn on pins */ t('sidebar.layers.diodeValues', 'Diode values')}
          </button>
        )}
        {board?.surfaces && board.surfaces.length > 0 && (
          <button
            className={`visibility-toggle ${showSurfaces ? '' : 'off'}`}
            onClick={() => boardStore.toggleSurfaces()}
            title={showSurfaces ? t('sidebar.layers.copperFillsHide', 'Hide copper-fill polygons (ground planes, power pours)') : t('sidebar.layers.copperFillsShow', 'Show copper-fill polygons (ground planes, power pours)')}
          >
            <span className="toggle-check">{showSurfaces ? '■' : '□'}</span>{' '}{/* i18n: visibility toggle: copper pours / ground planes */ t('sidebar.layers.copperFills', 'Copper fills')}
          </button>
        )}
        <div className="visibility-toggle-group">
          <div className="visibility-toggle-row">
            <button
              className={`visibility-toggle ${showComponents ? '' : 'off'}`}
              onClick={() => boardStore.toggleComponents()}
              title={showComponents ? t('sidebar.layers.componentsHide', 'Hide all components') : t('sidebar.layers.componentsShow', 'Show all components')}
            >
              <span className="toggle-check">{showComponents ? '■' : '□'}</span>
              <span className="toggle-label">{/* i18n: visibility toggle: all components, with Pins / Outlines / Labels beneath it */ t('sidebar.layers.components', 'Components')}</span>
            </button>
            <button
              className="toggle-collapse"
              onClick={() => setComponentsExpanded(!componentsExpanded)}
              title={componentsExpanded
                ? /* i18n: fold the Pins / Outlines / Labels sub-toggles under Components */ t('sidebar.layers.collapse', 'Collapse')
                : /* i18n: unfold the Pins / Outlines / Labels sub-toggles under Components */ t('sidebar.layers.expand', 'Expand')}
            >
              {componentsExpanded ? '▾' : '▸'}
            </button>
          </div>
          {componentsExpanded && (
            <div className={`visibility-sub-toggles ${showComponents ? '' : 'disabled'}`}>
              <button
                className={`visibility-toggle sub ${showComponents && showPins ? '' : 'off'}`}
                onClick={() => boardStore.togglePins()}
                disabled={!showComponents}
                title={showPins ? t('sidebar.layers.pinsHide', 'Hide pins') : t('sidebar.layers.pinsShow', 'Show pins')}
              >
                <span className="toggle-check">{showPins ? '■' : '□'}</span>{' '}{/* i18n: visibility toggle: the components' pins */ t('sidebar.layers.pins', 'Pins')}
              </button>
              <button
                className={`visibility-toggle sub ${showComponents && showOutlines ? '' : 'off'}`}
                onClick={() => boardStore.toggleOutlines()}
                disabled={!showComponents}
                title={showOutlines ? t('sidebar.layers.outlinesHide', 'Hide outlines') : t('sidebar.layers.outlinesShow', 'Show outlines')}
              >
                <span className="toggle-check">{showOutlines ? '■' : '□'}</span>{' '}{/* i18n: visibility toggle: the components' body outlines */ t('sidebar.layers.outlines', 'Outlines')}
              </button>
              <button
                className={`visibility-toggle sub ${showComponents && showLabels ? '' : 'off'}`}
                onClick={() => boardStore.toggleLabels()}
                disabled={!showComponents}
                title={showLabels ? t('sidebar.layers.labelsHide', 'Hide labels') : t('sidebar.layers.labelsShow', 'Show labels')}
              >
                <span className="toggle-check">{showLabels ? '■' : '□'}</span>{' '}{/* i18n: visibility toggle: the components' name labels */ t('sidebar.layers.labels', 'Labels')}
              </button>
            </div>
          )}
          {hiddenParts.length > 0 && (
            <div className="hidden-parts-row" title={hiddenParts.join(', ')}>
              <span className="hidden-parts-label">{t('sidebar.layers.hiddenParts', 'Hidden parts ({n})', { n: hiddenParts.length })}</span>
              <button
                className="hidden-parts-restore"
                onClick={() => boardStore.unhideAllParts(tabId)}
                title={t('sidebar.layers.restoreTitle', 'Restore: {names}', { names: hiddenParts.join(', ') })}
              >
                {/* i18n: button that shows every part hidden through the context menu again */ t('sidebar.layers.restoreAll', 'Restore all')}
              </button>
            </div>
          )}
        </div>
      </div>

      {tab?.butterfly && layerStates.length > 0 && (
        <div className="layer-list-hint" data-testid="layers-butterfly-hint">
          {t('sidebar.layers.butterflyHint', 'Copper layers are hidden while Butterfly is on')}
        </div>
      )}
      {layerStates.length > 1 && (
        <div className="layer-list-hint">
          {t('sidebar.layers.hint', 'Click a layer to bump it on top · pin one to keep it there')}
        </div>
      )}
      {routingFollowsSide && layerStates.length > 1 && board && !getFormat(board.format)?.hasLayers && (
        <div className="layer-list-hint" data-testid="layers-side-hint">
          <span>{t('sidebar.layers.sideHint', 'Outer layers follow the shown side')}</span>
          <button type="button" className="layer-list-hint-link" onClick={() => showSidebarTab('settings')}>
            {t('sidebar.layers.sideHintChange', 'Change')}
          </button>
        </div>
      )}
      <div className="layer-list-container">
        {layerStates.map((layer, idx) => {
          const hasNet = highlightedLayers.has(idx);
          const blinkHidden = hasNet && !layer.visible;
          const isSelected = selectedLayerIndex === idx;
          const isPinned = fixatedLayerIndex === idx;
          return (
            <div
              key={idx}
              className={[
                'layer-item',
                layer.visible ? '' : 'layer-hidden',
                hasNet ? 'layer-net-active' : '',
                blinkHidden ? 'layer-blink' : '',
                isSelected ? 'layer-selected' : '',
                isPinned ? 'layer-pinned' : '',
              ].join(' ')}
              onClick={() => boardStore.selectLayer(idx)}
              title={t('sidebar.layers.bumpTitle', 'Click to bump this layer on top')}
            >
              <button
                className={`layer-visibility ${layer.visible ? 'on' : 'off'}`}
                onClick={(e) => { e.stopPropagation(); boardStore.toggleLayer(idx); }}
                title={layer.visible ? t('sidebar.layers.layerHide', 'Hide layer') : t('sidebar.layers.layerShow', 'Show layer')}
              >
                {layer.visible ? '●' : '○'}
              </button>
              <input
                type="color"
                className="layer-color-picker"
                value={colorToHex(layer.color)}
                onClick={(e) => e.stopPropagation()}
                onChange={(e) => boardStore.setLayerColor(idx, hexToColor(e.target.value))}
                title={t('sidebar.layers.layerColor', 'Change layer color')}
              />
              <span className="layer-name" translate="no">{layer.name}</span>
              <button
                className={`layer-pin ${isPinned ? 'pinned' : ''}`}
                onClick={(e) => { e.stopPropagation(); boardStore.fixateLayer(idx); }}
                title={isPinned ? t('sidebar.layers.layerUnpin', 'Unpin — stop keeping this layer on top') : t('sidebar.layers.layerPin', 'Pin this layer on top')}
                aria-pressed={isPinned}
              >
                {isPinned ? <IconPinFilled size={14} stroke={2} /> : <IconPin size={14} stroke={2} />}
              </button>
            </div>
          );
        })}
      </div>
      {board && <LayerDefaults layersSaved={tab?.layersSaved ?? false} hasLayers={layerStates.length > 0} />}
    </div>
  );
}

const LAYER_DEFAULTS_OPEN_KEY = 'boardripper-layer-defaults-open';

/** Folded block at the foot of the Layers tab: what a layered board shows
 *  when it opens, whether each board keeps its own layers and content
 *  switches (traces, vias, pads …), and a reset for this board's saved ones. The settings are global (also in Settings ▸ Input ▸
 *  Navigation ▸ Board side). */
function LayerDefaults({ layersSaved, hasLayers }: { layersSaved: boolean; hasLayers: boolean }) {
  const t = useT();
  const rs = useRenderSettings();
  const [open, setOpen] = useState(() => {
    try { return localStorage.getItem(LAYER_DEFAULTS_OPEN_KEY) === '1'; } catch { return false; }
  });
  const set = (patch: Partial<typeof rs>) => renderSettingsStore.applyGlobal({ ...renderSettingsStore.globalSnapshot(), ...patch });
  return (
    <details
      className="layer-defaults"
      data-testid="layer-defaults"
      open={open}
      onToggle={(e) => {
        const next = e.currentTarget.open;
        setOpen(next);
        try { localStorage.setItem(LAYER_DEFAULTS_OPEN_KEY, next ? '1' : '0'); } catch { /* private mode */ }
      }}
    >
      <summary>{/* i18n: folded block under the Layers list, settings for which layers show when a board opens */ t('sidebar.layers.defaults', 'Layer defaults')}</summary>
      {hasLayers && <label className="layer-defaults-row">
        <span>{/* i18n: label of a dropdown: which copper layers are on when a board opens; narrow sidebar */ t('sidebar.layers.onOpen', 'On open')}</span>
        <select
          data-testid="layers-on-open"
          value={rs.layersOnOpen}
          onChange={(e) => set({ layersOnOpen: e.target.value as typeof rs.layersOnOpen })}
        >
          <option value="auto">{/* i18n: layers-on-open choice: every layer, inner layers off while routing follows the side */ t('sidebar.layers.onOpenAuto', 'Automatic')}</option>
          <option value="all">{t('sidebar.layers.onOpenAll', 'All layers')}</option>
          <option value="outer">{/* i18n: layers-on-open choice: top and bottom copper only */ t('sidebar.layers.onOpenOuter', 'Outer layers only')}</option>
          <option value="none">{/* i18n: layers-on-open choice: no copper layer is shown */ t('sidebar.layers.onOpenNone', 'No layers')}</option>
        </select>
      </label>}
      <label className="layer-defaults-check">
        <input type="checkbox" data-testid="layers-remember" checked={rs.rememberLayers} onChange={(e) => set({ rememberLayers: e.target.checked })} />
        <span title={t('sidebar.layers.rememberTitle', "Keep this tab's switches for each board — layers, colours, traces, vias, pads, labels and the rest — and restore them when the board opens again")}>{t('sidebar.layers.remember', 'Remember layers per board')}</span>
      </label>
      {hasLayers && <label className="layer-defaults-check">
        <input type="checkbox" checked={rs.routingFollowsSide} onChange={(e) => set({ routingFollowsSide: e.target.checked })} />
        <span>{t('settings.routingFollowsSide.label', 'Routing follows the side')}</span>
      </label>}
      <button
        type="button"
        className="layer-defaults-reset"
        data-testid="layers-reset"
        disabled={!layersSaved}
        onClick={() => boardStore.resetLayers()}
        title={layersSaved
          ? t('sidebar.layers.resetTitle', "Forget this board's saved layers and switches and show the default ones")
          : t('sidebar.layers.resetNone', 'Nothing saved for this board')}
      >
        {t('sidebar.layers.reset', "Reset this board's layers")}
      </button>
    </details>
  );
}

function NotesTab({ tabId }: { tabId: number }) {
  const t = useT();
  const { tabs } = useBoardStore();
  const tab = tabs.find(tb => tb.id === tabId);
  if (!tab?.board) return <div className="panel-empty">{t('ribbon.find.noBoard', 'No board loaded')}</div>;
  return <BoardNotesTab board={tab.board} highlightedNet={tab.selection?.highlightedNet ?? null} />;
}

function InfoTab({ tabId }: { tabId: number }) {
  // Subscribe to store changes but read from the specific tab. Renders the
  // SHARED ComponentInfoBody so this Info tab and the floating Component Info
  // panel stay in lock-step (BOM-alternates switcher, OBD cells + diagnosis).
  const t = useT();
  const { tabs } = useBoardStore();
  const tab = tabs.find(tb => tb.id === tabId);
  const board = tab?.board ?? null;
  const selection = tab?.selection ?? EMPTY_SELECTION;
  const boardNumber = obdBoardNumberFor(tab) ?? undefined;
  const showBomAlternates = tab?.showBomAlternates ?? false;
  const bomClusterSelections: ReadonlyMap<string, string> =
    tab?.bomClusterSelections ?? EMPTY_BOM_SELECTIONS;

  if (!board) return <div className="panel-empty">{t('ribbon.find.noBoard', 'No board loaded')}</div>;

  return (
    <ComponentInfoBody
      board={board}
      selection={selection}
      boardNumber={boardNumber}
      showBomAlternates={showBomAlternates}
      bomClusterSelections={bomClusterSelections}
    />
  );
}

function RevisionsTab({ tabId }: { tabId: number }) {
  const t = useT();
  const { tabs } = useBoardStore();
  const tab = tabs.find(tb => tb.id === tabId);
  const board = tab?.board ?? null;
  const fileName = tab?.fileName ?? '';
  const hideGhosts = tab?.hideGhosts ?? false;
  const swappedGhostPairs: ReadonlySet<string> = tab?.swappedGhostPairs ?? EMPTY_GHOST_SWAPS;
  const revisions = board?.revisions;
  const ghosts = board?.ghosts;
  const active = board?.activeRevision ?? (revisions && revisions.length > 0
    ? revisions[revisions.length - 1].index
    : 0);

  const activeRev = revisions?.find(r => r.index === active);
  // React Compiler memoizes this automatically. Manual useMemo with
  // [activeRev] was rejected because activeRev is itself derived inline.
  const activeRefdes = new Set(activeRev?.parts.map(p => p.name) ?? []);

  const bomClusters = board?.bomClusters;
  const showBomAlternates = tab?.showBomAlternates ?? false;
  const bomClusterSelections: ReadonlyMap<string, string> = tab?.bomClusterSelections ?? EMPTY_BOM_SELECTIONS;
  const hasRevisions = (revisions?.length ?? 0) > 1;
  const hasGhosts = (ghosts?.length ?? 0) > 0;
  const hasBomClusters = (bomClusters?.length ?? 0) > 0;
  if (!hasRevisions && !hasGhosts && !hasBomClusters) {
    return <div className="panel-empty">{t('sidebar.revisions.empty', 'Nothing to report')}</div>;
  }

  return (
    <div className="panel-content revisions-panel" data-testid="revisions-panel">
      {hasRevisions && revisions && (
        <>
          <div className="revisions-header">
            <div className="revisions-title">{t('sidebar.revisions.title', 'Multiple revisions')}</div>
            <div className="revisions-subtitle" title={fileName}>
              {t('sidebar.revisions.detected', '{n, plural, one {# revision} other {# revisions}} detected in this file', { n: revisions.length })}
            </div>
          </div>

          <div className="revisions-list">
            {revisions.map(rev => {
              const isActive = rev.index === active;
              const refdes = new Set(rev.parts.map(p => p.name));
              let added = 0, removed = 0;
              for (const r of refdes) if (!activeRefdes.has(r)) added++;
              for (const r of activeRefdes) if (!refdes.has(r)) removed++;
              return (
                <button
                  key={rev.index}
                  className={`revision-item ${isActive ? 'active' : ''}`}
                  onClick={() => boardStore.setActiveRevision(rev.index)}
                >
                  <div className="revision-radio">{isActive ? '●' : '○'}</div>
                  <div className="revision-meta">
                    <div className="revision-label" translate="no">{rev.label}</div>
                    <div className="revision-stats">
                      {t('sidebar.revisions.componentCount', '{n, plural, one {{n} component} other {{n} components}}', { n: rev.componentCount })}
                      {!isActive && (added > 0 || removed > 0) && (
                        <span className="revision-diff">
                          {added > 0 && <span className="diff-add"> +{added}</span>}
                          {removed > 0 && <span className="diff-rem"> −{removed}</span>}
                        </span>
                      )}
                    </div>
                  </div>
                </button>
              );
            })}
          </div>

          <div className="revisions-help">
            {t('sidebar.revisions.help', 'Some CAD exports accumulate every prior revision of the board into the same file. Switch revisions to compare layouts. The last revision is the canonical one for this file.')}
          </div>
        </>
      )}

      {hasGhosts && ghosts && (
        <div className="ghosts-section">
          <div className="ghosts-header">
            <div className="ghosts-title">{t('sidebar.revisions.ghostsTitle', '⚠ Suspicious overlaps')}</div>
            <div className="ghosts-subtitle">
              {t('sidebar.revisions.ghostsSubtitle', '{n, plural, one {# component overlaps} other {# components overlap}} another part with a superset of the same nets — likely stale refdes left from an earlier revision. The strikethrough side gets hidden when the toggle below is on; click ⇄ to swap if the detector picked the wrong side.', { n: ghosts.length })}
            </div>
            <button
              className={`ghost-hide-toggle ${hideGhosts ? 'on' : ''}`}
              onClick={() => boardStore.toggleHideGhosts()}
              title={hideGhosts
                ? t('sidebar.revisions.ghostToggleShowTitle', 'Show all overlap parts (currently hiding strikethrough side)')
                : t('sidebar.revisions.ghostToggleHideTitle', 'Hide the strikethrough side of every pair from the board')}
            >
              {hideGhosts
                ? /* i18n: toggle state: the struck-through part of every overlapping pair is hidden */ t('sidebar.revisions.ghostToggleOn', '◉ Hiding strikethrough')
                : /* i18n: toggle: hide the struck-through part of every overlapping pair */ t('sidebar.revisions.ghostToggleOff', '○ Hide strikethrough side')}
            </button>
          </div>
          <div className="ghosts-list">
            {ghosts.map(g => {
              // Default: g.partName = stale (smaller), g.dominatorName = keep.
              // Swapped: roles flipped — dominator becomes the strikethrough one.
              const swapped = swappedGhostPairs.has(ghostPairSig(g.partIndex, g.dominatorIndex));
              const staleName = swapped ? g.dominatorName : g.partName;
              const keepName  = swapped ? g.partName     : g.dominatorName;
              return (
                <div key={`${g.partIndex}-${g.dominatorIndex}`} className="ghost-item">
                  <button
                    className="ghost-name ghost-stale"
                    onClick={() => {
                      if (hideGhosts) boardStore.toggleHideGhosts();
                      boardStore.focusPart(staleName);
                    }}
                    title={hideGhosts
                      ? t('sidebar.revisions.ghostStaleHiddenTitle', 'Show & focus {name} (currently hidden)', { name: staleName })
                      : t('sidebar.revisions.ghostStaleTitle', 'Focus {name} — will be hidden when toggle is on', { name: staleName })}
                    translate="no"
                  >
                    {staleName}
                  </button>
                  <button
                    className="ghost-swap"
                    onClick={() => boardStore.swapGhostPair(g.partIndex, g.dominatorIndex)}
                    title={swapped
                      ? t('sidebar.revisions.ghostSwapBackTitle', 'Swap back to the auto-detected role (smaller part as stale)')
                      : t('sidebar.revisions.ghostSwapTitle', 'Swap which side is treated as the stale one for this pair')}
                  >
                    ⇄
                  </button>
                  <button
                    className="ghost-name ghost-keep"
                    onClick={() => boardStore.focusPart(keepName)}
                    title={t('sidebar.revisions.ghostKeepTitle', 'Focus {name} — kept on the board', { name: keepName })}
                    translate="no"
                  >
                    {keepName}
                  </button>
                  <span className="ghost-distance">{/* i18n: distance between the two overlapping parts, in mils (thousandths of an inch) */ t('sidebar.revisions.distanceMils', '{n} mils', { n: Math.round(g.distance) })}</span>
                </div>
              );
            })}
          </div>
          <div className="revisions-help">
            {t('sidebar.revisions.ghostsHelp', 'The auto-detector picks the smaller part of each overlap as the stale one (strikethrough). Click ⇄ on a row to flip that choice when you know which is really absent. The toggle above hides the strikethrough side of every pair from the rendered scene.')}
          </div>
        </div>
      )}

      {hasBomClusters && bomClusters && (
        <div className="bom-clusters-section">
          <div className="ghosts-header">
            <div className="ghosts-title">{t('sidebar.revisions.bomTitle', '⇄ BOM alternates')}</div>
            <div className="ghosts-subtitle">
              {t('sidebar.revisions.bomSubtitle', '{n, plural, one {# site} other {# sites}} where same-role parts overlap and share connectivity — only one member of each cluster is fitted per BOM variant. The toggle below shows every member (X-ray) instead of just the chosen primary.', { n: bomClusters.length })}
            </div>
            <button
              className={`ghost-hide-toggle ${showBomAlternates ? 'on' : ''}`}
              onClick={() => boardStore.toggleShowBomAlternates()}
              title={showBomAlternates
                ? t('sidebar.revisions.bomToggleShowPrimaryTitle', 'Show only the chosen primary per cluster (currently showing all members)')
                : t('sidebar.revisions.bomToggleXrayTitle', 'Show every cluster member overlapping (X-ray view)')}
            >
              {showBomAlternates
                ? /* i18n: toggle state: every BOM-alternate member is drawn on the board */ t('sidebar.revisions.bomToggleOn', '◉ Showing all alternates')
                : /* i18n: toggle: draw only the chosen BOM-alternate member */ t('sidebar.revisions.bomToggleOff', '○ Hide alternates (default)')}
            </button>
          </div>
          <div className="ghosts-list">
            {bomClusters.map((c) => {
              const sig = bomClusterSig(c.memberRefdes);
              const chosen = bomClusterSelections.get(sig) ?? c.defaultPrimaryRefdes;
              const reasonLabel = bomReasonLabel(c.reason);
              return (
                <div key={sig} className="ghost-item bom-cluster-item" style={{ flexWrap: 'wrap', gap: 4 }}>
                  <span style={{ fontSize: 11, color: '#888', minWidth: 60 }} title={t('sidebar.revisions.autoPickReason', 'Auto-pick reason: {reason}', { reason: reasonLabel })}>
                    {/* i18n: number of members in a BOM-alternate cluster and why the primary was picked, e.g. "3× (lowest refdes)" */ t('sidebar.revisions.clusterSize', '{n}× ({reason})', { n: c.memberRefdes.length, reason: reasonLabel })}
                  </span>
                  {c.memberRefdes.map(refdes => {
                    const isChosen = refdes === chosen;
                    return (
                      <button
                        key={refdes}
                        className={`ghost-name ${isChosen ? 'ghost-keep' : 'ghost-stale'}`}
                        onClick={() => {
                          if (isChosen) {
                            boardStore.focusPart(refdes);
                          } else {
                            boardStore.selectBomClusterPrimary(sig, refdes);
                            boardStore.focusPart(refdes);
                          }
                        }}
                        title={isChosen
                          ? t('sidebar.revisions.bomMemberPrimaryTitle', '{name} is the active primary — click to focus', { name: refdes })
                          : t('sidebar.revisions.bomMemberMakePrimaryTitle', 'Click to make {name} the active primary', { name: refdes })}
                        translate="no"
                      >
                        {isChosen ? '●' : '○'} {refdes}
                      </button>
                    );
                  })}
                </div>
              );
            })}
          </div>
          <div className="revisions-help">
            {t('sidebar.revisions.bomHelp', 'BoardRipper auto-picks one member per cluster as the primary using shape-suffixed device names → lowest refdes → largest footprint (≈88% accurate across observed CAD files). Click any non-primary refdes to override the pick for that cluster.')}
          </div>
        </div>
      )}
    </div>
  );
}

interface NetComponentsSublistProps {
  board: BoardData;
  pinIndices: Array<{ partIndex: number; pinIndex: number }>;
}

/** Spoiler body shown beneath a selected net row in the search Nets section.
 *  Lists every component on the net (deduped, both sides), sorted by name.
 *  Pin count = pins of that part touching THIS net (not the part's total). */
function NetComponentsSublist({ board, pinIndices }: NetComponentsSublistProps) {
  const t = useT();
  const components = useMemo(() => {
    const byPart = new Map<number, { firstPinIdx: number; firstPinId: string; count: number }>();
    for (const { partIndex, pinIndex } of pinIndices) {
      const part = board.parts[partIndex];
      if (!part) continue;
      const existing = byPart.get(partIndex);
      if (existing) {
        existing.count++;
        if (pinIndex < existing.firstPinIdx) {
          existing.firstPinIdx = pinIndex;
          existing.firstPinId = pinDisplayId(part.pins[pinIndex], pinIndex);
        }
      } else {
        const pin = part.pins[pinIndex];
        byPart.set(partIndex, {
          firstPinIdx: pinIndex,
          firstPinId: pin ? pinDisplayId(pin, pinIndex) : String(pinIndex + 1),
          count: 1,
        });
      }
    }
    const rows: { name: string; side: string; firstPinId: string; count: number }[] = [];
    for (const [partIndex, v] of byPart) {
      const part = board.parts[partIndex];
      if (!part) continue;
      rows.push({ name: part.name, side: part.side, firstPinId: v.firstPinId, count: v.count });
    }
    return rows.sort((a, b) => a.name.localeCompare(b.name));
  }, [board, pinIndices]);

  return (
    <div className="net-components-sublist">
      {components.map(c => (
        <div
          key={c.name}
          className="search-result-item search-result-sub"
          onClick={() => boardStore.focusPart(c.name)}
        >
          <span className="result-pin-id" translate="no">{c.firstPinId}</span>
          <span className="result-name" translate="no">{c.name}</span>
          <span className={`badge badge-${c.side}`}>{/* i18n: lower-case side badge after a part name: which side of the board it sits on */ t('sidebar.info.sideBadge', '{side, select, top {top} bottom {bottom} other {{side}}}', { side: c.side })}</span>
          <span className="result-pins">{t('sidebar.pins.count', '{n, plural, one {{n} pin} other {{n} pins}}', { n: c.count })}</span>
        </div>
      ))}
    </div>
  );
}

/** Spoiler body shown beneath a selected component row. Lists every net
 *  the part touches (deduped), sorted by the first pin that hits it. Clicking
 *  a net focuses it on the board. */
function PartNetsSublist({ part }: { part: Part }) {
  const t = useT();
  const nets = useMemo(() => {
    const seenAt = new Map<string, { firstPinIdx: number; firstPinId: string; count: number }>();
    for (let i = 0; i < part.pins.length; i++) {
      const pin = part.pins[i];
      const net = pin.net;
      if (!net) continue;
      const entry = seenAt.get(net);
      if (entry) {
        entry.count++;
      } else {
        seenAt.set(net, { firstPinIdx: i, firstPinId: pinDisplayId(pin, i), count: 1 });
      }
    }
    return Array.from(seenAt.entries())
      .map(([net, v]) => ({ net, ...v }))
      .sort((a, b) => a.firstPinIdx - b.firstPinIdx);
  }, [part]);

  if (nets.length === 0) return null;
  return (
    <div className="net-components-sublist">
      {nets.map(({ net, firstPinId, count }) => (
        <div
          key={net}
          className="search-result-item search-result-sub"
          onClick={() => boardStore.focusNet(net)}
        >
          <span className="result-pin-id" translate="no">{firstPinId}</span>
          <span className="result-name" translate="no">{net}</span>
          <span className="result-pins">{t('sidebar.pins.count', '{n, plural, one {{n} pin} other {{n} pins}}', { n: count })}</span>
        </div>
      ))}
    </div>
  );
}

function SearchTab({ tabId }: { tabId: number }) {
  const t = useT();
  const { tabs } = useBoardStore();
  const { activeWorklist } = useWorklist();
  const tab = tabs.find(tb => tb.id === tabId);
  const board = tab?.board ?? null;
  const selection = tab?.selection ?? { partIndex: null, pinIndex: null, highlightedNet: null };
  const storeQuery = tab?.searchQuery ?? '';

  // Active-worklist membership sets so each row knows whether to render its
  // pin button as filled (already in the list) vs outline (click to add).
  const pinnedRefdes = new Set(activeWorklist?.entries.map(e => e.refdes) ?? []);
  const pinnedNets = new Set(activeWorklist?.netEntries?.map(e => e.netName) ?? []);

  const [query, setQuery] = useState(storeQuery || '');
  const [showSuggestions, setShowSuggestions] = useState(false);

  // Sync from toolbar search → sidebar search tab
  const prevStoreQueryRef = useRef('');
  if (storeQuery !== prevStoreQueryRef.current) {
    prevStoreQueryRef.current = storeQuery;
    if (storeQuery !== query) setQuery(storeQuery);
  }
  const [componentsOpen, setComponentsOpen] = useState(true);
  // Component list order: sort key + optional grouping, remembered per viewer
  // (store/part-list-order.ts). Both pills in the section header open one menu.
  const [partOrder, setPartOrder] = useState(loadPartListOrder);
  const updatePartOrder = (patch: Partial<typeof partOrder>) => {
    const next = { ...partOrder, ...patch };
    setPartOrder(next);
    savePartListOrder(next);
  };
  const [orderMenu, setOrderMenu] = useState<{ x: number; y: number } | null>(null);
  // Folded group headers, keyed `${groupBy}:${groupKey}` so switching the
  // grouping starts with everything open.
  const [foldedGroups, setFoldedGroups] = useState<Set<string>>(() => new Set());
  const toggleGroup = (id: string) => setFoldedGroups(prev => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });
  const [netsOpen, setNetsOpen] = useState(true);
  // Which part name (if any) has its net sublist expanded. Decoupled from
  // boardStore.selection so clicking a net *inside* the sublist (which clears
  // the part selection) doesn't collapse the spoiler.
  const [expandedPart, setExpandedPart] = useState<string | null>(null);
  // Which net (if any) has its component sublist expanded. Decoupled from
  // selection for the same reason — clicking a component below focuses the
  // part and would otherwise drop the net highlight + close the spoiler.
  const [expandedNet, setExpandedNet] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const suggestionsRef = useRef<HTMLDivElement>(null);

  // Expose input to module-level ref while mounted, for external focus requests.
  // Copy ref.current to a local at effect-run time so the cleanup compares
  // against the SAME element the effect registered — the ref's `.current` may
  // be null by the time the cleanup runs (React 19 cleans refs before effect
  // cleanups), which would skip the clear and leave a stale registration.
  useEffect(() => {
    const el = inputRef.current;
    setActiveSearchInput(el);
    return () => {
      if (getActiveSearchInput() === el) setActiveSearchInput(null);
    };
  }, []);

  // Filter out placeholder/empty names
  const isValidName = (name: string) => {
    const trimmed = name.trim();
    return trimmed !== '' && !/^\.+$/.test(trimmed);
  };

  // The React Compiler is NOT installed (verified: absent from package.json /
  // lockfile; vite uses bare react()), so these O(N log N) sorts must be
  // memoized by hand or they re-run on every keystroke. Dep on `board` is
  // correct: buildRenderedBoard mints a new BoardData on revision/BOM swaps;
  // selection changes do not.
  const allParts = useMemo(
    () => board ? board.parts.map(p => p.name).filter(isValidName).sort((a, b) => a.localeCompare(b)) : [],
    [board],
  );
  const allNets = useMemo(
    () => board ? Array.from(board.nets.keys()).filter(isValidName).sort((a, b) => a.localeCompare(b)) : [],
    [board],
  );

  // Pre-sort the full valid lists ONCE per board; filtering per keystroke is
  // O(N) over the pre-sorted arrays (no re-sort).
  const sortedParts = useMemo(
    () => board ? board.parts.filter(p => isValidName(p.name)).sort((a, b) => a.name.localeCompare(b.name)) : [],
    [board],
  );
  const sortedNets = useMemo(
    () => board
      ? Array.from(board.nets.entries()).filter(([name]) => isValidName(name)).sort((a, b) => a[0].localeCompare(b[0]))
      : [],
    [board],
  );

  // Compute filtered results (show all when no query)
  const ql = query.toLowerCase();
  // Substring hits keep their place; names only the loose rule finds
  // (store/loose-match.ts) follow them, so the ribbon finds and this tab agree.
  // A part matches on its reference, its value or its part number (the
  // Altium Comment, an XZZ body label, a TVW value, a KiCad MPN), so typing a
  // part number lists its parts. Substring hits stay ahead of loose ones;
  // the chosen sort orders each run.
  const matchedParts = useMemo(() => {
    if (!ql) return sortParts(sortedParts, partOrder.sort);
    const m = looseMatcher(ql);
    const direct: Part[] = [];
    const loose: Part[] = [];
    for (const p of sortedParts) {
      let best: 'direct' | 'loose' | 'none' = 'none';
      for (const text of [p.name, p.meta?.value, p.meta?.serial]) {
        if (!text) continue;
        const k = m.classify(text);
        if (k === 'direct') { best = 'direct'; break; }
        if (k === 'loose') best = 'loose';
      }
      if (best === 'direct') direct.push(p); else if (best === 'loose') loose.push(p);
    }
    return sortParts(direct, partOrder.sort).concat(sortParts(loose, partOrder.sort));
  }, [sortedParts, ql, partOrder.sort]);
  const partGroups = useMemo(
    () => partOrder.group === 'none' ? null : groupParts(matchedParts, partOrder.group, partOrder.sort),
    [matchedParts, partOrder.group, partOrder.sort],
  );
  const matchedNets = useMemo(
    () => ql ? looseOrdered(sortedNets, ([name]) => name, ql) : sortedNets,
    [sortedNets, ql],
  );

  // Render cap: dense boards have 5–8k parts/nets. Rendering them all
  // unvirtualized janks every keystroke; cap the DOM and show an overflow
  // hint instead. Refine the query to narrow.
  const RESULT_CAP = 400;
  const shownNets = matchedNets.length > RESULT_CAP ? matchedNets.slice(0, RESULT_CAP) : matchedNets;

  // Autocomplete suggestions (max 8). With the field empty, the last eight
  // queries typed here come up instead — Preview's magnifier menu.
  const { listed: navListed } = useNavHistory();
  const suggestions = useMemo(() => {
    if (!ql) {
      const seen = new Set<string>();
      const recents: { label: string; type: 'component' | 'net' | 'recent' }[] = [];
      for (const e of navListed) {
        const q = e.query;
        if (!q || (q.surface !== 'board' && q.surface !== 'global')) continue;
        const key = q.text.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        recents.push({ label: q.text, type: 'recent' });
        if (recents.length >= 8) break;
      }
      return recents;
    }
    const items: { label: string; type: 'component' | 'net' | 'recent' }[] = [];
    const m = looseMatcher(ql);
    for (const name of allParts) {
      if (m.classify(name) === 'direct') items.push({ label: name, type: 'component' });
      if (items.length >= 8) return items;
    }
    for (const name of allNets) {
      if (m.classify(name) === 'direct') items.push({ label: name, type: 'net' });
      if (items.length >= 8) return items;
    }
    for (const name of allParts) {
      if (m.classify(name) === 'loose') items.push({ label: name, type: 'component' });
      if (items.length >= 8) return items;
    }
    for (const name of allNets) {
      if (m.classify(name) === 'loose') items.push({ label: name, type: 'net' });
      if (items.length >= 8) return items;
    }
    return items;
  }, [ql, allParts, allNets, navListed]);

  // Sync toolbar search with local query
  const onQueryChange = useCallback((value: string) => {
    setQuery(value);
    boardStore.setSearch(value);
  }, []);

  // Close suggestions on outside click
  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (suggestionsRef.current && !suggestionsRef.current.contains(e.target as Node) &&
          inputRef.current && !inputRef.current.contains(e.target as Node)) {
        setShowSuggestions(false);
      }
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, []);

  if (!board) return <div className="panel-empty">{t('ribbon.find.noBoard', 'No board loaded')}</div>;

  const totalResults = matchedParts.length + matchedNets.length;

  return (
    <div className="panel-content search-tab" data-testid="search-results">
      <div className="search-tab-input-wrap">
        <input
          ref={inputRef}
          type="text"
          className="search-tab-input"
          placeholder={t('sidebar.search.placeholder', 'Search components or nets...')}
          value={query}
          onChange={(e) => { onQueryChange(e.target.value); setShowSuggestions(true); }}
          onFocus={() => setShowSuggestions(true)}
        />
        {query && (
          <button className="search-tab-clear" onClick={() => { onQueryChange(''); setShowSuggestions(false); }} title={/* i18n: the × that empties the search field */ t('sidebar.search.clear', 'Clear')}>×</button>
        )}
        {showSuggestions && suggestions.length > 0 && (
          <div className="search-tab-suggestions" ref={suggestionsRef}>
            {suggestions.map((s, i) => (
              <div key={i} className={`search-tab-suggestion${s.type === 'recent' ? ' recent' : ''}`} data-testid={s.type === 'recent' ? 'search-recent' : undefined} onClick={() => {
                onQueryChange(s.label);
                setShowSuggestions(false);
              }}>
                <span className={`suggestion-type suggestion-type-${s.type}`}>{s.type === 'recent'
                  ? <IconHistory size={11} stroke={2} />
                  : s.type === 'component'
                    ? /* i18n: one-letter badge on a search suggestion: it is a component */ t('sidebar.search.typeComponent', 'C')
                    : /* i18n: one-letter badge on a search suggestion: it is a net */ t('sidebar.search.typeNet', 'N')}</span>
                <span className="suggestion-label" translate="no">{s.label}</span>
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="search-tab-results">
        {query && <div className="search-results-summary">{t('sidebar.search.summary', '{n, plural, one {{n} result} other {{n} results}} for "{query}"', { n: totalResults, query })}</div>}

          {/* Components section */}
          <div className="search-section">
            <div
              className="search-section-header"
              role="button"
              tabIndex={0}
              aria-expanded={componentsOpen}
              onClick={() => setComponentsOpen(!componentsOpen)}
              onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setComponentsOpen(!componentsOpen); } }}
            >
              <span className="search-section-arrow">{componentsOpen ? <IconChevronDown size={18} /> : <IconChevronRight size={18} />}</span>
              <span className="search-section-title">{/* i18n: search result section: the components found */ t('sidebar.search.components', 'Components')}</span>
              {/* Sort / group pills: the text is the current choice; either opens the one menu. */}
              <span className="search-order-pills" onClick={e => e.stopPropagation()} onKeyDown={e => e.stopPropagation()}>
                <button
                  type="button"
                  className={`search-order-pill ${partOrder.sort !== 'ref' ? 'on' : ''}`}
                  data-testid="search-order-sort"
                  title={t('sidebar.search.sortTitle', 'Sort the component list')}
                  onClick={e => { const r = e.currentTarget.getBoundingClientRect(); setOrderMenu({ x: r.left, y: r.bottom + 2 }); }}
                >
                  <IconArrowsSort size={11} stroke={2.2} />
                  <span>{t(PART_SORT_LABELS[partOrder.sort])}</span>
                </button>
                <button
                  type="button"
                  className={`search-order-pill ${partOrder.group !== 'none' ? 'on' : ''}`}
                  data-testid="search-order-group"
                  title={t('sidebar.search.groupTitle', 'Group the component list')}
                  onClick={e => { const r = e.currentTarget.getBoundingClientRect(); setOrderMenu({ x: r.left, y: r.bottom + 2 }); }}
                >
                  <IconLayoutGrid size={11} stroke={2.2} />
                  <span>{partOrder.group === 'none' ? t('sidebar.search.groupPill', 'Group') : t(PART_GROUP_LABELS[partOrder.group])}</span>
                </button>
              </span>
              <span className="search-section-count">{matchedParts.length}</span>
            </div>
            {orderMenu && (
              <QuickMenu
                x={orderMenu.x}
                y={orderMenu.y}
                onClose={() => setOrderMenu(null)}
                ariaLabel={t('sidebar.search.orderMenu', 'Component list order')}
                testId="search-order-menu"
                items={[
                  { kind: 'header', label: t('sidebar.search.sortBy', 'Sort by') },
                  ...PART_SORT_KEYS.map(k => ({
                    kind: 'check' as const, label: t(PART_SORT_LABELS[k]), checked: partOrder.sort === k,
                    testId: `search-sort-${k}`, onSelect: () => updatePartOrder({ sort: k }),
                  })),
                  { kind: 'sep' },
                  { kind: 'header', label: t('sidebar.search.groupBy', 'Group by') },
                  ...PART_GROUP_KEYS.map(k => ({
                    kind: 'check' as const, label: t(PART_GROUP_LABELS[k]), checked: partOrder.group === k,
                    testId: `search-group-${k}`, onSelect: () => updatePartOrder({ group: k }),
                  })),
                ]}
              />
            )}
            {componentsOpen && (
              <div className="search-section-body">
                {matchedParts.length === 0 && <div className="search-section-empty">{t('sidebar.search.noComponents', 'No matching components')}</div>}
                {(() => {
                  // One row renderer for the flat list and the groups. The middle
                  // column shows the value or the part number — not the field the
                  // list is grouped by, which the group header already says.
                  const renderPartRow = (part: Part) => {
                    const isExpanded = expandedPart === part.name;
                    const isPinned = pinnedRefdes.has(part.name);
                    const value = partField(part, 'value');
                    const serial = partField(part, 'partNumber');
                    const mid = partOrder.group === 'value' ? serial
                      : partOrder.group === 'partNumber' ? value
                      : (value || serial);
                    const midIsSerial = mid !== '' && mid === serial && mid !== value;
                    return (
                      <div key={part.name} className={isExpanded ? 'search-spoiler-open' : ''}>
                        <div
                          className={`part-item ${isExpanded ? 'net-highlighted' : ''}`}
                          onClick={() => {
                            setExpandedPart(isExpanded ? null : part.name);
                            boardStore.focusPart(part.name);
                          }}
                        >
                          <span className="net-item-arrow">{isExpanded ? <IconChevronDown size={18} /> : <IconChevronRight size={18} />}</span>
                          <span className="result-name" translate="no">{part.name}</span>
                          {mid && (
                            <span className={`result-value ${midIsSerial ? 'mono' : ''}`} translate="no" title={mid} data-testid="search-part-value">{mid}</span>
                          )}
                          <span className={`badge badge-${part.side}`}>{part.side}</span>
                          <span className="result-pins">{t('sidebar.search.pins', '{n, plural, one {# pin} other {# pins}}', { n: part.pins.length })}</span>
                          <button
                            className={`search-pin-btn ${isPinned ? 'pinned' : ''}`}
                            onClick={(e) => {
                              e.stopPropagation();
                              worklistStore.pushRefdesToActive(part.name);
                            }}
                            title={isPinned ? t('sidebar.search.inWorklist', 'Already in the active worklist') : t('sidebar.search.addWorklist', 'Add to current worklist')}
                          >
                            {isPinned ? <IconPinFilled size={14} /> : <IconPin size={14} />}
                          </button>
                        </div>
                        {isExpanded && <PartNetsSublist part={part} />}
                      </div>
                    );
                  };
                  // Render cap: dense boards have 5–8k parts. Rendering them all
                  // unvirtualized janks every keystroke; cap the DOM (counted in
                  // rows across groups) and say so. Refine the query to narrow.
                  const RESULT_CAP = 400;
                  let shown = 0;
                  let nodes: ReactNode;
                  if (partGroups) {
                    const groupBy = partOrder.group as Exclude<PartGroupKey, 'none'>;
                    nodes = partGroups.map(g => {
                      const id = `${partOrder.group}:${g.key}`;
                      const folded = foldedGroups.has(id);
                      const rows = folded ? [] : g.parts.slice(0, Math.max(0, RESULT_CAP - shown));
                      shown += rows.length;
                      if (!folded && rows.length === 0) return null;
                      return (
                        <div key={id} className="search-group" data-testid="part-group">
                          <div
                            className="search-group-head"
                            role="button"
                            tabIndex={0}
                            aria-expanded={!folded}
                            onClick={() => toggleGroup(id)}
                            onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggleGroup(id); } }}
                          >
                            <span className="search-section-arrow">{folded ? <IconChevronRight size={14} /> : <IconChevronDown size={14} />}</span>
                            <span className={`search-group-name ${g.key ? '' : 'none'}`} translate="no" title={g.label || undefined}>
                              {g.label || t(NO_VALUE_GROUP[groupBy])}
                            </span>
                            {g.sharedPackage && <span className="search-group-pkg" translate="no" title={g.sharedPackage}>{g.sharedPackage}</span>}
                            <span className="search-section-count" data-testid="part-group-count">{g.parts.length}</span>
                          </div>
                          {!folded && <div className="search-group-rows">{rows.map(renderPartRow)}</div>}
                        </div>
                      );
                    });
                  } else {
                    const rows = matchedParts.length > RESULT_CAP ? matchedParts.slice(0, RESULT_CAP) : matchedParts;
                    shown = rows.length;
                    nodes = rows.map(renderPartRow);
                  }
                  const hidden = partGroups
                    ? matchedParts.length - partGroups.reduce((n, g) => n + (foldedGroups.has(`${partOrder.group}:${g.key}`) ? g.parts.length : 0), 0) - shown
                    : matchedParts.length - shown;
                  return (
                    <>
                      {nodes}
                      {hidden > 0 && (
                        <div className="search-section-overflow">
                          {t('sidebar.search.overflow', 'Showing {shown} of {total} — refine the search to narrow.', { shown, total: matchedParts.length })}
                        </div>
                      )}
                    </>
                  );
                })()}
              </div>
            )}
          </div>

          {/* Nets section */}
          <div className="search-section">
            <button className="search-section-header" onClick={() => setNetsOpen(!netsOpen)}>
              <span className="search-section-arrow">{netsOpen ? <IconChevronDown size={18} /> : <IconChevronRight size={18} />}</span>
              <span className="search-section-title">{/* i18n: search result section: the nets found */ t('sidebar.search.nets', 'Nets')}</span>
              <span className="search-section-count">{matchedNets.length}</span>
            </button>
            {netsOpen && (
              <div className="search-section-body">
                {matchedNets.length === 0 && <div className="search-section-empty">{t('sidebar.search.noNets', 'No matching nets')}</div>}
                {shownNets.map(([name, net]) => {
                  const upper = name.toUpperCase();
                  const skipExpand = upper.includes('GND') || isNcNet(upper, renderSettingsStore.settings.ncNetPatterns);
                  const isExpanded = expandedNet === name && !skipExpand;
                  const isHighlighted = selection.highlightedNet === name || isExpanded;
                  const isPinned = pinnedNets.has(name);
                  return (
                    <div key={name} className={isExpanded ? 'search-spoiler-open' : ''}>
                      <div
                        className={`net-item ${isHighlighted ? 'net-highlighted' : ''}`}
                        onClick={() => {
                          if (isExpanded) {
                            setExpandedNet(null);
                            boardStore.highlightNet(null);
                          } else {
                            if (!skipExpand) setExpandedNet(name);
                            boardStore.focusNet(name);
                          }
                        }}
                      >
                        <span className="net-item-arrow">
                          {skipExpand ? null : isExpanded ? <IconChevronDown size={18} /> : <IconChevronRight size={18} />}
                        </span>
                        <span className="net-name" translate="no">{name}</span>
                        <span className="net-count">{net.pinIndices.length}</span>
                        <button
                          className={`search-pin-btn ${isPinned ? 'pinned' : ''}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            worklistStore.pushNetToActive(name);
                          }}
                          title={isPinned ? t('sidebar.search.inWorklist', 'Already in the active worklist') : t('sidebar.search.addToWorklist', 'Add to current worklist')}
                        >
                          {isPinned ? <IconPinFilled size={14} /> : <IconPin size={14} />}
                        </button>
                      </div>
                      {isExpanded && board && (
                        <NetComponentsSublist board={board} pinIndices={net.pinIndices} />
                      )}
                    </div>
                  );
                })}
                {matchedNets.length > shownNets.length && (
                  <div className="search-section-overflow">
                    {t('sidebar.search.overflow', 'Showing {shown} of {total} — refine the search to narrow.', { shown: shownNets.length, total: matchedNets.length })}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
    </div>
  );
}
