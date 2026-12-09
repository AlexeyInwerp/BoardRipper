/**
 * Part comparison — one component's pinout across two open boards.
 *
 * All the judgement lives in `store/part-compare.ts`; this file picks the two
 * subjects, renders the result, and wires a row click back to the two boards.
 *
 * Layout adapts to the sidebar width via a ResizeObserver (`data-wide` at
 * WIDE_PX): stacked two-line rows in the default 320 px sidebar, real
 * side-by-side columns once the user drags it open. Same idiom the Settings
 * tab strip uses.
 *
 * Design: docs/specs/2026-09-11-part-pin-comparison-design.md
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import { boardStore } from '../../store/board-store';
import { useBoardStore } from '../../hooks/useBoardStore';
import { formatDiode } from '../../store/diode-readings';
import { log } from '../../store/log-store';
import {
  partCompareStore, usePartCompare, resolveSide,
} from '../../store/part-compare-store';
import {
  compareToText, statusSymbol, reasonMessage,
  type AlignMode, type CompareResult, type NameMatch, type PinDiffRow,
  type PinDiffStatus, type ResolvedAlignMode,
} from '../../store/part-compare';
import { useT } from '../../i18n/react';
import { msg, type MessageRef } from '../../i18n';

/** The translator a component gets from `useT()`; helpers outside a component take it as a parameter. */
type TFn = ReturnType<typeof useT>;

/** A sentence with markup inside it: the translated text carries a marker per
 *  slot and is split there (same helper as FirstRunSetup's). */
const slot = (name: string) => `\uE000${name}\uE000`;   // U+E000: private use, never in interface text
function rich(text: string, slots: Record<string, React.ReactNode>): React.ReactNode[] {
  return text.split(/\uE000([^\uE000]+)\uE000/).map((piece, i) => (i % 2 === 1 ? <span key={i}>{slots[piece] ?? null}</span> : piece));
}

/** Sidebar width at which the two sides get their own columns. */
const WIDE_PX = 520;
/** Rows rendered before the list is cut off with a "showing N of M" note.
 *  A 1500-pin BGA in a sidebar is not a table anyone reads; the filter and the
 *  copy button are the way through it. */
const ROW_CAP = 600;

const STATUS_TITLE: Record<PinDiffStatus, MessageRef> = {
  same: msg('tools.compare.status.same', 'Same net name'),
  renamed: msg('tools.compare.status.renamed', 'Different name, identical neighbours — a rename, not a rewiring'),
  similar: msg('tools.compare.status.similar', 'Different name, mostly the same neighbours'),
  partial: msg('tools.compare.status.partial', 'The two names share most of their text — the same net spelled differently'),
  bulk: msg('tools.compare.status.bulk', 'Both sides are ground/power rails of comparable size'),
  differs: msg('tools.compare.status.differs', 'Different net, and the neighbours differ too'),
  'only-a': msg('tools.compare.status.onlyA', 'This pin exists only on board A'),
  'only-b': msg('tools.compare.status.onlyB', 'This pin exists only on board B'),
  nc: msg('tools.compare.status.nc', 'Unconnected on both sides'),
};

/** How the pins of the two parts are paired up (the alignment mode menu). */
const MODE_LABEL: Record<AlignMode, MessageRef> = {
  auto: msg('tools.compare.mode.auto', 'Auto'),
  name: msg('tools.compare.mode.name', 'Pin name'),
  number: msg('tools.compare.mode.number', 'Pin number'),
  // i18n: pins paired by their order in the board file
  order: msg('tools.compare.mode.order', 'File order'),
  // i18n: pins paired by their positions on the footprint
  geometry: msg('tools.compare.mode.geometry', 'Geometry'),
};

/** The hover title of a row's status badge: the name rule that fired, else the status. */
function badgeTitle(row: PinDiffRow, t: TFn): string {
  const reason = row.nameReason ? reasonMessage(row.nameReason) : null;
  const base = reason ? t(reason.ref, reason.params) : (row.nameReason || t(STATUS_TITLE[row.status]));
  return row.similarity != null
    ? t('tools.compare.sharedNeighbours', '{title} ({pct}% shared neighbours)', { title: base, pct: Math.round(row.similarity * 100) })
    : base;
}

function shortName(fileName: string): string {
  const base = fileName.replace(/\.[^.]+$/, '');
  return base.length > 28 ? `${base.slice(0, 27)}…` : base;
}

/**
 * A net name with the run it shares with the other side marked.
 *
 * Marking the *shared* text rather than the differing text is deliberate: on a
 * pair like `PPBUS_G3H` / `PPBUS_G3H_R` the eye lands on the unmarked tail,
 * which is exactly the character or two that actually differ.
 */
function NetName({ text, match, side }: { text: string; match?: NameMatch; side: 'a' | 'b' }) {
  const t = useT();
  if (!text) return <span className="pc-net-text">{/* i18n: n/c = not connected; abbreviation in a narrow pin table */ t('tools.compare.nc', 'n/c')}</span>;
  const start = side === 'a' ? match?.aStart : match?.bStart;
  const len = match?.length ?? 0;
  if (start == null || len <= 0 || start + len > text.length) {
    return <span className="pc-net-text">{text}</span>;
  }
  return (
    <span className="pc-net-text">
      {text.slice(0, start)}
      <span className="pc-shared">{text.slice(start, start + len)}</span>
      {text.slice(start + len)}
    </span>
  );
}

// ── Component lookup ──────────────────────────────────────────────────────

function PartPicker({ which }: { which: 'a' | 'b' }) {
  const t = useT();
  const state = usePartCompare();
  const { tabs } = useBoardStore();
  const ref = state[which];
  const resolved = useMemo(() => resolveSide(ref, tabs), [ref, tabs]);
  const [query, setQuery] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  // `query === null` means "showing the committed value"; typing switches to a
  // draft so the list can filter without clobbering the selection behind it.
  const value = query ?? ref?.partName ?? '';

  const matches = useMemo(() => {
    if (!resolved?.board) return [];
    const q = value.trim().toUpperCase();
    if (!q) return [];
    const out: string[] = [];
    for (const p of resolved.board.parts) {
      const n = p.name.trim();
      if (!n) continue;
      const u = n.toUpperCase();
      if (u === q) continue;              // already exact — nothing to suggest
      if (u.includes(q)) out.push(n);
      if (out.length >= 40) break;
    }
    return [...new Set(out)].sort((x, y) => {
      const px = x.toUpperCase().startsWith(q) ? 0 : 1;
      const py = y.toUpperCase().startsWith(q) ? 0 : 1;
      return px - py || x.localeCompare(y);
    });
  }, [resolved, value]);

  const commit = (name: string) => {
    partCompareStore.setPart(which, name);
    setQuery(null);
    setOpen(false);
  };

  const found = resolved?.part ?? null;

  return (
    <div className="part-compare-lookup">
      <input
        ref={inputRef}
        className="part-compare-input"
        data-testid={`compare-part-${which}`}
        placeholder={resolved ? /* i18n: placeholder of the component (refdes) field */ t('tools.compare.componentPlaceholder', 'Component…') : /* i18n: placeholder in a narrow field; keep as short as the English */ t('tools.compare.pickBoardFirst', 'Pick a board first')}
        disabled={!resolved}
        value={value}
        onChange={e => { setQuery(e.target.value); setOpen(true); }}
        onFocus={() => setOpen(true)}
        onBlur={() => { window.setTimeout(() => setOpen(false), 120); }}
        onKeyDown={e => {
          if (e.key === 'Enter') commit(matches[0] ?? value);
          else if (e.key === 'Escape') { setQuery(null); setOpen(false); }
        }}
      />
      <span
        className={`part-compare-pincount${found ? '' : ' missing'}`}
        data-testid={`compare-pins-${which}`}
      >
        {found ? t('tools.compare.pinCount', '{n, plural, one {# pin} other {# pins}}', { n: found.pins.length }) : (ref?.partName ? t('tools.compare.notOnBoard', 'not on this board') : '')}
      </span>
      {open && matches.length > 0 && (
        <div className="part-compare-suggest" data-testid={`compare-suggest-${which}`}>
          {matches.slice(0, 12).map(name => (
            <div
              key={name}
              className="part-compare-suggest-row"
              onMouseDown={e => { e.preventDefault(); commit(name); }}
            >
              {name}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function BoardPicker({ which }: { which: 'a' | 'b' }) {
  const t = useT();
  const state = usePartCompare();
  const { tabs } = useBoardStore();
  const loaded = tabs.filter(tab => tab.board !== null);
  const ref = state[which];

  return (
    <select
      className="part-compare-board"
      data-testid={`compare-board-${which}`}
      value={ref?.tabId ?? ''}
      onChange={e => {
        const v = e.target.value;
        if (v === '') partCompareStore.setSide(which, null);
        else partCompareStore.setBoard(which, Number(v));
      }}
    >
      <option value="">{t('tools.compare.pickBoard', '— pick a board —')}</option>
      {loaded.map(tab => (
        <option key={tab.id} value={tab.id} translate="no">{shortName(tab.fileName)}</option>
      ))}
    </select>
  );
}

// ── The tool ──────────────────────────────────────────────────────────────

export function PartCompareTool() {
  const t = useT();
  const state = usePartCompare();
  // Subscribed so the comparison re-runs when a board finishes loading or a
  // tab closes underneath us. `tabs` doubles as the memo key for `resolveSide`,
  // which scans the parts array and must not run per render.
  const { tabs } = useBoardStore();

  const bodyRef = useRef<HTMLDivElement>(null);
  const [wide, setWide] = useState(false);
  useEffect(() => {
    const el = bodyRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(entries => {
      for (const e of entries) setWide(e.contentRect.width >= WIDE_PX);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Exactly two boards open and nothing picked yet — there is only one
  // comparison on offer, so the pickers start filled in. In an effect rather
  // than at render time because it writes to a store other components read.
  const loadedIds = useMemo(
    () => tabs.filter(tab => tab.board !== null).map(tab => tab.id),
    [tabs],
  );
  useEffect(() => {
    partCompareStore.autoFillBoards(loadedIds);
  }, [loadedIds]);

  const sideA = useMemo(() => resolveSide(state.a, tabs), [state.a, tabs]);
  const sideB = useMemo(() => resolveSide(state.b, tabs), [state.b, tabs]);

  // Read the comparison straight off the store, which memoises it — the
  // renderer needs the same answer to paint the board, and computing it in two
  // places would let the two drift apart. No `useMemo` here: the store's own
  // cache is the memo, and wrapping it would need `state.mode` as a dependency
  // the callback does not mention, which is a lie the linter rightly objects to.

  const result = sideA?.part && sideB?.part ? partCompareStore.result : null;

  const visibleRows: PinDiffRow[] = useMemo(() => {
    if (!result) return [];
    if (!state.onlyDiffs) return result.rows;
    return result.rows.filter(r => r.status !== 'same' && r.status !== 'nc');
  }, [result, state.onlyDiffs]);

  const pickRow = (row: PinDiffRow) => {
    // Set both sides, active tab last so its focus request is the one the
    // renderer consumes.
    const other = state.a && boardStore.activeTabId === state.a.tabId ? 'b' : 'a';
    const order: Array<'a' | 'b'> = other === 'b' ? ['b', 'a'] : ['a', 'b'];
    for (const which of order) {
      const ref = state[which];
      const side = which === 'a' ? row.a : row.b;
      if (!ref || !side) continue;
      boardStore.selectPinInTab(ref.tabId, ref.partName, side.pinIndex);
    }
  };

  const jump = (which: 'a' | 'b', row: PinDiffRow) => {
    const ref = state[which];
    const side = which === 'a' ? row.a : row.b;
    if (!ref || !side) return;
    boardStore.switchTab(ref.tabId);
    boardStore.selectPinInTab(ref.tabId, ref.partName, side.pinIndex);
  };

  const copy = () => {
    if (!result) return;
    const text = compareToText(
      visibleRows,
      sideA ? shortName(sideA.tab.fileName) : 'A',
      sideB ? shortName(sideB.tab.fileName) : 'B',
      result.hasDiode,
      t,
    );
    navigator.clipboard.writeText(text).catch(err => log.ui.warn('compare copy failed:', err));
  };

  const capped = visibleRows.length > ROW_CAP;
  const rows = capped ? visibleRows.slice(0, ROW_CAP) : visibleRows;

  return (
    <div
      className="part-compare"
      data-testid="part-compare"
      data-wide={wide ? 'true' : undefined}
      ref={bodyRef}
    >
      <div className="part-compare-pickers">
        <div className="part-compare-side">
          <div className="part-compare-side-label">A</div>
          <BoardPicker which="a" />
          <PartPicker which="a" />
        </div>
        <button
          className="part-compare-swap"
          data-testid="compare-swap"
          title={t('tools.compare.swap', 'Swap the two sides')}
          onClick={() => partCompareStore.swap()}
        >⇄</button>
        <div className="part-compare-side">
          <div className="part-compare-side-label">B</div>
          <BoardPicker which="b" />
          <PartPicker which="b" />
        </div>
      </div>

      {!result && (
        <div className="part-compare-empty" data-testid="compare-empty">
          {t('tools.compare.empty', 'Pick a board and a component on each side. Right-clicking a component on the board fills both sides in with the same refdes.')}
        </div>
      )}

      {result && (
        <>
          <Summary
            result={result}
            visible={visibleRows.length}
            onCopy={copy}
          />
          <div className="part-compare-rows" data-testid="compare-rows">
            {rows.map(row => (
              <Row
                key={row.key}
                row={row}
                wide={wide}
                withDiode={result.hasDiode}
                onPick={pickRow}
                onJump={jump}
              />
            ))}
            {rows.length === 0 && (
              <div className="part-compare-empty">
                {t('tools.compare.noDifferences', 'No differences — every matched pin agrees.')}
              </div>
            )}
            {capped && (
              <div className="part-compare-note">
                {t('tools.compare.capped', 'Showing {shown} of {total} rows. Use Copy for the full list.', { shown: ROW_CAP, total: visibleRows.length })}
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}

// ── Summary strip ─────────────────────────────────────────────────────────

function Summary({
  result, visible, onCopy,
}: {
  result: CompareResult;
  visible: number;
  onCopy: () => void;
}) {
  const t = useT();
  const state = usePartCompare();
  const { alignment, counts } = result;
  const pct = (x: number) => Math.round(x * 100);

  // Each count is its own short phrase; Playwright reads them as "1 renamed".
  const bits: string[] = [];
  if (counts.differs) bits.push(t('tools.compare.bits.differ', '{n} differ', { n: counts.differs }));
  if (counts['only-a']) bits.push(t('tools.compare.bits.onlyA', '{n} only in A', { n: counts['only-a'] }));
  if (counts['only-b']) bits.push(t('tools.compare.bits.onlyB', '{n} only in B', { n: counts['only-b'] }));
  if (counts.renamed) bits.push(t('tools.compare.bits.renamed', '{n} renamed', { n: counts.renamed }));
  if (counts.similar) bits.push(t('tools.compare.bits.similar', '{n} similar', { n: counts.similar }));
  if (counts.partial) bits.push(t('tools.compare.bits.partial', '{n} partial', { n: counts.partial }));

  return (
    <div className="part-compare-summary">
      <div className="part-compare-headline" data-testid="compare-headline">
        <strong data-testid="compare-difference-count">{result.differences}</strong>
        {/* i18n: follows the bold count; keep the leading space */ t('tools.compare.differences', '{n, plural, one { difference} other { differences}}', { n: result.differences })}
        {bits.length > 0 && <span className="part-compare-bits"> · {bits.join(' · ')}</span>}
      </div>

      <div className="part-compare-align" data-testid="compare-alignment">
        {rich(t('tools.compare.matchedVia', '{matched} of {total} rows matched via {mode}', { matched: alignment.matched, total: result.rows.length, mode: slot('mode') }), {
          mode: <em>{t(MODE_LABEL[alignment.mode as ResolvedAlignMode])}</em>,
        })}
        {alignment.transform ? ` (${alignment.transform})` : ''}
        {result.candidates[0] && (
          <span className="part-compare-evidence">
            {/* i18n: how well the pairing is supported; keep the leading " · " */ t('tools.compare.evidence', ' · nets agree {nets}%, positions {positions}%', { nets: pct(result.candidates[0].netAgree), positions: pct(result.candidates[0].geomAgree) })}
          </span>
        )}
      </div>

      {alignment.ambiguous && (
        <div className="part-compare-warn" data-testid="compare-ambiguous">
          {t('tools.compare.ambiguous', 'This package is symmetric and the net names give no clue which way round it sits — the pairing is a guess. Check it, or pin an alignment mode below.')}
        </div>
      )}
      {result.sizeMismatch && (
        <div className="part-compare-warn" data-testid="compare-size-mismatch">
          {t('tools.compare.sizeMismatch', 'The two footprints are very different sizes — these are probably not the same package.')}
        </div>
      )}

      <div className="part-compare-controls">
        <label className="part-compare-check">
          <input
            type="checkbox"
            data-testid="compare-only-diffs"
            checked={state.onlyDiffs}
            onChange={e => partCompareStore.setOnlyDiffs(e.target.checked)}
          />
          {/* i18n: checkbox: list only the rows that differ */ t('tools.compare.onlyDiffs', 'only differences')}
        </label>
        <select
          className="part-compare-mode"
          data-testid="compare-mode"
          value={state.mode}
          onChange={e => partCompareStore.setMode(e.target.value as AlignMode)}
          title={t('tools.compare.modeTitle', 'How pins are paired up. Auto ranks every strategy by how well it explains the nets and the pad positions.')}
        >
          {(['auto', 'name', 'number', 'order', 'geometry'] as AlignMode[]).map(m => {
            const cand = result.candidates.find(c => c.mode === m);
            const unavailable = m !== 'auto' && !cand;
            return (
              <option key={m} value={m} disabled={unavailable}>
                {t(MODE_LABEL[m])}{unavailable ? /* i18n: appended to an alignment mode that cannot be used on this pair; n/a = not available */ t('tools.compare.modeUnavailable', ' (n/a)') : ''}
              </option>
            );
          })}
        </select>
        <button
          className={`part-compare-hl${state.highlight ? ' on' : ''}`}
          data-testid="compare-highlight"
          aria-pressed={state.highlight}
          onClick={() => partCompareStore.toggleHighlight()}
          title={t('tools.compare.highlightTitle', 'Outline this component on the board and mark every pin that is not a plain match — red where the boards disagree, amber where the net is the same one named differently.')}
        >
          {state.highlight ? '◉' : '○'} {t('tools.compare.highlight', 'Highlight on board')}
        </button>
        <button className="part-compare-copy" data-testid="compare-copy" onClick={onCopy}>
          {/* i18n: button: copy the listed rows; {n} is how many */ t('tools.compare.copy', 'Copy {n}', { n: visible })}
        </button>
      </div>
    </div>
  );
}

// ── One pin row ───────────────────────────────────────────────────────────

function Row({
  row, wide, withDiode, onPick, onJump,
}: {
  row: PinDiffRow;
  wide: boolean;
  withDiode: boolean;
  onPick: (r: PinDiffRow) => void;
  onJump: (which: 'a' | 'b', r: PinDiffRow) => void;
}) {
  const t = useT();
  const net = (which: 'a' | 'b') => {
    const s = which === 'a' ? row.a : row.b;
    if (s == null) return <span className="pc-net-text pc-absent">—</span>;
    return <NetName text={s.rawNet} match={row.nameMatch} side={which} />;
  };

  const badge = (
    <span
      className={`part-compare-badge s-${row.status}`}
      title={badgeTitle(row, t)}
      data-status={row.status}
    >
      {statusSymbol(row.status)}
    </span>
  );

  const diode = (s: PinDiffRow['a']) => (s?.diode ? formatDiode(s.diode) : '');

  return (
    <div
      className={`part-compare-row s-${row.status}${row.diodeDiffers ? ' diode-differs' : ''}`}
      data-testid="compare-row"
      data-status={row.status}
      onClick={() => onPick(row)}
    >
      {wide ? (
        <>
          <span className="pc-pin">{row.a?.label ?? ''}</span>
          <span className="pc-net" onDoubleClick={() => onJump('a', row)}>{net('a')}</span>
          {badge}
          <span className="pc-net" onDoubleClick={() => onJump('b', row)}>{net('b')}</span>
          <span className="pc-pin">{row.b?.label ?? ''}</span>
          {withDiode && (
            <span className="pc-diode">{diode(row.a)}{diode(row.a) || diode(row.b) ? ' / ' : ''}{diode(row.b)}</span>
          )}
        </>
      ) : (
        <>
          <span className="pc-pin">{row.a?.label ?? row.b?.label ?? ''}</span>
          <span className="pc-stack">
            <span className="pc-line" onDoubleClick={() => onJump('a', row)}>
              <span className="pc-tag">A</span>{net('a')}
              {withDiode && diode(row.a) && <span className="pc-diode">{diode(row.a)}</span>}
            </span>
            <span className="pc-line" onDoubleClick={() => onJump('b', row)}>
              <span className="pc-tag">B</span>{net('b')}
              {withDiode && diode(row.b) && <span className="pc-diode">{diode(row.b)}</span>}
            </span>
          </span>
          {badge}
        </>
      )}
    </div>
  );
}
