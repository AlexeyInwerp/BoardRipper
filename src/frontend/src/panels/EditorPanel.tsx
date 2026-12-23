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
  IconRotateClockwise, IconTrash, IconPencil, IconUpload,
} from '@tabler/icons-react';
import { useBoardStore } from '../hooks/useBoardStore';
import { boardStore } from '../store/board-store';
import { boardEditStore, type EditTool } from '../store/board-edit-store';
import { useT } from '../i18n/react';
import type { Part } from '../parsers/types';
import { ensureEditKeys } from '../editor/board-edit';
import { hasHttpBackend } from '../store/build-mode';

const subscribe = (cb: () => void) => boardEditStore.subscribe(cb);
const snap = () => boardEditStore.snapshot;
function useEditStore() { return useSyncExternalStore(subscribe, snap); }

/** A text field that commits on Enter or blur, and reverts on Escape. */
function CommitField({ value, onCommit, placeholder, testId, mono, suggest }: {
  value: string; onCommit: (v: string) => void; placeholder?: string; testId?: string; mono?: boolean;
  suggest?: (q: string) => { name: string; pins: number }[];
}) {
  const [text, setText] = useState(value);
  const [open, setOpen] = useState(false);
  const [hi, setHi] = useState(0);
  const [navigated, setNavigated] = useState(false);
  const focused = useRef(false);
  /** Enter already committed; the blur that follows must not commit again. */
  const committed = useRef(false);
  useEffect(() => { if (!focused.current) setText(value); }, [value]);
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
        onChange={e => { setText(e.target.value); setOpen(true); setHi(0); setNavigated(false); }}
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
          } else if (e.key === 'Tab' && rows.length && open && rows[hi]) {
            setText(rows[hi].name);
          } else if (e.key === 'Escape') { setText(value); setOpen(false); (e.target as HTMLInputElement).blur(); }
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

export function EditorPanel({ visible }: { visible: boolean }) {
  const t = useT();
  useEditStore();
  const { board, selection, activeTabId } = useBoardStore();
  const enabled = boardEditStore.enabled;
  const tool = boardEditStore.tool;
  const hist = boardEditStore.history();
  const raw = boardStore.rawBoard;
  if (raw) ensureEditKeys(raw);
  const partIndex = selection.partIndex;
  const rawPart: Part | null = raw && partIndex !== null ? raw.parts[partIndex] ?? null : null;
  const [error, setError] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<null | 'discard' | 'delete'>(null);
  const [pinFilter, setPinFilter] = useState('');
  const [bulk, setBulk] = useState('');
  const [bulkKind, setBulkKind] = useState<'part' | 'net'>('part');
  const [mergeNet, setMergeNet] = useState(false);

  const run = useCallback((f: () => void) => {
    try { f(); setError(null); } catch (e) { setError((e as Error).message); }
  }, []);

  // Undo / redo from the keyboard while editing, outside text fields.
  useEffect(() => {
    if (!enabled) return;
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable)) return;
      if (!(e.metaKey || e.ctrlKey) || e.key.toLowerCase() !== 'z') return;
      e.preventDefault();
      run(() => { if (e.shiftKey) boardEditStore.redo(); else boardEditStore.undo(); });
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [enabled, run]);

  const suggestNets = useCallback((q: string) => boardEditStore.suggestNets(q, 10), []);

  if (!visible) return null;

  const setTool = (tl: EditTool) => boardEditStore.setTool(tl);
  const key = rawPart?.editKey;
  const pins = rawPart?.pins ?? [];
  const lf = pinFilter.trim().toLowerCase();
  const shownPins = pins
    .map((p, i) => ({ p, i }))
    .filter(({ p, i }) => !lf || p.number.toLowerCase().includes(lf) || (p.name ?? '').toLowerCase().includes(lf) || p.net.toLowerCase().includes(lf) || i === selection.pinIndex)
    .slice(0, 300);
  const net = selection.highlightedNet;
  const netPins = net && raw ? raw.nets.get(net)?.pinIndices.length ?? 0 : 0;
  const draft = boardEditStore.draft;
  const exported = hist.exportedAt === hist.ops.length && hist.ops.length > 0;

  const doExport = () => run(() => {
    const { fileName, text } = boardEditStore.exportKiCad();
    const blob = new Blob([text], { type: 'application/octet-stream' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    boardStore.addToast(t('edit.toast.exported', 'Saved {file}', { file: fileName }), 'info');
  });

  const doSaveToLibrary = () => run(() => {
    const { fileName, text } = boardEditStore.exportKiCad();
    const fd = new FormData();
    fd.append('file', new File([text], fileName, { type: 'application/octet-stream' }));
    void fetch('/api/upload', { method: 'POST', body: fd, credentials: 'same-origin' })
      .then(async r => {
        if (!r.ok) throw new Error(await r.text());
        boardStore.addToast(t('edit.toast.uploaded', 'Saved {file} to the library (incoming)', { file: fileName }), 'info');
      })
      .catch(e => boardStore.addToast(t('edit.toast.uploadFailed', 'Could not save to the library: {error}', { error: String(e?.message ?? e) })));
  });

  const applyBulk = () => run(() => {
    const ops = [];
    for (const line of bulk.split('\n')) {
      const m = line.trim().split(/[\s,;=→]+/).filter(Boolean);
      if (m.length < 2) continue;
      if (bulkKind === 'part') ops.push({ op: 'renamePart' as const, part: boardEditStore.keyOf(m[0]), to: m[1] });
      else ops.push({ op: 'renameNet' as const, from: m[0], to: m[1] });
    }
    if (!ops.length) throw new Error(t('edit.bulk.none', 'No "old new" pairs found'));
    const r = boardEditStore.apply(ops);
    setError(r.errors.length ? r.errors.slice(0, 5).map(e => `line ${e.index + 1}: ${e.error}`).join('\n') : null);
    boardStore.addToast(t('edit.bulk.done', 'Applied {n} of {total} renames', { n: r.applied, total: ops.length }), 'info');
  });

  return (
    <div className="ed-panel" data-testid="editor-panel">
      <div className="ed-strip">
        <label className="ed-switch" data-testid="edit-mode-toggle">
          <input type="checkbox" checked={enabled} onChange={e => boardEditStore.setEnabled(e.target.checked)} />
          <IconPencil size={14} />
          <span>{t('edit.mode', 'Edit mode')}</span>
        </label>
        <div className="ed-tools" role="radiogroup">
          {([
            ['select', IconPointer, t('edit.tool.select', 'Select')],
            ['move', IconArrowsMove, t('edit.tool.move', 'Move')],
            ['place', IconSquarePlus, t('edit.tool.add', 'Add part')],
          ] as const).map(([id, Ic, label]) => (
            <button key={id} className={`ed-tool${tool === id && enabled ? ' on' : ''}`} data-testid={`edit-tool-${id}`}
              title={label} aria-pressed={tool === id && enabled} disabled={!board} onClick={() => setTool(id)}>
              <Ic size={15} /><span>{label}</span>
            </button>
          ))}
        </div>
        <div className="ed-undo">
          <button className="ed-icon-btn" data-testid="edit-undo" disabled={!hist.ops.length} title={t('edit.undo', 'Undo (⌘Z)')} onClick={() => run(() => boardEditStore.undo())}><IconArrowBackUp size={15} /></button>
          <button className="ed-icon-btn" data-testid="edit-redo" disabled={!hist.redo.length} title={t('edit.redo', 'Redo (⇧⌘Z)')} onClick={() => run(() => boardEditStore.redo())}><IconArrowForwardUp size={15} /></button>
          <span className="ed-count" data-testid="edit-count">{t('edit.count', '{n, plural, one {# edit} other {# edits}}', { n: hist.ops.length })}</span>
        </div>
        {tool === 'move' && enabled && <div className="ed-hint">{t('edit.hint.move', 'Drag a part on the board to move it. Pan with Shift-free drags on empty board.')}</div>}
        {tool === 'place' && enabled && <div className="ed-hint">{t('edit.hint.place', 'Click on the board to place the part below.')}</div>}
        {error && <div className="ed-error" data-testid="edit-error">{error}</div>}
      </div>

      <div className="ed-scroll">
        {!board && <div className="ed-empty">{t('edit.empty', 'Open a board to edit it.')}</div>}

        {board && tool === 'place' && enabled && (
          <section className="ed-sec" data-testid="edit-place">
            <h4>{t('edit.place.title', 'New part')}</h4>
            <div className="ed-grid">
              <label>{t('edit.place.name', 'Refdes')}</label>
              <input className="ed-input mono" data-testid="edit-place-name" value={draft.name} placeholder="U1" onChange={e => boardEditStore.setDraft({ name: e.target.value })} />
              <label>{t('edit.place.pins', 'Pins')}</label>
              <input className="ed-input" type="number" min={1} max={4000} data-testid="edit-place-count" value={draft.count} onChange={e => boardEditStore.setDraft({ count: Math.max(1, Number(e.target.value) || 1) })} />
              <label>{t('edit.place.layout', 'Layout')}</label>
              <select className="ed-input" data-testid="edit-place-layout" value={draft.layout} onChange={e => boardEditStore.setDraft({ layout: e.target.value as typeof draft.layout })}>
                <option value="row">{t('edit.place.row', 'One row')}</option>
                <option value="dual">{t('edit.place.dual', 'Two rows (SOIC)')}</option>
                <option value="quad">{t('edit.place.quad', 'Four sides (QFN)')}</option>
                <option value="grid">{t('edit.place.grid', 'Grid (BGA)')}</option>
              </select>
              <label>{t('edit.place.pitch', 'Pitch, mil')}</label>
              <input className="ed-input" type="number" min={1} value={draft.pitch} onChange={e => boardEditStore.setDraft({ pitch: Math.max(1, Number(e.target.value) || 1) })} />
              <label>{t('edit.place.pad', 'Pad, mil')}</label>
              <span className="ed-pair">
                <input className="ed-input" type="number" min={1} value={draft.padW} onChange={e => boardEditStore.setDraft({ padW: Math.max(1, Number(e.target.value) || 1) })} />
                <input className="ed-input" type="number" min={1} value={draft.padH} onChange={e => boardEditStore.setDraft({ padH: Math.max(1, Number(e.target.value) || 1) })} />
              </span>
              <label>{t('edit.place.side', 'Side')}</label>
              <select className="ed-input" data-testid="edit-place-side" value={draft.side} onChange={e => boardEditStore.setDraft({ side: e.target.value as 'top' | 'bottom' })}>
                <option value="top">{t('edit.side.top', 'Top')}</option>
                <option value="bottom">{t('edit.side.bottom', 'Bottom')}</option>
              </select>
              <label>{t('edit.field.value', 'Value')}</label>
              <input className="ed-input" value={draft.value} onChange={e => boardEditStore.setDraft({ value: e.target.value })} />
              <label>{t('edit.field.package', 'Package')}</label>
              <input className="ed-input" value={draft.package} onChange={e => boardEditStore.setDraft({ package: e.target.value })} />
            </div>
          </section>
        )}

        {board && rawPart && key && (
          <section className="ed-sec" data-testid="edit-part">
            <h4>{t('edit.part.title', 'Part')} <span className="ed-dim" translate="no">{key}</span></h4>
            <div className="ed-grid">
              <label>{t('edit.place.name', 'Refdes')}</label>
              <CommitField mono testId="edit-part-name" value={rawPart.name} onCommit={v => run(() => boardEditStore.applyOne({ op: 'renamePart', part: key, to: v }))} />
              {(['value', 'package', 'description', 'note'] as const).map(f => (
                <FieldRow key={f} label={f === 'value' ? t('edit.field.value', 'Value') : f === 'package' ? t('edit.field.package', 'Package') : f === 'description' ? t('edit.field.description', 'Description') : t('edit.field.note', 'Note')}
                  testId={`edit-part-${f}`} value={(rawPart.meta?.[f] as string | undefined) ?? ''}
                  onCommit={v => run(() => boardEditStore.applyOne({ op: 'setPartMeta', part: key, [f]: v || null }))} />
              ))}
              <label>{t('edit.place.side', 'Side')}</label>
              <span className="ed-pair">
                <select className="ed-input" data-testid="edit-part-side" value={rawPart.side === 'bottom' ? 'bottom' : 'top'}
                  onChange={e => run(() => boardEditStore.applyOne({ op: 'setPartSide', part: key, side: e.target.value as 'top' | 'bottom' }))}>
                  <option value="top">{t('edit.side.top', 'Top')}</option>
                  <option value="bottom">{t('edit.side.bottom', 'Bottom')}</option>
                </select>
                <button className="ed-icon-btn" data-testid="edit-part-rotate" title={t('edit.part.rotate', 'Rotate 90°')} onClick={() => run(() => boardEditStore.applyOne({ op: 'rotatePart', part: key, deg: 90 }))}><IconRotateClockwise size={15} /></button>
                <button className="ed-icon-btn danger" data-testid="edit-part-delete" title={t('edit.part.delete', 'Delete part')} onClick={() => setConfirm('delete')}><IconTrash size={15} /></button>
              </span>
            </div>
            {confirm === 'delete' && (
              <div className="ed-confirm" data-testid="edit-confirm">
                <span>{t('edit.part.deleteQ', 'Delete {part}?', { part: rawPart.name })}</span>
                <button onClick={() => { setConfirm(null); run(() => boardEditStore.applyOne({ op: 'deletePart', part: key })); }}>{t('edit.delete', 'Delete')}</button>
                <button onClick={() => setConfirm(null)}>{t('edit.cancel', 'Cancel')}</button>
              </div>
            )}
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
                    <td><CommitField mono value={p.name ?? ''} onCommit={v => run(() => boardEditStore.applyOne({ op: 'setPinName', part: key, pin: p.number || `#${i + 1}`, name: v }))} /></td>
                    <td><CommitField mono testId={`edit-pin-net-${p.number}`} value={p.net} suggest={suggestNets}
                      onCommit={v => run(() => boardEditStore.applyOne({ op: 'setPinNet', part: key, pin: p.number || `#${i + 1}`, net: v }))} /></td>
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
              <CommitField mono testId="edit-net-name" value={net} suggest={mergeNet ? suggestNets : undefined}
                onCommit={v => run(() => boardEditStore.applyOne({ op: 'renameNet', from: net, to: v, merge: mergeNet }))} />
              <label />
              <label className="ed-check"><input type="checkbox" checked={mergeNet} onChange={e => setMergeNet(e.target.checked)} /> {t('edit.net.merge', 'Merge into an existing net')}</label>
            </div>
          </section>
        )}

        {board && !rawPart && !net && tool !== 'place' && (
          <div className="ed-empty">{t('edit.pick', 'Click a part or a pin on the board to edit it.')}</div>
        )}

        {board && (
          <section className="ed-sec">
            <h4>{t('edit.bulk.title', 'Rename many')}</h4>
            <div className="ed-row">
              <label className="ed-check"><input type="radio" checked={bulkKind === 'part'} onChange={() => setBulkKind('part')} /> {t('edit.bulk.parts', 'Parts')}</label>
              <label className="ed-check"><input type="radio" checked={bulkKind === 'net'} onChange={() => setBulkKind('net')} /> {t('edit.bulk.nets', 'Nets')}</label>
            </div>
            <textarea className="ed-input ed-bulk mono" data-testid="edit-bulk" rows={4} value={bulk} placeholder={'N15900 U1001\nNet1115 SOC_TDI'} onChange={e => setBulk(e.target.value)} />
            <button className="ed-btn" data-testid="edit-bulk-apply" disabled={!bulk.trim()} onClick={applyBulk}>{t('edit.bulk.apply', 'Apply renames')}</button>
          </section>
        )}

        {board && (
          <section className="ed-sec" data-testid="edit-save">
            <h4>{t('edit.save.title', 'Save')}</h4>
            <div className="ed-row">
              <button className="ed-btn" data-testid="edit-export" onClick={doExport}><IconDownload size={14} /> {t('edit.save.kicad', 'Download KiCad board')}</button>
              {hasHttpBackend() && <button className="ed-btn" data-testid="edit-save-library" onClick={doSaveToLibrary}><IconUpload size={14} /> {t('edit.save.library', 'Save to library')}</button>}
            </div>
            <div className="ed-dim">{exported ? t('edit.save.done', 'Saved — all edits are in the last file.') : t('edit.save.note', 'Edits are kept in this browser for this file until you discard them.')}</div>
          </section>
        )}

        {hist.ops.length + hist.redo.length > 0 && (
          <section className="ed-sec" data-testid="edit-history">
            <h4>{t('edit.history.title', 'Changes')}</h4>
            <ol className="ed-hist">
              {hist.redo.slice().reverse().map((op, i) => <li key={`r${i}`} className="redo">{boardEditStore.describe(op)}</li>)}
              {hist.ops.slice(-200).reverse().map((op, i) => (
                <li key={`o${i}`} className={op.by === 'mcp' ? 'mcp' : ''}>{boardEditStore.describe(op)}</li>
              ))}
            </ol>
            {confirm === 'discard'
              ? (
                <div className="ed-confirm" data-testid="edit-confirm">
                  <span>{t('edit.discardQ', 'Throw away all {n} edits?', { n: hist.ops.length })}</span>
                  <button onClick={() => { setConfirm(null); run(() => boardEditStore.discardAll()); }}>{t('edit.discard', 'Discard')}</button>
                  <button onClick={() => setConfirm(null)}>{t('edit.cancel', 'Cancel')}</button>
                </div>
              )
              : <button className="ed-btn subtle" data-testid="edit-discard" disabled={!hist.ops.length} onClick={() => setConfirm('discard')}>{t('edit.discardAll', 'Discard all edits')}</button>}
          </section>
        )}
      </div>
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
