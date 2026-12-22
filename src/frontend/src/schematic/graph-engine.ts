import type { SchematicDocumentExtraction, SchematicEvidence, SchematicToken } from './types';
import type { CircuitGraph, CircuitGraphEdge, CircuitGraphNode, ExplicitConnectivityInput } from './graph-types';

function uniqueStrings(values: string[]): string[] {
  return [...new Set(values)];
}

function tokenNodeKind(token: SchematicToken): CircuitGraphNode['kind'] {
  if (token.kind === 'component-reference') return 'component';
  if (token.kind === 'net-label-candidate') return 'net-label';
  return 'pin-label';
}

/**
 * Build an evidence graph from extraction output.
 *
 * Important: this creates page/mention relationships only. It deliberately
 * does not infer pin-to-net, wire, junction or cross-page electrical edges
 * from text co-occurrence, proximity, or matching labels.
 */
export function buildCircuitGraph(extraction: SchematicDocumentExtraction): CircuitGraph {
  const nodes = new Map<string, CircuitGraphNode>();
  const edges = new Map<string, CircuitGraphEdge>();
  const warnings = [...extraction.warnings];

  function upsertNode(node: CircuitGraphNode): void {
    const current = nodes.get(node.id);
    if (!current) {
      nodes.set(node.id, { ...node, evidenceIds: uniqueStrings(node.evidenceIds) });
      return;
    }
    current.evidenceIds = uniqueStrings([...current.evidenceIds, ...node.evidenceIds]);
  }

  function upsertEdge(edge: CircuitGraphEdge): void {
    const current = edges.get(edge.id);
    if (!current) {
      edges.set(edge.id, { ...edge, evidenceIds: uniqueStrings(edge.evidenceIds) });
      return;
    }
    current.evidenceIds = uniqueStrings([...current.evidenceIds, ...edge.evidenceIds]);
  }

  for (const page of extraction.pages) {
    const pageId = 'page:' + page.pageIndex;
    upsertNode({
      id: pageId,
      kind: 'page',
      label: 'Page ' + (page.pageIndex + 1),
      normalizedLabel: String(page.pageIndex),
      pageIndex: page.pageIndex,
      evidenceIds: [],
    });

    for (const token of page.tokens) {
      const kind = tokenNodeKind(token);
      const nodeId = kind + ':' + token.normalized;
      upsertNode({
        id: nodeId,
        kind,
        label: token.value,
        normalizedLabel: token.normalized,
        pageIndex: page.pageIndex,
        evidenceIds: [token.evidence.id],
      });
      const relation = kind === 'component'
        ? 'mentions-component'
        : kind === 'net-label'
          ? 'mentions-net-label'
          : 'mentions-pin-label';
      upsertEdge({
        id: pageId + '->' + nodeId + ':' + relation,
        from: pageId,
        to: nodeId,
        relation,
        status: 'candidate',
        evidenceIds: [token.evidence.id],
      });
    }
  }

  if (extraction.pages.length === 0) warnings.push('No extracted pages were supplied to the circuit graph builder.');
  return { schemaVersion: 1, nodes: [...nodes.values()], edges: [...edges.values()], warnings };
}

/**
 * Add a connectivity edge only when the caller supplies explicit, verified
 * evidence. Candidate OCR/text matches are intentionally rejected.
 */
export function addExplicitConnectivity(
  graph: CircuitGraph,
  input: ExplicitConnectivityInput,
): CircuitGraph {
  const nodeIds = new Set(graph.nodes.map(node => node.id));
  if (!nodeIds.has(input.from) || !nodeIds.has(input.to)) {
    throw new Error('Connectivity endpoints must exist in the circuit graph.');
  }
  if (!input.evidence.id.trim() || input.evidence.status !== input.status) {
    throw new Error('Connectivity evidence must be present and match the requested verified status.');
  }
  if (input.status === 'verified' && input.evidence.method === 'ocr') {
    throw new Error('OCR-only evidence cannot establish verified electrical connectivity.');
  }
  if (input.status === 'manual_confirmed' && input.connectionKind !== 'manual-confirmation') {
    throw new Error('Manual-confirmed connectivity must use manual-confirmation provenance.');
  }
  if (input.status === 'verified' && input.connectionKind === 'manual-confirmation') {
    throw new Error('Verified extracted connectivity cannot claim manual-confirmation provenance.');
  }

  const id = input.from + '->' + input.to + ':' + input.relation;
  const existing = graph.edges.find(edge => edge.id === id);
  const edge: CircuitGraphEdge = {
    id,
    from: input.from,
    to: input.to,
    relation: input.relation,
    status: input.status,
    connectionKind: input.connectionKind,
    evidenceIds: [input.evidence.id],
  };
  if (existing) {
    return {
      ...graph,
      edges: graph.edges.map(item => item.id === id
        ? { ...item, evidenceIds: uniqueStrings([...item.evidenceIds, input.evidence.id]) }
        : item),
    };
  }
  return { ...graph, edges: [...graph.edges, edge] };
}

/** Return graph nodes associated with a page, preserving graph insertion order. */
export function getPageGraphNodes(graph: CircuitGraph, pageIndex: number): CircuitGraphNode[] {
  const pageId = 'page:' + pageIndex;
  const connected = new Set(
    graph.edges.filter(edge => edge.from === pageId && edge.relation === 'contains').map(edge => edge.to),
  );
  // Mention edges are the actual page-scoped evidence links in schema v1.
  for (const edge of graph.edges) {
    if (edge.from === pageId && edge.relation.startsWith('mentions-')) connected.add(edge.to);
  }
  return graph.nodes.filter(node => node.id === pageId || connected.has(node.id));
}
