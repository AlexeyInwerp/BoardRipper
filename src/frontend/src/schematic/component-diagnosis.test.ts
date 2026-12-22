import { describe, expect, it } from 'vitest';
import { buildComponentDiagnosis } from './component-diagnosis';
import type { PowerRailFinding } from './power-analysis';

const rail: PowerRailFinding = {
  netNodeId: 'net:PPBUS_G3H',
  label: 'PPBUS_G3H',
  kind: 'power',
  pageIndexes: [0],
  connections: [{ componentNodeId: 'component:U7000', component: 'U7000', status: 'verified', evidenceIds: ['edge-evidence-1'] }],
  evidenceIds: ['rail-evidence-1'],
  warnings: [],
};

describe('buildComponentDiagnosis', () => {
  it('reports an undervoltage observation without declaring a failed component', () => {
    const result = buildComponentDiagnosis('U7000', [rail], {
      'net:PPBUS_G3H': { expectedMinV: 11.5, expectedMaxV: 13, measuredV: 8.2 },
    });
    expect(result.hypotheses).toHaveLength(1);
    expect(result.hypotheses[0].kind).toBe('rail-undervoltage');
    expect(result.hypotheses[0].limitation).toContain('not proof');
    expect(result.hypotheses[0].supportingEvidenceIds).toEqual(['rail-evidence-1', 'edge-evidence-1']);
  });

  it('reports overvoltage as an observation', () => {
    const result = buildComponentDiagnosis('U7000', [rail], {
      'net:PPBUS_G3H': { expectedMinV: 11.5, expectedMaxV: 13, measuredV: 14 },
    });
    expect(result.hypotheses[0].kind).toBe('rail-overvoltage');
  });

  it('does not create a fault hypothesis for an in-range measurement', () => {
    const result = buildComponentDiagnosis('U7000', [rail], {
      'net:PPBUS_G3H': { expectedMinV: 11.5, expectedMaxV: 13, measuredV: 12.3 },
    });
    expect(result.hypotheses).toHaveLength(0);
    expect(result.warnings[0]).toContain('does not establish');
  });

  it('ignores components connected only by lexical/candidate matches', () => {
    const candidateRail = { ...rail, connections: [] };
    const result = buildComponentDiagnosis('U7000', [candidateRail], {
      'net:PPBUS_G3H': { expectedMinV: 11.5, expectedMaxV: 13, measuredV: 0 },
    });
    expect(result.hypotheses).toHaveLength(0);
    expect(result.railAssessments).toHaveLength(0);
  });

  it('does not infer missing measurements or expected limits', () => {
    const result = buildComponentDiagnosis('U7000', [rail], {});
    expect(result.hypotheses).toHaveLength(0);
    expect(result.warnings[0]).toContain('No technician measurement');
  });
});
