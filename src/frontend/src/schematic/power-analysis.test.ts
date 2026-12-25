import { describe, expect, it } from 'vitest';
import type { CircuitGraph } from './graph-types';
import { analyzePowerRails } from './power-analysis';

const graph: CircuitGraph = {
  schemaVersion: 1,
  warnings: [],
  nodes: [
    { id: 'page:0', kind: 'page', label: 'Page 1', normalizedLabel: '0', pageIndex: 0, evidenceIds: [] },
    { id: 'component:U1', kind: 'component', label: 'U1', normalizedLabel: 'U1', pageIndex: 0, evidenceIds: ['ev-u1'] },
    { id: 'component:Q2', kind: 'component', label: 'Q2', normalizedLabel: 'Q2', pageIndex: 0, evidenceIds: ['ev-q2'] },
    { id: 'net-label:PP3V3_S5', kind: 'net-label', label: 'PP3V3_S5', normalizedLabel: 'PP3V3_S5', pageIndex: 0, evidenceIds: ['ev-rail'] },
    { id: 'net-label:GND', kind: 'net-label', label: 'GND', normalizedLabel: 'GND', pageIndex: 1, evidenceIds: ['ev-gnd'] },
    { id: 'net-label:SIG_CLK', kind: 'net-label', label: 'SIG_CLK', normalizedLabel: 'SIG_CLK', pageIndex: 0, evidenceIds: ['ev-sig'] },
  ],
  edges: [
    { id: 'm1', from: 'page:0', to: 'component:U1', relation: 'mentions-component', status: 'candidate', evidenceIds: ['ev-u1'] },
    { id: 'm2', from: 'page:0', to: 'net-label:PP3V3_S5', relation: 'mentions-net-label', status: 'candidate', evidenceIds: ['ev-rail'] },
    { id: 'm3', from: 'page:1', to: 'net-label:GND', relation: 'mentions-net-label', status: 'candidate', evidenceIds: ['ev-gnd'] },
    { id: 'm4', from: 'page:0', to: 'net-label:SIG_CLK', relation: 'mentions-net-label', status: 'candidate', evidenceIds: ['ev-sig'] },
    { id: 'c1', from: 'component:U1', to: 'net-label:PP3V3_S5', relation: 'pin-on-net', status: 'verified', connectionKind: 'wire-junction', evidenceIds: ['ev-wire-1'] },
    { id: 'c2', from: 'component:Q2', to: 'net-label:GND', relation: 'pin-on-net', status: 'manual_confirmed', connectionKind: 'manual-confirmation', evidenceIds: ['ev-manual-1'] },
  ],
};

describe('deterministic power rail analysis', () => {
  it('classifies common power and ground labels without guessing signal nets', () => {
    const result = analyzePowerRails(graph);
    expect(result.rails.find(rail => rail.label === 'PP3V3_S5')?.kind).toBe('power');
    expect(result.rails.find(rail => rail.label === 'GND')?.kind).toBe('ground');
    expect(result.rails.find(rail => rail.label === 'SIG_CLK')?.kind).toBe('unknown');
  });

  it('reports only explicit verified/manual component connectivity', () => {
    const result = analyzePowerRails(graph);
    expect(result.rails.find(rail => rail.label === 'PP3V3_S5')?.connections.map(item => item.component)).toEqual(['U1']);
    expect(result.rails.find(rail => rail.label === 'GND')?.connections[0]).toMatchObject({ component: 'Q2', status: 'manual_confirmed' });
  });

  it('never turns candidate page mentions into electrical connections', () => {
    const result = analyzePowerRails(graph);
    expect(result.connectivity.candidateEdges).toBe(4);
    expect(result.rails.find(rail => rail.label === 'SIG_CLK')?.connections).toEqual([]);
    expect(result.warnings.join(' ')).toMatch(/excluded from electrical connectivity/i);
  });

  it('preserves page and evidence provenance', () => {
    const result = analyzePowerRails(graph);
    const rail = result.rails.find(item => item.label === 'PP3V3_S5');
    expect(rail?.pageIndexes).toEqual([0]);
    expect(rail?.evidenceIds).toContain('ev-wire-1');
  });

  it('excludes malformed explicit edges and reports them', () => {
    const malformed: CircuitGraph = {
      ...graph,
      edges: [...graph.edges, {
        id: 'bad', from: 'component:U1', to: 'net-label:PP3V3_S5',
        relation: 'pin-on-net', status: 'verified', evidenceIds: [],
      }],
    };
    const result = analyzePowerRails(malformed);
    expect(result.connectivity.rejectedEdges).toBe(1);
    expect(result.warnings.join(' ')).toMatch(/malformed explicit-connectivity/i);
  });
});
