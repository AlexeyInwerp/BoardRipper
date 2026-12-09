/**
 * Find part / Find net — the two search slots of the board ribbon, one
 * component parameterised by `kind`.
 *
 * In the horizontal ribbon each is the familiar inline text field with the
 * suggestion list under it. In the vertical ribbon the field would be the
 * one wide thing in a one-button-wide column, so there it collapses to a
 * single ribbon button — a magnifier with the thing it searches drawn inside
 * the lens (a chip for parts, the net glyph for nets) — and the field pops
 * out beside the column only while open: Escape, an outside click, or
 * choosing a row folds it back. The typed text survives a close so
 * refocusing restores the last search with the chosen row highlighted.
 */
import { useRef, useState, useCallback, useEffect, useLayoutEffect } from 'react';
import { fitPlaceholder } from '../../FitText';
import { IconSearch, IconCpu, IconHierarchy } from '@tabler/icons-react';
import { boardStore } from '../../../store/board-store';
import { navHistoryStore } from '../../../store/nav-history-store';
import { renderSettingsStore } from '../../../store/render-settings';
import { useBoardStore } from '../../../hooks/useBoardStore';
import { useRenderSettings } from '../../../hooks/useRenderSettings';
import { SuggestionList, type DropdownPopoverGroup } from '../dropdown-popover';
import { getOverlayIndex, type OverlayIndexRow } from '../get-overlay-index';
import { looseMatcher } from '../../../store/loose-match';
import { registerRibbonFind } from '../ribbon-find';
import type { SlotCtx } from '../slot-ctx';
import { msg, type MessageRef } from '../../../i18n';
import { useT } from '../../../i18n/react';

type Kind = 'parts' | 'nets';

const META: Record<Kind, { placeholder: MessageRef; title: MessageRef; buttonId: string; inputId: string; Inner: typeof IconCpu }> = {
  parts: { placeholder: /* i18n: placeholder of the 'find a part' field */ msg('ribbon.find.parts.placeholder', 'Parts'), title: msg('ribbon.find.parts.title', 'Find part by name'), buttonId: 'parts-search-btn', inputId: 'parts-filter-input', Inner: IconCpu },
  nets:  { placeholder: /* i18n: placeholder of the 'find a net' field */ msg('ribbon.find.nets.placeholder', 'Nets'),  title: msg('ribbon.find.nets.title', 'Find net by name'),  buttonId: 'nets-search-btn',  inputId: 'nets-filter-input',  Inner: IconHierarchy },
};

/** Magnifier with the searched thing inside the lens. */
function SearchGlyph({ Inner }: { Inner: typeof IconCpu }) {
  return (
    <span className="overlay-search-ico" aria-hidden>
      <IconSearch size={20} stroke={1.6} />
      <Inner size={10} stroke={2.2} className="overlay-search-ico-inner" />
    </span>
  );
}

export function FilterDropdown({ ctx, kind }: { ctx: SlotCtx; kind: Kind }) {
  const t = useT();
  const m = META[kind];
  const [expanded, setExpanded] = useState(false);
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const [highlight, setHighlight] = useState(0);
  const [selectedName, setSelectedName] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const placeholderText = t(META[kind].placeholder);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useLayoutEffect(() => fitPlaceholder(inputRef.current), [placeholderText, inputRef.current]);
  const { tabs } = useBoardStore();
  const settings = useRenderSettings();
  const tab = tabs.find(tb => tb.id === ctx.tabId);
  const board = tab?.board;
  // Only the vertical column collapses the field behind a button.
  const collapsible = settings.overlayOrientation === 'vertical';
  const showField = !collapsible || expanded;

  const close = useCallback(() => {
    setOpen(false);
    setHighlight(0);
    setExpanded(false);
  }, []);

  // Focus the popped-out field the moment it appears.
  useEffect(() => { if (collapsible && expanded) inputRef.current?.focus(); }, [collapsible, expanded]);

  // Cmd/Ctrl+F lands here: the selected part's or net's name goes in the
  // field, which is focused with the text selected. The field may not exist
  // yet (vertical ribbon, collapsed), so the focus waits for the render.
  const focusPendingRef = useRef(false);
  useEffect(() => registerRibbonFind(ctx.tabId, kind, {
    prefill: (text) => {
      setQuery(text);
      setHighlight(0);
      setOpen(true);
      setExpanded(true);
      boardStore.setSearch(text);
      focusPendingRef.current = true;
    },
  }), [ctx.tabId, kind]);
  useEffect(() => {
    if (!focusPendingRef.current || !inputRef.current) return;
    focusPendingRef.current = false;
    inputRef.current.focus();
    inputRef.current.select();
  });

  if (!board) {
    return (
      <div className="overlay-dropdown-wrap">
        {collapsible
          ? <button type="button" className="board-netlines-toggle" disabled title={t('ribbon.find.noBoard', 'No board loaded')} data-testid={m.buttonId}><SearchGlyph Inner={m.Inner} /></button>
          : <input ref={fitPlaceholder} className="overlay-filter-input board-netlines-toggle" type="text" placeholder={t(m.placeholder)} disabled title={t('ribbon.find.noBoard', 'No board loaded')} data-testid={m.inputId} />}
      </div>
    );
  }

  const idx = getOverlayIndex(board, settings.ncNetPatterns);

  // Substring hits first, exactly as before; names only the loose rule finds
  // (separators ignored, words in any order — store/loose-match.ts) follow
  // under their own header, so a near miss never pushes an exact hit down.
  const buildGroups = (q: string): DropdownPopoverGroup[] => {
    if (!q) {
      if (kind === 'parts') return [{ header: null, rows: idx.parts.map(row => ({ row })) }];
      const groups: DropdownPopoverGroup[] = [];
      if (idx.netsNormal.length > 0) groups.push({ header: null, rows: idx.netsNormal.map(row => ({ row })) });
      if (idx.netsNc.length > 0)     groups.push({ header: /* i18n: a pin wired to nothing; EDA term 'no connect' (NC) */ t('ribbon.find.noConnect', 'No connect'), rows: idx.netsNc.map(row => ({ row, dimmed: true })) });
      return groups;
    }
    const m = looseMatcher(q);
    const split = (rows: OverlayIndexRow[]) => {
      const direct: OverlayIndexRow[] = [];
      const loose: OverlayIndexRow[] = [];
      for (const r of rows) {
        const k = m.classify(r.name);
        if (k === 'direct') direct.push(r); else if (k === 'loose') loose.push(r);
      }
      return { direct, loose };
    };
    const groups: DropdownPopoverGroup[] = [];
    if (kind === 'parts') {
      const { direct, loose } = split(idx.parts);
      if (direct.length > 0) groups.push({ header: null, rows: direct.map(row => ({ row })) });
      if (loose.length > 0)  groups.push({ header: /* i18n: header of a second group of search results: loose matches */ t('ribbon.find.similar', 'Similar names'), rows: loose.map(row => ({ row })) });
      return groups;
    }
    const normal = split(idx.netsNormal);
    const nc = split(idx.netsNc);
    if (normal.direct.length > 0) groups.push({ header: null, rows: normal.direct.map(row => ({ row })) });
    if (nc.direct.length > 0)     groups.push({ header: t('ribbon.find.noConnect', 'No connect'), rows: nc.direct.map(row => ({ row, dimmed: true })) });
    const similar = [...normal.loose.map(row => ({ row })), ...nc.loose.map(row => ({ row, dimmed: true }))];
    if (similar.length > 0) groups.push({ header: t('ribbon.find.similar', 'Similar names'), rows: similar });
    return groups;
  };

  const groups = buildGroups(query.toLowerCase().trim());

  const onSelect = (name: string) => {
    // A pick from the ribbon finder is a search result, whatever the
    // on-select mode does with the camera (navigation history, cause `search`).
    const nav = { cause: 'search' as const };
    navHistoryStore.record({ cause: 'search', place: null, query: { surface: kind === 'parts' ? 'ribbon-parts' : 'ribbon-nets', text: name } });
    if (kind === 'parts') {
      const mode = renderSettingsStore.settings.overlayPartsOnSelect;
      if (mode === 'panZoomFit') { boardStore.focusPart(name, nav); return; }
      const partIdx = board.parts.findIndex(p => p.name === name);
      if (partIdx < 0) return;
      boardStore.selectPart(partIdx, nav);
      if (mode === 'panIfOffscreen') ctx.rendererRef.current?.panToPartIfOffscreen(partIdx);
      return;
    }
    const mode = renderSettingsStore.settings.overlayNetsOnSelect;
    if (mode === 'panZoomFit') { boardStore.focusNet(name, nav); return; }
    boardStore.highlightNet(name, nav);
    if (mode === 'panIfOffscreen') ctx.rendererRef.current?.panToNetIfOffscreen(name);
  };

  const flatRows = groups.flatMap(g => g.rows);
  const cappedLen = Math.min(flatRows.length, 500);

  // Commit a selection: act, remember the name (so a refocus restores the
  // highlight), close the list (and the popped-out field), and blur so a
  // following Space reaches the board-flip shortcut instead of being typed.
  const commit = (name: string) => {
    onSelect(name);
    setSelectedName(name);
    close();
    inputRef.current?.blur();
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Escape') { e.preventDefault(); close(); inputRef.current?.blur(); return; }
    if (e.key === 'Enter') {
      e.preventDefault();
      const r = flatRows[Math.min(highlight, flatRows.length - 1)];
      if (r) commit(r.row.name);
      return;
    }
    if (e.key === 'ArrowDown') { e.preventDefault(); setHighlight(h => Math.min(h + 1, cappedLen - 1)); return; }
    if (e.key === 'ArrowUp')   { e.preventDefault(); setHighlight(h => Math.max(h - 1, 0)); }
  };

  return (
    <div className={`overlay-dropdown-wrap${collapsible && expanded ? ' expanded' : ''}`}>
      {collapsible && (
        <button
          type="button"
          className={`board-netlines-toggle${expanded ? ' active' : ''}`}
          data-testid={m.buttonId}
          aria-expanded={expanded}
          aria-label={t(m.title)}
          title={t(m.title)}
          onClick={() => { if (expanded) { close(); } else { setExpanded(true); setOpen(true); } }}
        >
          <SearchGlyph Inner={m.Inner} />
        </button>
      )}
      {showField && (
        <input
          ref={inputRef}
          type="text"
          className="overlay-filter-input board-netlines-toggle"
          placeholder={t(m.placeholder)}
          value={query}
          data-testid={m.inputId}
          title={t(m.title)}
          // The sidebar's search follows this field: one query, two views.
          onChange={e => { setQuery(e.target.value); setHighlight(0); setOpen(true); boardStore.setSearch(e.target.value); }}
          onFocus={() => {
            setOpen(true);
            if (selectedName) {
              const i = flatRows.findIndex(r => r.row.name === selectedName);
              if (i >= 0) setHighlight(i);
            }
          }}
          onKeyDown={onKeyDown}
        />
      )}
      {showField && open && (
        <SuggestionList
          anchorRef={inputRef}
          groups={groups}
          highlight={highlight}
          onHighlight={setHighlight}
          onSelect={commit}
          onClose={close}
          selectedName={selectedName}
        />
      )}
    </div>
  );
}
