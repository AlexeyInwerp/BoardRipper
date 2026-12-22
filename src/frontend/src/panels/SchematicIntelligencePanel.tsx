import { useMemo, useState, useSyncExternalStore } from 'react';
import { boardStore } from '../store/board-store';
import { pdfStore } from '../store/pdf-store';
import { extractSchematicFromPdfStore } from '../schematic/extractor';
import { buildCircuitGraph } from '../schematic/graph-engine';
import { linkBoardToSchematic } from '../schematic/board-linker';
import { analyzePowerRails } from '../schematic/power-analysis';
import { assessRailVoltage } from '../schematic/voltage-assessment';
import { buildComponentDiagnosis } from '../schematic/component-diagnosis';
import { boardPanelId, pdfPanelId, getDockviewApi } from '../store/dockview-api';

/** Read-only schematic intelligence view over the active BoardView and the
 * already-cached PDF text. Navigation uses PdfStore's existing page API. */
export function SchematicIntelligencePanel() {
  const boardVersion = useSyncExternalStore(
    (notify) => boardStore.subscribe(notify),
    () => boardStore.activeTabId + ':' + boardStore.fileName + ':' + boardStore.selection.partIndex + ':' + boardStore.selection.pinIndex + ':' + boardStore.selection.highlightedNet,
  );
  const pdfVersion = useSyncExternalStore(
    (notify) => pdfStore.subscribe(notify),
    () => pdfStore.fileName + ':' + pdfStore.currentPage + ':' + pdfStore.pageCount + ':' + pdfStore.textExtractProgress,
  );
  void boardVersion;
  void pdfVersion;

  const board = boardStore.board;
  const selectedPart = boardStore.selectedPart;
  const selectedPin = boardStore.selectedPin;
  const selectedNetName = selectedPin?.net || boardStore.selection.highlightedNet;
  const pdfName = pdfStore.fileName;
  const [railMeasurements, setRailMeasurements] = useState<Record<string, { min: string; max: string; measured: string }>>(() => {
    try {
      if (typeof localStorage === 'undefined') return {};
      const saved = localStorage.getItem('dtit-boardripper-rail-measurements-v1');
      return saved ? JSON.parse(saved) as Record<string, { min: string; max: string; measured: string }> : {};
    } catch { return {}; }
  });
  const extraction = useMemo(() => {
    if (!pdfName || !pdfStore.documentByName(pdfName)) return null;
    return extractSchematicFromPdfStore(pdfStore, pdfName);
  }, [pdfName, pdfStore.pageCount, pdfStore.textExtractProgress]);
  const graph = useMemo(() => extraction ? buildCircuitGraph(extraction) : null, [extraction]);
  const linked = useMemo(() => board && graph ? linkBoardToSchematic(board, graph) : null, [board, graph]);
  const powerAnalysis = useMemo(() => graph ? analyzePowerRails(graph) : null, [graph]);
  const componentDiagnosis = useMemo(() => {
    if (!selectedPart || !powerAnalysis) return null;
    const measurements: Record<string, { expectedMinV: number | null; expectedMaxV: number | null; measuredV: number | null }> = {};
    for (const rail of powerAnalysis.rails) {
      const values = railMeasurements[boardStore.fileName + '::' + rail.netNodeId];
      if (!values) continue;
      const parse = (value: string) => value.trim() === '' ? null : Number(value);
      measurements[rail.netNodeId] = { expectedMinV: parse(values.min), expectedMaxV: parse(values.max), measuredV: parse(values.measured) };
    }
    return buildComponentDiagnosis(selectedPart.name, powerAnalysis.rails, measurements);
  }, [selectedPart?.name, powerAnalysis, railMeasurements, boardStore.fileName]);

  const selectedMatch = selectedPart && linked
    ? linked.matches.find(match => match.entityKind === 'component' && match.boardEntityId === selectedPart.name)
    : undefined;
  const pagesFor = (match: typeof selectedMatch) => [...new Set(
    (match?.evidence ?? []).filter(item => item.source === 'schematic').flatMap(item => item.pageIndexes),
  )].sort((a, b) => a - b);

  const evidenceForPage = (match: typeof selectedMatch, pageIndex: number) =>
    (match?.evidence ?? [])
      .filter(item => item.source === 'schematic' && item.pageIndexes.includes(pageIndex))
      .map(item => ({ kind: item.kind, value: item.value, evidenceIds: item.evidenceIds }));

  const openPage = (pageIndex: number) => {
    // Schematic evidence stores zero-based page indexes; PdfStore navigation is 1-based.
    if (pdfName && pdfStore.fileName !== pdfName) pdfStore.switchTo(pdfName);
    pdfStore.goToPage(pageIndex + 1);
  };

  const highlightComponent = (componentName: string, pageIndex: number) => {
    if (!pdfName) return;
    if (pdfStore.fileName !== pdfName) pdfStore.switchTo(pdfName);
    // Reuse the PDF viewer's native text-search overlay. This highlights all
    // exact text occurrences; the selected evidence page is then brought into view.
    pdfStore.searchText(componentName, 'lookup');
    pdfStore.goToPage(pageIndex + 1);
  };

  const openAndHighlightSchematic = (componentName: string, pageIndex: number) => {
    if (!pdfName) return;
    if (pdfStore.fileName !== pdfName) pdfStore.switchTo(pdfName);
    // Keep navigation explicit: a BoardView selection alone never forces a PDF jump.
    pdfStore.searchText(componentName, 'lookup');
    pdfStore.goToPage(pageIndex + 1);
    getDockviewApi()?.getPanel(pdfPanelId(pdfName))?.api.setActive();
  };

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
      {selectedPart && <section style={{ margin: '14px 0', padding: 10, border: '1px solid var(--dv-separator-color)', borderRadius: 5 }}>
        <h3 style={{ marginTop: 0 }}>Selected BoardView component: {selectedPart.name}</h3>
        {!selectedMatch || pagesFor(selectedMatch).length === 0
          ? <p>No exact schematic page match is currently available for this component.</p>
          : <>
            <p>Match status: <strong>{selectedMatch.status}</strong>. Matching is lexical evidence, not proof of electrical connectivity.</p>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
              {pagesFor(selectedMatch).map(pageIndex => <button key={pageIndex} type="button" onClick={() => openPage(pageIndex)}
                style={{ padding: '6px 9px', border: '1px solid var(--dv-separator-color)', borderRadius: 4, background: 'var(--dv-group-view-background-color)', color: 'var(--dv-color)', cursor: 'pointer' }}>
                Open page {pageIndex + 1}
              </button>)}
              {pagesFor(selectedMatch).map(pageIndex => <button key={'hl-' + pageIndex} type="button" onClick={() => highlightComponent(selectedPart.name, pageIndex)}
                style={{ padding: '6px 9px', border: '1px solid var(--dv-separator-color)', borderRadius: 4, background: 'var(--dv-group-view-background-color)', color: 'var(--dv-color)', cursor: 'pointer' }}>
                Highlight {selectedPart.name} · page {pageIndex + 1}
              </button>)}
              {pagesFor(selectedMatch).map(pageIndex => <button key={'go-hl-' + pageIndex} type="button" onClick={() => openAndHighlightSchematic(selectedPart.name, pageIndex)}
                style={{ padding: '6px 9px', border: '1px solid var(--dv-separator-color)', borderRadius: 4, background: 'var(--dv-group-view-background-color)', color: 'var(--dv-color)', cursor: 'pointer' }}>
                Open + highlight · page {pageIndex + 1}
              </button>)}
            </div>
          </>}
      </section>}
      {selectedPart && selectedPin && <section style={{ margin: '14px 0', padding: 10, border: '1px solid var(--dv-separator-color)', borderRadius: 5 }}>
        <h3 style={{ marginTop: 0 }}>Selected pin cross-probe: {selectedPart.name} · {selectedPin.number}{selectedPin.name ? ' (' + selectedPin.name + ')' : ''}</h3>
        {(() => {
          const pinMatch = linked?.matches.find(match =>
            match.entityKind === 'pin' && match.boardEntityId === selectedPart.name + ':' + selectedPin.number,
          );
          const pageIndexes = pagesFor(pinMatch);
          return !pinMatch || pageIndexes.length === 0
            ? <p>No schematic pin-token page candidate was found. Pin number/name matching is lexical only.</p>
            : <>
              <p>Pin match status: <strong>{pinMatch.status}</strong>. This is a text-token candidate, not proof of a pin-to-net connection.</p>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                {pageIndexes.map(pageIndex => <button key={'pin-' + pageIndex} type="button" onClick={() => openAndHighlightSchematic(selectedPin.name || selectedPin.number, pageIndex)}
                  style={{ padding: '6px 9px', border: '1px solid var(--dv-separator-color)', borderRadius: 4, background: 'var(--dv-group-view-background-color)', color: 'var(--dv-color)', cursor: 'pointer' }}>
                  Open pin candidate · page {pageIndex + 1}
                </button>)}
              </div>
              {pinMatch.warnings.map((warning, index) => <small key={index} style={{ display: 'block', opacity: 0.75 }}>{warning}</small>)}
            </>;
        })()}
      </section>}
      {selectedNetName && <section style={{ margin: '14px 0', padding: 10, border: '1px solid var(--dv-separator-color)', borderRadius: 5 }}>
        <h3 style={{ marginTop: 0 }}>Selected net cross-probe: {selectedNetName}</h3>
        {(() => {
          const netMatch = linked?.matches.find(match => match.entityKind === 'net' && match.boardEntityId === selectedNetName);
          const pageIndexes = pagesFor(netMatch);
          return !netMatch || pageIndexes.length === 0
            ? <p>No exact net-label page match was found in the active schematic.</p>
            : <>
              <p>Net-label match status: <strong>{netMatch.status}</strong>. Exact label matching locates text; it does not independently verify the complete electrical net.</p>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                {pageIndexes.map(pageIndex => <button key={'net-' + pageIndex} type="button" onClick={() => openAndHighlightSchematic(selectedNetName, pageIndex)}
                  style={{ padding: '6px 9px', border: '1px solid var(--dv-separator-color)', borderRadius: 4, background: 'var(--dv-group-view-background-color)', color: 'var(--dv-color)', cursor: 'pointer' }}>
                  Open net label · page {pageIndex + 1}
                </button>)}
              </div>
              {netMatch.warnings.map((warning, index) => <small key={index} style={{ display: 'block', opacity: 0.75 }}>{warning}</small>)}
            </>;
        })()}
      </section>}
      {powerAnalysis && <>
        <section style={{ margin: '14px 0', padding: 10, border: '1px solid var(--dv-separator-color)', borderRadius: 5 }}>
          <h3 style={{ marginTop: 0 }}>Electrical connectivity audit</h3>
          <p>Verified: {powerAnalysis.connectivity.verifiedEdges} · Manual-confirmed: {powerAnalysis.connectivity.manualConfirmedEdges} · Candidate mentions excluded: {powerAnalysis.connectivity.candidateEdges} · Rejected malformed: {powerAnalysis.connectivity.rejectedEdges}</p>
          <p>Only explicit verified or manually confirmed pin/net and wire edges are counted as component connections. Text matches and page co-occurrence are not electrical proof.</p>
          <h3>Power rail candidates</h3>
          {powerAnalysis.rails.length === 0
            ? <p>No net-label candidates were extracted from the active schematic.</p>
            : <div style={{ display: 'grid', gap: 6 }}>
              {powerAnalysis.rails.map(rail => <div key={rail.netNodeId} style={{ padding: '8px 10px', border: '1px solid var(--dv-separator-color)', borderRadius: 4, background: 'var(--dv-group-view-background-color)' }}>
                <strong>{rail.label}</strong> — {rail.kind}
                <div>Page(s): {rail.pageIndexes.length > 0 ? rail.pageIndexes.map(page => <button key={page} type="button" onClick={() => openAndHighlightSchematic(rail.label, page)}
                  style={{ margin: '2px 4px 2px 0', padding: '3px 6px', border: '1px solid var(--dv-separator-color)', borderRadius: 3, background: 'transparent', color: 'var(--dv-color)', cursor: 'pointer' }}>
                  Open page {page + 1}
                </button>) : 'Unknown'}</div>
                <div>Explicit component connections: {rail.connections.length}</div>
                <div>Evidence records: {rail.evidenceIds.length}</div>
                <details>
                  <summary>Compare measured voltage (V)</summary>
                  {(() => {
                    const measurementKey = boardStore.fileName + '::' + rail.netNodeId;
                    const values = railMeasurements[measurementKey] ?? { min: '', max: '', measured: '' };
                    const parse = (value: string) => value.trim() === '' ? null : Number(value);
                    const assessment = assessRailVoltage({
                      expectedMinV: parse(values.min),
                      expectedMaxV: parse(values.max),
                      measuredV: parse(values.measured),
                    });
                    const update = (key: 'min' | 'max' | 'measured', value: string) =>
                      setRailMeasurements(current => {
                        const next = {
                          ...current,
                          [measurementKey]: { ...(current[measurementKey] ?? { min: '', max: '', measured: '' }), [key]: value },
                        };
                        try { localStorage.setItem('dtit-boardripper-rail-measurements-v1', JSON.stringify(next)); } catch { /* storage may be unavailable */ }
                        return next;
                      });
                    return <div style={{ display: 'grid', gap: 6, marginTop: 8 }}>
                      <label>Expected minimum (V)
                        <input type="number" min="0" step="any" value={values.min} onChange={event => update('min', event.target.value)} style={{ display: 'block', width: '100%' }} />
                      </label>
                      <label>Expected maximum (V)
                        <input type="number" min="0" step="any" value={values.max} onChange={event => update('max', event.target.value)} style={{ display: 'block', width: '100%' }} />
                      </label>
                      <label>Measured voltage (V)
                        <input type="number" min="0" step="any" value={values.measured} onChange={event => update('measured', event.target.value)} style={{ display: 'block', width: '100%' }} />
                      </label>
                      <strong>Assessment: {assessment.status}</strong>
                      {assessment.warning && <small>{assessment.warning}</small>}
                      <small>Expected limits must come from the applicable schematic/datasheet. Entries are saved locally in this browser profile; they are not uploaded or included in a report.</small>
                    </div>;
                  })()}
                </details>
                {rail.connections.length > 0 && <div>{rail.connections.map(item => item.component + ' [' + item.status + ']').join(', ')}</div>}
                {rail.warnings.map((warning, index) => <small key={index} style={{ display: 'block', opacity: 0.75 }}>{warning}</small>)}
              </div>)}
            </div>}
          {powerAnalysis.warnings.length > 0 && <details>
            <summary>Analysis warnings ({powerAnalysis.warnings.length})</summary>
            <ul>{powerAnalysis.warnings.slice(0, 20).map((warning, index) => <li key={index}>{warning}</li>)}</ul>
          </details>}
        </section>
      </>}
      {componentDiagnosis && selectedPart && <section style={{ margin: '14px 0', padding: 10, border: '1px solid var(--dv-separator-color)', borderRadius: 5 }}>
        <h3 style={{ marginTop: 0 }}>Evidence-based component diagnosis · {selectedPart.name}</h3>
        <p>Diagnostic support only. It uses measured rail values and explicit verified/manual-confirmed schematic connectivity; it does not automatically identify a defective component.</p>
        {componentDiagnosis.hypotheses.length === 0
          ? <p>No supported out-of-range rail hypothesis is available. {componentDiagnosis.warnings.join(' ')}</p>
          : componentDiagnosis.hypotheses.map(item => <div key={item.id} style={{ marginTop: 8, padding: 8, border: '1px solid var(--dv-separator-color)', borderRadius: 4 }}>
            <strong>{item.title}</strong>
            <p>{item.observation}</p>
            <small>Evidence: {item.supportingEvidenceIds.join(', ') || 'Not available'} · {item.evidenceStrength}</small>
            <p><strong>Recommended verification:</strong></p>
            <ol>{item.nextChecks.map((check, index) => <li key={index}>{check}</li>)}</ol>
            <small>{item.limitation}</small>
          </div>)}
        {componentDiagnosis.railAssessments.length > 0 && <p>Evaluated explicit rail connections: {componentDiagnosis.railAssessments.length}</p>}
      </section>}
      {linked && <>
        <h3>Matching summary</h3>
        <p>Components: {linked.summary.components.matched} matched · {linked.summary.components.ambiguous} ambiguous · {linked.summary.components.unmatched} unmatched</p>
        <p>Nets: {linked.summary.nets.matched} matched · {linked.summary.nets.ambiguous} ambiguous · {linked.summary.nets.unmatched} unmatched</p>
        <p>Pins: {linked.summary.pins.matched} candidate · {linked.summary.pins.ambiguous} ambiguous · {linked.summary.pins.unmatched} unmatched</p>
        <p>All matches are lexical evidence only. They do not prove pin-to-net or electrical connectivity.</p>
        <h3>Component matches</h3>
        <div style={{ display: 'grid', gap: 6 }}>
          {linked.matches.filter(match => match.entityKind === 'component').map(match => {
            const partIndex = board.parts.findIndex(part => part.name === match.boardEntityId);
            const pageIndexes = pagesFor(match);
            return <div key={match.id} style={{ display: 'grid', gap: 5, padding: '8px 10px', border: '1px solid var(--dv-separator-color)', borderRadius: 4, background: 'var(--dv-group-view-background-color)' }}>
              <button type="button" disabled={partIndex < 0}
                onClick={() => {
                  if (partIndex < 0) return;
                  boardStore.selectPart(partIndex, { cause: 'search', from: 'AI Schematic Analyzer' });
                  const tabId = boardStore.activeTabId;
                  if (tabId !== null) getDockviewApi()?.getPanel(boardPanelId(tabId))?.api.setActive();
                }}
                style={{ textAlign: 'left', padding: 0, border: 0, background: 'transparent', color: 'var(--dv-color)', cursor: partIndex < 0 ? 'default' : 'pointer' }}>
                <strong>{match.boardLabel}</strong> — {match.status} · {pageIndexes.length} page occurrence(s)
              </button>
              {pageIndexes.length > 0 && <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5 }}>
                {pageIndexes.map(pageIndex => <button key={pageIndex} type="button" onClick={() => openPage(pageIndex)}
                  style={{ padding: '4px 7px', border: '1px solid var(--dv-separator-color)', borderRadius: 3, background: 'transparent', color: 'var(--dv-color)', cursor: 'pointer' }}>
                  Page {pageIndex + 1}
                </button>)}
                {pageIndexes.map(pageIndex => <button key={'hl-' + pageIndex} type="button" onClick={() => highlightComponent(match.boardLabel, pageIndex)}
                  style={{ padding: '4px 7px', border: '1px solid var(--dv-separator-color)', borderRadius: 3, background: 'transparent', color: 'var(--dv-color)', cursor: 'pointer' }}>
                  Highlight on page {pageIndex + 1}
                </button>)}
                {pageIndexes.map(pageIndex => <button key={'go-hl-' + pageIndex} type="button" onClick={() => openAndHighlightSchematic(match.boardLabel, pageIndex)}
                  style={{ padding: '4px 7px', border: '1px solid var(--dv-separator-color)', borderRadius: 3, background: 'transparent', color: 'var(--dv-color)', cursor: 'pointer' }}>
                  Open + highlight · page {pageIndex + 1}
                </button>)}
              </div>}
              <details>
                <summary>Page evidence details</summary>
                {pageIndexes.length === 0
                  ? <p>No page-scoped schematic evidence is available.</p>
                  : pageIndexes.map(pageIndex => <div key={'evidence-' + pageIndex} style={{ marginTop: 6, padding: '6px 8px', borderLeft: '2px solid var(--dv-separator-color)' }}>
                    <strong>Page {pageIndex + 1}</strong>
                    {evidenceForPage(match, pageIndex).map((item, evidenceIndex) => <div key={item.kind + '-' + evidenceIndex}>
                      <span>{item.kind}: {item.value}</span>
                      {item.evidenceIds.length > 0 && <small style={{ display: 'block', opacity: 0.7 }}>Evidence records: {item.evidenceIds.length}</small>}
                    </div>)}
                  </div>)}
              </details>
              {match.warnings.length > 0 && <small style={{ opacity: 0.75 }}>{match.warnings[0]}</small>}
            </div>;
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
