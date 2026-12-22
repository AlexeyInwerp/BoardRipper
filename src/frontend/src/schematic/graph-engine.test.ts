import { describe, expect, it } from 'vitest';
import { addExplicitConnectivity, buildCircuitGraph, getPageGraphNodes } from './graph-engine';
import type { SchematicDocumentExtraction, SchematicEvidence } from './types';

function evidence(id: string, status: SchematicEvidence['status'] = 'verified', method: SchematicEvidence['method'] = 'native-pdf-text'): SchematicEvidence {
  return {
    id, status, method, pageIndex: 0, sourceText: id, normalizedText: id,
    bounds: { x: 10, y: 20, width: 8, height: 10 }, itemIndex: 0,
  };
}

function extraction(): SchematicDocumentExtraction {
  const u1 = evidence('u1', 'candidate');
  const rail = evidence('rail', 'candidate');
  return {
    sourceName: 'test.pdf', pageCount: 2, extractedPageCount: 2, method: 'native-pdf-text', warnings: [],
    pages: [
      { pageIndex: 0, itemCount: 2, textItemCount: 2, warnings: [], tokens: [
        { id: u1.id, kind: 'component-reference', value: 'U1', normalized: 'U1', evidence: u1 },
        { id: rail.id, kind: 'net-label-candidate', value: 'PP3V3_S5', normalized: 'PP3V3_S5', evidence: rail },
      ] },
      { pageIndex: 1, itemCount: 0, textItemCount: 0, warnings: ['empty page'], tokens: [] },
    ],
  };
}

describe('deterministic circuit graph', () => {
  it('creates page, component and net-label nodes from extraction evidence', () => {
    const graph = buildCircuitGraph(extraction());
    expect(graph.nodes.map(node => node.id)).toEqual(expect.arrayContaining([
      'page:0', 'page:1', 'component:U1', 'net-label:PP3V3_S5',
    ]));
    expect(graph.edges.some(edge => edge.relation === 'mentions-component')).toBe(true);
    expect(graph.edges.some(edge => edge.relation === 'mentions-net-label')).toBe(true);
  });

  it('does not infer electrical connectivity from co-occurring text', () => {
    const graph = buildCircuitGraph(extraction());
    expect(graph.edges.some(edge => ['pin-on-net', 'wire-connects', 'cross-page-reference'].includes(edge.relation))).toBe(false);
    expect(graph.edges.every(edge => edge.status === 'candidate')).toBe(true);
  });

  it('retains page-scoped evidence and extraction warnings', () => {
    const graph = buildCircuitGraph(extraction());
    expect(getPageGraphNodes(graph, 0).map(node => node.id)).toEqual([
      'page:0', 'component:U1', 'net-label:PP3V3_S5',
    ]);
    expect(graph.warnings).toContain('empty page');
  });

  it('allows explicit verified connectivity with matching non-OCR evidence', () => {
    const graph = buildCircuitGraph(extraction());
    const next = addExplicitConnectivity(graph, {
      from: 'component:U1', to: 'net-label:PP3V3_S5', relation: 'pin-on-net',
      status: 'verified', connectionKind: 'wire-junction', evidence: evidence('wire-join'),
    });
    expect(next.edges.some(edge => edge.relation === 'pin-on-net' && edge.status === 'verified')).toBe(true);
  });

  it('rejects OCR-only evidence for verified electrical connectivity', () => {
    const graph = buildCircuitGraph(extraction());
    expect(() => addExplicitConnectivity(graph, {
      from: 'component:U1', to: 'net-label:PP3V3_S5', relation: 'pin-on-net',
      status: 'verified', connectionKind: 'wire-junction', evidence: evidence('ocr-wire', 'verified', 'ocr'),
    })).toThrow(/OCR-only evidence/);
  });

  it('rejects missing endpoints and candidate evidence', () => {
    const graph = buildCircuitGraph(extraction());
    expect(() => addExplicitConnectivity(graph, {
      from: 'component:missing', to: 'net-label:PP3V3_S5', relation: 'pin-on-net',
      status: 'verified', connectionKind: 'wire-junction', evidence: evidence('wire-join'),
    })).toThrow(/endpoints/);
    expect(() => addExplicitConnectivity(graph, {
      from: 'component:U1', to: 'net-label:PP3V3_S5', relation: 'pin-on-net',
      status: 'candidate' as 'verified', connectionKind: 'wire-junction', evidence: evidence('candidate', 'candidate'),
    })).toThrow(/match/);
  });

  it('deduplicates evidence when the same explicit edge is added twice', () => {
    const graph = buildCircuitGraph(extraction());
    const first = addExplicitConnectivity(graph, {
      from: 'component:U1', to: 'net-label:PP3V3_S5', relation: 'pin-on-net',
      status: 'verified', connectionKind: 'wire-junction', evidence: evidence('wire-1'),
    });
    const second = addExplicitConnectivity(first, {
      from: 'component:U1', to: 'net-label:PP3V3_S5', relation: 'pin-on-net',
      status: 'verified', connectionKind: 'wire-junction', evidence: evidence('wire-2'),
    });
    expect(second.edges.find(edge => edge.relation === 'pin-on-net')?.evidenceIds).toEqual(['wire-1', 'wire-2']);
  });
});
