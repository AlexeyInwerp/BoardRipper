/**
 * Worklist navigator (Tools ▸ Worklists) — every worklist, board open or
 * not. Grouped by the board name each worklist is attributed to, searchable
 * by name, board and tag (loose rule), filterable by tag.
 *
 * A row opens its editor in place: name, board name and tags; Load into any
 * open board tab (for that session — it does not change the board name);
 * Duplicate, Copy, Delete; and the rows themselves, with marks, notes and
 * readings editable without a board. Highlighting on the board is the only
 * thing that needs one. Spec: docs/specs/2026-11-10-worklist-storage-redesign.md §6.
 */
import { useMemo, useState } from 'react';
import { IconChevronDown, IconChevronRight, IconPlus, IconClipboardText } from '@tabler/icons-react';
import { worklistStore, type WorklistSummary } from '../../store/worklist-store';
import { boardStore } from '../../store/board-store';
import { useWorklist } from '../../hooks/useWorklist';
import { useBoardStore } from '../../hooks/useBoardStore';
import { looseMatcher } from '../../store/loose-match';
import { copyText } from '../../clipboard';
import { WorklistRow } from '../WorklistPanel';
import { useT, useLanguage } from '../../i18n/react';
import { fmtRelative } from '../../i18n';

/** The translator a component gets from `useT()`; helpers outside a component take it as a parameter. */
type TFn = ReturnType<typeof useT>;

/** "yesterday", "3 days ago" — day granularity, in the interface language; '' when unknown. */
function ago(at: number | undefined, lang: string): string {
  if (!at) return '';
  const days = Math.floor((Date.now() - at) / 86400000);
  return fmtRelative(-Math.max(0, days) * 86400000, lang);
}

const counts = (w: WorklistSummary, t: TFn) =>
  t('tools.worklists.counts', '{parts, plural, one {# part} other {# parts}} · {nets, plural, one {# net} other {# nets}}', { parts: w.parts, nets: w.nets });

export function WorklistsTool() {
  const t = useT();
  const lang = useLanguage();
  const { summaries } = useWorklist();
  const [q, setQ] = useState('');
  const [tag, setTag] = useState<string | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);

  const allTags = useMemo(() => {
    const n = new Map<string, number>();
    for (const w of summaries) for (const tg of w.tags) n.set(tg, (n.get(tg) ?? 0) + 1);
    return [...n.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([tg]) => tg);
  }, [summaries]);

  const groups = useMemo(() => {
    const m = looseMatcher(q.trim());
    const shown = summaries.filter(w =>
      (!tag || w.tags.includes(tag))
      && (!q.trim() || m.test(w.name) || m.test(w.board) || w.tags.some(tg => m.test(tg))));
    const by = new Map<string, WorklistSummary[]>();
    for (const w of shown) {
      const k = w.board || '';
      if (!by.has(k)) by.set(k, []);
      by.get(k)!.push(w);
    }
    // Groups by their most recent worklist, rows most recent first.
    return [...by.entries()].sort((a, b) => b[1][0].updatedAt - a[1][0].updatedAt);
  }, [summaries, q, tag]);

  const create = () => {
    const w = worklistStore.createWorklist(undefined, { onTab: false, board: '' });
    if (w) setOpenId(w.id);
  };

  const paste = async () => {
    let text = '';
    try { text = await navigator.clipboard.readText(); } catch (err) { boardStore.addToast(t('toast.worklist.clipboardReadFailed', 'Clipboard read failed: {error}', { error: err instanceof Error ? err.message : String(err) }), 'error'); return; }
    const r = worklistStore.importFromText(text);
    if (!r) { boardStore.addToast(t('toast.worklist.notAWorklist', 'Clipboard does not look like a worklist. First line must be -[name]-.'), 'error'); return; }
    boardStore.addToast(t('tools.worklists.imported', 'Imported “{name}”.', { name: r.created }), 'info');
  };

  return (
    <div className="wlnav" data-testid="tools-worklists">
      <div className="wlnav-head">
        <div className="tools-group-label">{/* i18n: heading with the number of worklists; keep the parentheses */ t('tools.worklists.heading', 'Worklists ({n})', { n: summaries.length })}</div>
        <button type="button" className="wl-act" data-testid="wlnav-new" onClick={create}>
          <IconPlus size={13} stroke={1.9} />{/* i18n: button: create a new worklist */ t('tools.worklists.new', 'New')}
        </button>
        <button type="button" className="wl-act" data-testid="wlnav-paste" onClick={() => { void paste(); }}>
          <IconClipboardText size={13} stroke={1.9} />{/* i18n: button: import a worklist from the clipboard */ t('tools.worklists.paste', 'Paste')}
        </button>
      </div>
      <input
        className="wlnav-search"
        data-testid="wlnav-search"
        placeholder={t('tools.worklists.searchPlaceholder', 'Search name, board or tag')}
        value={q}
        onChange={e => setQ(e.target.value)}
      />
      {allTags.length > 0 && (
        <div className="wlnav-tags">
          {allTags.map(tg => (
            <button key={tg} type="button" className={`wl-tag${tag === tg ? ' on' : ''}`} data-testid="wlnav-tag"
              onClick={() => setTag(tag === tg ? null : tg)} translate="no">{tg}</button>
          ))}
        </div>
      )}
      {summaries.length === 0 && <div className="library-empty">{t('tools.worklists.empty', 'No worklists yet.')}</div>}
      {groups.map(([board, rows]) => (
        <div key={board} className="wlnav-group" data-testid="wlnav-group">
          <div className="tools-group-label" translate="no">{board || /* i18n: group heading for worklists not attributed to any board */ t('tools.worklists.noBoardName', 'No board name')}</div>
          {rows.map(w => (
            <div key={w.id}>
              <button
                type="button"
                className={`wlcat-row${openId === w.id ? ' cur' : ''}`}
                data-testid="worklist-catalog-row"
                data-id={w.id}
                onClick={() => setOpenId(openId === w.id ? null : w.id)}
              >
                {openId === w.id ? <IconChevronDown size={13} stroke={2} /> : <IconChevronRight size={13} stroke={2} />}
                <span className="wlcat-body">
                  <span className="wlcat-name">{w.name}</span>
                  <span className="wlcat-meta">
                    {`${counts(w, t)}${ago(w.updatedAt, lang) ? ` · ${ago(w.updatedAt, lang)}` : ''}`}
                    {w.tags.length > 0 && ` · ${w.tags.join(', ')}`}
                  </span>
                </span>
              </button>
              {openId === w.id && <WorklistEditor id={w.id} onGone={() => setOpenId(null)} />}
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}

/** One worklist, edited with no board: its name, board name and tags, where
 *  it is open, and its rows. */
function WorklistEditor({ id, onGone }: { id: string; onGone: () => void }) {
  const t = useT();
  useWorklist();                       // re-render on store changes
  const { tabs } = useBoardStore();
  const w = worklistStore.view(id);
  const [name, setName] = useState(w?.name ?? '');
  const [board, setBoard] = useState(w?.board ?? '');
  const [tags, setTags] = useState((w?.tags ?? []).join(', '));
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [sel, setSel] = useState<string | null>(null);
  if (!w) return null;
  const openOn = worklistStore.tabsShowing(id);

  const commitTags = () => worklistStore.setTags(id, tags.split(','));
  const deleteLabel = t('tools.worklists.delete', 'Delete');

  return (
    <div className="wlnav-editor" data-testid="wlnav-editor">
      <label className="wlnav-field">
        <span>{/* i18n: field label: the worklist's name */ t('tools.worklists.fieldName', 'Name')}</span>
        <input data-testid="wlnav-name" value={name} onChange={e => setName(e.target.value)}
          onBlur={() => worklistStore.renameWorklist(id, name)}
          onKeyDown={e => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }} />
      </label>
      <label className="wlnav-field">
        <span>{/* i18n: field label: the board this worklist belongs to */ t('tools.worklists.fieldBoard', 'Board')}</span>
        <input data-testid="wlnav-board" value={board} placeholder={/* i18n: example board number; keep the number */ t('tools.worklists.boardPlaceholder', 'e.g. 820-02016')} translate="no"
          onChange={e => setBoard(e.target.value)}
          onBlur={() => worklistStore.setBoardName(id, board)}
          onKeyDown={e => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }} />
      </label>
      <label className="wlnav-field">
        <span>{/* i18n: field label: free-text tags, comma-separated */ t('tools.worklists.fieldTags', 'Tags')}</span>
        <input data-testid="wlnav-tags" value={tags} placeholder={/* i18n: example tags — a board model, two symptoms */ t('tools.worklists.tagsPlaceholder', 'A2337, water, no power')} translate="no"
          onChange={e => setTags(e.target.value)} onBlur={commitTags}
          onKeyDown={e => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }} />
      </label>
      {w.origin?.fileName && <div className="wlnav-origin">{/* i18n: {file} is the board file the worklist was first made on */ t('tools.worklists.startedOn', 'Started on {file}', { file: w.origin.fileName })}</div>}

      <div className="wlnav-load">
        <span>{tabs.length ? /* i18n: followed by one button per open board tab */ t('tools.worklists.loadInto', 'Load into') : t('tools.worklists.noTabs', 'Open a board to load it there.')}</span>
        {tabs.map(tab => {
          const on = openOn.includes(tab.id);
          return (
            <button key={tab.id} type="button" className={`wl-hl${on ? ' on' : ''}`} data-testid="wlnav-load"
              disabled={on} title={on ? t('tools.worklists.openHere', 'Open on this board') : t('tools.worklists.loadOn', 'Load on {file} for this session', { file: tab.fileName })}
              onClick={() => { boardStore.switchTab(tab.id); worklistStore.loadOnTab(tab.id, id); }} translate="no">
              {tab.fileName}
            </button>
          );
        })}
      </div>

      <div className="wlnav-actions">
        <button type="button" className="wl-act" data-testid="wlnav-duplicate"
          onClick={() => { const d = worklistStore.duplicateWorklist(id); if (d) boardStore.addToast(t('tools.worklists.duplicated', 'Made “{name}”.', { name: d.name }), 'info'); }}>
          {t('tools.worklists.duplicate', 'Duplicate')}
        </button>
        <button type="button" className="wl-act" data-testid="wlnav-copy"
          onClick={() => { void copyText(worklistStore.formatWorklistForClipboard(id)).then(() => boardStore.addToast(t('tools.worklists.copied', 'Copied.'), 'info')); }}>
          {/* i18n: button: copy the worklist as text to the clipboard */ t('tools.worklists.copy', 'Copy')}
        </button>
        {!confirmDelete
          ? <button type="button" className="wl-act" data-testid="wlnav-delete" onClick={() => setConfirmDelete(true)}>{deleteLabel}</button>
          : (
            <span className="wl-confirm">
              <span className="q">{t('tools.worklists.deleteConfirm', 'Delete “{name}”? This cannot be undone.{tabs, plural, =0 {} one { It is open on # board tab.} other { It is open on # board tabs.}}', { name: w.name, tabs: openOn.length })}</span>
              <button type="button" onClick={() => setConfirmDelete(false)}>{t('tools.worklists.cancel', 'Cancel')}</button>
              <button type="button" className="go" data-testid="wlnav-delete-yes"
                onClick={() => { worklistStore.deleteWorklist(id); onGone(); }}>{deleteLabel}</button>
            </span>
          )}
      </div>

      <div className="wlnav-rows">
        {w.entries.length + w.netEntries.length === 0 && <div className="wl-empty">{t('tools.worklists.noRows', 'Empty. Add parts and nets from a board.')}</div>}
        {w.entries.map(e => (
          <WorklistRow key={e.refdes} kind="part" worklistId={id} partEntry={e} boardless
            selected={sel === 'p:' + e.refdes} onSelect={() => setSel('p:' + e.refdes)} />
        ))}
        {w.netEntries.map(n => (
          <WorklistRow key={'net:' + n.netName} kind="net" worklistId={id} netEntry={n} boardless
            selected={sel === 'n:' + n.netName} onSelect={() => setSel('n:' + n.netName)} />
        ))}
      </div>
    </div>
  );
}
