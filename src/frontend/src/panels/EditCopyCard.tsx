/**
 * The edited copy: what it is a copy of, whether its changes are in a file
 * yet, the buttons that put them there, and every change so far — one block at
 * the top of the Edit panel, because "is this saved, and where" is the first
 * question an editor has to answer.
 *
 * Three boards can be in the tab: a file as it is (its first change makes the
 * copy), an edited copy, and a saved copy opened from its file, which brings
 * its own history along.
 */
import { useEffect, useState, type ReactNode } from 'react';
import { IconArrowBackUp, IconArrowForwardUp, IconCheck, IconChevronDown, IconChevronRight, IconCpu2, IconDeviceFloppy, IconDownload, IconFileExport, IconFolderOpen, IconInbox, IconPencil, IconQuestionMark, IconRobot, IconUser } from '@tabler/icons-react';
import { boardStore } from '../store/board-store';
import { boardEditStore } from '../store/board-edit-store';
import { draftName, unsavedSince, type SavedMark } from '../store/edit-drafts';
import { VersionedName } from '../components/VersionedName';
import { checkSaveTarget, saveEdited, useSaveTarget, useSaving } from '../store/board-edit-save';
import { fmtDateTime } from '../i18n';
import { useLanguage, useT } from '../i18n/react';
import { isMac } from '../store/keyboard-shortcuts';
import type { LoggedOp } from '../editor/edit-log';

const MOUNT = '-v /your/folder:/library/incoming:rw';
/** Entries shown while the history is folded, and at most when it is open. */
const FEW = 3, MANY = 2000;

export function EditCopyCard({ run }: { run: (f: () => void) => void }) {
  const t = useT();
  const lang = useLanguage();
  const target = useSaveTarget();
  const saving = useSaving();
  const s = boardEditStore.saveState();
  const h = boardEditStore.history();
  const [hint, setHint] = useState<boolean | null>(null);
  const [open, setOpen] = useState(false);
  const [confirm, setConfirm] = useState(false);
  useEffect(() => { void checkSaveTarget(); }, []);

  const tab = boardStore.activeTab!;
  const copy = s.live || s.fromCopy;
  const when = (at: number) => new Date(at).toDateString() === new Date().toDateString()
    ? new Date(at).toLocaleTimeString(lang, { hour: '2-digit', minute: '2-digit' }) : fmtDateTime(at, lang);
  const others = copy ? [] : boardEditStore.copiesOf({ name: tab.fileName, size: boardStore.tabFile(tab.id)?.size ?? -1 });
  const noFolder = target.incoming === 'temporary' || target.incoming === 'readonly';
  const showHint = hint ?? (copy && noFolder && target.main === 'download');
  const done = s.unsaved === 0;
  const last = s.saved ?? s.downloaded;

  const state = !s.kept && s.unsaved > 0
    ? t('edit.save.notKept', 'This browser cannot keep your edits. Save them to a file before you close the page.')
    : !copy
      ? (target.main === 'disk'
        ? t('edit.copy.cleanApp', 'Change something and an edited copy is made. This file itself is never changed.')
        : t('edit.copy.clean', 'Change something and an edited copy is made, kept in this browser until you save it. This file itself is never changed.'))
      : !s.live ? t('edit.copy.asSaved', 'Exactly as saved in the file.')
        : done ? (last?.where === 'library' ? t('edit.copy.inLibrary', 'Every change is saved in the library.')
          : last?.where === 'disk' ? t('edit.copy.onDisk', 'Every change is saved in the file.')
            : t('edit.copy.downloaded', 'Every change is in the file you downloaded.'))
          : s.diverged ? t('edit.copy.diverged', 'You took back changes the file still has. Save to update it.')
            : last ? t('edit.copy.unsaved', '{n, plural, one {# change} other {# changes}} not in the file yet, kept in this browser.', { n: s.unsaved })
              : t('edit.copy.never', '{n, plural, one {# change} other {# changes}} kept in this browser, not saved to a file yet.', { n: s.unsaved });

  const explain = target.main === 'disk'
    ? t('edit.hint.disk', 'The first Save asks where, starting in the folder of the original. After that it updates the same file and counts its version up (v2, v3 …). The list of changes is saved inside the file.')
    : target.incoming === 'ok'
      ? t('edit.hint.incoming', 'Incoming is the one library folder BoardRipper writes to. Edited boards are kept there under "edited", and everyone who uses this library sees them. Saving again updates the same file and counts its version up (v2, v3 …). The list of changes is saved inside the file, in the download too.')
      : target.incoming === 'temporary'
        ? t('edit.hint.temporary', 'Saving into the library is off: this server has no folder for Incoming, so a file saved there would be gone after the next update. To switch it on, start the container with')
        : target.incoming === 'readonly'
          ? t('edit.hint.readonly', 'Saving into the library is off: the server may not write to {path}. In Docker, give Incoming a folder of its own by starting the container with', { path: target.path })
          : target.incoming === 'unknown'
            ? t('edit.hint.unknown', 'The server does not answer, so for now a copy can only be downloaded. The list of changes is saved inside the file.')
            : t('edit.hint.lite', 'This version has no server: a saved copy goes to your downloads. The list of changes is saved inside the file.');

  const again = s.saved?.where === 'library' || s.saved?.where === 'disk';
  const btn = (how: 'library' | 'disk' | 'disk-as' | 'download', main: boolean) => {
    const Ic = how === 'library' ? (again ? IconDeviceFloppy : IconInbox) : how === 'disk' ? IconDeviceFloppy : how === 'disk-as' ? IconFileExport : IconDownload;
    // Saving with nothing new has nothing to do; another place or a download can always have the copy.
    const off = saving || !copy || ((how === 'library' || how === 'disk') && again && done);
    return (
      <button key={how} className={`ed-btn${main ? ' primary' : ''}`} disabled={off} onClick={() => void saveEdited(how)}
        data-testid={how === 'library' ? 'edit-save-library' : how === 'download' ? 'edit-export' : how === 'disk' ? 'edit-save-disk' : 'edit-save-as'}
        title={copy ? (main ? t('edit.save.tip', 'A KiCad board with every layer ({key})', { key: isMac ? '⌘S' : 'Ctrl+S' }) : undefined) : t('edit.save.nothing', 'Nothing changed yet')}>
        <Ic size={14} /> {how === 'download' ? t('edit.save.download', 'Download')
          : how === 'disk-as' ? t('edit.save.as', 'Save as…')
            : again || how === 'disk' ? t('edit.save.save', 'Save') : t('edit.save.incoming', 'Save to Incoming')}
      </button>
    );
  };

  // ── history, newest first ──
  const rows: { key: string; node: () => ReactNode }[] = [];
  const by = (op: LoggedOp, mine: boolean) => (op.by === 'mcp'
    ? <span title={t('edit.log.byAgent', 'by an agent over MCP')}><IconRobot size={12} /> {t('edit.log.agent', 'agent')}</span>
    // What a file brought along was made by whoever saved it, not by "you".
    : <span title={mine ? t('edit.log.byYou', 'by you') : t('edit.log.byHand', 'by hand')}><IconUser size={12} /> {mine ? t('edit.log.you', 'you') : ''}</span>);
  const mark = (m: SavedMark, key: string) => rows.push({
    key, node: () => (
      <li key={key} className="ed-log-mark" data-testid="edit-log-mark" title={m.path ?? m.file}><IconCheck size={13} />
        <span>{m.where === 'download' ? t('edit.log.markDownloaded', 'Downloaded') : m.where === 'library' ? t('edit.log.markLibrary', 'Saved in the library') : t('edit.log.markDisk', 'Saved')}{m.v ? ` · v${m.v}` : ''} · {when(m.at)}</span></li>
    ),
  });
  h.redo.forEach((op, i) => rows.push({
    key: `r${op.id ?? i}`, node: () => (
      <li key={`r${op.id ?? i}`} className="ed-log-row undone"><span className="ed-log-n" /><span className="ed-log-text">{boardEditStore.describe(op)}</span>
        <span className="ed-log-meta">{t('edit.log.undone', 'undone')}</span></li>
    ),
  }));
  const at = (m: SavedMark | null) => (m && !unsavedSince(h.ops, m).diverged ? m.n : -1);
  const savedAt = at(s.saved), downAt = at(s.downloaded);
  for (let i = h.ops.length; i >= 0; i--) {
    if (downAt === i && s.downloaded!.at >= (savedAt === i ? s.saved!.at : 0)) mark(s.downloaded!, 'md');
    if (savedAt === i) mark(s.saved!, 'ms');
    if (downAt === i && s.downloaded!.at < (savedAt === i ? s.saved!.at : 0)) mark(s.downloaded!, 'md');
    if (!i) break;
    const op = h.ops[i - 1], k = i - 1;
    rows.push({
      key: op.id ?? `o${k}`, node: () => (
        <li key={op.id ?? `o${k}`} className={`ed-log-row${op.held ? ' held' : ''}`} data-by={op.by ?? 'user'} title={op.held}>
          <span className="ed-log-n">{h.past.length + i}</span>
          <span className="ed-log-text">{boardEditStore.describe(op)}</span>
          <span className="ed-log-meta">
            {by(op, true)}
            {op.held && <span className="ed-log-held">{t('edit.log.held', 'not applied')}</span>}
            <span>{when(op.at)}</span>
            <button className="ed-log-undo" data-testid={`edit-log-undo-${k}`} onClick={() => run(() => boardEditStore.undoTo(k))}
              title={t('edit.log.undoToHere', 'Undo this edit and every edit after it')}>{t('edit.log.undoBtn', 'Undo to here')}</button>
          </span>
        </li>
      ),
    });
  }
  const lines = h.past.length ? boardEditStore.pastLines() : [];
  for (let i = h.past.length - 1; i >= 0; i--) {
    const op = h.past[i];
    rows.push({
      key: `p${i}`, node: () => (
        <li key={`p${i}`} className="ed-log-row past" data-by={op.by ?? 'user'}>
          <span className="ed-log-n">{i + 1}</span><span className="ed-log-text">{lines[i]}</span>
          <span className="ed-log-meta">{by(op, false)}<span>{when(op.at)}</span></span>
        </li>
      ),
    });
  }
  const total = h.past.length + h.ops.length;
  const shown = open ? rows.slice(0, MANY) : rows.slice(0, FEW);

  return (
    <section className={`ed-card${copy ? ' copy' : ''}`} data-testid="edit-card" data-state={!copy ? 'file' : done ? 'saved' : 'unsaved'}>
      <div className="ed-card-name">
        {copy ? <IconPencil size={15} /> : <IconCpu2 size={15} />}
        {copy ? <VersionedName name={s.title} title={s.title} data-testid="edit-title" /> : <span data-testid="edit-title" translate="no" title={tab.fileName}>{tab.fileName}</span>}
        <button className="ed-icon-btn ed-q" data-testid="edit-hint" aria-expanded={showHint} title={t('edit.copy.how', 'How saving works')} onClick={() => setHint(!showHint)}><IconQuestionMark size={13} /></button>
      </div>
      {copy && (
        <div className="ed-card-orig">
          <span title={s.original}>{t('edit.copy.original', 'Original {file} is untouched', { file: s.original })}</span>
          <button className="ed-link" data-testid="edit-open-original" onClick={() => void boardEditStore.openOriginal()}>{t('edit.copy.openOriginal', 'Open it')}</button>
        </div>
      )}
      <div className={`ed-save-state${!s.kept && s.unsaved > 0 ? ' bad' : copy && done ? ' ok' : ''}`} data-testid="edit-save-state">{state}{copy && s.unsaved > 0 && (
        <span data-testid="edit-next-version"> {/* i18n: under the state of an edited board; v3 is the version number the file will get */ t('edit.copy.next', 'The next file is v{v}.', { v: s.next })}</span>
      )}</div>
      {s.held > 0 && <div className="ed-dim">{t('edit.save.held', '{n, plural, one {# edit does} other {# edits do}} not fit this board and are not in the file, see the list of changes.', { n: s.held })}</div>}
      {others.map(d => {
        const n = unsavedSince(d.ops, d.saved ?? d.downloaded).n;
        return (
          <button key={d.id} className="ed-card-other" data-testid="edit-open-copy" onClick={() => void boardEditStore.openDraft(d.id, tab.file)}>
            <IconPencil size={13} /><VersionedName name={draftName(d)} />
            <small>{n ? t('edit.copies.unsaved', '{n, plural, one {# change} other {# changes}}, not saved', { n }) : t('edit.copies.saved', 'saved')}</small>
          </button>
        );
      })}
      <div className="ed-row">
        {target.main === 'library' && <>{btn('library', true)}{btn('download', false)}</>}
        {target.main === 'disk' && <>{btn('disk', true)}{btn('disk-as', false)}</>}
        {target.main === 'download' && btn('download', true)}
        {s.saved?.where === 'disk' && s.saved.path && window.electronAPI?.showSavedBoard && (
          <button className="ed-icon-btn" title={t('edit.save.reveal', 'Show the file in its folder')} onClick={() => void window.electronAPI!.showSavedBoard!(s.saved!.path!)}><IconFolderOpen size={14} /></button>
        )}
      </div>
      {showHint && (
        <p className="ed-card-hint" data-testid="edit-hint-text">{explain}{noFolder && target.main === 'download' && <> <code translate="no">{MOUNT}</code></>}</p>
      )}

      {(total > 0 || h.redo.length > 0) && (
        <div className="ed-card-hist" data-testid="edit-log" data-open={open || undefined}>
          <div className="ed-undo">
            <button className="ed-link plain" data-testid="edit-view-log" aria-expanded={open} onClick={() => { setOpen(!open); setConfirm(false); }}>
              {open ? <IconChevronDown size={14} /> : <IconChevronRight size={14} />} {/* i18n: heading of the list of changes made to a board */ t('edit.history', 'Changes')} <span className="ed-count" data-testid="edit-count">{total}</span>
            </button>
            <span className="ed-gap" />
            <button className="ed-icon-btn" data-testid="edit-undo" disabled={!h.ops.length} title={isMac ? t('edit.undo', 'Undo (⌘Z)') : t('edit.undoCtrl', 'Undo (Ctrl+Z)')} onClick={() => run(() => boardEditStore.undo())}><IconArrowBackUp size={15} /></button>
            <button className="ed-icon-btn" data-testid="edit-redo" disabled={!h.redo.length} title={isMac ? t('edit.redo', 'Redo (⇧⌘Z)') : t('edit.redoCtrl', 'Redo (Ctrl+Y)')} onClick={() => run(() => boardEditStore.redo())}><IconArrowForwardUp size={15} /></button>
          </div>
          <ol className="ed-log">
            {shown.map(r => r.node())}
            {open && rows.length <= MANY && <li className="ed-log-start" translate="no">{t('edit.log.opened', 'Opened {file}', { file: s.original || tab.fileName })}</li>}
          </ol>
          {open && rows.length > MANY && <div className="ed-dim ed-log-more">{t('edit.log.more', 'and {n} older edits', { n: rows.length - MANY })}</div>}
          {open && s.unsaved > 0 && h.ops.length > 0 && (confirm
            ? (
              <div className="ed-confirm" data-testid="edit-confirm">
                <span>{last && !s.diverged
                  ? t('edit.discard.toFile', 'Go back to the saved file? {n, plural, one {# change is} other {# changes are}} lost.', { n: s.unsaved })
                  : t('edit.discard.toOriginal', 'Go back to the original? {n, plural, one {# change is} other {# changes are}} lost.', { n: h.ops.length })}</span>
                <button onClick={() => { setConfirm(false); run(() => boardEditStore.discard()); }}>{t('edit.discard', 'Discard')}</button>
                <button onClick={() => setConfirm(false)}>{t('edit.cancel', 'Cancel')}</button>
              </div>
            )
            : <button className="ed-link ed-discard" data-testid="edit-discard" onClick={() => setConfirm(true)}>{t('edit.discard.open', 'Discard unsaved changes…')}</button>)}
        </div>
      )}
    </section>
  );
}
