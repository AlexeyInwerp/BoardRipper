/**
 * Library ▸ "Edited boards": the copies made with the board editor, on top of
 * every board view — saved files and the ones only this browser has. The same
 * entries put a pencil on the row of the board they were made from.
 */
import { useState, useSyncExternalStore } from 'react';
import { IconChevronDown, IconChevronRight, IconCpu2, IconPencil, IconTrash } from '@tabler/icons-react';
import { boardStore } from '../store/board-store';
import { boardEditStore } from '../store/board-edit-store';
import { databankStore, type DatabankFile } from '../store/databank-store';
import { editedCopies, type EditedBoard } from '../store/edited-copies';
import { openBoundPdfs } from '../store/file-actions';
import { useBoardStore } from '../hooks/useBoardStore';
import { VersionedName } from '../components/VersionedName';
import { looseMatcher } from '../store/loose-match';
import { fmtRelative } from '../i18n';
import { useLanguage, useT } from '../i18n/react';

const OPEN_KEY = 'boardripper-library-edited-open';
const subscribe = (cb: () => void) => editedCopies.subscribe(cb);
const useEdited = () => useSyncExternalStore(subscribe, () => editedCopies.list);

/** Open an entry: the copy this browser keeps with everything undoable, else
 *  the library file — also when that was saved on into from another device. The schematics linked to it come along. */
async function openEdited(e: EditedBoard, openFile: (f: DatabankFile) => void) {
  const file = e.draft ? !e.unsaved && await boardEditStore.newerFile(e.draft) : e.row;
  if (file || !e.draft) { if (file) openFile(file); return; }
  if (!(await boardEditStore.openDraft(e.draft.id))) return;
  const from = e.row?.id ?? e.draft.base.fileId;
  const tabId = boardEditStore.tabOfDraft(e.draft.id);
  if (tabId !== undefined) boardStore.switchTab(tabId);
  if (from !== undefined && databankStore.fileById(from) && databankStore.autoPdf) await openBoundPdfs(from, tabId ?? null);
}

const ago = (at: number, lang: string) => fmtRelative(Math.min(0, at - Date.now()), lang);

export function EditedBoards({ filter, onOpenFile }: { filter: string; onOpenFile: (f: DatabankFile) => void }) {
  const t = useT();
  const lang = useLanguage();
  const all = useEdited();
  const { activeTabId } = useBoardStore();
  const [open, setOpen] = useState(() => { try { return localStorage.getItem(OPEN_KEY) !== '0'; } catch { return true; } });
  const [asking, setAsking] = useState<string | null>(null);
  if (!all.length) return null;
  const q = looseMatcher(filter.trim());
  const list = q.direct ? all.filter(e => q.test(e.title) || q.test(e.original)) : all;
  if (!list.length) return null;
  const waiting = all.filter(e => e.unsaved > 0).length;
  const active = activeTabId != null ? boardStore.getTab(activeTabId) : null;
  const toggle = () => { setOpen(!open); try { localStorage.setItem(OPEN_KEY, open ? '0' : '1'); } catch { /* private mode */ } };

  const where = (e: EditedBoard): string => {
    if (e.unsaved && !e.draft?.saved && !e.draft?.downloaded) return t('library.edited.never', '{n, plural, one {# change} other {# changes}}, only in this browser', { n: e.unsaved });
    if (e.unsaved) return t('library.edited.unsaved', '{n, plural, one {# change} other {# changes}} not in the file yet', { n: e.unsaved });
    if (e.row) return t('library.edited.inLibrary', 'saved in the library, {when}', { when: ago(e.at, lang) });
    return e.draft?.saved?.where === 'disk' ? t('library.edited.onDisk', 'saved on this computer, {when}', { when: ago(e.at, lang) })
      : t('library.edited.downloaded', 'downloaded, {when}', { when: ago(e.at, lang) });
  };

  return (
    <section className="lib-edited" data-testid="edited-boards">
      <button className="lib-edited-head" aria-expanded={open} data-testid="edited-boards-toggle" onClick={toggle}>
        {open ? <IconChevronDown size={14} /> : <IconChevronRight size={14} />}
        <span>{/* i18n: library group holding the copies made with the board editor */ t('library.edited.title', 'Edited boards')}</span> <span className="n">{list.length}</span>
        {waiting > 0 && <span className="new">{t('library.edited.waiting', '{n} not saved', { n: waiting })}</span>}
      </button>
      {open && (
        <div className="lib-edited-list">
          {list.map(e => {
            const isOpen = e.draft ? active?.draft?.id === e.draft.id : !!e.row && active?.fileId === e.row.id;
            return (
              <div key={e.key}>
                <div className={`lib-edited-row${isOpen ? ' on' : ''}`} role="button" tabIndex={0} data-testid="edited-board" data-unsaved={e.unsaved || undefined}
                  title={[e.title, e.original && t('library.edited.from', 'Made from {file}', { file: e.original }), e.row?.path ?? e.draft?.saved?.path].filter(Boolean).join('\n')}
                  onClick={() => void openEdited(e, onOpenFile)} onKeyDown={k => { if (k.key === 'Enter' && k.target === k.currentTarget) void openEdited(e, onOpenFile); }}>
                  <IconPencil size={14} />
                  <span className="lib-edited-text"><VersionedName name={e.title} /><small className={e.unsaved ? 'new' : ''}>{where(e)}</small></span>
                  <OriginalButton e={e} openFile={onOpenFile} />
                  {e.draft && (
                    <button className="lib-edited-act" data-testid="edited-board-delete" title={t('library.edited.delete', 'Delete the copy kept in this browser')} aria-label={t('library.edited.delete', 'Delete the copy kept in this browser')}
                      onClick={k => { k.stopPropagation(); setAsking(asking === e.key ? null : e.key); }}><IconTrash size={14} /></button>
                  )}
                </div>
                {asking === e.key && e.draft && (
                  <div className="ed-confirm" data-testid="edited-board-confirm">
                    <span>{e.unsaved
                      ? t('library.edited.deleteLoses', 'Delete it? {n, plural, one {# change is} other {# changes are}} in no file and will be lost.', { n: e.unsaved })
                      : t('library.edited.deleteKeeps', 'Delete it from this browser? The saved file stays.')}</span>
                    <button onClick={() => { setAsking(null); void boardEditStore.deleteDraft(e.draft!.id); }}>{t('library.edited.deleteYes', 'Delete')}</button>
                    <button onClick={() => setAsking(null)}>{t('edit.cancel', 'Cancel')}</button>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}

function OriginalButton({ e, openFile }: { e: EditedBoard; openFile: (f: DatabankFile) => void }) {
  const t = useT();
  if (!e.original) return null;
  const label = t('library.edited.original', 'Open the original, {file}', { file: e.original });
  const open = () => {
    const row = databankStore.findFileByName(e.original, e.draft?.original.size || undefined);
    if (row) openFile(row);
    else boardStore.addToast(t('toast.edit.noOriginal', '{file} is not in the library.', { file: e.original }), 'info');
  };
  return (
    <button className="lib-edited-act" data-testid="edited-board-original" title={label} aria-label={label}
      onClick={k => { k.stopPropagation(); open(); }}><IconCpu2 size={14} /></button>
  );
}

/** On a file's row: it is an edited copy, or one was made from it. */
export function EditedMark({ file }: { file: DatabankFile }) {
  const t = useT();
  useEdited();
  if (file.edited_copy) return <span className="library-edited-mark" title={t('library.edited.isCopy', 'Edited copy of {file}', { file: file.edited_from ?? '' })}><IconPencil size={13} /></span>;
  const e = editedCopies.ofOriginal(file.filename);
  if (!e) return null;
  const label = t('library.edited.has', 'Open the edited copy, {title}', { title: e.title });
  return (
    <button className="library-edited-mark" data-testid="edited-mark" title={label} aria-label={label}
      onClick={k => { k.stopPropagation(); void openEdited(e, f => { void import('../store/file-actions').then(m => m.openLibraryFileById(f.id)); }); }}
      onDoubleClick={k => k.stopPropagation()}><IconPencil size={13} /></button>
  );
}
