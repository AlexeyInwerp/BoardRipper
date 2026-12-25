import type { CircuitGraph, CircuitGraphNode } from './graph-types';

export type PowerRailKind = 'ground' | 'power' | 'unknown';
export type ConnectivityStatus = 'verified' | 'manual_confirmed' | 'candidate' | 'unknown';

export interface PowerRailConnection {
  componentNodeId: string;
  component: string;
  status: 'verified' | 'manual_confirmed';
  evidenceIds: string[];
}

export interface PowerRailFinding {
  netNodeId: string;
  label: string;
  kind: PowerRailKind;
  pageIndexes: number[];
  connections: PowerRailConnection[];
  evidenceIds: string[];
  warnings: string[];
}

export interface ConnectivityAudit {
  verifiedEdges: number;
  manualConfirmedEdges: number;
  candidateEdges: number;
  unknownEdges: number;
  rejectedEdges: number;
  warnings: string[];
}

export interface PowerAnalysisResult {
  schemaVersion: 1;
  rails: PowerRailFinding[];
  connectivity: ConnectivityAudit;
  warnings: string[];
}

const GROUND_LABEL = /^(?:GND|AGND|DGND|PGND|SGND|GROUND|VSS|VSSA|VSSD)$/i;
const POWER_LABEL = /^(?:VBAT|VSYS|VIN|VOUT|VCC|VDD|VCORE|VREF|PP[A-Z0-9_+.-]*|[+-]?\\d+(?:V\\d+)?(?:_[A-Z0-9]+)*|[A-Z][A-Z0-9]*(?:_[A-Z0-9+.-]+)+)$/i;

function classifyRail(label: string): PowerRailKind {
  const value = label.trim();
  if (GROUND_LABEL.test(value)) return 'ground';
  if (POWER_LABEL.test(value)) return 'power';
  return 'unknown';
}

function pageIndexes(node: CircuitGraphNode, graph: CircuitGraph): number[] {
  const pages = new Set<number>();
  if (node.pageIndex !== undefined) pages.add(node.pageIndex);
  for (const edge of graph.edges) {
    if (edge.to === node.id && edge.from.startsWith('page:')) {
      const page = Number(edge.from.slice(5));
      if (Number.isInteger(page) && page >= 0) pages.add(page);
    }
  }
  return [...pages].sort((a, b) => a - b);
}

/**
 * Analyze only explicit graph connectivity. Candidate mentions and lexical
 * BoardView matches are deliberately excluded from electrical conclusions.
 * This is a deterministic evidence report, not an automatic fault diagnosis.
 */
export function analyzePowerRails(graph: CircuitGraph): PowerAnalysisResult {
  const nodeById = new Map(graph.nodes.map(node => [node.id, node]));
  const connectivity: ConnectivityAudit = {
    verifiedEdges: 0, manualConfirmedEdges: 0, candidateEdges: 0,
    unknownEdges: 0, rejectedEdges: 0, warnings: [],
  };
  const warnings = [...graph.warnings];
  const acceptedConnectivityEdgeIds = new Set<string>();

  for (const edge of graph.edges) {
    if (edge.status === 'candidate') {
      connectivity.candidateEdges++;
      continue;
    }
    if (edge.status === 'unknown') {
      connectivity.unknownEdges++;
      continue;
    }
    const from = nodeById.get(edge.from);
    const to = nodeById.get(edge.to);
    const hasExplicitRelation = edge.relation === 'pin-on-net' || edge.relation === 'wire-connects' || edge.relation === 'cross-page-reference';
    const hasEvidence = edge.evidenceIds.length > 0;
    const validProvenance = edge.status === 'manual_confirmed'
      ? edge.connectionKind === 'manual-confirmation'
      : edge.connectionKind !== undefined && edge.connectionKind !== 'manual-confirmation';
    if (!from || !to || !hasExplicitRelation || !hasEvidence || !validProvenance) {
      connectivity.rejectedEdges++;
      connectivity.warnings.push('Rejected malformed explicit-connectivity edge: ' + edge.id);
      continue;
    }
    acceptedConnectivityEdgeIds.add(edge.id);
    if (edge.status === 'verified') connectivity.verifiedEdges++;
    else if (edge.status === 'manual_confirmed') connectivity.manualConfirmedEdges++;
  }

  const rails: PowerRailFinding[] = graph.nodes
    .filter(node => node.kind === 'net-label')
    .map(node => {
      const kind = classifyRail(node.label);
      const connections: PowerRailConnection[] = [];
      const evidenceIds = new Set(node.evidenceIds);
      const railWarnings: string[] = [];
      for (const edge of graph.edges) {
        if (!acceptedConnectivityEdgeIds.has(edge.id)) continue;
        if (edge.to !== node.id && edge.from !== node.id) continue;
        const otherId = edge.from === node.id ? edge.to : edge.from;
        const other = nodeById.get(otherId);
        if (!other || other.kind !== 'component') continue;
        if (edge.relation !== 'pin-on-net' && edge.relation !== 'wire-connects') continue;
        if (edge.status !== 'verified' && edge.status !== 'manual_confirmed') continue;
        connections.push({
          componentNodeId: other.id,
          component: other.label,
          status: edge.status,
          evidenceIds: [...edge.evidenceIds],
        });
        edge.evidenceIds.forEach(id => evidenceIds.add(id));
      }
      if (kind === 'unknown') railWarnings.push('Label is not classified as a recognized power or ground rail.');
      if (connections.length === 0) railWarnings.push('No verified or manually confirmed component connectivity is available for this label.');
      return {
        netNodeId: node.id,
        label: node.label,
        kind,
        pageIndexes: pageIndexes(node, graph),
        connections,
        evidenceIds: [...evidenceIds],
        warnings: railWarnings,
      };
    });

  if (connectivity.candidateEdges > 0) warnings.push('Candidate text/mention edges were excluded from electrical connectivity analysis.');
  if (connectivity.rejectedEdges > 0) warnings.push(connectivity.rejectedEdges + ' malformed explicit-connectivity edge(s) were excluded.');
  if (rails.length === 0) warnings.push('No schematic net-label nodes are available for power-rail analysis.');
  return { schemaVersion: 1, rails, connectivity, warnings: [...warnings, ...connectivity.warnings] };
}
