import { useBoardStore } from '../hooks/useBoardStore';
import { useMemoryStat } from '../hooks/useMemoryStat';
import { getAllExtensions } from '../parsers/registry';
import { useT } from '../i18n/react';

declare const __APP_VERSION__: string;

export function StatusBar() {
  const { board, selection, selectedPart, selectedPin } = useBoardStore();
  const mem = useMemoryStat();
  const t = useT();

  return (
    <div className="statusbar" data-testid="statusbar">
      {board ? (
        <>
          {/* One string, not two text nodes: switching tabs removed the
              version node beside a translated format name and React threw,
              which unmounted the whole app (issue #36). A format is a name. */}
          <span title={t('status.format.title', 'Board file format')} translate="no">
            {board.formatVersion ? `${board.format} (${board.formatVersion})` : board.format}
          </span>
          <span className="statusbar-sep">|</span>
          <span title={t('status.version.title', 'BoardRipper version')}>v{__APP_VERSION__}</span>
          <span className="statusbar-sep">|</span>
          <span>{t('status.components', 'Components: {n}', { n: board.parts.length })}</span>
          <span className="statusbar-sep">|</span>
          <span>{t('status.nets', 'Nets: {n}', { n: board.nets.size })}</span>
          {board.nails.length > 0 && (
            <>
              <span className="statusbar-sep">|</span>
              <span>{/* i18n: test nails of a bed-of-nails tester, as listed in the boardview file; keep 'Nails' if there is no trade word */ t('status.nails', 'Nails: {n}', { n: board.nails.length })}</span>
            </>
          )}
          {board.traces && board.traces.length > 0 && (
            <>
              <span className="statusbar-sep">|</span>
              <span>{t('status.traces', 'Traces: {n}', { n: board.traces.length })}</span>
            </>
          )}
          {selectedPart && (
            <>
              <span className="statusbar-sep">|</span>
              <span translate="no">{t('status.selected', 'Selected: {name}', { name: selectedPart.name })}</span>
            </>
          )}
          {selectedPin && (
            <>
              <span className="statusbar-sep">|</span>
              <span translate="no">{t('status.pin', 'Pin: {pin} → {net}', { pin: selectedPin.name, net: selectedPin.net })}</span>
            </>
          )}
          {selection.highlightedNet && (
            <>
              <span className="statusbar-sep">|</span>
              <span translate="no">{t('status.net', 'Net: {net}', { net: selection.highlightedNet })}</span>
            </>
          )}
        </>
      ) : (
        <span>{t('status.idle', 'BoardRipper v{version} — Supports {formats} formats. Vibecoded by RipperDoc', { version: __APP_VERSION__, formats: getAllExtensions().join(', ') })}</span>
      )}
      {mem && (
        <>
          <span className="statusbar-sep">|</span>
          <span title={mem.title} data-testid="statusbar-mem">{mem.label}</span>
        </>
      )}
    </div>
  );
}
