/**
 * History — the rail destination for the navigation timeline.
 *
 * One list across every open board and PDF, newest at the top, with the four
 * layer chips (clicks · PDF lookups · searches · viewpoints) as filters over
 * what is listed and where ⌘[ / ⌘] stop. The cursor row is "you are here";
 * rows above it are forward, rows below it are back. Clicking a row jumps to
 * it (the cursor moves, nothing is appended). Rows whose file is closed stay,
 * greyed, and are skipped by the shortcuts.
 *
 * Status and content follow the 2026-09-22 rules: the chips and the confirm
 * strip live above the list so it never jumps; the content area carries a
 * message only while there is nothing to list.
 *
 * Design: docs/specs/2026-09-29-navigation-history-design.md §8.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  IconPointer, IconArrowsExchange, IconSearch, IconEye, IconHistory, IconArrowBackUp, IconFileTypePdf, IconCpu,
} from '@tabler/icons-react';
import { useNavHistory } from '../hooks/useNavHistory';
import { useBoardStore } from '../hooks/useBoardStore';
import { navHistoryStore } from '../store/nav-history-store';
import { historyJumpTo, entryReachable } from '../store/nav-history-actions';
import { NAV_CAUSES, type NavCause, type NavEntry } from '../store/nav-history';
import { formatShortcut } from '../store/keyboard-shortcuts';
import { msg, fmtDateTime, type MessageRef } from '../i18n';
import { useT, useLanguage } from '../i18n/react';

/** The translator a component gets from `useT()`; helpers outside a component take it as a parameter. */
type TFn = ReturnType<typeof useT>;

/** Filter chips over the history layers (what ⌘[ / ⌘] stop at). */
type TFnAge = (key: string, en: string, params?: Record<string, unknown>) => string;
/** The compact age the 10 px time column has room for: "now", "12 s", "3 min", "2 h", "5 d". */
function age(t: TFnAge, at: number, now: number): string {
  const s = Math.max(0, Math.floor((now - at) / 1000));
  // i18n: a visit less than five seconds ago; one very short word
  if (s < 5) return t('history.age.now', 'now');
  // i18n: seconds ago, abbreviated; {n} is the number — the column is 10 px type
  if (s < 60) return t('history.age.seconds', '{n} s', { n: s });
  const m = Math.floor(s / 60);
  // i18n: minutes ago, abbreviated; {n} is the number
  if (m < 60) return t('history.age.minutes', '{n} min', { n: m });
  const h = Math.floor(m / 60);
  // i18n: hours ago, abbreviated; {n} is the number
  if (h < 24) return t('history.age.hours', '{n} h', { n: h });
  // i18n: days ago, abbreviated; one day reads "yesterday"; {n} is the number
  return t('history.age.days', '{n, plural, one {yesterday} other {# d}}', { n: Math.floor(h / 24) });
}

const LAYER_LABELS: Record<NavCause, MessageRef> = {
  // i18n: history layer chip — visits made by clicking a part, pin or net on the board; one or two words
  click: msg('history.layer.click', 'Clicks'),
  // i18n: history layer chip — jumps between a board and a PDF schematic (a word looked up in the PDF); short
  lookup: msg('history.layer.lookup', 'PDF lookups'),
  // i18n: history layer chip — queries typed into a search field; one word
  search: msg('history.layer.search', 'Searches'),
  // i18n: history layer chip — places merely looked at (camera positions, PDF pages) with nothing selected; one word
  view: msg('history.layer.view', 'Viewpoints'),
};

const LAYER_HINTS: Record<NavCause, MessageRef> = {
  click: msg('history.layerHint.click', 'Parts, pins and nets picked on the board'),
  lookup: msg('history.layerHint.lookup', 'Jumps between a board and a PDF, or PDF to PDF'),
  search: msg('history.layerHint.search', 'Queries typed in a search field, with the result picked'),
  view: msg('history.layerHint.view', 'Regions and pages looked at with no selection (recorded only while on)'),
};

function CauseGlyph({ cause }: { cause: NavCause }) {
  switch (cause) {
    case 'click':  return <IconPointer size={14} stroke={1.8} />;
    case 'lookup': return <IconArrowsExchange size={14} stroke={1.8} />;
    case 'search': return <IconSearch size={14} stroke={1.8} />;
    case 'view':   return <IconEye size={14} stroke={1.8} />;
  }
}

/** The file an entry belongs to, for grouping and the "closed" note. */
function fileOf(e: NavEntry): string | null {
  if (!e.place) return null;
  return e.place.fileName;
}

function secondary(e: NavEntry, t: TFn): string {
  const bits: string[] = [];
  // i18n: history row detail — the user came back to a place visited before; one word
  if (e.revisit) bits.push(t('history.row.returned', 'returned'));
  // i18n: history row detail — {from} is the part or net the user came from
  if (e.from) bits.push(t('history.row.from', 'from {from}', { from: e.from }));
  if (e.query) {
    if (e.query.results != null) bits.push(t('history.row.results', '{n, plural, one {# result} other {# results}}', { n: e.query.results }));
    // i18n: history row detail — which search field the query was typed into
    bits.push(t('history.row.surface', '{surface, select, board {Board search} global {Global search} pdf {PDF find} ribbonParts {Find part} ribbonNets {Find net} other {Search}}', {
      surface: { board: 'board', global: 'global', pdf: 'pdf', 'ribbon-parts': 'ribbonParts', 'ribbon-nets': 'ribbonNets' }[e.query.surface],
    }));
  }
  // i18n: history row detail — the PDF the click jumped to, with its page number; "p." = page
  if (e.follow) bits.push(t('history.row.follow', '→ {file} p.{page}', { file: e.follow.fileName, page: e.follow.page }));
  // i18n: history row detail — the visit was made by an MCP assistant, not the user
  if (e.via === 'mcp') bits.push(t('history.row.byAgent', 'by agent'));
  return bits.join(' · ');
}

export function HistoryPanel() {
  const t = useT();
  const lang = useLanguage();
  const { listed, currentId, layers, entries } = useNavHistory();
  const { activeTabId, tabs } = useBoardStore();
  const [scope, setScope] = useState<'all' | 'board'>('all');
  /** Boards / PDFs — a list filter only; ⌘[ / ⌘] still walk both. */
  const [kind, setKind] = useState<'all' | 'boards' | 'pdfs'>('all');
  const [confirmClear, setConfirmClear] = useState(false);
  const [, tick] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);
  const now = Date.now();

  // Relative times re-render twice a minute while the panel has rows.
  useEffect(() => {
    if (listed.length === 0) return;
    const timer = setInterval(() => tick(n => n + 1), 30_000);
    return () => clearInterval(timer);
  }, [listed.length]);

  const activeTab = tabs.find(tab => tab.id === activeTabId) ?? null;
  const activeFiles = useMemo(() => {
    const set = new Set<string>();
    if (activeTab) { set.add(activeTab.fileName); for (const p of activeTab.pdfFileNames) set.add(p); }
    return set;
  }, [activeTab]);

  const rows = useMemo(() => {
    let out = listed;
    if (kind !== 'all') {
      out = out.filter(e => {
        const isPdf = e.place ? e.place.kind === 'pdf' : e.query?.surface === 'pdf';
        return kind === 'pdfs' ? isPdf : !isPdf;
      });
    }
    if (scope === 'board') out = out.filter(e => { const f = fileOf(e); return f == null || activeFiles.has(f); });
    return out;
  }, [listed, scope, kind, activeFiles]);

  // Keep the cursor row in view when it moves.
  useEffect(() => {
    const el = listRef.current?.querySelector<HTMLElement>('[data-current="true"]');
    el?.scrollIntoView({ block: 'nearest' });
  }, [currentId]);

  const counts = useMemo(() => {
    const c: Record<NavCause, number> = { click: 0, lookup: 0, search: 0, view: 0 };
    for (const e of entries) c[e.cause]++;
    return c;
  }, [entries]);

  const cursorIndex = currentId == null ? -1 : entries.findIndex(e => e.id === currentId);
  const allOff = NAV_CAUSES.every(c => !layers[c]);

  const onRowKey = (e: React.KeyboardEvent<HTMLDivElement>, id: number) => {
    if (e.key === 'Enter') { e.preventDefault(); historyJumpTo(id); return; }
    if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); navHistoryStore.remove(id); return; }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const sib = e.key === 'ArrowDown' ? e.currentTarget.nextElementSibling : e.currentTarget.previousElementSibling;
      (sib as HTMLElement | null)?.focus();
    }
  };

  let lastFile: string | null | undefined;

  return (
    <div className="hist-panel" data-testid="history-panel">
      <div className="hist-strip">
        <div className="hist-layers" role="group" aria-label={t('history.layers.label', 'History layers')}>
          {NAV_CAUSES.map(c => (
            <button
              key={c}
              type="button"
              className={`hist-chip${layers[c] ? ' on' : ''}`}
              data-history-layer={c}
              aria-pressed={layers[c]}
              title={t(LAYER_HINTS[c])}
              onClick={() => navHistoryStore.setLayer(c, !layers[c])}
            >
              <CauseGlyph cause={c} />
              <span>{t(LAYER_LABELS[c])}</span>
              {counts[c] > 0 && <span className="hist-chip-n">{counts[c]}</span>}
            </button>
          ))}
        </div>
        <div className="hist-scope-row">
          <div className="hist-scope" role="group" aria-label={/* i18n: accessible name of the Everything / This board filter */ t('history.scope.label', 'Scope')}>
            <button type="button" className={`hist-scope-btn${scope === 'all' ? ' on' : ''}`} aria-pressed={scope === 'all'} onClick={() => setScope('all')} data-testid="history-scope-all">{/* i18n: history filter — list visits on every open file; one word */ t('history.scope.all', 'Everything')}</button>
            <button
              type="button"
              className={`hist-scope-btn${scope === 'board' ? ' on' : ''}`}
              aria-pressed={scope === 'board'}
              onClick={() => setScope('board')}
              disabled={!activeTab}
              data-testid="history-scope-board"
              title={activeTab
                ? t('history.scope.boardTitle', '{file} and its PDFs', { file: activeTab.fileName })
                : t('history.scope.noBoard', 'No board open')}
            >
              {/* i18n: history filter — only visits on the active board and its PDFs; two words */ t('history.scope.board', 'This board')}
            </button>
          </div>
          <div
            className="hist-scope"
            role="group"
            aria-label={/* i18n: accessible name of the All / Boards / PDFs filter */ t('history.kind.label', 'Kind')}
            title={t('history.kind.title', 'Lists boards, PDFs or both — the shortcuts still walk both')}
          >
            <button type="button" className={`hist-scope-btn${kind === 'all' ? ' on' : ''}`} aria-pressed={kind === 'all'} onClick={() => setKind('all')} data-testid="history-kind-all">{/* i18n: history filter — boards and PDFs alike; one word */ t('history.kind.all', 'All')}</button>
            <button type="button" className={`hist-scope-btn${kind === 'boards' ? ' on' : ''}`} aria-pressed={kind === 'boards'} onClick={() => setKind('boards')} data-testid="history-kind-boards"><IconCpu size={11} stroke={2} /> {/* i18n: history filter — only boardview visits; one word */ t('history.kind.boards', 'Boards')}</button>
            <button type="button" className={`hist-scope-btn${kind === 'pdfs' ? ' on' : ''}`} aria-pressed={kind === 'pdfs'} onClick={() => setKind('pdfs')} data-testid="history-kind-pdfs"><IconFileTypePdf size={11} stroke={2} /> {/* i18n: history filter — only PDF visits; one word */ t('history.kind.pdfs', 'PDFs')}</button>
          </div>
        </div>
        {confirmClear && (
          <div className="wl-confirm" data-testid="history-confirm" role="alertdialog">
            <span className="q">{t('history.confirm.question', 'Clear the whole history?')}</span>
            <button type="button" onClick={() => setConfirmClear(false)} data-testid="history-confirm-no">{t('history.confirm.cancel', 'Cancel')}</button>
            <button type="button" className="go" onClick={() => { navHistoryStore.clear(); setConfirmClear(false); }} data-testid="history-confirm-yes">{t('history.confirm.clear', 'Clear')}</button>
          </div>
        )}
      </div>

      <div className="hist-list" ref={listRef} data-testid="history-list">
        {entries.length === 0 ? (
          <div className="panel-empty hist-empty">
            <IconHistory size={28} stroke={1.4} />
            <div>{t('history.empty.title', 'Nothing visited yet.')}</div>
            <small>{t('history.empty.hint', 'Click a part, search, or look something up — then {back} / {forward} walk back and forward through it.', { back: formatShortcut('historyBack'), forward: formatShortcut('historyForward') })}</small>
          </div>
        ) : allOff ? (
          <div className="panel-empty hist-empty"><div>{t('history.empty.allOff', 'Every layer is switched off.')}</div><small>{t('history.empty.allOffHint', 'Switch one on above to list it.')}</small></div>
        ) : rows.length === 0 ? (
          <div className="panel-empty hist-empty"><div>{t('history.empty.filtered', '{kind, select, pdfs {No PDF visits yet.} boards {No board visits yet.} other {Nothing on this board yet.}}', { kind })}</div></div>
        ) : rows.map(e => {
          const file = fileOf(e);
          const header = scope === 'all' && file !== lastFile ? file : null;
          lastFile = file;
          const idx = entries.indexOf(e);
          const isCurrent = e.id === currentId;
          const reachable = entryReachable(e);
          const dir = idx > cursorIndex ? 'forward' : idx < cursorIndex ? 'back' : 'here';
          return (
            <div key={e.id}>
              {header !== null && (
                <div className="hist-group">
                  {header?.toLowerCase().endsWith('.pdf') ? <IconFileTypePdf size={12} stroke={1.8} /> : <IconCpu size={12} stroke={1.8} />}
                  <span translate="no">{/* i18n: group heading for history rows that belong to no file (bare queries) */ header ?? t('history.group.searches', 'Searches')}</span>
                </div>
              )}
              <div
                className={`hist-row${isCurrent ? ' current' : ''}${reachable ? '' : ' closed'} ${dir}`}
                data-testid="history-row"
                data-history-id={e.id}
                data-current={isCurrent ? 'true' : undefined}
                data-cause={e.cause}
                role="button"
                tabIndex={0}
                title={reachable
                  ? (isCurrent ? t('history.row.here', 'You are here') : t('history.row.jump', 'Jump here · {label}', { label: e.label }))
                  : (e.place?.fileId != null ? t('history.row.closedOpenable', '{file} is closed · click to open it from the library', { file }) : t('history.row.closed', '{file} is closed', { file }))}
                onClick={() => { if (!isCurrent || !reachable) historyJumpTo(e.id); }}
                onKeyDown={ev => onRowKey(ev, e.id)}
              >
                <span className={`hist-glyph hist-glyph-${e.cause}`}>{e.revisit ? <IconArrowBackUp size={14} stroke={1.8} /> : <CauseGlyph cause={e.cause} />}</span>
                <span className="hist-main">
                  <span className="hist-label" translate="no">{e.label || (file ?? '')}</span>
                  {secondary(e, t) && <span className="hist-sub">{secondary(e, t)}</span>}
                </span>
                <span className="hist-time" title={fmtDateTime(e.at, lang)}>{age(t, e.at, now)}</span>
              </div>
            </div>
          );
        })}
      </div>

      {entries.length > 0 && (
        <div className="hist-foot">
          <span className="hist-foot-n">{/* i18n: history footer — {n} visits recorded, {at} = the position of the cursor row (1-based); `at` is "none" when there is no cursor */ t('history.foot', '{n, plural, one {# visit} other {# visits}}{at, select, none {} other { · at {at}}}', { n: entries.length, at: cursorIndex >= 0 ? cursorIndex + 1 : 'none' })}</span>
          <button type="button" className="hist-foot-btn" onClick={() => setConfirmClear(true)} data-testid="history-clear">{t('history.clear', 'Clear')}</button>
        </div>
      )}
    </div>
  );
}
