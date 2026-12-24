import { useCallback, useRef, useSyncExternalStore } from 'react';
import type { IDockviewPanelHeaderProps } from 'dockview-react';
import { useBoardStore } from '../hooks/useBoardStore';
import { usePdfDoc } from '../hooks/usePdfStore';
import { boardStore } from '../store/board-store';
import { databankStore } from '../store/databank-store';
import { pdfStore } from '../store/pdf-store';
import { isAutoSwitchLinked, setAutoSwitchLinked, onAutoSwitchChange } from '../store/dockview-api';
import { BindLink } from './BindLink';
import { useT } from '../i18n/react';

/** Subscribes to dockview title changes via useSyncExternalStore — avoids the
 *  effect-setState race that dockview's own useTitle has. Mirrors BoardTab. */
function useTitle(api: IDockviewPanelHeaderProps['api']): string {
  return useSyncExternalStore(
    (cb) => {
      const disposable = api.onDidTitleChange(cb);
      return () => disposable.dispose();
    },
    () => api.title ?? '',
  );
}

// Stable snapshot of open PDF names for useSyncExternalStore (the store getter
// builds a fresh array per call). Module-level cache, invalidated on every
// pdfStore notify — same pattern as BoardTab.
let _pdfNamesCache: string[] | null = null;
pdfStore.subscribe(() => { _pdfNamesCache = null; });
function getPdfNamesSnapshot(): string[] {
  if (!_pdfNamesCache) _pdfNamesCache = pdfStore.loadedFileNames;
  return _pdfNamesCache;
}

/**
 * PDF-specific dockview tab header. Mirrors BoardTab's structure (close button,
 * middle-click close) and hosts the ∞ link control in the tab itself rather
 * than the PDF toolbar — symmetric with the board tab. The BindLink links the
 * PDF to a boardview (single-select) and cross-links to another open PDF; the
 * `fixedDropdown` variant portals the menu to <body> so it isn't clipped by the
 * transformed tab-header container (see BoardTab / the bindlink portal fix).
 */
export function PdfTab(props: IDockviewPanelHeaderProps<{ pdfFileName?: string }>) {
  const t = useT();
  const { api, params } = props;
  const title = useTitle(api);
  const { tabs } = useBoardStore();
  const pdfFileName = params.pdfFileName ?? '';
  const { linkedDoc } = usePdfDoc(pdfFileName);
  const pdfNames = useSyncExternalStore((cb) => pdfStore.subscribe(cb), getPdfNamesSnapshot);
  const autoSwitchLinked = useSyncExternalStore(onAutoSwitchChange, isAutoSwitchLinked);

  const boundBoardTabs = tabs.filter(tab => tab.pdfFileNames.includes(pdfFileName));
  // A board and its edited copy go by one file name, and are linked together.
  const boardTabNames = [...new Set(tabs.map(tab => tab.fileName))];
  const otherPdfs = pdfNames.filter(n => n !== pdfFileName);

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

  // Bind this PDF to a board (single-select: unbind current, bind selected).
  const handleBindBoard = useCallback((boardFileName: string | null) => {
    const bound = tabs.filter(tab => tab.pdfFileNames.includes(pdfFileName));
    for (const tab of bound) {
      if (tab.fileName === boardFileName) continue;   // keep the board being (re)picked — don't churn its row
      boardStore.removePdfBinding(tab.id, pdfFileName);
      void databankStore.setBoardPdfBinding(tab.fileName, pdfFileName, false).catch(() => {});
    }
    if (boardFileName !== null) {
      const targets = tabs.filter(tab => tab.fileName === boardFileName && !tab.pdfFileNames.includes(pdfFileName));   // only if not already bound
      for (const target of targets) boardStore.addPdfBinding(target.id, pdfFileName);
      if (targets.length) void databankStore.setBoardPdfBinding(boardFileName, pdfFileName, true).catch(() => {});
    }
  }, [tabs, pdfFileName]);

  // Cross-link this PDF to another open PDF (1:1). null / current partner = unlink.
  const handleLinkPdf = useCallback((name: string | null) => {
    if (name === null || name === linkedDoc) pdfStore.unlinkDoc(pdfFileName);
    else pdfStore.linkDocs(pdfFileName, name);
  }, [linkedDoc, pdfFileName]);

  const showLink = boardTabNames.length > 0 || otherPdfs.length > 0;

  return (
    <div
      data-testid="dockview-dv-default-tab"
      className="dv-default-tab"
      onPointerDown={onPointerDown}
      onPointerUp={onPointerUp}
      onPointerLeave={onPointerLeave}
    >
      {showLink && (
        <span
          className="board-tab-bindlink"
          // Keep BindLink interactions out of dockview's tab drag/activate and
          // out of the middle-click-close tracking above.
          onPointerDown={(e) => e.stopPropagation()}
          onPointerUp={(e) => e.stopPropagation()}
        >
          <BindLink
            boundNames={[...new Set(boundBoardTabs.map(tab => tab.fileName))]}
            options={boardTabNames}
            onToggle={handleBindBoard}
            primaryLabel={/* i18n: section header in the PDF tab's link menu — the board files this PDF can be linked to */ t('pdf.tab.boardview', 'Boardview')}
            unlinkedLabel={/* i18n: the link control's caption while no board is linked */ t('pdf.tab.linkBoard', 'Link board…')}
            fixedDropdown
            title={boundBoardTabs.length > 0
              ? t('pdf.tab.linkedTitle', 'Board: {boards} — click to manage', { boards: boundBoardTabs.map(tab => tab.fileName).join(', ') })
              : t('pdf.tab.unlinkedTitle', 'Link this PDF to a boardview')}
            headerItem={boardTabNames.length > 0 ? {
              // i18n: checkbox in the link menu — activating this PDF also brings its linked board tab to the front
              label: t('pdf.tab.autoSwitch', 'auto switch boardview'),
              checked: autoSwitchLinked,
              onChange: setAutoSwitchLinked,
            } : undefined}
            secondary={{
              // i18n: section header — link this PDF to another open PDF so lookups jump between them
              label: t('pdf.tab.crossLink', 'Cross-link PDF'),
              boundNames: linkedDoc ? [linkedDoc] : [],
              options: otherPdfs,
              onToggle: handleLinkPdf,
            }}
          />
        </span>
      )}
      <span className="dv-default-tab-content" title={title}>{title}</span>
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
