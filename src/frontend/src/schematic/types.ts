/** Evidence types for schematic extraction. Page indexes are zero-based internally. */
export type SchematicExtractionMethod = 'native-pdf-text' | 'ocr' | 'manual';
export type SchematicEvidenceStatus = 'verified' | 'strong_match' | 'candidate' | 'unknown' | 'manual_confirmed';

export interface SchematicPoint { x: number; y: number }
export interface SchematicBounds { x: number; y: number; width: number; height: number }

export interface SchematicEvidence {
  id: string;
  status: SchematicEvidenceStatus;
  method: SchematicExtractionMethod;
  pageIndex: number;
  sourceText: string;
  normalizedText: string;
  bounds: SchematicBounds;
  itemIndex: number;
}

export type SchematicTokenKind = 'component-reference' | 'net-label-candidate' | 'pin-label-candidate';

export interface SchematicToken {
  id: string;
  kind: SchematicTokenKind;
  value: string;
  normalized: string;
  evidence: SchematicEvidence;
}

export interface SchematicPageExtraction {
  pageIndex: number;
  itemCount: number;
  textItemCount: number;
  tokens: SchematicToken[];
  warnings: string[];
}

export interface SchematicDocumentExtraction {
  sourceName: string;
  pageCount: number;
  extractedPageCount: number;
  method: 'native-pdf-text';
  pages: SchematicPageExtraction[];
  warnings: string[];
}

/** Structural subset of pdf-store PdfTextItem; avoids a runtime store dependency. */
export interface SchematicPdfTextItem {
  str: string;
  transform: number[];
  width: number;
  height: number;
  fontName: string;
}
