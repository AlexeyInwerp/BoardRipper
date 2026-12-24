import { useCallback, useRef, useSyncExternalStore } from 'react';
import type { IDockviewPanelHeaderProps } from 'dockview-react';
import { IconPencil } from '@tabler/icons-react';
import { useT } from '../i18n/react';
import { useBoardStore } from '../hooks/useBoardStore';
import { boardStore } from '../store/board-store';
import { databankStore } from '../store/databank-store';
import { pdfStore } from '../store/pdf-store';
import { splitName } from '../editor/edit-trail';
import { BindLink } from './BindLink';

/** Subscribes to dockview title changes via useSyncExternalStore — avoids the
 *  effect-setState race that dockview's own useTitle has (also avoids the
 *  react-hooks/set-state-in-effect lint error). */
function useTitle(api: IDockviewPanelHeaderProps['api']): string {
  return useSyncExternalStore(
    (cb) => {
      const disposable = api.onDidTitleChange(cb);
      return () => disposable.dispose();
    },
    () => api.title ?? '',
  );
}

// Stable snapshot of open PDF names for useSyncExternalStore (the store
// getter builds a fresh array per call). Module-level cache, invalidated on
// every pdfStore notify — same pattern as SettingsPanel's theme overrides.
let _pdfNamesCache: string[] | null = null;
pdfStore.subscribe(() => { _pdfNamesCache = null; });
function getPdfNamesSnapshot(): string[] {
  if (!_pdfNamesCache) _pdfNamesCache = pdfStore.loadedFileNames;
  return _pdfNamesCache;
}

/**
 * Board-specific dockview tab header. Mirrors DockviewDefaultTab's structure
 * and close-button behavior. The ∞ link control is a full BindLink (board →
 * PDFs, multi-select) so linking works from the board side too — previously
 * the only entry point was the PDF toolbar.
 */
export function BoardTab(props: IDockviewPanelHeaderProps<{ boardTabId?: number }>) {
  const t = useT();
  const { api, params } = props;
  const title = useTitle(api);
  const { tabs } = useBoardStore();
  const pdfNames = useSyncExternalStore(
    (cb) => pdfStore.subscribe(cb),
    getPdfNamesSnapshot,
  );

  const tabId = params.boardTabId;
  const tab = tabId != null ? tabs.find(tb => tb.id === tabId) : null;
  // An edited copy's version stands beside the name: long names are cut off.
  const named = tab && (tab.draft || tab.board?.editTrail) ? splitName(title) : undefined;
  const version = named?.version ?? (tab?.draft ? undefined : tab?.board?.editTrail?.version);
  const linkedPdfs = tab?.pdfFileNames ?? [];
  const linkedCount = linkedPdfs.length;

  const isMiddleMouseRef = useRef(false);

  const onClose = useCallback((e: React.MouseEvent) => {
    e.preventDefault();
    api.close();
  }, [api]);

  const onPointerDown = useCallback((e: React.PointerEvent) => {
    isMiddleMouseRef.current = e.button === 1;
  }, []);

  const onPointerUp = useCallback((e: React.PointerEvent) => {
    if (isMiddleMouseRef.current && e.button === 1) {
      isMiddleMouseRef.current = false;
      api.close();
    }
  }, [api]);

  const onPointerLeave = useCallback(() => {
    isMiddleMouseRef.current = false;
  }, []);

  const onBtnPointerDown = useCallback((e: React.PointerEvent) => {
    e.preventDefault();
  }, []);

  const handleToggle = useCallback((name: string | null) => {
    if (!tab) return;
    if (name === null) {
      for (const p of [...tab.pdfFileNames]) {   // copy: removePdfBinding splices the array
        boardStore.removePdfBinding(tab.id, p);
        void databankStore.setBoardPdfBinding(tab.fileName, p, false).catch(() => {});
      }
    } else {
      const linked = !tab.pdfFileNames.includes(name);   // state after the toggle
      boardStore.togglePdfBinding(tab.id, name);
      // Persist the link to the backend so it survives reload (no-op / local-only
      // when the files aren't in the databank yet).
      void databankStore.setBoardPdfBinding(tab.fileName, name, linked).catch(() => {});
    }
  }, [tab]);

  return (
    <div
      data-testid="dockview-dv-default-tab"
      className="dv-default-tab"
      onPointerDown={onPointerDown}
      onPointerUp={onPointerUp}
      onPointerLeave={onPointerLeave}
    >
      {tab && (linkedCount > 0 || pdfNames.length > 0) && (
        <span
          className="board-tab-bindlink"
          // Keep BindLink interactions out of dockview's tab drag/activate
          // and out of the middle-click-close tracking above.
          onPointerDown={(e) => e.stopPropagation()}
          onPointerUp={(e) => e.stopPropagation()}
        >
          <BindLink
            boundNames={linkedPdfs}
            options={pdfNames}
            onToggle={handleToggle}
            primaryLabel={/* i18n: section header in the board tab's link menu */ t('boardTab.linkedPdfs', 'Linked PDFs')}
            fixedDropdown
            title={linkedCount > 0
              ? t('boardTab.linkedTitle', 'Linked PDFs: {names} — click to manage', { names: linkedPdfs.join(', ') })
              : t('boardTab.linkTitle', 'Link a PDF to this board')}
          />
        </span>
      )}
      {tab && (tab.draft || tab.board?.editTrail) && (
        <span className="board-tab-edited" data-testid="board-tab-edited" title={t('boardTab.edited', 'Edited copy of {file}', { file: tab.board?.editTrail?.original.name ?? tab.fileName })}><IconPencil size={13} /></span>
      )}
      <span className="dv-default-tab-content" title={title}>{named?.version !== undefined ? named.title : title}</span>
      {version !== undefined && <span className="board-tab-version" data-testid="board-tab-version" translate="no">{`v${version}`}</span>}
      {!!tab?.draft?.unsaved && (
        <span className="board-tab-unsaved" data-testid="board-tab-unsaved" role="img" title={t('boardTab.unsaved', '{n, plural, one {# change} other {# changes}} not in a file yet', { n: tab.draft.unsaved })}
          aria-label={t('boardTab.unsaved', '{n, plural, one {# change} other {# changes}} not in a file yet', { n: tab.draft.unsaved })} />
      )}
      <div
        className="dv-default-tab-action"
        onPointerDown={onBtnPointerDown}
        onClick={onClose}
      >
        <svg width="11" height="11" viewBox="0 0 11 11">
          <line x1="1" y1="1" x2="10" y2="10" stroke="currentColor" strokeWidth="1.5" />
          <line x1="10" y1="1" x2="1" y2="10" stroke="currentColor" strokeWidth="1.5" />
        </svg>
      </div>
    </div>
  );
}
