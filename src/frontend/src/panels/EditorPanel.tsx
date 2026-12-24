/**
 * Edit — the rail destination for editing a board: rename parts and nets,
 * fill in values and notes, reassign a pin's net, move, rotate, add and
 * delete parts, undo, and save the result as a KiCad board.
 *
 * Every change goes through `boardEditStore` (the op log over the parsed
 * file); this panel only reads the selection and writes ops. The board is
 * still selected by clicking it as everywhere else — the panel edits what is
 * selected. Tools that take the board's clicks (Move, Add part) are explicit
 * and say so on the board panel's cursor.
 */
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import {
  IconPointer, IconArrowsMove, IconSquarePlus, IconArrowBackUp, IconArrowForwardUp, IconDownload,
  IconRotateClockwise, IconRotate, IconFlipVertical, IconCopy, IconTrash, IconInbox, IconUser, IconRobot,
} from '@tabler/icons-react';
import { PRESETS } from '../editor/part-presets';
import type { NewPin } from '../editor/board-edit';
import { fmtDateTime } from '../i18n';
import { useBoardStore } from '../hooks/useBoardStore';
import { boardStore } from '../store/board-store';
import { boardEditStore, TURN_STEPS } from '../store/board-edit-store';
import { downloadEdited, uploadEdited } from '../store/board-edit-save';
import { openLibraryFileById } from '../store/file-actions';
import { isMac } from '../store/keyboard-shortcuts';
import { useT, useLanguage } from '../i18n/react';
import type { Part } from '../parsers/types';
import { ensureEditKeys, normDeg, type EditOp } from '../editor/board-edit';
import { hasHttpBackend } from '../store/build-mode';

const subscribe = (cb: () => void) => boardEditStore.subscribe(cb);
const snap = () => boardEditStore.snapshot;
function useEditStore() { return useSyncExternalStore(subscribe, snap); }

/** A text field that commits on Enter or blur, and reverts on Escape.
 *
 *  A suggestion is taken only when the user went to it (arrow keys or a
 *  click): Tab and Enter commit what was typed. Give every field a `key` of
 *  the part (and pin) it edits — then a half-typed text can only ever go to
 *  the thing it was typed for, also when the selection changes under it. */
function CommitField({ value, onCommit, placeholder, testId, mono, suggest }: {
  value: string; onCommit: (v: string) => void; placeholder?: string; testId?: string; mono?: boolean;
  suggest?: (q: string) => { name: string; pins: number }[];
}) {
  const [text, setText] = useState(value);
  const [open, setOpen] = useState(false);
  const [hi, setHi] = useState(0);
  const [navigated, setNavigated] = useState(false);
  const focused = useRef(false);
  /** Enter already committed, or Escape gave up: the blur that follows does nothing. */
  const committed = useRef(false);
  // A new value from the store replaces the text unless the user is typing.
  const [shown, setShown] = useState(value);
  if (shown !== value && !focused.current) { setShown(value); setText(value); }
  // Taken away while typing (another part was selected from elsewhere): what
  // was typed still goes to its own part.
  const last = useRef({ text, value, onCommit });
  useEffect(() => { last.current = { text, value, onCommit }; });
  useEffect(() => () => {
    const l = last.current;
    if (focused.current && !committed.current && l.text.trim() !== l.value) queueMicrotask(() => l.onCommit(l.text.trim()));
  }, []);
  const rows = useMemo(() => (open && suggest ? suggest(text) : []), [open, suggest, text]);
  const commit = (v: string) => {
    setOpen(false);
    if (v.trim() !== value) onCommit(v.trim());
  };
  return (
    <span className="ed-field-wrap">
      <input
        className={`ed-input${mono ? ' mono' : ''}`}
        data-testid={testId}
        value={text}
        placeholder={placeholder}
        spellCheck={false}
        onFocus={() => { focused.current = true; committed.current = false; setOpen(true); setHi(0); setNavigated(false); }}
        onBlur={() => { focused.current = false; setTimeout(() => setOpen(false), 120); if (!committed.current && text.trim() !== value) commit(text); }}
        onChange={e => { committed.current = false; setText(e.target.value); setOpen(true); setHi(0); setNavigated(false); }}
        onKeyDown={e => {
          if (e.key === 'ArrowDown' && rows.length) { e.preventDefault(); setHi(h => (navigated ? Math.min(rows.length - 1, h + 1) : 0)); setNavigated(true); }
          else if (e.key === 'ArrowUp' && rows.length) { e.preventDefault(); setHi(h => Math.max(0, h - 1)); setNavigated(true); }
          else if (e.key === 'Enter') {
            e.preventDefault();
            const v = navigated && open && rows[hi] ? rows[hi].name : text;
            setText(v);
            commit(v);
            committed.current = true;
            (e.target as HTMLInputElement).blur();
          } else if (e.key === 'Tab' && navigated && open && rows[hi]) {
            setText(rows[hi].name);
            commit(rows[hi].name);
            committed.current = true;
          } else if (e.key === 'Escape') { e.stopPropagation(); committed.current = true; setText(value); setOpen(false); (e.target as HTMLInputElement).blur(); }
        }}
      />
      {rows.length > 0 && (
        <div className="ed-suggest" data-testid={testId ? `${testId}-suggest` : undefined}>
          {rows.map((r, i) => (
            <button key={r.name} className={`ed-suggest-row${navigated && i === hi ? ' on' : ''}`} translate="no"
              onMouseDown={e => { e.preventDefault(); setText(r.name); commit(r.name); committed.current = true; }}>
              <span className="mono">{r.name}</span><span className="ed-suggest-n">{r.pins}</span>
            </button>
          ))}
        </div>
      )}
    </span>
  );
}


/** The new part's pads at their real proportions, pin 1 marked. */
/** The new part as it will land: its pads, turned. */
function FootprintPreview({ pins, turn }: { pins: NewPin[]; turn: number }) {
  const t = useT();
  if (!pins.length) return null;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const p of pins) {
    const w = (p.w ?? 20) / 2, h = (p.h ?? 20) / 2;
    minX = Math.min(minX, p.dx - w); maxX = Math.max(maxX, p.dx + w);
    minY = Math.min(minY, p.dy - h); maxY = Math.max(maxY, p.dy + h);
  }
  const box = [[minX, minY], [maxX, minY], [maxX, maxY], [minX, maxY]].map(([x, y]) => ({ x, y }));
  const r = -turn * Math.PI / 180, c = Math.cos(r), sn = Math.sin(r);
  const around = box.map(q => ({ x: q.x * c - q.y * sn, y: q.x * sn + q.y * c }));
  const x0 = Math.min(...around.map(q => q.x)), x1 = Math.max(...around.map(q => q.x)), y0 = Math.min(...around.map(q => q.y)), y1 = Math.max(...around.map(q => q.y));
  const pad = Math.max(x1 - x0, y1 - y0) * 0.08 + 4;
  const vb = `${x0 - pad} ${y0 - pad} ${x1 - x0 + 2 * pad} ${y1 - y0 + 2 * pad}`;
  const showNumbers = pins.length <= 64;
  const fs = Math.max(4, Math.min(...pins.map(p => Math.min(p.w ?? 20, p.h ?? 20))) * 0.55);
  return (
    <div className="ed-preview" data-testid="edit-place-preview">
      <svg viewBox={vb} preserveAspectRatio="xMidYMid meet">
        <g transform={turn ? `rotate(${-turn})` : undefined} data-turn={turn}>
        <rect x={minX} y={minY} width={maxX - minX} height={maxY - minY} className="ed-preview-body" />
        {pins.map((p, i) => {
          const w = p.w ?? 20, h = p.h ?? 20;
          const cls = i === 0 ? 'ed-preview-pad one' : 'ed-preview-pad';
          return (
            <g key={i}>
              {p.shape === 'round'
                ? <circle cx={p.dx} cy={p.dy} r={Math.min(w, h) / 2} className={cls} />
                : <rect x={p.dx - w / 2} y={p.dy - h / 2} width={w} height={h} className={cls} transform={p.angle ? `rotate(${p.angle} ${p.dx} ${p.dy})` : undefined} />}
              {showNumbers && <text x={p.dx} y={p.dy} fontSize={fs} transform={turn ? `rotate(${turn} ${p.dx} ${p.dy})` : undefined} className="ed-preview-num" textAnchor="middle" dominantBaseline="central">{p.number}</text>}
            </g>
          );
        })}
        </g>
      </svg>
      <div className="ed-dim">{t('edit.place.size', '{n, plural, one {# pin} other {# pins}} · {w} × {h} mil', { n: pins.length, w: Math.round(maxX - minX), h: Math.round(maxY - minY) })}</div>
    </div>
  );
}

function NumField({ value, onChange, testId, min = 0, step = 1 }: { value: number; onChange: (v: number) => void; testId?: string; min?: number; step?: number }) {
  return <input className="ed-input" type="number" min={min} step={step} data-testid={testId} value={value}
    onChange={e => { const v = Number(e.target.value); if (isFinite(v)) onChange(Math.max(min, v)); }} />;
}

export function EditorPanel({ visible }: { visible: boolean }) {
  const t = useT();
  const lang = useLanguage();
  useEditStore();
  const { board, selection, activeTabId } = useBoardStore();
  const tool = boardEditStore.tool;
  const hist = boardEditStore.history();
  const raw = boardStore.rawBoard;
  if (raw) ensureEditKeys(raw);
  const partIndex = selection.partIndex;
  const rawPart: Part | null = raw && partIndex !== null ? raw.parts[partIndex] ?? null : null;
  const [view, setView] = useState<'edit' | 'log'>('edit');
  const [error, setError] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<null | 'discard'>(null);
  const [pinFilter, setPinFilter] = useState('');
  const [bulk, setBulk] = useState('');
  const [bulkKind, setBulkKind] = useState<'part' | 'net'>('part');
  const [mergeNet, setMergeNet] = useState(false);
  const [saving, setSaving] = useState(false);

  const run = useCallback((f: () => void) => {
    try { f(); setError(null); } catch (e) { setError((e as Error).message); }
  }, []);

  const suggestNets = useCallback((q: string) => boardEditStore.suggestNets(q, 10), []);

  if (!visible) return null;

  const key = rawPart?.editKey;
  const pins = rawPart?.pins ?? [];
  // Some parts carry one pin number several times: then the place counts.
  const pinRef = (number: string, i: number) => (number && pins.filter(p => p.number === number).length === 1 ? number : `#${i + 1}`);
  const lf = pinFilter.trim().toLowerCase();
  const shownPins = pins
    .map((p, i) => ({ p, i }))
    .filter(({ p, i }) => !lf || p.number.toLowerCase().includes(lf) || (p.name ?? '').toLowerCase().includes(lf) || p.net.toLowerCase().includes(lf) || i === selection.pinIndex)
    .slice(0, 300);
  const net = selection.highlightedNet;
  const netPins = net && raw ? raw.nets.get(net)?.pinIndices.length ?? 0 : 0;
  const draft = boardEditStore.draft;
  const spec = draft.spec;
  const save = boardEditStore.saveState();
  // The board's own words for its sides: on some files the user's Top is the file's bottom.
  const swap = boardEditStore.userTop() === 'bottom';
  const other = (x: 'top' | 'bottom') => (x === 'top' ? 'bottom' as const : 'top' as const);
  const toUser = (x: 'top' | 'bottom') => (swap ? other(x) : x), toRaw = toUser;

  const doDownload = () => {
    setSaving(true);
    // One frame for the button to show it, then the write and the read-back.
    setTimeout(() => { run(() => downloadEdited()); setSaving(false); }, 30);
  };
  const doIncoming = () => {
    setSaving(true);
    setTimeout(() => {
      void uploadEdited()
        .then(({ file, note, ok }) => {
          const msg = file.status === 'exists'
            ? t('edit.toast.exists', 'The library already has exactly this file: {path}.', { path: file.path })
            : t('edit.toast.uploaded', 'Saved to the library as {path}.', { path: file.path });
          boardStore.addToast(msg + note, ok ? 'info' : 'error', file.id != null ? { label: t('edit.toast.open', 'Open'), run: () => { void openLibraryFileById(file.id!); } } : undefined, 12000);
        })
        .catch(e => boardStore.addToast(t('edit.toast.uploadFailed', 'Could not save to the library: {error}', { error: String(e?.message ?? e) })))
        .finally(() => setSaving(false));
    }, 30);
  };

  const applyBulk = () => run(() => {
    const ops: EditOp[] = [];
    const bad: string[] = [];
    for (const line of bulk.split('\n')) {
      const m = line.trim().split(/[\s,;=→]+/).filter(Boolean);
      if (m.length < 2) continue;
      if (bulkKind === 'part') {
        const part = boardEditStore.findPart(m[0]);
        if (part) ops.push({ op: 'renamePart', part: part.editKey!, to: m[1] });
        else bad.push(t('edit.bulk.unknown', '{part}: no such part', { part: m[0] }));
      }
      else ops.push({ op: 'renameNet' as const, from: m[0], to: m[1] });
    }
    if (!ops.length) throw new Error(bad.length ? bad.slice(0, 5).join('\n') : t('edit.bulk.none', 'No "old new" pairs found'));
    const r = boardEditStore.apply(ops);
    const refused = [...bad, ...r.errors.map(e => e.error)];
    setError(refused.length ? refused.slice(0, 6).join('\n') : null);
    boardStore.addToast(t('edit.bulk.done', 'Applied {n} of {total} renames', { n: r.applied, total: ops.length + bad.length }), 'info');
  });

  const step = boardEditStore.step;
  const toolHint = tool === 'move'
    ? t('edit.hint.move', 'Drag a part on the board to move it. Esc returns to Select.')
    : tool === 'carry'
      ? t('edit.hint.carry', 'The part is on the pointer. Click to put it down, Esc to leave it where it was.')
      : tool === 'place'
        ? t('edit.hint.place', 'Click on the board to place it; the next one is ready at once. R turns it, Esc stops.')
        : t('edit.hint.select', 'Click a part, pin or net to edit it here. Right-click the board to add, turn, move or delete.');

  const stepSelect = (
    <select className="ed-input ed-step" data-testid="edit-turn-step" value={step} title={t('edit.part.step', 'How far one press of the turn buttons and of R goes')} onChange={e => boardEditStore.setStep(Number(e.target.value))}>
      {TURN_STEPS.map(a => <option key={a} value={a}>{a}°</option>)}
    </select>
  );
  const readAngle = (v: string): number => {
    const a = Number(v.replace('°', '').replace(',', '.').trim());
    if (!v.trim() || !isFinite(a)) throw new Error(t('edit.part.angleBad', 'Type an angle in degrees'));
    return a;
  };

  const groups = [...new Set(PRESETS.map(p => p.group))];

  return (
    <div className="ed-panel" data-testid="editor-panel">
      <div className="ed-strip">
        <div className="ed-tools" role="radiogroup" aria-label={t('edit.tools', 'Board tool')}>
          {([
            ['select', IconPointer, t('edit.tool.select', 'Select')],
            ['move', IconArrowsMove, t('edit.tool.move', 'Move')],
            ['place', IconSquarePlus, t('edit.tool.add', 'Add part')],
          ] as const).map(([id, Ic, label]) => (
            <button key={id} className={`ed-tool${tool === id || (id === 'move' && tool === 'carry') ? ' on' : ''}`} data-testid={`edit-tool-${id}`}
              role="radio" aria-checked={tool === id} disabled={!board} onClick={() => boardEditStore.setTool(id)}>
              <Ic size={15} /><span>{label}</span>
            </button>
          ))}
        </div>
        <div className="ed-hint">{toolHint}</div>
        <div className="ed-undo">
          <button className="ed-icon-btn" data-testid="edit-undo" disabled={!hist.ops.length} title={t('edit.undo', 'Undo (⌘Z)')} onClick={() => run(() => boardEditStore.undo())}><IconArrowBackUp size={15} /></button>
          <button className="ed-icon-btn" data-testid="edit-redo" disabled={!hist.redo.length} title={t('edit.redo', 'Redo (⇧⌘Z)')} onClick={() => run(() => boardEditStore.redo())}><IconArrowForwardUp size={15} /></button>
          <div className="ed-views">
            <button className={`ed-view${view === 'edit' ? ' on' : ''}`} data-testid="edit-view-edit" onClick={() => setView('edit')}>{t('edit.view.edit', 'Edit')}</button>
            <button className={`ed-view${view === 'log' ? ' on' : ''}`} data-testid="edit-view-log" onClick={() => setView('log')}>
              {t('edit.view.log', 'Log')} <span className="ed-count" data-testid="edit-count">{hist.ops.length}</span>
            </button>
          </div>
        </div>
        {error && <div className="ed-error" data-testid="edit-error">{error}</div>}
      </div>

      {view === 'log' ? (
        <div className="ed-scroll" data-testid="edit-log">
          {hist.ops.length + hist.redo.length === 0 && <div className="ed-empty">{t('edit.log.empty', 'No edits yet. Every change to this board is listed here, by you or by an agent.')}</div>}
          <ol className="ed-log">
            {hist.redo.slice().reverse().map((op, i) => (
              <li key={`r${i}`} className="ed-log-row undone">
                <span className="ed-log-n" />
                <span className="ed-log-text">{boardEditStore.describe(op)}</span>
                <span className="ed-log-meta">{t('edit.log.undone', 'undone')}</span>
              </li>
            ))}
            {hist.ops.map((op, i) => ({ op, i })).reverse().slice(0, 2000).map(({ op, i }) => (
              <li key={op.id ?? `o${i}`} className={`ed-log-row${op.held ? ' held' : ''}`} data-by={op.by ?? 'user'} title={op.held}>
                <span className="ed-log-n">{i + 1}</span>
                <span className="ed-log-text">{boardEditStore.describe(op)}</span>
                <span className="ed-log-meta">
                  <span title={op.by === 'mcp' ? t('edit.log.byAgent', 'by an agent over MCP') : t('edit.log.byYou', 'by you')}>
                    {op.by === 'mcp' ? <IconRobot size={12} /> : <IconUser size={12} />} {op.by === 'mcp' ? t('edit.log.agent', 'agent') : t('edit.log.you', 'you')}
                  </span>
                  {op.held && <span className="ed-log-held">{t('edit.log.held', 'not applied')}</span>}
                  <span>{new Date(op.at).toDateString() === new Date().toDateString() ? new Date(op.at).toLocaleTimeString(lang, { hour: '2-digit', minute: '2-digit', second: '2-digit' }) : fmtDateTime(op.at, lang)}</span>
                  <button className="ed-log-undo" data-testid={`edit-log-undo-${i}`} onClick={() => run(() => boardEditStore.undoTo(i))}
                    title={t('edit.log.undoToHere', 'Undo this edit and every edit after it')}>{t('edit.log.undoBtn', 'Undo to here')}</button>
                </span>
              </li>
            ))}
          </ol>
          {hist.ops.length > 2000 && <div className="ed-dim">{t('edit.log.more', 'and {n} older edits', { n: hist.ops.length - 2000 })}</div>}
          {hist.ops.length > 0 && (confirm === 'discard'
            ? (
              <div className="ed-confirm" data-testid="edit-confirm">
                <span>{t('edit.discardQ', 'Throw away all {n} edits?', { n: hist.ops.length })}</span>
                <button onClick={() => { setConfirm(null); run(() => boardEditStore.discardAll()); }}>{t('edit.discard', 'Discard')}</button>
                <button onClick={() => setConfirm(null)}>{t('edit.cancel', 'Cancel')}</button>
              </div>
            )
            : <button className="ed-btn subtle ed-discard" data-testid="edit-discard" onClick={() => setConfirm('discard')}>{t('edit.discardAll', 'Discard all edits')}</button>)}
        </div>
      ) : (
      <div className="ed-scroll">
        {!board && <div className="ed-empty">{t('edit.empty', 'Open a board to edit it.')}</div>}

        {board && tool === 'place' && (
          <section className="ed-sec" data-testid="edit-place">
            <h4>{t('edit.place.title', 'New part')}</h4>
            <div className="ed-grid">
              <label>{t('edit.place.preset', 'Preset')}</label>
              <select className="ed-input" data-testid="edit-place-preset" value={draft.presetId} onChange={e => boardEditStore.usePreset(e.target.value)}>
                {!draft.presetId && <option value="">{draft.copy ? t('edit.chip.copy', 'copy of {part}', { part: draft.copy.of }) : t('edit.place.custom', 'Custom')}</option>}
                {groups.map(g => (
                  <optgroup key={g} label={g}>
                    {PRESETS.filter(p => p.group === g).map(p => <option key={p.id} value={p.id}>{p.label}</option>)}
                  </optgroup>
                ))}
              </select>
              <label>{t('edit.place.name', 'Refdes')}</label>
              <input className="ed-input mono" data-testid="edit-place-name" value={draft.name} placeholder="C9001" onChange={e => boardEditStore.setDraft({ name: e.target.value })} />
              {!draft.copy && <>
              <label>{t('edit.place.layout', 'Layout')}</label>
              <select className="ed-input" data-testid="edit-place-layout" value={spec.layout} onChange={e => boardEditStore.setDraftSpec({ layout: e.target.value as typeof spec.layout })}>
                <option value="row">{t('edit.place.row', 'One row')}</option>
                <option value="dual">{t('edit.place.dual', 'Two rows (SOIC)')}</option>
                <option value="sot23">{t('edit.place.sot', 'SOT (pins on two sides)')}</option>
                <option value="quad">{t('edit.place.quad', 'Four sides (QFN)')}</option>
                <option value="grid">{t('edit.place.grid', 'Grid (BGA)')}</option>
              </select>
              {spec.layout === 'grid' ? (
                <>
                  <label>{t('edit.place.rowsCols', 'Rows × columns')}</label>
                  <span className="ed-pair">
                    <NumField min={1} testId="edit-place-rows" value={spec.rows ?? 10} onChange={v => boardEditStore.setDraftSpec({ rows: Math.round(v) })} />
                    <NumField min={1} testId="edit-place-cols" value={spec.cols ?? 10} onChange={v => boardEditStore.setDraftSpec({ cols: Math.round(v) })} />
                  </span>
                  <label>{t('edit.place.hole', 'Empty centre')}</label>
                  <NumField min={0} testId="edit-place-hole" value={spec.hole ?? 0} onChange={v => boardEditStore.setDraftSpec({ hole: Math.round(v) })} />
                </>
              ) : (
                <>
                  <label>{t('edit.place.pins', 'Pins')}</label>
                  <NumField min={1} testId="edit-place-count" value={spec.count} onChange={v => boardEditStore.setDraftSpec({ count: Math.round(v) })} />
                </>
              )}
              <label>{t('edit.place.pitch', 'Pitch, mil')}</label>
              <NumField min={1} step={0.1} testId="edit-place-pitch" value={spec.pitch} onChange={v => boardEditStore.setDraftSpec({ pitch: v })} />
              {(spec.layout === 'dual' || spec.layout === 'sot23' || spec.layout === 'quad') && (
                <>
                  <label>{t('edit.place.span', 'Row spacing, mil')}</label>
                  <NumField min={0} testId="edit-place-span" value={spec.span ?? 0} onChange={v => boardEditStore.setDraftSpec({ span: v })} />
                </>
              )}
              <label>{spec.layout === 'grid' ? t('edit.place.ball', 'Ball, mil') : t('edit.place.pad', 'Pad, mil')}</label>
              {spec.layout === 'grid'
                ? <NumField min={1} value={spec.padW} onChange={v => boardEditStore.setDraftSpec({ padW: v, padH: v })} />
                : (
                  <span className="ed-pair">
                    <NumField min={1} value={spec.padW} onChange={v => boardEditStore.setDraftSpec({ padW: v })} />
                    <NumField min={1} value={spec.padH} onChange={v => boardEditStore.setDraftSpec({ padH: v })} />
                  </span>
                )}
              </>}
              <label>{t('edit.place.side', 'Side')}</label>
              <select className="ed-input" data-testid="edit-place-side" value={draft.side === 'shown' ? 'shown' : toUser(draft.side)}
                onChange={e => boardEditStore.setDraft({ side: e.target.value === 'shown' ? 'shown' : toRaw(e.target.value as 'top' | 'bottom') })}>
                <option value="shown">{t('edit.side.shown', 'The side shown')}</option>
                <option value="top">{t('edit.side.top', 'Top')}</option>
                <option value="bottom">{t('edit.side.bottom', 'Bottom')}</option>
              </select>
              <label>{t('edit.part.rotation', 'Rotation')}</label>
              <span className="ed-pair ed-rot">
                <CommitField key={`draft:${draft.rotation}`} testId="edit-place-rotation" value={String(draft.rotation)} onCommit={v => run(() => boardEditStore.setDraft({ rotation: normDeg(readAngle(v)) }))} />
                <span className="ed-dim">°</span>
                <button className="ed-icon-btn" data-testid="edit-place-rotate-ccw" title={t('edit.place.ccw', 'Turn it left by {step}° (R)', { step })} onClick={() => boardEditStore.turnDraft(step)}><IconRotate size={15} /></button>
                <button className="ed-icon-btn" data-testid="edit-place-rotate" title={t('edit.place.cw', 'Turn it right by {step}° (Shift+R)', { step })} onClick={() => boardEditStore.turnDraft(-step)}><IconRotateClockwise size={15} /></button>
                {stepSelect}
              </span>
              <label>{t('edit.field.value', 'Value')}</label>
              <input className="ed-input" value={draft.value} onChange={e => boardEditStore.setDraft({ value: e.target.value })} />
              <label>{t('edit.field.package', 'Package')}</label>
              <input className="ed-input" value={draft.package} onChange={e => boardEditStore.setDraft({ package: e.target.value })} />
            </div>
            <FootprintPreview pins={boardEditStore.draftPins()} turn={draft.rotation} />
          </section>
        )}

        {board && rawPart && key && (
          <section className="ed-sec" data-testid="edit-part">
            <h4>{t('edit.part.title', 'Part')} <span className="ed-dim" translate="no">{key}</span></h4>
            <div className="ed-grid">
              <label>{t('edit.place.name', 'Refdes')}</label>
              <CommitField key={`${key}:name`} mono testId="edit-part-name" value={rawPart.name} onCommit={v => run(() => boardEditStore.applyOne({ op: 'renamePart', part: key, to: v }))} />
              {(['value', 'package', 'description', 'note'] as const).map(f => (
                <FieldRow key={`${key}:${f}`} label={f === 'value' ? t('edit.field.value', 'Value') : f === 'package' ? t('edit.field.package', 'Package') : f === 'description' ? t('edit.field.description', 'Description') : t('edit.field.note', 'Note')}
                  testId={`edit-part-${f}`} value={(rawPart.meta?.[f] as string | undefined) ?? ''}
                  onCommit={v => run(() => boardEditStore.applyOne({ op: 'setPartMeta', part: key, [f]: v || null }))} />
              ))}
              <label>{t('edit.place.side', 'Side')}</label>
              <span className="ed-pair">
                <select className="ed-input" data-testid="edit-part-side" value={toUser(rawPart.side === 'bottom' ? 'bottom' : 'top')}
                  title={t('edit.part.sideHint', 'Only corrects which side the part is listed on; its pads stay as drawn')}
                  onChange={e => run(() => boardEditStore.applyOne({ op: 'setPartSide', part: key, side: toRaw(e.target.value as 'top' | 'bottom') }))}>
                  <option value="top">{t('edit.side.top', 'Top')}</option>
                  <option value="bottom">{t('edit.side.bottom', 'Bottom')}</option>
                </select>
                <button className="ed-icon-btn" data-testid="edit-part-flip" title={t('edit.part.flip', 'Flip to the other side, pads mirrored (F)')} onClick={() => partIndex != null && run(() => boardEditStore.flip(partIndex))}><IconFlipVertical size={15} /></button>
                <button className="ed-icon-btn" data-testid="edit-part-duplicate" title={isMac ? t('edit.part.duplicateMac', 'Duplicate (⌘D)') : t('edit.part.duplicate', 'Duplicate (Ctrl+D)')} onClick={() => partIndex != null && run(() => boardEditStore.duplicate(partIndex))}><IconCopy size={15} /></button>
                <button className="ed-icon-btn danger" data-testid="edit-part-delete" title={t('edit.part.delete', 'Delete part (Del)')} onClick={() => partIndex != null && run(() => boardEditStore.remove(partIndex))}><IconTrash size={15} /></button>
              </span>
              <label>{t('edit.part.rotation', 'Rotation')}</label>
              <span className="ed-pair ed-rot">
                <CommitField key={`${key}:angle`} testId="edit-part-angle" value={String(partIndex != null ? boardEditStore.shownAngle(partIndex) : 0)}
                  onCommit={v => run(() => { if (partIndex != null) boardEditStore.setAngle(partIndex, readAngle(v)); })} />
                <span className="ed-dim">°</span>
                <button className="ed-icon-btn" data-testid="edit-part-rotate-ccw" title={t('edit.part.ccw', 'Turn left by {step}° (R)', { step })} onClick={() => partIndex != null && run(() => boardEditStore.turnOnScreen(partIndex, step))}><IconRotate size={15} /></button>
                <button className="ed-icon-btn" data-testid="edit-part-rotate" title={t('edit.part.cw', 'Turn right by {step}° (Shift+R)', { step })} onClick={() => partIndex != null && run(() => boardEditStore.turnOnScreen(partIndex, -step))}><IconRotateClockwise size={15} /></button>
                {stepSelect}
              </span>
            </div>
            <div className="ed-pins-head">
              <span>{t('edit.pins', '{n, plural, one {# pin} other {# pins}}', { n: pins.length })}</span>
              {pins.length > 12 && <input className="ed-input ed-pin-filter" data-testid="edit-pin-filter" placeholder={t('edit.pins.filter', 'Filter pins')} value={pinFilter} onChange={e => setPinFilter(e.target.value)} />}
            </div>
            <table className="ed-pins" data-testid="edit-pins">
              <thead><tr><th>#</th><th>{t('edit.pins.name', 'Name')}</th><th>{t('edit.pins.net', 'Net')}</th></tr></thead>
              <tbody>
                {shownPins.map(({ p, i }) => (
                  <tr key={i} className={i === selection.pinIndex ? 'on' : ''} data-pin={p.number}>
                    <td className="mono" translate="no">
                      <button className="ed-pin-btn" onClick={() => activeTabId !== null && partIndex !== null && boardStore.selectPin(partIndex, i)}>{p.number}</button>
                    </td>
                    <td><CommitField key={`${key}:${i}:n`} mono value={p.name ?? ''} onCommit={v => run(() => boardEditStore.applyOne({ op: 'setPinName', part: key, pin: pinRef(p.number, i), name: v }))} /></td>
                    <td><CommitField key={`${key}:${i}:net`} mono testId={`edit-pin-net-${p.number}`} value={p.net} suggest={suggestNets}
                      onCommit={v => run(() => boardEditStore.applyOne({ op: 'setPinNet', part: key, pin: pinRef(p.number, i), net: v }))} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
            {shownPins.length < pins.length && !lf && <div className="ed-dim">{t('edit.pins.more', 'Showing {n} — filter to find the rest', { n: shownPins.length })}</div>}
          </section>
        )}

        {board && net && (
          <section className="ed-sec" data-testid="edit-net">
            <h4>{t('edit.net.title', 'Net')} <span className="ed-dim">{t('edit.pins', '{n, plural, one {# pin} other {# pins}}', { n: netPins })}</span></h4>
            <div className="ed-grid">
              <label>{t('edit.pins.name', 'Name')}</label>
              <CommitField key={`net:${net}`} mono testId="edit-net-name" value={net} suggest={mergeNet ? suggestNets : undefined}
                onCommit={v => run(() => boardEditStore.applyOne({ op: 'renameNet', from: net, to: v, merge: mergeNet }))} />
              <label />
              <label className="ed-check"><input type="checkbox" checked={mergeNet} onChange={e => setMergeNet(e.target.checked)} /> {t('edit.net.merge', 'Merge into an existing net')}</label>
            </div>
          </section>
        )}

        {board && !rawPart && !net && tool !== 'place' && (
          <div className="ed-empty">{t('edit.pick', 'Click a part or a pin on the board to edit it.')}</div>
        )}

        {board && tool !== 'place' && (
          <section className="ed-sec">
            <h4>{t('edit.bulk.title', 'Rename many')}</h4>
            <div className="ed-row">
              <label className="ed-check"><input type="radio" checked={bulkKind === 'part'} onChange={() => setBulkKind('part')} /> {t('edit.bulk.parts', 'Parts')}</label>
              <label className="ed-check"><input type="radio" checked={bulkKind === 'net'} onChange={() => setBulkKind('net')} /> {t('edit.bulk.nets', 'Nets')}</label>
            </div>
            <textarea className="ed-input ed-bulk mono" data-testid="edit-bulk" rows={4} value={bulk} placeholder={'N15900 IC1002\nNet1115 SOC_TDI'} onChange={e => setBulk(e.target.value)} />
            <button className="ed-btn" data-testid="edit-bulk-apply" disabled={!bulk.trim()} onClick={applyBulk}>{t('edit.bulk.apply', 'Apply renames')}</button>
          </section>
        )}
      </div>
      )}

      {board && (
        <div className="ed-save" data-testid="edit-save">
          <div className={`ed-save-state${save.kept ? '' : ' bad'}`} data-testid="edit-save-state">
            {!save.kept && hist.ops.length > 0
              ? t('edit.save.notKept', 'This browser cannot keep your edits. Save them to a file before you close the page.')
              : hist.ops.length === 0 && !save.saved
                ? t('edit.save.none2', 'No edits yet. Each one is kept in this browser as you make it; a file is written when you press a button below.')
                : save.diverged
                  ? t('edit.save.diverged', 'The edits differ from the last saved file. They are kept in this browser only.')
                  : save.unsaved > 0
                    ? t('edit.save.unsaved', '{n, plural, one {# edit} other {# edits}} not in a file yet, kept in this browser only.', { n: save.unsaved })
                    : t('edit.save.done', 'Every edit is in the last saved file.')}
          </div>
          {save.saved && (
            <div className="ed-dim ed-save-last" title={save.saved.file} translate="no">
              {save.saved.where === 'library'
                ? t('edit.save.lastLibrary', '{time} · {file} (library)', { time: fmtDateTime(save.saved.at, lang), file: save.saved.file })
                : t('edit.save.lastDownload', '{time} · {file} (downloaded)', { time: fmtDateTime(save.saved.at, lang), file: save.saved.file })}
            </div>
          )}
          {save.held > 0 && <div className="ed-dim">{t('edit.save.held', '{n, plural, one {# edit does} other {# edits do}} not fit this board and are not in the file, see the Log.', { n: save.held })}</div>}
          <div className="ed-row">
            <button className="ed-btn primary" data-testid="edit-export" disabled={!hist.ops.length || saving} onClick={doDownload}
              title={t('edit.save.kicadTip', 'A new KiCad file with the edited board and all its copper layers. The original stays as it is.')}>
              <IconDownload size={14} /> {t('edit.save.download', 'Download')}
            </button>
            {hasHttpBackend() && (
              <button className="ed-btn" data-testid="edit-save-library" disabled={!hist.ops.length || saving} onClick={doIncoming}
                title={t('edit.save.incomingTip', 'A new KiCad file in the library\'s Incoming folder. The original stays as it is.')}>
                <IconInbox size={14} /> {t('edit.save.incoming', 'Save to Incoming')}
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

function FieldRow({ label, value, onCommit, testId }: { label: string; value: string; onCommit: (v: string) => void; testId: string }) {
  return (
    <>
      <label>{label}</label>
      <CommitField testId={testId} value={value} onCommit={onCommit} />
    </>
  );
}
