import type { PowerRailFinding } from './power-analysis';
import type { VoltageAssessment, VoltageAssessmentInput } from './voltage-assessment';

export type DiagnosticHypothesisKind = 'rail-undervoltage' | 'rail-overvoltage';
export type DiagnosticEvidenceStrength = 'explicit-connectivity-plus-measurement';

export interface ComponentRailAssessment {
  netNodeId: string;
  label: string;
  connectivity: 'verified' | 'manual_confirmed';
  assessment: VoltageAssessment;
  evidenceIds: string[];
}

export interface ComponentDiagnosis {
  schemaVersion: 1;
  component: string;
  hypotheses: Array<{
    id: string;
    kind: DiagnosticHypothesisKind;
    title: string;
    observation: string;
    evidenceStrength: DiagnosticEvidenceStrength;
    supportingEvidenceIds: string[];
    nextChecks: string[];
    limitation: string;
  }>;
  railAssessments: ComponentRailAssessment[];
  warnings: string[];
}

/**
 * Deterministic, evidence-constrained diagnostic support.
 * This reports rail observations only; it never names a failed component
 * or treats lexical BoardView/schematic matches as electrical proof.
 */
export function buildComponentDiagnosis(
  component: string,
  rails: PowerRailFinding[],
  measurements: Record<string, VoltageAssessmentInput>,
): ComponentDiagnosis {
  const warnings: string[] = [];
  const railAssessments: ComponentRailAssessment[] = [];
  const hypotheses: ComponentDiagnosis['hypotheses'] = [];

  for (const rail of rails) {
    const connection = rail.connections.find(item => item.component === component);
    if (!connection) continue;

    const values = measurements[rail.netNodeId];
    if (!values) {
      warnings.push(`No technician measurement record is available for ${rail.label}.`);
      continue;
    }

    // Keep assessment arithmetic in the existing voltage-assessment module.
    const { assessRailVoltage } = requireVoltageAssessment();
    const assessment = assessRailVoltage(values);
    railAssessments.push({
      netNodeId: rail.netNodeId,
      label: rail.label,
      connectivity: connection.status,
      assessment,
      evidenceIds: [...new Set([...rail.evidenceIds, ...connection.evidenceIds])],
    });

    if (assessment.status !== 'below_range' && assessment.status !== 'above_range') continue;
    const below = assessment.status === 'below_range';
    hypotheses.push({
      id: component + ':' + rail.netNodeId + ':' + assessment.status,
      kind: below ? 'rail-undervoltage' : 'rail-overvoltage',
      title: below ? `${rail.label} is below the supplied expected range` : `${rail.label} is above the supplied expected range`,
      observation: `Measured ${assessment.measuredV} V; supplied acceptable range ${assessment.expectedMinV}–${assessment.expectedMaxV} V.`,
      evidenceStrength: 'explicit-connectivity-plus-measurement',
      supportingEvidenceIds: [...new Set([...rail.evidenceIds, ...connection.evidenceIds])],
      nextChecks: below
        ? ['Reconfirm the measurement at the same rail test point and reference ground.', 'Check input/source voltage and enable or power-sequence conditions from the applicable schematic.', 'Measure both sides of the documented series protection/current-sense path before isolating a component.']
        : ['Reconfirm the measurement with a second suitable meter and verify the reference ground.', 'Check the applicable regulator feedback, enable and load conditions against the board schematic/datasheet.', 'Inspect for unintended external backfeed before component-level conclusions.'],
      limitation: 'This is a rail-level observation, not proof that this component is defective. The connection is based on explicit verified/manual-confirmed graph evidence; the expected range must come from the applicable board documentation.',
    });
  }

  if (railAssessments.length === 0) {
    warnings.push('No explicit verified/manual-confirmed power-rail connection with a measurement was available for this component.');
  }
  if (hypotheses.length === 0 && railAssessments.length > 0) {
    warnings.push('No measured out-of-range rail was found in the supplied evidence. This does not establish that the component or board is healthy.');
  }

  return { schemaVersion: 1, component, hypotheses, railAssessments, warnings };
}

// Kept as a function to avoid duplicating or reimplementing voltage comparison rules.
import { assessRailVoltage as assessVoltage } from './voltage-assessment';
function requireVoltageAssessment() {
  return { assessRailVoltage: assessVoltage };
}
