import { useMemo, useSyncExternalStore } from 'react';
import { boardStore } from '../store/board-store';
import { pdfStore } from '../store/pdf-store';
import { extractSchematicFromPdfStore } from '../schematic/extractor';
import { buildCircuitGraph } from '../schematic/graph-engine';
import { linkBoardToSchematic } from '../schematic/board-linker';

/** First integrated read-only analyzer panel. It consumes only the active
 * BoardView and PDF text already cached by PdfStore; it never starts a second
 * PDF load or extraction pipeline. */
export function SchematicIntelligencePanel() {
  const boardVersion = useSyncExternalStore(
    (notify) => boardStore.subscribe(notify),
    () => boardStore.activeTabId + ':' + boardStore.fileName + ':' + boardStore.selection.partIndex + ':' + boardStore.selection.pinIndex,
  );
  const pdfVersion = useSyncExternalStore(
    (notify) => pdfStore.subscribe(notify),
    () => pdfStore.fileName + ':' + pdfStore.currentPage + ':' + pdfStore.pageCount,
  );
  void boardVersion;
  void pdfVersion;

  const board = boardStore.board;
  const pdfName = pdfStore.fileName;
  const extraction = useMemo(() => {
    if (!pdfName || !pdfStore.documentByName(pdfName)) return null;
    return extractSchematicFromPdfStore(pdfStore, pdfName);
  }, [pdfName, pdfStore.pageCount, pdfStore.currentPage]);
  const graph = useMemo(() => extraction ? buildCircuitGraph(extraction) : null, [extraction]);
  const linked = useMemo(() => board && graph ? linkBoardToSchematic(board, graph) : null, [board, graph]);

  if (!board) {
    return <section style={{ padding: 16, color: 'var(--dv-color)' }}>
      <h2>AI Schematic Analyzer</h2>
      <p>Open a BoardView file to begin component and net matching.</p>
    </section>;
  }

  return (
    <section style={{ height: '100%', overflow: 'auto', padding: 16, color: 'var(--dv-color)', fontSize: 13 }}>
      <h2 style={{ marginTop: 0 }}>AI Schematic Analyzer</h2>
      <p><strong>Board:</strong> {boardStore.fileName}</p>
      <p><strong>Active schematic PDF:</strong> {pdfName || 'No active PDF'}</p>
      {!pdfName && <p>Open a schematic PDF and wait for its native text extraction to populate the existing PDF cache.</p>}
      {pdfName && !extraction && <p>PDF text cache is not available yet. No duplicate extraction was started.</p>}
      {extraction && <>
        <p><strong>PDF pages:</strong> {extraction.extractedPageCount} / {extraction.pageCount}</p>
        <p><strong>Graph:</strong> {graph?.nodes.length ?? 0} nodes · {graph?.edges.length ?? 0} mention edges</p>
        {extraction.warnings.length > 0 && <details>
          <summary>Extraction warnings ({extraction.warnings.length})</summary>
          <ul>{extraction.warnings.slice(0, 20).map((warning, index) => <li key={index}>{warning}</li>)}</ul>
        </details>}
      </>}
      {linked && <>
        <h3>Matching summary</h3>
        <p>Components: {linked.summary.components.matched} matched · {linked.summary.components.ambiguous} ambiguous · {linked.summary.components.unmatched} unmatched</p>
        <p>Nets: {linked.summary.nets.matched} matched · {linked.summary.nets.ambiguous} ambiguous · {linked.summary.nets.unmatched} unmatched</p>
        <p>Pins: {linked.summary.pins.matched} candidate · {linked.summary.pins.ambiguous} ambiguous · {linked.summary.pins.unmatched} unmatched</p>
        <p style={{ color: 'var(--dv-color)' }}>Matches are lexical evidence only. They do not prove electrical connectivity.</p>
        <h3>Component matches</h3>
        <div style={{ display: 'grid', gap: 6 }}>
          {linked.matches.filter(match => match.entityKind === 'component').map(match => {
            const partIndex = board.parts.findIndex(part => part.name === match.boardEntityId);
            return <button
              key={match.id}
              type="button"
              disabled={partIndex < 0}
              onClick={() => { if (partIndex >= 0) boardStore.selectPart(partIndex, { cause: 'search' }); }}
              style={{ textAlign: 'left', padding: '8px 10px', border: '1px solid var(--dv-separator-color)', borderRadius: 4, background: 'var(--dv-group-view-background-color)', color: 'var(--dv-color)', cursor: partIndex < 0 ? 'default' : 'pointer' }}
            >
              <strong>{match.boardLabel}</strong> — {match.status} · {match.schematicNodeIds.length} schematic occurrence(s)
              {match.warnings.length > 0 && <small style={{ display: 'block', opacity: 0.75 }}>{match.warnings[0]}</small>}
            </button>;
          })}
        </div>
      </>}
      {linked && linked.warnings.length > 0 && <details>
        <summary>Linker warnings ({linked.warnings.length})</summary>
        <ul>{linked.warnings.slice(0, 20).map((warning, index) => <li key={index}>{warning}</li>)}</ul>
      </details>}
    </section>
  );
}
