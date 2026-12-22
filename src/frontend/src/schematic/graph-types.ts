import type { SchematicEvidence } from './types';

export type CircuitNodeKind = 'page' | 'component' | 'net-label' | 'pin-label' | 'junction' | 'cross-page-reference';
export type CircuitRelation = 'contains' | 'mentions-component' | 'mentions-net-label' | 'mentions-pin-label' | 'pin-on-net' | 'wire-connects' | 'cross-page-reference';

export interface CircuitGraphNode {
  id: string;
  kind: CircuitNodeKind;
  label: string;
  normalizedLabel: string;
  pageIndex?: number;
  evidenceIds: string[];
}

export interface CircuitGraphEdge {
  id: string;
  from: string;
  to: string;
  relation: CircuitRelation;
  status: 'candidate' | 'verified' | 'manual_confirmed' | 'unknown';
  evidenceIds: string[];
  /** Set only for electrically meaningful edges backed by explicit evidence. */
  connectionKind?: 'wire-junction' | 'global-net-label' | 'manual-confirmation';
}

export interface CircuitGraph {
  schemaVersion: 1;
  nodes: CircuitGraphNode[];
  edges: CircuitGraphEdge[];
  warnings: string[];
}

export interface ExplicitConnectivityInput {
  from: string;
  to: string;
  relation: 'pin-on-net' | 'wire-connects' | 'cross-page-reference';
  status: 'verified' | 'manual_confirmed';
  connectionKind: 'wire-junction' | 'global-net-label' | 'manual-confirmation';
  evidence: SchematicEvidence;
}
