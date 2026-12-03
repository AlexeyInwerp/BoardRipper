import { useEffect } from 'react';
import { useObdForBoard, type ObdData } from '../store/obd-store';
import { useT } from '../i18n/react';

/**
 * Compact OBD card for the Library file detail pane: variant chips,
 * board-level summary, and a link to the full upstream page. The big
 * measurement table that used to live here is gone — the data lives
 * in the BoardSidebar's Info tab now (where the user is actually
 * inspecting the board), so duplicating 1300 net rows in the file
 * listing was just visual noise.
 */
export function ObdSection({ boardNumber }: { boardNumber: string }) {
  const t = useT();
  const obd = useObdForBoard(boardNumber);

  useEffect(() => {
    if (boardNumber) obd.loadMatches();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [boardNumber]);

  if (!obd.indexSynced && (obd.matches === null || obd.matches.length === 0)) {
    return null;
  }
  if (obd.matches === null || obd.matches.length === 0) return null;

  const stale = (() => {
    if (!obd.indexSyncedAt) return false;
    const age = Date.now() - new Date(obd.indexSyncedAt).getTime();
    return age > 30 * 24 * 60 * 60 * 1000;
  })();

  // First fetched variant feeds the summary line. Picking arbitrary one is
  // fine — variants on the same board share the header comment.
  const firstFetched = obd.matches
    .map(m => ({ match: m, data: obd.dataByBpath.get(m.bpath) }))
    .find(x => x.data) as { match: typeof obd.matches[0]; data: ObdData } | undefined;

  const d = firstFetched?.data;
  const counts = d
    ? t('sidebar.obd.counts', '{nets, plural, one {{nets} net} other {{nets} nets}} · {comps, plural, one {{comps} component} other {{comps} components}}{sections, plural, =0 {} one { · {sections} repair section} other { · {sections} repair sections}}', {
        nets: d.nets.length,
        comps: d.components.length,
        sections: d.sections?.length ?? 0,
      })
    : t('sidebar.obd.notFetched', 'not fetched yet — click the board number');
  const summaryHint = t('sidebar.obd.summaryHint', "Readings and repair notes are shown in the board's Info tab when it is open.");

  // Two lines: what is there, and where to get it. The readings and notes
  // themselves live in the board sidebar's Info tab.
  return (
    <div className="library-detail-section obd-card" data-testid="obd-section">
      <div className="obd-card-line">
        {/* The site's name, not translated. */}
        <span className="obd-card-label" translate="no">OpenBoardData</span>
        {obd.matches.map(m => {
          const isFetched = m.fetched || obd.dataByBpath.has(m.bpath);
          const isFetching = obd.fetching.has(m.bpath);
          const leaf = m.bpath.slice(m.bpath.lastIndexOf('/') + 1);
          const upstreamUrl = `https://openboarddata.org/?a=showboardsolutions&bpath=${encodeURIComponent(m.bpath)}`;
          return (
            <span key={m.bpath} className="obd-card-variant">
              <button
                data-testid={`obd-chip-${leaf}`}
                data-fetched={isFetched ? 'true' : 'false'}
                className={`obd-card-chip ${isFetched ? 'fetched' : ''}`}
                onClick={() => obd.fetchBoard(m.bpath)}
                disabled={isFetching}
                title={isFetched
                  ? t('sidebar.obd.chipUpdate', 'Update from openboarddata.org')
                  : t('sidebar.obd.chipFetch', 'Fetch from openboarddata.org')}
              >
                <span translate="no">{leaf}</span>
                <span>{isFetching ? ' …' : isFetched ? ' ↻' : ' ↓'}</span>
              </button>
              <a
                href={upstreamUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="obd-card-upstream"
                title={t('sidebar.obd.openUpstream', 'Open {bpath} on openboarddata.org', { bpath: m.bpath })}
                data-testid={`obd-upstream-${leaf}`}
              >
                ↗
              </a>
            </span>
          );
        })}
        {stale && (
          <span className="obd-card-stale" data-testid="obd-stale-warning" title={t('sidebar.obd.staleTitle', 'The OpenBoardData index is over 30 days old — re-sync it in Settings ▸ Library')}>
            {/* i18n: one-word badge on the OpenBoardData card: the local index is over 30 days old */ t('sidebar.obd.stale', 'stale')}
          </span>
        )}
      </div>
      <div
        className="obd-card-counts"
        data-testid="obd-summary"
        title={d?.header.comment ? `${d.header.comment}\n\n${summaryHint}` : summaryHint}
      >
        {counts}
      </div>
    </div>
  );
}
