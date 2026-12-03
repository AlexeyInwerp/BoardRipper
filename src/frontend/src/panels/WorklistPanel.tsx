/**
 * Worklist panel — the list a repair actually runs on.
 *
 * The ROW is deliberately unchanged from the version this replaced: mark
 * cycle, condition flag (water on parts, surge on nets), reference designator,
 * note with its peek, remove — every control kept, in that order, in the same
 * colours. What changed is everything around it, which had drifted from the
 * rest of the app:
 *
 *   - real stylesheet classes (`.wl-*` in index.css) instead of 73 inline
 *     style objects written against variable names that do not exist, so the
 *     panel follows the theme like every other panel;
 *   - one row component instead of two near-identical ones;
 *   - the wrapping row of worklist pills becomes a single line that opens a
 *     SEARCH: recents first, filter as you type, across boards;
 *   - no browser dialogs — naming happens in the panel, and wipe/delete ask
 *     in a strip where the thing being destroyed is;
 *   - readings appear only where there are readings. A net shows the values it
 *     holds; the three empty slots belong to the SELECTED row, which is where
 *     you are about to measure something.
 *
 * Design: docs/specs/2026-09-09-worklist-tab-mockup.html
 */
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { ComponentType } from 'react';
import {
  IconReplace, IconSparkles, IconDroplet, IconBolt, IconAlertTriangle, IconCheck,
  IconUnlink, IconCircuitDiode, IconSearch, IconChevronLeft, IconChevronRight, IconChevronDown,
  IconX, IconPlus, IconClipboardText, IconList, IconDots, IconMapPin,
} from '@tabler/icons-react';
import { IconSolderingIron } from '../icons/IconSolderingIron';
import { worklistStore, MARK_COLOR_CSS, NET_MARK_COLOR_CSS, MEAS_KINDS } from '../store/worklist-store';
import type {
  WorklistEntry, WorklistMark, NetWorklistEntry, NetWorklistMark, SpotWorklistEntry,
  NetMeasurement, WorklistSummary, Worklist,
} from '../store/worklist-store';
import { boardKeysForTab, ensureBoardFacts } from '../store/worklist-board-keys';
import { suggestWorklists, looseTextMatch } from '../store/worklist-match';
import { defaultBoardName } from '../store/worklist-doc';
import { obdBoardNumberFor } from '../store/obd-store';
import { NoteBody } from '../components/DiagnosisNotes';
import { QuickMenu } from '../components/QuickMenu';
import { selectionSetStore } from '../store/selection-set-store';
import { boardStore } from '../store/board-store';
import { isLiteBuild } from '../store/build-mode';
import { showSidebarTab } from '../components/Sidebar.utils';
import { setActiveTool } from './tools/tools-nav';
import { useWorklist } from '../hooks/useWorklist';
import { useSelectionSet } from '../hooks/useSelectionSet';
import { useBoardStore } from '../hooks/useBoardStore';
import { copyText } from '../clipboard';
import { looseMatcher } from '../store/loose-match';
import { msg, type MessageRef } from '../i18n';
import { useT } from '../i18n/react';

/** The translator a component gets from `useT()`; helpers outside a component take it as a parameter. */
type TFn = ReturnType<typeof useT>;

// ── Mark tables. Cycling order: none → replaced → reworked → cleaned → none.
//    The same colours the canvas highlight uses (MARK_COLOR_HEX in the store).
const MARK_ICON: Record<WorklistMark, ComponentType<{ size?: number; stroke?: number }> | null> = {
  none: null,
  replaced: IconReplace,
  reworked: IconSolderingIron as typeof IconReplace, // hand-composed (MDI + game-icons), fill-based
  cleaned: IconSparkles,
};
// i18n: state of a worklist row that has no mark yet; flashes under the mark button when a mark is cleared (parts and nets)
const NO_MARK = msg('worklist.mark.none', 'No mark');
const MARK_SHORT_LABEL: Record<WorklistMark, MessageRef> = {
  none: NO_MARK,
  // i18n: mark on a part row — the component was replaced; one word, flashes under the mark button
  replaced: msg('worklist.mark.replaced', 'Replaced'),
  // i18n: mark on a part row — the component was reworked (resoldered, reflowed); one word
  reworked: msg('worklist.mark.reworked', 'Reworked'),
  // i18n: mark on a part row — the component was cleaned (corrosion removed); one word
  cleaned: msg('worklist.mark.cleaned', 'Cleaned'),
};
const MARK_TITLE: Record<WorklistMark, MessageRef> = {
  none: msg('worklist.markTitle.none', 'No mark. Click to set Replaced. Cycle: Replaced → Reworked → Cleaned → no mark. Shift-click cycles backwards.'),
  replaced: msg('worklist.markTitle.replaced', 'Replaced. Click to advance to Reworked. Shift-click to clear.'),
  reworked: msg('worklist.markTitle.reworked', 'Reworked. Click to advance to Cleaned. Shift-click to go back to Replaced.'),
  cleaned: msg('worklist.markTitle.cleaned', 'Cleaned. Click to clear. Shift-click to go back to Reworked.'),
};
// 'none' stays muted so an unmarked row reads as "not yet touched" instead of
// glowing in the canvas-side amber.
const MARK_BTN_COLOR: Record<WorklistMark, string> = {
  none: 'var(--text-secondary)',
  replaced: MARK_COLOR_CSS.replaced,
  reworked: MARK_COLOR_CSS.reworked,
  cleaned: MARK_COLOR_CSS.cleaned,
};

const NET_MARK_ICON: Record<NetWorklistMark, ComponentType<{ size?: number; stroke?: number }> | null> = {
  none: null, short: IconAlertTriangle, solved: IconCheck, absent: IconUnlink,
};
const NET_MARK_SHORT_LABEL: Record<NetWorklistMark, MessageRef> = {
  none: NO_MARK,
  // i18n: mark on a net row — the net has a short circuit; one word, flashes under the mark button
  short: msg('worklist.netMark.short', 'Short'),
  // i18n: mark on a net row — the net's problem was solved; one word
  solved: msg('worklist.netMark.solved', 'Solved'),
  // i18n: mark on a net row — the net is absent (voltage not present / not reaching); one word
  absent: msg('worklist.netMark.absent', 'Absent'),
};
const NET_MARK_TITLE: Record<NetWorklistMark, MessageRef> = {
  none: msg('worklist.netMarkTitle.none', 'No mark. Click to set Short. Cycle: Short → Solved → Absent → no mark. Shift-click cycles backwards.'),
  short: msg('worklist.netMarkTitle.short', 'Short. Click to advance to Solved. Shift-click to clear.'),
  solved: msg('worklist.netMarkTitle.solved', 'Solved. Click to advance to Absent. Shift-click to go back to Short.'),
  absent: msg('worklist.netMarkTitle.absent', 'Absent (net not present / not reaching). Click to clear. Shift-click to go back to Solved.'),
};
const NET_MARK_BTN_COLOR: Record<NetWorklistMark, string> = {
  none: 'var(--text-secondary)',
  short: NET_MARK_COLOR_CSS.short,
  solved: NET_MARK_COLOR_CSS.solved,
  absent: NET_MARK_COLOR_CSS.absent,
};

async function copyToClipboard(text: string, summary: string, t: TFn): Promise<void> {
  try {
    await copyText(text);
    boardStore.addToast(summary, 'info');
  } catch (e) {
    boardStore.addToast(t('toast.copyFailed', 'Copy failed: {error}', { error: e instanceof Error ? e.message : String(e) }), 'error');
  }
}

/** Read the clipboard, validate the `-[name]-` header, import as a new active
 *  worklist. Entries whose refdes is not on this board are still imported but
 *  flagged unresolved — useful when the sender's board version is slightly off
 *  but you want their notes. */
async function importFromClipboard(t: TFn): Promise<void> {
  let text = '';
  try {
    text = await navigator.clipboard.readText();
  } catch (e) {
    boardStore.addToast(t('toast.worklist.clipboardReadFailed', 'Clipboard read failed: {error}', { error: e instanceof Error ? e.message : String(e) }), 'error');
    return;
  }
  if (!text.trim()) { boardStore.addToast(t('toast.worklist.clipboardEmpty', 'Clipboard is empty.'), 'error'); return; }
  const r = worklistStore.importFromText(text);
  if (!r) {
    // i18n: -[name]- is the literal header line of the worklist clipboard format; keep it as is
    boardStore.addToast(t('toast.worklist.notAWorklist', 'Clipboard does not look like a worklist. First line must be -[name]-.'), 'error');
    return;
  }
  const missing = r.parts - r.resolved;
  boardStore.addToast(
    missing > 0
      ? t('toast.worklist.importedMissing', 'Imported "{name}": {resolved}/{parts} parts found on this board ({missing} missing){nets, plural, =0 {} one {, # net} other {, # nets}}.', { name: r.created, resolved: r.resolved, parts: r.parts, missing, nets: r.nets })
      : t('toast.worklist.imported', 'Imported "{name}" ({parts, plural, one {# part} other {# parts}}{nets, plural, =0 {} one {, # net} other {, # nets}}).', { name: r.created, parts: r.parts, nets: r.nets }),
    'info',
  );
}

export function WorklistPanel() {
  const t = useT();
  const { activeWorklist, summaries, hasBoard } = useWorklist();
  const sel = useSelectionSet();
  const { activeTabId } = useBoardStore();
  // Set when a worklist is created without a name, so the header opens in edit
  // instead of asking through a browser prompt.
  const [renameOnMount, setRenameOnMount] = useState<string | null>(null);

  useEffect(() => { void worklistStore.syncToActiveTab(); }, [activeTabId]);

  if (!hasBoard) {
    return <div className="wl-empty">{t('worklist.empty.noBoard', 'Open a board to begin worklisting. Worklists themselves are in Tools ▸ Worklists.')}</div>;
  }

  return (
    <div className="wl-root" data-testid="worklist-panel">
      {/* Cyan selection band. Reports a canvas state that has nothing to do
          with the worklist's contents; left exactly as it was pending its own
          review. */}
      {sel.count > 0 && (
        <section className="wl-band">
          <div className="wl-band-head">
            <span style={{ fontWeight: 600 }}>{/* i18n: heading of the band that reports the cyan multi-selection on the board canvas */ t('worklist.band.title', 'Cyan selection')}</span>
            <span className="wl-pill">{sel.count}</span>
            <button
              className="wl-hl"
              style={{ marginLeft: 'auto' }}
              onClick={() => { if (activeTabId != null) selectionSetStore.clear(activeTabId); }}
              title={t('worklist.band.clearTitle', 'Clear the cyan canvas highlight + connection glow (parts stay on the board, worklist untouched)')}
            >{/* i18n: button that clears the cyan selection on the board; one word */ t('worklist.band.clear', 'Clear')}</button>
          </div>
          <div className="wl-band-sub">
            {t('worklist.band.sub', 'Loaded by multi-select on the canvas. Visual only — has no effect on the worklist contents.')}
          </div>
        </section>
      )}

      <WorklistSuggestions
        tabId={activeTabId}
        summaries={summaries}
        loadedId={activeWorklist?.id ?? null}
        onCreated={id => setRenameOnMount(id)}
      />

      <WorklistFinder
        summaries={summaries}
        loadedId={activeWorklist?.id ?? null}
        onCreated={id => setRenameOnMount(id)}
      />

      {activeWorklist && (
        <ActiveWorklistView
          key={activeWorklist.id}
          renameOnMount={renameOnMount === activeWorklist.id}
          onRenameHandled={() => setRenameOnMount(null)}
        />
      )}
    </div>
  );
}

// ── Suggestions: the worklists that match this board ─────────────────────

/** How long ago, in the words a row has room for. */
function age(ms: number, t: TFn): string {
  const d = Date.now() - ms;
  // i18n: a worklist edited less than a minute ago; one short word in a row's small print
  if (d < 60_000) return t('worklist.age.now', 'now');
  // i18n: abbreviated "minutes ago", small print in a suggestion row
  if (d < 3_600_000) return t('worklist.age.minutes', '{n} min ago', { n: Math.round(d / 60_000) });
  // i18n: abbreviated "hours ago", small print in a suggestion row
  if (d < 86_400_000) return t('worklist.age.hours', '{n} h ago', { n: Math.round(d / 3_600_000) });
  // i18n: abbreviated "days ago", small print in a suggestion row
  if (d < 30 * 86_400_000) return t('worklist.age.days', '{n} d ago', { n: Math.round(d / 86_400_000) });
  // i18n: abbreviated "months ago", small print in a suggestion row
  return t('worklist.age.months', '{n} mo ago', { n: Math.round(d / (30 * 86_400_000)) });
}

function sizeLine(w: WorklistSummary, t: TFn): string {
  const shape = w.parts && w.nets ? 'both' : w.parts ? 'parts' : w.nets ? 'nets' : 'empty';
  // i18n: how many rows a worklist holds, in a suggestion row; "empty" when it has none
  return t('worklist.suggest.size', '{shape, select, both {{p, plural, one {# part} other {# parts}} · {n, plural, one {# net} other {# nets}}} parts {{p, plural, one {# part} other {# parts}}} nets {{n, plural, one {# net} other {# nets}}} other {empty}}', { shape, p: w.parts, n: w.nets });
}

/** The kind of board key a suggestion matched on, in the user's words. The
 *  matcher's `what` values are its own ids (its unit tests read them). */
function keyWhatLabel(what: string, t: TFn): string {
  switch (what) {
    // i18n: what a suggested worklist matched on — the board's number (e.g. 820-02016); follows "matches"
    case 'board number': return t('worklist.key.boardNumber', 'board number');
    // i18n: what a suggested worklist matched on — another number the board database knows the board by; follows "matches"
    case 'board alias': return t('worklist.key.boardAlias', 'board alias');
    // i18n: what a suggested worklist matched on — the board file's name; follows "matches"
    case 'file name': return t('worklist.key.fileName', 'file name');
    // i18n: what a suggested worklist matched on — the device's model number (e.g. A2337); follows "matches"
    case 'model number': return t('worklist.key.modelNumber', 'model number');
    // i18n: what a suggested worklist matched on — another model number of the same device; follows "matches"
    case 'model alias': return t('worklist.key.modelAlias', 'model alias');
    // i18n: what a suggested worklist matched on — the board's name in the board database; follows "matches"
    case 'board name': return t('worklist.key.boardName', 'board name');
    // i18n: what a suggested worklist matched on — the device model (e.g. MacBook Air); follows "matches"
    case 'model': return t('worklist.key.model', 'model');
    // i18n: what a suggested worklist matched on — the device family (e.g. MacBook); follows "matches"
    case 'family': return t('worklist.key.family', 'family');
    // i18n: what a suggested worklist matched on — the device brand (e.g. Apple); follows "matches"
    case 'brand': return t('worklist.key.brand', 'brand');
    default: return what;
  }
}

/**
 * Worklists that match this board by name (partial names included) or tag —
 * suggestions only: nothing loads by itself. Open while no worklist is
 * loaded; folded to one line once one is, so the others stay one click away.
 * docs/specs/2026-11-10-worklist-storage-redesign.md §4.
 */
function WorklistSuggestions({ tabId, summaries, loadedId, onCreated }: {
  tabId: number | null;
  summaries: WorklistSummary[];
  loadedId: string | null;
  onCreated: (id: string) => void;
}) {
  const t = useT();
  const tab = boardStore.tabs.find(x => x.id === tabId) ?? null;
  useEffect(() => { if (tab) ensureBoardFacts(tab); }, [tab]);
  const suggestions = useMemo(
    () => (tab ? suggestWorklists(boardKeysForTab(tab), summaries) : []),
    // boardKeysForTab reads facts that arrive later; useWorklist re-renders on them.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [tab, summaries, tab && boardKeysForTab(tab).length],
  );
  const [open, setOpen] = useState<boolean | null>(null);
  const expanded = open ?? loadedId === null;

  const create = () => {
    const made = worklistStore.createWorklist();
    if (made) onCreated(made.id);
  };

  if (suggestions.length === 0) {
    return (
      <div className="wl-sugg empty" data-testid="worklist-suggestions" data-count="0">
        <span className="wl-sugg-title">{loadedId ? t('worklist.suggest.noneOther', 'No other worklists for this board') : t('worklist.suggest.noneYet', 'No worklists for this board yet')}</span>
        <button type="button" className="wl-act" data-testid="worklist-suggest-new" onClick={create}>
          <IconPlus size={13} stroke={1.9} />{t('worklist.suggest.newWorklist', 'New worklist')}
        </button>
      </div>
    );
  }

  const n = suggestions.length;
  return (
    <div className={`wl-sugg${expanded ? ' open' : ''}`} data-testid="worklist-suggestions" data-count={n}>
      <div className="wl-sugg-head">
        <button type="button" className="wl-sugg-toggle" data-testid="worklist-suggest-toggle"
          aria-expanded={expanded} onClick={() => setOpen(!expanded)}>
          {expanded ? <IconChevronDown size={13} stroke={2} /> : <IconChevronRight size={13} stroke={2} />}
          <span className="wl-sugg-title">{t('worklist.suggest.matching', '{n, plural, one {# matching worklist} other {# matching worklists}}', { n })}</span>
        </button>
        <button type="button" className="wl-act" data-testid="worklist-suggest-new" onClick={create}>
          <IconPlus size={13} stroke={1.9} />{/* i18n: button that creates a new worklist, beside the "N matching worklists" line; one short word */ t('worklist.suggest.new', 'New')}
        </button>
      </div>
      {expanded && (
        <div className="wl-sugg-list">
          {suggestions.map(s => {
            const w = s.worklist;
            const here = w.id === loadedId;
            return (
              <div key={w.id} className={`wl-sugg-row${here ? ' cur' : ''}`} data-testid="worklist-suggestion" data-id={w.id}>
                <div className="wl-sugg-main">
                  <div className="wl-sugg-name">
                    <span className="bd" translate="no">{w.board || '—'}</span>
                    <span className="nm" translate="no">{w.name}</span>
                  </div>
                  <div className="wl-sugg-sub">
                    {/* i18n: a suggestion row's small print — {size} is "3 parts · 1 net", {age} is "5 min ago" */ t('worklist.suggest.sub', '{size} · {age}', { size: sizeLine(w, t), age: age(w.updatedAt, t) })}
                    {s.byTag && <span className="why" translate="no">{/* i18n: why a worklist is suggested — one of its tags matched this board; appended to the row's small print */ t('worklist.suggest.byTag', ' · tag “{tag}”', { tag: s.via })}</span>}
                    {!s.byTag && s.weight < 3 && <span className="why">{/* i18n: why a worklist is suggested — {what} is "model", "family", "file name"…; appended to the row's small print */ t('worklist.suggest.byKey', ' · matches {what}', { what: keyWhatLabel(s.key.what, t) })}</span>}
                  </div>
                </div>
                {here
                  ? <span className="wl-sugg-here">{/* i18n: tag on the suggestion that is the worklist already open on this board; lowercase, one word */ t('worklist.suggest.here', 'open')}</span>
                  : (
                    <button type="button" className="wl-hl" data-testid="worklist-suggestion-open"
                      onClick={() => worklistStore.loadOnTab(tabId, w.id)}
                      title={t('worklist.suggest.openTitle', 'Load this worklist on this board (for this session; it stays attributed to its own board name)')}>
                      {/* i18n: button that loads the suggested worklist onto this board; one word */ t('worklist.suggest.open', 'Open')}
                    </button>
                  )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

// ── The finder: one line that becomes a search ────────────────────────────

function WorklistFinder({ summaries, loadedId, onCreated }: {
  summaries: WorklistSummary[];
  loadedId: string | null;
  onCreated: (id: string) => void;
}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const active = summaries.find(w => w.id === loadedId) ?? null;

  useEffect(() => { if (open) inputRef.current?.focus(); }, [open]);

  // Dismiss on an outside pointer press, like the other popovers in the app.
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (!wrapRef.current?.contains(e.target as Node)) { setOpen(false); setQ(''); }
    };
    document.addEventListener('pointerdown', onDown, true);
    return () => document.removeEventListener('pointerdown', onDown, true);
  }, [open]);

  // Every worklist, searched by name, board name and tags (loose rule).
  const hits = useMemo(() => {
    const m = looseMatcher(q.trim());
    return summaries.filter(w => !q.trim() || m.test(w.name) || m.test(w.board) || w.tags.some(tag => m.test(tag)));
  }, [q, summaries]);

  const close = useCallback(() => { setOpen(false); setQ(''); }, []);

  const pick = (hit: WorklistSummary) => {
    worklistStore.loadOnTab(boardStore.activeTabId, hit.id);
    close();
  };

  const create = () => {
    const name = q.trim();
    const made = worklistStore.createWorklist(name || undefined);
    if (!made) { boardStore.addToast(t('toast.worklist.createFailed', 'Could not create worklist.'), 'error'); return; }
    if (!name) onCreated(made.id);   // no name typed → open the header in edit
    close();
  };

  if (!open) {
    return (
      <button
        type="button"
        className="wl-find"
        data-testid="worklist-find"
        onClick={() => setOpen(true)}
        title={t('worklist.find.title', 'Find or switch worklist')}
      >
        <IconSearch size={13} stroke={1.9} />
        <span className="cur" translate="no">{active ? active.name : t('worklist.find.all', 'All worklists')}</span>
        {active && <span className="n">{active.parts + active.nets}</span>}
        <span className="more">{summaries.length > (active ? 1 : 0) ? /* i18n: hint on the worklist finder line — "search" as a verb, {n} is how many worklists there are to search; lowercase, very short */ t('worklist.find.searchCount', 'search {n}', { n: summaries.length }) : ''}</span>
      </button>
    );
  }

  return (
    <div ref={wrapRef} style={{ flex: 'none' }}>
      <div className="wl-find-open">
        <IconSearch size={13} stroke={1.9} />
        <input
          ref={inputRef}
          className="wl-find-input"
          data-testid="worklist-find-input"
          placeholder={t('worklist.find.placeholder', 'Search worklists — name, board or tag')}
          value={q}
          onChange={e => setQ(e.target.value)}
          onKeyDown={e => {
            if (e.key === 'Escape') { e.preventDefault(); close(); }
            if (e.key === 'Enter') { e.preventDefault(); if (hits[0]) pick(hits[0]); else create(); }
          }}
        />
      </div>
      <div className="wl-results" data-testid="worklist-results">
        {hits.length === 0 && <div className="wl-nohit">{q.trim() ? t('worklist.find.noMatch', 'No worklist matches “{query}”.', { query: q.trim() }) : t('worklist.find.noneYet', 'No worklists yet.')}</div>}
        {hits.map(h => (
          <button
            key={h.id}
            type="button"
            className={`wl-hit${h.id === loadedId ? ' cur' : ''}`}
            data-testid="worklist-hit"
            onClick={() => pick(h)}
          >
            <span className="nm" translate="no">{highlight(h.name, q.trim())}</span>
            {h.board && <span className="bd" translate="no">{h.board}</span>}
            <span className="n">{h.parts + h.nets}</span>
          </button>
        ))}
      </div>
      <div className="wl-acts">
        <button type="button" className="wl-act" data-testid="worklist-new" onClick={create}>
          <IconPlus size={13} stroke={1.9} />
          <span>{q.trim() ? t('worklist.find.newNamed', 'New worklist “{name}”', { name: q.trim() }) : t('worklist.find.new', 'New worklist')}</span>
        </button>
        <button type="button" className="wl-act" data-testid="worklist-paste"
          onClick={() => { void importFromClipboard(t); close(); }}>
          <IconClipboardText size={13} stroke={1.9} />{/* i18n: button that imports a worklist from the clipboard */ t('worklist.find.paste', 'Paste a worklist')}
        </button>
        <button type="button" className="wl-act link" data-testid="worklist-all"
          onClick={() => { showSidebarTab('tools'); setActiveTool('worklists'); close(); }}>
          <IconList size={13} stroke={1.9} />{/* i18n: link that opens the Worklists tool listing every worklist */ t('worklist.find.allLink', 'All worklists…')}
        </button>
      </div>
    </div>
  );
}

/** Mark the matched run inside a name, so a hit shows why it matched. */
function highlight(name: string, needle: string): React.ReactNode {
  if (!needle) return name;
  const i = name.toLowerCase().indexOf(needle.toLowerCase());
  if (i < 0) return name;
  return (<>{name.slice(0, i)}<mark>{name.slice(i, i + needle.length)}</mark>{name.slice(i + needle.length)}</>);
}

// Remembered scroll offset per worklist. Module scope so it survives a full
// remount of the view (issue #22: selecting a component on the board must not
// snap a long worklist back to the top).
const worklistScrollTop = new Map<string, number>();

function ActiveWorklistView({ renameOnMount, onRenameHandled }: {
  renameOnMount: boolean; onRenameHandled: () => void;
}) {
  const t = useT();
  const { activeWorklist } = useWorklist();
  const { connectionHighlight, activeTabId, tabs } = useBoardStore();
  // Which board the worklist is attributed to, and whether that is this one.
  const tab = tabs.find(x => x.id === activeTabId) ?? null;
  const here = tab ? defaultBoardName(tab.fileName, obdBoardNumberFor(tab)) : '';
  const foreign = !!activeWorklist && !!here && !looseTextMatch(activeWorklist.board, here)
    && !looseTextMatch(activeWorklist.board, tab?.fileName ?? '');
  const otherTabs = activeWorklist ? worklistStore.tabsShowing(activeWorklist.id).filter(id => id !== activeTabId) : [];
  const listRef = useRef<HTMLDivElement>(null);
  const [renaming, setRenaming] = useState(renameOnMount);
  const [renameDraft, setRenameDraft] = useState(activeWorklist?.name ?? '');
  const renameRef = useRef<HTMLInputElement>(null);
  const [ticketOpen, setTicketOpen] = useState(false);
  const [ticketDraft, setTicketDraft] = useState(activeWorklist?.note ?? '');
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const [confirm, setConfirm] = useState<null | 'wipe' | 'delete'>(null);
  /** The row whose empty reading slots are open. One at a time: the slots are
   *  for the row you are working on. */
  const [selected, setSelected] = useState<string | null>(null);

  useLayoutEffect(() => {
    const el = listRef.current;
    if (!el || !activeWorklist) return;
    const saved = worklistScrollTop.get(activeWorklist.id);
    if (saved != null && saved !== el.scrollTop) el.scrollTop = saved;
    // Keyed on the id, not the object: this must run on mount and on a switch,
    // not every time an edit replaces the worklist and would scroll you back.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeWorklist?.id]);

  useEffect(() => { if (renaming) renameRef.current?.select(); }, [renaming]);

  // Click away and the open reading slots fold back to the values. Without
  // this the slots stayed open for ever once a row had been touched, which is
  // the state the redesign exists to avoid.
  useEffect(() => {
    if (!selected) return;
    const onDown = (e: PointerEvent) => {
      // The step buttons move the selection themselves; a press on them is
      // not a click away from it.
      if (!(e.target as HTMLElement | null)?.closest?.('.wl-row, .wl-step')) setSelected(null);
    };
    document.addEventListener('pointerdown', onDown, true);
    return () => document.removeEventListener('pointerdown', onDown, true);
  }, [selected]);
  useEffect(() => { if (renameOnMount) onRenameHandled(); }, [renameOnMount, onRenameHandled]);

  if (!activeWorklist) return null;
  const entryCount = activeWorklist.entries.length;
  const netCount = activeWorklist.netEntries?.length ?? 0;
  const spotCount = activeWorklist.spotEntries?.length ?? 0;

  // ‹ › — walk the list in order: parts, then nets, then spots, as shown. A step does
  // what a click on the row does (select it, take the board there) and
  // scrolls it into view; a net row's reading slots open with it, so a run
  // of measurements is one press and a typed value per row. Rows whose part
  // or net is missing from this board are skipped — there is nowhere to go.
  // The list does not wrap: "12 of 12" is the end of the round.
  const stepKeys = [
    ...activeWorklist.entries.filter(e => !e.unresolved).map(e => 'p:' + e.refdes),
    ...(activeWorklist.netEntries ?? []).filter(e => !e.unresolved).map(e => 'n:' + e.netName),
    ...(activeWorklist.spotEntries ?? []).filter(e => !e.unresolved).map(e => 's:' + e.id),
  ];
  const stepAt = selected ? stepKeys.indexOf(selected) : -1;
  const step = (dir: 1 | -1) => {
    const to = stepAt < 0 ? (dir > 0 ? 0 : stepKeys.length - 1) : stepAt + dir;
    const key = stepKeys[to];
    if (!key) return;
    setSelected(key);
    const name = key.slice(2);
    if (key.startsWith('s:')) {
      const sp = activeWorklist.spotEntries?.find(s => s.id === name);
      if (sp?.point) boardStore.focusPoint(sp.point, sp.side);
    } else if (key.startsWith('n:')) boardStore.focusNet(name); else boardStore.focusPart(name);
    requestAnimationFrame(() => {
      listRef.current?.querySelector(`[data-wl-key="${CSS.escape(key)}"]`)?.scrollIntoView({ block: 'nearest' });
    });
  };

  const startRename = () => { setRenameDraft(activeWorklist.name); setRenaming(true); };
  const commitRename = () => { worklistStore.renameWorklist(activeWorklist.id, renameDraft); setRenaming(false); };

  const onCopyAll = () => {
    const text = worklistStore.formatWorklistForClipboard(activeWorklist.id);
    if (!text) return;
    void copyToClipboard(text, t('toast.worklist.copiedRows', 'Copied {n, plural, one {# row} other {# rows}}', { n: entryCount }), t);
  };

  return (
    <>
      <header className="wl-head">
        {renaming ? (
          <input
            ref={renameRef}
            className="wl-rename"
            data-testid="worklist-rename"
            value={renameDraft}
            onChange={e => setRenameDraft(e.target.value)}
            onBlur={commitRename}
            onKeyDown={e => {
              if (e.key === 'Enter') commitRename();
              if (e.key === 'Escape') setRenaming(false);
            }}
          />
        ) : (
          <button type="button" className="wl-name" onClick={startRename} title={t('worklist.head.renameTitle', 'Click to rename')} translate="no">
            {activeWorklist.name}
          </button>
        )}
        {stepKeys.length > 0 && (
          <div className="wl-step" role="group" aria-label={t('worklist.step.label', 'Step through the worklist')}>
            <button
              type="button"
              className="wl-icon-btn"
              data-testid="worklist-prev"
              onClick={() => step(-1)}
              disabled={stepAt === 0}
              title={t('worklist.step.prev', 'Previous row')}
            >
              <IconChevronLeft size={15} stroke={2} />
            </button>
            <span className="wl-step-pos" data-testid="worklist-step-pos">
              {stepAt < 0 ? `${stepKeys.length}` : `${stepAt + 1}/${stepKeys.length}`}
            </span>
            <button
              type="button"
              className="wl-icon-btn"
              data-testid="worklist-next"
              onClick={() => step(1)}
              disabled={stepAt === stepKeys.length - 1}
              title={stepAt < 0 ? t('worklist.step.first', 'Start at the first row') : t('worklist.step.next', 'Next row')}
            >
              <IconChevronRight size={15} stroke={2} />
            </button>
          </div>
        )}
        <button
          type="button"
          className={`wl-hl${connectionHighlight ? ' on' : ''}`}
          data-testid="worklist-highlight"
          onClick={() => boardStore.setConnectionHighlight(!boardStore.connectionHighlight)}
          disabled={entryCount === 0}
          aria-pressed={connectionHighlight}
          title={connectionHighlight
            ? t('worklist.highlight.onTitle', 'Highlight ON — click to hide worklist outlines and shared-net glow')
            : t('worklist.highlight.offTitle', 'Show this worklist on the board (mark colours) and glow the nets its parts share.')}
        >
          <IconSparkles size={13} stroke={1.9} />{/* i18n: toggle button that shows the worklist's parts on the board in their mark colours; one word */ t('worklist.highlight.label', 'Highlight')}
        </button>
        <button
          type="button"
          className={`wl-icon-btn${menu ? ' on' : ''}`}
          data-testid="worklist-menu-btn"
          aria-haspopup="menu"
          aria-expanded={!!menu}
          title={/* i18n: tooltip of the ⋯ button that opens the worklist's action menu */ t('worklist.menu.more', 'More')}
          onClick={e => {
            const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
            setMenu(menu ? null : { x: r.right - 176, y: r.bottom + 4 });
          }}
        >
          <IconDots size={15} stroke={1.9} />
        </button>
        {menu && (
          <QuickMenu
            x={menu.x}
            y={menu.y}
            onClose={() => setMenu(null)}
            ariaLabel={t('worklist.menu.label', 'Worklist actions')}
            testId="worklist-menu"
            items={[
              { label: /* i18n: menu item — rename the worklist */ t('worklist.menu.rename', 'Rename'), testId: 'worklist-menu-rename', onSelect: startRename },
              { label: t('worklist.menu.copy', 'Copy to clipboard'), testId: 'worklist-menu-copy', onSelect: onCopyAll },
              { label: ticketOpen ? t('worklist.menu.hideTicket', 'Hide ticket note') : /* i18n: menu item — opens the worklist's general note (the repair ticket's note) */ t('worklist.menu.ticket', 'Ticket note…'), onSelect: () => setTicketOpen(x => !x) },
              { kind: 'sep' },
              ...(foreign ? [{ label: /* i18n: menu item — makes the open board the worklist's own board; {board} is the board's name */ t('worklist.menu.attribute', 'Attribute to this board ({board})', { board: here }), testId: 'worklist-menu-attribute',
                  onSelect: () => worklistStore.attributeToActiveBoard(activeWorklist.id) }] : []),
              { label: /* i18n: menu item — make a copy of the worklist */ t('worklist.menu.duplicate', 'Duplicate'), testId: 'worklist-menu-duplicate', onSelect: () => {
                  const d = worklistStore.duplicateWorklist(activeWorklist.id);
                  if (d) { worklistStore.loadOnTab(boardStore.activeTabId, d.id); boardStore.addToast(t('toast.worklist.loaded', 'Loaded “{name}”.', { name: d.name }), 'info'); }
                } },
              { label: /* i18n: menu item — unload the worklist from this board tab (it is not deleted) */ t('worklist.menu.unload', 'Close on this board'), testId: 'worklist-menu-unload',
                onSelect: () => worklistStore.loadOnTab(boardStore.activeTabId, null) },
              { label: t('worklist.menu.editInTools', 'Edit in Tools ▸ Worklists'), onSelect: () => { showSidebarTab('tools'); setActiveTool('worklists'); } },
              { kind: 'sep' },
              { label: t('worklist.menu.wipe', 'Clear all entries'), testId: 'worklist-menu-wipe', onSelect: () => setConfirm('wipe') },
              { label: t('worklist.menu.delete', 'Delete worklist'), testId: 'worklist-menu-delete', onSelect: () => setConfirm('delete') },
            ]}
          />
        )}
      </header>
      <div className={`wl-origin${foreign ? ' foreign' : ''}`} data-testid="worklist-origin">
        <span translate="no">{activeWorklist.board || t('worklist.origin.noBoard', 'No board name')}</span>
        {foreign && <span className="note">{/* i18n: appended to the board-name line when the loaded worklist belongs to another board */ t('worklist.origin.foreign', " · another board's worklist, shown here for this session")}</span>}
        {otherTabs.length > 0 && <span className="note">{t('worklist.origin.otherTabs', ' · also open on {n, plural, one {# other tab} other {# other tabs}}', { n: otherTabs.length })}</span>}
        {activeWorklist.tags.length > 0 && <span className="tags">{activeWorklist.tags.map(tag => <span key={tag} className="wl-tag" translate="no">{tag}</span>)}</span>}
      </div>

      {/* Asked here, not through a browser confirm, so the question sits with
          the thing it is about. */}
      {confirm && (
        <div className="wl-confirm" data-testid="worklist-confirm" role="alertdialog">
          <span className="q">
            {confirm === 'wipe'
              ? t('worklist.confirm.wipe', 'Clear all {n} entries from “{name}”?', { n: entryCount + netCount, name: activeWorklist.name })
              : t('worklist.confirm.delete', 'Delete “{name}”? This cannot be undone.{n, plural, =0 {} one { It is also open on # other board tab.} other { It is also open on # other board tabs.}}', { name: activeWorklist.name, n: otherTabs.length })}
          </span>
          <button type="button" onClick={() => setConfirm(null)} data-testid="worklist-confirm-no">{t('worklist.confirm.cancel', 'Cancel')}</button>
          <button
            type="button"
            className="go"
            data-testid="worklist-confirm-yes"
            onClick={() => {
              if (confirm === 'wipe') worklistStore.wipeWorklist(activeWorklist.id);
              else worklistStore.deleteWorklist(activeWorklist.id);
              setConfirm(null);
            }}
          >{confirm === 'wipe'
            ? /* i18n: confirm button — removes every entry from the worklist; one word */ t('worklist.confirm.clear', 'Clear')
            : /* i18n: confirm button — deletes the worklist; one word */ t('worklist.confirm.deleteBtn', 'Delete')}</button>
        </div>
      )}

      <div className="wl-ticket">
        <button
          type="button"
          className="wl-ticket-toggle"
          data-testid="worklist-ticket-toggle"
          onClick={() => setTicketOpen(x => !x)}
          title={ticketOpen ? t('worklist.ticket.collapse', 'Collapse ticket note') : t('worklist.ticket.expand', 'Expand ticket note')}
        >
          {ticketOpen ? <IconChevronDown size={12} stroke={2} /> : <IconChevronRight size={12} stroke={2} />}
          <b>{/* i18n: heading of the worklist's general note — the note of the repair ticket this worklist belongs to */ t('worklist.ticket.label', 'Ticket note')}</b>
          {!ticketOpen && (ticketDraft.trim()
            ? <span className="wl-ticket-peek" translate="no">{peek(ticketDraft.split('\n', 1)[0].trim(), 60)}</span>
            : <span className="wl-ticket-peek">{/* i18n: shown in brackets beside "Ticket note" while the note has no text */ t('worklist.ticket.empty', '(empty)')}</span>)}
        </button>
        {ticketOpen && (
          <textarea
            className="wl-ticket-area"
            data-testid="worklist-ticket-area"
            value={ticketDraft}
            placeholder={t('worklist.ticket.placeholder', 'General note for this worklist / ticket. Saved when you click out.')}
            onChange={e => setTicketDraft(e.target.value)}
            onBlur={() => {
              if ((activeWorklist.note ?? '') !== ticketDraft) worklistStore.setWorklistNote(activeWorklist.id, ticketDraft);
            }}
          />
        )}
      </div>

      <div
        ref={listRef}
        className="wl-list"
        data-testid="worklist-scroll"
        onScroll={e => worklistScrollTop.set(activeWorklist.id, e.currentTarget.scrollTop)}
      >
        {entryCount === 0 && netCount === 0 && spotCount === 0 && (
          <div className="wl-empty">{t('worklist.list.empty', 'Empty. Shift-click parts on the board, right-click a place to mark a spot, or hit the pin button in the Search tab.')}</div>
        )}
        {activeWorklist.entries.map(entry => (
          <WorklistRow
            key={entry.refdes}
            kind="part"
            worklistId={activeWorklist.id}
            partEntry={entry}
            selected={selected === 'p:' + entry.refdes}
            onSelect={() => setSelected('p:' + entry.refdes)}
          />
        ))}
        {netCount > 0 && entryCount > 0 && <div className="wl-sec">{/* i18n: section heading over the net rows, below the part rows */ t('worklist.list.nets', 'Nets')}</div>}
        {activeWorklist.netEntries?.map(entry => (
          <WorklistRow
            key={'net:' + entry.netName}
            kind="net"
            worklistId={activeWorklist.id}
            netEntry={entry}
            selected={selected === 'n:' + entry.netName}
            onSelect={() => setSelected('n:' + entry.netName)}
          />
        ))}
        {spotCount > 0 && entryCount + netCount > 0 && <div className="wl-sec">{/* i18n: section heading over the spot rows (marked places on the board) */ t('worklist.list.spots', 'Spots')}</div>}
        {activeWorklist.spotEntries?.map(entry => (
          <WorklistRow
            key={'spot:' + entry.id}
            kind="spot"
            worklistId={activeWorklist.id}
            spotEntry={entry}
            selected={selected === 's:' + entry.id}
            onSelect={() => setSelected('s:' + entry.id)}
          />
        ))}
      </div>
      {!isLiteBuild() && <AiWorklistSection worklist={activeWorklist} />}
    </>
  );
}

function peek(s: string, max: number): string {
  return s.length > max ? s.slice(0, max) + '…' : s;
}

// ── One row for both kinds ────────────────────────────────────────────────
// Parts and nets differ by a flag icon, a colour table, which store call acts,
// and whether readings can hang underneath. That is arguments, not a second
// component.

interface RowProps {
  kind: 'part' | 'net' | 'spot';
  worklistId: string;
  partEntry?: WorklistEntry;
  netEntry?: NetWorklistEntry;
  /** A spot: a point on the board (worklist spot rows). Part marks, no flag,
   *  a round mark button, the side on the right; a click flies to the point. */
  spotEntry?: SpotWorklistEntry;
  selected: boolean;
  onSelect: () => void;
  /** Shown with no board (Tools ▸ Worklists): nothing to resolve against, so
   *  no "not on this board" dimming and no board to take a click to. */
  boardless?: boolean;
}

export function WorklistRow({ kind, worklistId, partEntry, netEntry, spotEntry, selected, onSelect, boardless }: RowProps) {
  const t = useT();
  const isNet = kind === 'net';
  const isSpot = kind === 'spot';
  const name = isSpot ? spotEntry!.name : isNet ? netEntry!.netName : partEntry!.refdes;
  const mark = isSpot ? spotEntry!.mark : isNet ? netEntry!.mark : partEntry!.mark;
  const note = (isSpot ? spotEntry!.note : isNet ? netEntry!.note : partEntry!.note) ?? '';
  const unresolved = !boardless && (isSpot ? spotEntry!.unresolved : isNet ? netEntry!.unresolved : partEntry!.unresolved) === true;
  const flagOn = !isSpot && (isNet ? netEntry!.surge : partEntry!.waterdamage) === true;

  const [expanded, setExpanded] = useState(false);
  // Keyed by name upstream, so a rename remounts and re-seeds the draft. We do
  // not sync later prop changes back: the in-progress edit wins, and blur
  // persists it.
  const [noteDraft, setNoteDraft] = useState(note);
  const [flash, setFlash] = useState<{ label: string; color: string; x: number; y: number } | null>(null);
  const flashTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (flashTimer.current) clearTimeout(flashTimer.current); }, []);

  const markColor = isNet ? NET_MARK_BTN_COLOR[mark as NetWorklistMark] : MARK_BTN_COLOR[mark as WorklistMark];
  const MarkIcon = isNet ? NET_MARK_ICON[mark as NetWorklistMark] : MARK_ICON[mark as WorklistMark];
  const markTitle = t(isNet ? NET_MARK_TITLE[mark as NetWorklistMark] : MARK_TITLE[mark as WorklistMark]);

  const onFocus = () => {
    onSelect();
    if (unresolved || boardless) return;
    if (isSpot) { if (spotEntry!.point) boardStore.focusPoint(spotEntry!.point, spotEntry!.side); return; }
    if (isNet) boardStore.focusNet(name); else boardStore.focusPart(name);
  };

  const onCycleMark = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (isSpot) worklistStore.cycleSpotMark(worklistId, spotEntry!.id, e.shiftKey);
    else if (isNet) worklistStore.cycleNetMark(worklistId, name, e.shiftKey);
    else worklistStore.cycleMark(worklistId, name, e.shiftKey);
    const updated = isSpot
      ? worklistStore.activeWorklist?.spotEntries?.find(x => x.id === spotEntry!.id)?.mark
      : isNet
      ? worklistStore.activeWorklist?.netEntries?.find(x => x.netName === name)?.mark
      : worklistStore.activeWorklist?.entries.find(x => x.refdes === name)?.mark;
    if (updated === undefined) return;
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const color = isNet ? NET_MARK_BTN_COLOR[updated as NetWorklistMark] : MARK_BTN_COLOR[updated as WorklistMark];
    setFlash({
      label: t(isNet ? NET_MARK_SHORT_LABEL[updated as NetWorklistMark] : MARK_SHORT_LABEL[updated as WorklistMark]),
      color: updated === 'none' ? 'var(--bg-tertiary)' : color,
      x: r.left + r.width / 2,
      y: r.bottom + 4,
    });
    if (flashTimer.current) clearTimeout(flashTimer.current);
    flashTimer.current = setTimeout(() => setFlash(null), 1600);
  };

  const onToggleFlag = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (isNet) worklistStore.toggleSurge(worklistId, name);
    else worklistStore.toggleWaterdamage(worklistId, name);
  };

  const onRemove = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (isSpot) worklistStore.removeSpot(worklistId, spotEntry!.id);
    else if (isNet) worklistStore.removeNetEntry(worklistId, name);
    else worklistStore.removeEntry(worklistId, name);
  };

  const onCommitNote = () => {
    if (noteDraft === note) return;
    if (isSpot) worklistStore.setSpotNote(worklistId, spotEntry!.id, noteDraft);
    else if (isNet) worklistStore.setNetNote(worklistId, name, noteDraft);
    else worklistStore.setNote(worklistId, name, noteDraft);
  };

  const FlagIcon = isNet ? IconBolt : IconDroplet;
  // The condition flag: a bolt on net rows (surge / over-current), a drop on part rows (water damage).
  const flagTitle = isNet
    ? (flagOn
      ? /* i18n: tooltip of the lit bolt flag on a net row — the net is marked as surge / over-current */ t('worklist.row.surgeOn', 'Surge / over-current flagged. Click to clear.')
      : /* i18n: tooltip of the unlit bolt flag on a net row */ t('worklist.row.surgeOff', 'Mark as surge / over-current.'))
    : (flagOn
      ? /* i18n: tooltip of the lit water-drop flag on a part row — the part is marked as water-damaged */ t('worklist.row.waterOn', 'Water damage flagged. Click to clear.')
      : /* i18n: tooltip of the unlit water-drop flag on a part row */ t('worklist.row.waterOff', 'Mark as water-damaged.'));

  return (
    <div
      className={`wl-row${isSpot ? ' wl-row-spot' : ''}${unresolved ? ' unresolved' : ''}${selected ? ' sel' : ''}`}
      data-wl-key={isSpot ? 's:' + spotEntry!.id : (isNet ? 'n:' : 'p:') + name}
      data-testid={isSpot ? 'worklist-spot-row' : isNet ? 'worklist-net-row' : 'worklist-part-row'}
    >
      <div className="wl-row-main" onClick={onFocus}>
        <button
          type="button"
          className="wl-mark"
          style={{ color: markColor, borderColor: mark === 'none' ? 'var(--border)' : markColor }}
          onClick={onCycleMark}
          title={markTitle}
        >
          {MarkIcon ? <MarkIcon size={14} stroke={2} /> : <span className="none">·</span>}
        </button>
        {flash && createPortal(
          <div
            className="wl-flash"
            style={{ left: flash.x, top: flash.y, background: flash.color, color: flash.color.startsWith('var') ? 'var(--text-primary)' : '#0a0a0a' }}
            role="status"
          >{flash.label}</div>,
          document.body,
        )}
        {isSpot ? (
          <span className="wl-flag wl-spot-glyph" title={spotEntry!.net ? t('worklist.spot.netTitle', 'Net {net}', { net: spotEntry!.net }) : t('worklist.spot.placeTitle', 'A place on the board')}>
            <IconMapPin size={14} stroke={2} />
          </span>
        ) : (
          <button
            type="button"
            className={`wl-flag${flagOn ? ' on' : ''}`}
            style={flagOn ? { color: isNet ? '#ffcf3a' : '#5fb6ff' } : undefined}
            onClick={onToggleFlag}
            aria-pressed={flagOn}
            title={flagTitle}
          >
            <FlagIcon size={14} stroke={2} />
          </button>
        )}
        <span className={`wl-ref${isSpot ? ' wl-ref-spot' : ''}`}>
          <span translate="no">{name}</span>
          {isSpot && spotEntry!.side !== 'both' && <span className="wl-spot-side">{spotEntry!.side}</span>}
          {unresolved && <span className="missing">{isSpot ? /* i18n: beside a spot row whose board is not the open one */ t('worklist.row.missingSpot', '(another board)') : /* i18n: beside a part or net name whose part/net the open board does not have */ t('worklist.row.missing', '(not on this board)')}</span>}
        </span>
        <button
          type="button"
          className="wl-note-btn"
          onClick={e => { e.stopPropagation(); setExpanded(x => !x); }}
          title={expanded ? t('worklist.row.collapseNote', 'Collapse note') : t('worklist.row.expandNote', 'Expand note')}
        >
          {expanded ? <IconChevronDown size={12} stroke={2} /> : <IconChevronRight size={12} stroke={2} />}
          {note && !expanded && <span className="wl-note-peek" translate="no">{peek(note, 14)}</span>}
        </button>
        <button type="button" className="wl-x" onClick={onRemove} title={t('worklist.row.remove', 'Remove from worklist')}>
          <IconX size={13} stroke={2} />
        </button>
      </div>
      {expanded && (
        <textarea
          className="wl-note-area"
          value={noteDraft}
          placeholder={t('worklist.row.notePlaceholder', 'Note (saved when you click out)')}
          onChange={e => setNoteDraft(e.target.value)}
          onBlur={onCommitNote}
        />
      )}
      {isNet && <NetReadings worklistId={worklistId} entry={netEntry!} open={selected} />}
    </div>
  );
}

// ── Readings ──────────────────────────────────────────────────────────────

/** Display label for a kind: V and Ω are their own unit symbols, diode mode
 *  gets the circuit-diode glyph. (The clipboard format still spells out
 *  "Diode" so copied text stays parser-readable.) */
function MeasLabel({ k }: { k: NetMeasurement['kind'] }) {
  const t = useT();
  if (k === 'diode') return <IconCircuitDiode size={13} stroke={2} />;
  return <>{k === 'voltage'
    ? /* i18n: unit symbol for volts on a net's reading chip; keep the symbol unless your language writes it differently */ t('worklist.readings.voltage', 'V')
    : /* i18n: unit symbol for ohms on a net's reading chip; keep the symbol unless your language writes it differently */ t('worklist.readings.resistance', 'Ω')}</>;
}

/** Collapsed, a net shows only the readings it holds. Selected, it shows all
 *  three slots so a missing one can be filled in. Before, all three rendered
 *  on every net for ever, so ten nets were twenty lines of which ten were
 *  empty boxes. */
function NetReadings({ worklistId, entry, open }: {
  worklistId: string; entry: NetWorklistEntry; open: boolean;
}) {
  const held = MEAS_KINDS.filter(k => (entry.measurements?.[k]?.value ?? '') !== '');
  if (open) {
    return (
      <div className="wl-meas" data-testid="net-meas-strip">
        {MEAS_KINDS.map(k => (
          <NetMeasSlot key={k} worklistId={worklistId} netName={entry.netName} kind={k} m={entry.measurements?.[k]} />
        ))}
      </div>
    );
  }
  if (held.length === 0) return null;
  return (
    <div className="wl-vals" data-testid="net-meas-values">
      {held.map(k => {
        const m = entry.measurements?.[k];
        return (
          <span key={k} className={`wl-val${m?.status === 'requested' ? ' asked' : ''}`} data-testid={`net-meas-value-${k}`}>
            <span className="k"><MeasLabel k={k} /></span>{m?.value}
          </span>
        );
      })}
    </div>
  );
}

function NetMeasSlot({ worklistId, netName, kind, m }: {
  worklistId: string; netName: string; kind: NetMeasurement['kind']; m: NetMeasurement | undefined;
}) {
  const t = useT();
  const [val, setVal] = useState(m?.value ?? '');
  // Reflect external changes (agent records a value, another tab edits, clear).
  // Legitimate "subscribe to an external prop change" — the same case the
  // React Compiler rule over-flags elsewhere in this file's history.
  // eslint-disable-next-line react-hooks/set-state-in-effect
  useEffect(() => { setVal(m?.value ?? ''); }, [m?.value]);
  const requested = m?.status === 'requested';
  const commit = () => {
    const v = val.trim();
    if (v) {
      if (requested) worklistStore.recordNetMeasurement(netName, v, undefined, kind);
      else worklistStore.setNetMeasurement(worklistId, netName, kind, v);
    } else if (m) {
      worklistStore.clearNetMeasurement(worklistId, netName, kind);
    }
  };
  // The three reading kinds, as the chip tooltips name them.
  const chipTitle = requested
    ? (m?.prompt
      ? t('worklist.readings.requestedWith', 'Agent requested {kind, select, voltage {voltage} diode {diode} other {resistance}}: {prompt}', { kind, prompt: m.prompt })
      : t('worklist.readings.requested', 'Agent requested {kind, select, voltage {voltage} diode {diode} other {resistance}}', { kind }))
    : t('worklist.readings.record', 'Record {kind, select, voltage {voltage} diode {diode} other {resistance}}', { kind });
  return (
    <span className="wl-slot" data-testid={`net-meas-slot-${kind}`}>
      <span
        className="wl-chip"
        data-testid={`net-meas-chip-${kind}`}
        title={chipTitle}
      >
        <MeasLabel k={kind} />
      </span>
      <input
        className={`wl-in${requested ? ' req' : ''}`}
        data-testid={`net-meas-input-${kind}`}
        value={val}
        placeholder={requested && m?.expected ? /* i18n: placeholder of an empty reading slot — abbreviated "expected", followed by the value the agent expects; very short */ t('worklist.readings.expected', 'exp {value}', { value: m.expected }) : '—'}
        onChange={e => setVal(e.target.value)}
        onKeyDown={e => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }}
        onBlur={commit}
        onClick={e => e.stopPropagation()}
      />
    </span>
  );
}

// ── AI relay: transcript + prompt box for the agent feedback loop ──────────
// Shown when the MCP server is connected, or whenever the worklist already
// carries relay messages, so a transcript stays visible once started.
function AiWorklistSection({ worklist }: { worklist: Worklist }) {
  const t = useT();
  const [connected, setConnected] = useState(false);
  useEffect(() => {
    let live = true;
    const probe = () => fetch('/api/mcp/status')
      .then(r => r.ok ? r.json() : null)
      .then(s => { if (live) setConnected(!!s?.enabled); })
      .catch(() => { if (live) setConnected(false); });
    probe();
    const timer = setInterval(probe, 5000);
    return () => { live = false; clearInterval(timer); };
  }, []);

  const messages = worklist.messages ?? [];
  if (!connected && messages.length === 0) return null;

  return (
    <div className="wl-ai">
      <div className="wl-ai-head">
        <IconSparkles size={13} />{' '}{connected
          ? /* i18n: heading of the message relay between the user and an AI agent connected over MCP */ t('worklist.ai.title', 'AI relay')
          : t('worklist.ai.titleOffline', 'AI relay (MCP offline)')}
      </div>
      {messages.length > 0 && (
        <div className="wl-ai-log">
          {messages.map(m => (
            <div key={m.id} className="wl-ai-msg">
              <span className={`wl-ai-who ${m.role === 'agent' ? 'agent' : 'user'}`}>
                {m.role === 'agent'
                  ? /* i18n: speaker label before an AI agent's message in the relay transcript, colon included */ t('worklist.ai.agentLabel', 'AI:')
                  : /* i18n: speaker label before the user's own message in the relay transcript, colon included */ t('worklist.ai.youLabel', 'You:')}
              </span>{' '}
              <span style={{ fontSize: 11 }}><NoteBody body={m.text} board={boardStore.board} /></span>
            </div>
          ))}
        </div>
      )}
      <AiPromptBox disabled={!connected} />
    </div>
  );
}

function AiPromptBox({ disabled }: { disabled: boolean }) {
  const t = useT();
  const [text, setText] = useState('');
  const send = () => {
    const trimmed = text.trim();
    if (!trimmed) return;
    worklistStore.addMessage('user', trimmed);
    setText('');
  };
  return (
    <div className="wl-ai-row">
      <input
        className="wl-ai-in"
        value={text}
        onChange={e => setText(e.target.value)}
        onKeyDown={e => e.key === 'Enter' && send()}
        placeholder={disabled ? t('worklist.ai.placeholderOffline', 'Connect an MCP agent to chat…') : t('worklist.ai.placeholder', 'Message the agent (it reads this)…')}
      />
      <button className="wl-ai-send" onClick={send} disabled={!text.trim()}>{/* i18n: button that sends the typed message to the AI agent */ t('worklist.ai.send', 'Send')}</button>
    </div>
  );
}
