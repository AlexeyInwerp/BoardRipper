import { describe, expect, it } from 'vitest';
import type { BoardData } from '../parsers/types';
import type { CircuitGraph } from './graph-types';
import { linkBoardToSchematic } from './board-linker';

const board = {
  format: 'TEST',
  parts: [
    { name: 'U1', side: 'top', type: 'unknown', origin: { x: 0, y: 0 }, pins: [
      { name: 'VIN', number: '1', position: { x: 0, y: 0 }, radius: 1, side: 'top', net: 'PP5V' },
      { name: '2', number: '2', position: { x: 1, y: 0 }, radius: 1, side: 'top', net: 'GND' },
    ], bounds: { minX: 0, minY: 0, maxX: 1, maxY: 1 } },
    { name: 'R10', side: 'top', type: 'smd', origin: { x: 2, y: 0 }, pins: [], bounds: { minX: 2, minY: 0, maxX: 3, maxY: 1 } },
  ],
  nets: new Map([
    ['PP5V', { name: 'PP5V', pinIndices: [{ partIndex: 0, pinIndex: 0 }] }],
    ['GND', { name: 'GND', pinIndices: [{ partIndex: 0, pinIndex: 1 }] }],
    ['NO_MATCH', { name: 'NO_MATCH', pinIndices: [] }],
  ]),
} as unknown as Pick<BoardData, 'format' | 'parts' | 'nets'>;

const graph: CircuitGraph = {
  schemaVersion: 1,
  warnings: [],
  nodes: [
    { id: 'page:0', kind: 'page', label: 'Page 1', normalizedLabel: '0', pageIndex: 0, evidenceIds: [] },
    { id: 'component:U1', kind: 'component', label: 'U1', normalizedLabel: 'U1', pageIndex: 0, evidenceIds: ['ev-u1'] },
    { id: 'component:U1-copy', kind: 'component', label: 'U1', normalizedLabel: 'U1', pageIndex: 1, evidenceIds: ['ev-u1b'] },
    { id: 'net-label:PP5V', kind: 'net-label', label: 'PP5V', normalizedLabel: 'PP5V', pageIndex: 0, evidenceIds: ['ev-rail'] },
    { id: 'net-label:GND', kind: 'net-label', label: 'GND', normalizedLabel: 'GND', pageIndex: 0, evidenceIds: ['ev-gnd'] },
    { id: 'pin-label:VIN', kind: 'pin-label', label: 'VIN', normalizedLabel: 'VIN', pageIndex: 0, evidenceIds: ['ev-vin'] },
  ],
  edges: [
    { id: 'm1', from: 'page:0', to: 'component:U1', relation: 'mentions-component', status: 'candidate', evidenceIds: ['ev-u1'] },
    { id: 'm2', from: 'page:1', to: 'component:U1-copy', relation: 'mentions-component', status: 'candidate', evidenceIds: ['ev-u1b'] },
    { id: 'm3', from: 'page:0', to: 'net-label:PP5V', relation: 'mentions-net-label', status: 'candidate', evidenceIds: ['ev-rail'] },
    { id: 'm4', from: 'page:0', to: 'net-label:GND', relation: 'mentions-net-label', status: 'candidate', evidenceIds: ['ev-gnd'] },
    { id: 'm5', from: 'page:0', to: 'pin-label:VIN', relation: 'mentions-pin-label', status: 'candidate', evidenceIds: ['ev-vin'] },
  ],
};

describe('BoardView to schematic linker', () => {
  it('links exact component references and marks duplicate occurrences ambiguous', () => {
    const result = linkBoardToSchematic(board, graph);
    const u1 = result.matches.find(match => match.id === 'component:U1');
    expect(u1?.status).toBe('ambiguous');
    expect(u1?.schematicNodeIds).toEqual(['component:U1', 'component:U1-copy']);
  });

  it('detects repeated page occurrences when P2 aggregates a reference into one graph node', () => {
    const aggregated: CircuitGraph = {
      ...graph,
      nodes: graph.nodes.filter(node => node.id !== 'component:U1-copy'),
      edges: [
        ...graph.edges.filter(edge => edge.to !== 'component:U1-copy'),
        { id: 'm1b', from: 'page:1', to: 'component:U1', relation: 'mentions-component', status: 'candidate', evidenceIds: ['ev-u1b'] },
      ],
    };
    const result = linkBoardToSchematic(board, aggregated);
    expect(result.matches.find(match => match.id === 'component:U1')?.status).toBe('ambiguous');
    expect(result.matches.find(match => match.id === 'component:U1')?.evidence.some(item => item.pageIndexes.includes(1))).toBe(true);
  });

  it('links exact normalized net labels and reports unmatched nets', () => {
    const result = linkBoardToSchematic(board, graph);
    expect(result.matches.find(match => match.id === 'net:PP5V')?.status).toBe('strong_match');
    expect(result.matches.find(match => match.id === 'net:GND')?.status).toBe('strong_match');
    expect(result.matches.find(match => match.id === 'net:NO_MATCH')?.status).toBe('unmatched');
  });

  it('treats pin-token matches as candidates, never verified electrical connectivity', () => {
    const result = linkBoardToSchematic(board, graph);
    const pin = result.matches.find(match => match.id === 'pin:U1:1');
    expect(pin?.status).toBe('candidate');
    expect(pin?.warnings.join(' ')).toMatch(/does not prove/i);
    expect(result.matches.some(match => match.id === 'pin:U1:2')).toBe(false);
  });

  it('preserves schematic evidence IDs and page indexes', () => {
    const result = linkBoardToSchematic(board, graph);
    const net = result.matches.find(match => match.id === 'net:PP5V');
    expect(net?.evidence.some(item => item.evidenceIds.includes('ev-rail') && item.pageIndexes.includes(0))).toBe(true);
  });

  it('can omit unmatched results without suppressing matched entities', () => {
    const result = linkBoardToSchematic(board, graph, { includeUnmatched: false });
    expect(result.matches.some(match => match.status === 'unmatched')).toBe(false);
    expect(result.matches.some(match => match.id === 'net:PP5V')).toBe(true);
  });
});
