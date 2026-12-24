import type { BoardData } from '../parsers/types';

export type LinkMatchStatus = 'strong_match' | 'candidate' | 'unmatched' | 'ambiguous';

export interface LinkEvidence {
  source: 'boardview' | 'schematic';
  kind: 'exact-reference' | 'exact-net-name' | 'pin-token' | 'graph-mention';
  value: string;
  evidenceIds: string[];
  pageIndexes: number[];
}

export interface BoardSchematicMatch {
  id: string;
  entityKind: 'component' | 'net' | 'pin';
  boardEntityId: string;
  boardLabel: string;
  schematicNodeIds: string[];
  status: LinkMatchStatus;
  /** Heuristic score, not a calibrated probability. */
  score: number;
  evidence: LinkEvidence[];
  warnings: string[];
}

export interface BoardSchematicLinkResult {
  schemaVersion: 1;
  boardFormat: string;
  matches: BoardSchematicMatch[];
  summary: {
    components: { matched: number; ambiguous: number; unmatched: number };
    nets: { matched: number; ambiguous: number; unmatched: number };
    pins: { matched: number; ambiguous: number; unmatched: number };
  };
  warnings: string[];
}

export interface BoardSchematicLinkOptions {
  /** When true, emit unmatched board entities as explicit results. Defaults true. */
  includeUnmatched?: boolean;
}

export type BoardSchematicBoard = Pick<BoardData, 'format' | 'parts' | 'nets'>;
