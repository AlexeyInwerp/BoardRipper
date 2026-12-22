import type { CircuitGraph, CircuitGraphNode } from './graph-types';
import { normalizeSchematicText } from './normalize';
import type {
  BoardSchematicBoard,
  BoardSchematicLinkOptions,
  BoardSchematicLinkResult,
  BoardSchematicMatch,
  LinkEvidence,
  LinkMatchStatus,
} from './board-linker-types';

function pageIndexes(node: CircuitGraphNode, graph: CircuitGraph): number[] {
  const pages = new Set<number>();
  if (node.pageIndex !== undefined) pages.add(node.pageIndex);
  for (const edge of graph.edges) {
    if (edge.to === node.id && edge.from.startsWith('page:')) {
      const page = Number(edge.from.slice('page:'.length));
      if (Number.isInteger(page) && page >= 0) pages.add(page);
    }
  }
  return [...pages].sort((a, b) => a - b);
}

function mentionEvidence(node: CircuitGraphNode, graph: CircuitGraph): LinkEvidence {
  const edges = graph.edges.filter(edge => edge.to === node.id && edge.relation.startsWith('mentions-'));
  return {
    source: 'schematic',
    kind: 'graph-mention',
    value: node.label,
    evidenceIds: [...new Set([...node.evidenceIds, ...edges.flatMap(edge => edge.evidenceIds)])],
    pageIndexes: pageIndexes(node, graph),
  };
}

function statusFor(nodes: CircuitGraphNode[], graph: CircuitGraph): LinkMatchStatus {
  if (nodes.length === 0) return 'unmatched';
  if (nodes.length > 1) return 'ambiguous';
  // P2 merges repeated identifiers into one graph node. Inspect its page-scoped
  // mention edges so repeated placements are not incorrectly called unique.
  if (pageIndexes(nodes[0], graph).length > 1) return 'ambiguous';
  const evidence = mentionEvidence(nodes[0], graph);
  return evidence.evidenceIds.length > 0 ? 'strong_match' : 'candidate';
}

function makeMatch(
  entityKind: BoardSchematicMatch['entityKind'],
  boardEntityId: string,
  boardLabel: string,
  nodes: CircuitGraphNode[],
  graph: CircuitGraph,
  evidenceKind: LinkEvidence['kind'],
): BoardSchematicMatch {
  const status = statusFor(nodes, graph);
  const evidence: LinkEvidence[] = [
    {
      source: 'boardview',
      kind: evidenceKind,
      value: boardLabel,
      evidenceIds: [],
      pageIndexes: [],
    },
    ...nodes.map(node => mentionEvidence(node, graph)),
  ];
  return {
    id: entityKind + ':' + boardEntityId,
    entityKind,
    boardEntityId,
    boardLabel,
    schematicNodeIds: nodes.map(node => node.id),
    status,
    score: status === 'strong_match' ? 1 : status === 'candidate' ? 0.65 : 0,
    evidence,
    warnings: status === 'ambiguous'
      ? ['More than one schematic graph node matches this BoardView identifier. Occurrences require page-level disambiguation.']
      : status === 'unmatched'
        ? ['No exact schematic graph identifier match was found.']
        : [],
  };
}

/**
 * Link BoardView entities to P1/P2 schematic evidence by exact normalized
 * identifiers. This is an index/linking operation only: it does not establish
 * electrical connectivity or infer pin-to-net relationships.
 */
export function linkBoardToSchematic(
  board: BoardSchematicBoard,
  graph: CircuitGraph,
  options: BoardSchematicLinkOptions = {},
): BoardSchematicLinkResult {
  const includeUnmatched = options.includeUnmatched !== false;
  const componentNodes = graph.nodes.filter(node => node.kind === 'component');
  const netNodes = graph.nodes.filter(node => node.kind === 'net-label');
  const pinNodes = graph.nodes.filter(node => node.kind === 'pin-label');
  const matches: BoardSchematicMatch[] = [];
  const warnings = [...graph.warnings];

  for (const part of board.parts) {
    const normalized = normalizeSchematicText(part.name);
    const nodes = componentNodes.filter(node => node.normalizedLabel === normalized);
    const match = makeMatch('component', part.name, part.name, nodes, graph, 'exact-reference');
    if (includeUnmatched || match.status !== 'unmatched') matches.push(match);

    for (const pin of part.pins) {
      const pinTokens = [pin.number, pin.name]
        .map(normalizeSchematicText)
        .filter(token => token.length > 0 && !/^\d+$/.test(token));
      if (pinTokens.length === 0) continue;
      const candidates = pinNodes.filter(node => pinTokens.includes(node.normalizedLabel));
      if (candidates.length === 0) continue;
      const pinMatch = makeMatch(
        'pin',
        part.name + ':' + pin.number,
        part.name + ' pin ' + pin.number + (pin.name ? ' (' + pin.name + ')' : ''),
        candidates,
        graph,
        'pin-token',
      );
      pinMatch.status = candidates.length === 1 ? 'candidate' : 'ambiguous';
      pinMatch.score = candidates.length === 1 ? 0.5 : 0.25;
      pinMatch.warnings.push('Pin token match is lexical only; it does not prove that this pin is connected to a schematic net.');
      matches.push(pinMatch);
    }
  }

  for (const [netName] of board.nets) {
    const normalized = normalizeSchematicText(netName);
    const nodes = netNodes.filter(node => node.normalizedLabel === normalized);
    const match = makeMatch('net', netName, netName, nodes, graph, 'exact-net-name');
    if (includeUnmatched || match.status !== 'unmatched') matches.push(match);
  }

  if (graph.schemaVersion !== 1) warnings.push('Unexpected circuit graph schema version.');
  const count = (kind: BoardSchematicMatch['entityKind'], status: LinkMatchStatus) =>
    matches.filter(match => match.entityKind === kind && match.status === status).length;
  return {
    schemaVersion: 1,
    boardFormat: board.format,
    matches,
    summary: {
      components: { matched: count('component', 'strong_match') + count('component', 'candidate'), ambiguous: count('component', 'ambiguous'), unmatched: count('component', 'unmatched') },
      nets: { matched: count('net', 'strong_match') + count('net', 'candidate'), ambiguous: count('net', 'ambiguous'), unmatched: count('net', 'unmatched') },
      pins: { matched: count('pin', 'strong_match') + count('pin', 'candidate'), ambiguous: count('pin', 'ambiguous'), unmatched: count('pin', 'unmatched') },
    },
    warnings,
  };
}
