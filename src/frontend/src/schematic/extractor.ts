import { normalizeSchematicText, isUsefulSchematicText } from './normalize';
import type {
  SchematicDocumentExtraction,
  SchematicEvidence,
  SchematicPageExtraction,
  SchematicPdfTextItem,
  SchematicToken,
} from './types';

/**
 * Candidate-only patterns. A token match is not proof of electrical
 * connectivity, nor proof that a net label is attached to a wire.
 */
const COMPONENT_REFERENCE = /\b(?:PU|PQ|PR|PC|PL|PJ|TP|U|Q|R|C|L|D|J|F|Y|X|SW|LED|FB|RN|CN|BAT)\s*\d+[A-Z]?\b/gi;
const RAIL_LABEL = /\b(?:GND|AGND|DGND|PGND|SGND|VCC|VDD|VBAT|VSYS|VIN|VOUT|VCORE|VREF|VSS|PP[A-Z0-9_+.-]*|[+-]\d+(?:V\d+)?|\d+(?:V\d+)?(?:_S\d+)?|[A-Z][A-Z0-9]*(?:_[A-Z0-9+.-]+)+)\b/gi;

function stableId(pageIndex: number, itemIndex: number, kind: string, start: number): string {
  return `p${pageIndex}-i${itemIndex}-${kind}-c${start}`;
}

function tokenMatches(
  text: string,
  pattern: RegExp,
  pageIndex: number,
  itemIndex: number,
  item: SchematicPdfTextItem,
  kind: SchematicToken['kind'],
): SchematicToken[] {
  const tokens: SchematicToken[] = [];
  pattern.lastIndex = 0;
  for (let match = pattern.exec(text); match; match = pattern.exec(text)) {
    const value = match[0].trim();
    if (!value) continue;
    const start = match.index;
    const prefixRatio = text.length > 0 ? start / text.length : 0;
    const bounds = {
      x: (item.transform[4] ?? 0) + item.width * prefixRatio,
      y: item.transform[5] ?? 0,
      width: Math.max(0, item.width * (value.length / Math.max(text.length, 1))),
      height: item.height || Math.sqrt((item.transform[2] ?? 0) ** 2 + (item.transform[3] ?? 0) ** 2),
    };
    const normalized = normalizeSchematicText(value);
    const evidence: SchematicEvidence = {
      id: stableId(pageIndex, itemIndex, kind, start),
      status: 'candidate',
      method: 'native-pdf-text',
      pageIndex,
      sourceText: value,
      normalizedText: normalized,
      bounds,
      itemIndex,
    };
    tokens.push({ id: evidence.id, kind, value, normalized, evidence });
    if (match[0].length === 0) pattern.lastIndex++;
  }
  return tokens;
}

/**
 * Convert already-extracted pdf-store text items into schematic token
 * candidates. This function never loads a PDF or invokes pdf.js itself.
 */
export function extractSchematicPage(
  pageIndex: number,
  items: readonly SchematicPdfTextItem[],
): SchematicPageExtraction {
  const tokens: SchematicToken[] = [];
  let textItemCount = 0;
  for (let itemIndex = 0; itemIndex < items.length; itemIndex++) {
    const item = items[itemIndex];
    if (!item || !isUsefulSchematicText(item.str)) continue;
    textItemCount++;
    const text = item.str;
    tokens.push(...tokenMatches(text, COMPONENT_REFERENCE, pageIndex, itemIndex, item, 'component-reference'));
    tokens.push(...tokenMatches(text, RAIL_LABEL, pageIndex, itemIndex, item, 'net-label-candidate'));\n    tokens.push(...tokenMatches(text, PIN_LABEL, pageIndex, itemIndex, item, 'pin-label-candidate'));
  }

  const seen = new Set<string>();
  const unique = tokens.filter(token => {
    const key = `${token.kind}| ${token.normalized}|${token.evidence.itemIndex}|${token.evidence.bounds.x}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });

  const warnings: string[] = [];
  if (textItemCount === 0) warnings.push('No usable native PDF text found on this page; OCR fallback may be required.');
  return { pageIndex, itemCount: items.length, textItemCount, tokens: unique, warnings };
}

/** Extract from cached native text pages supplied by the existing PDF store. */
export function extractSchematicDocument(
  sourceName: string,
  textPages: readonly (readonly SchematicPdfTextItem[])[],
  pageCount = textPages.length,
): SchematicDocumentExtraction {
  const pages = textPages.map((items, pageIndex) => extractSchematicPage(pageIndex, items));
  const warnings = pages.flatMap(page => page.warnings.map(warning => `Page ${page.pageIndex + 1}: ${warning}`));
  if (pageCount > textPages.length) {
    warnings.push(`Native text is available for ${textPages.length} of ${pageCount} pages; wait for PDF extraction or use OCR fallback for missing pages.`);
  }
  return {
    sourceName,
    pageCount,
    extractedPageCount: pages.length,
    method: 'native-pdf-text',
    pages,
    warnings,
  };
}

/** Minimal structural contract implemented by the existing PdfStore. */
export interface PdfStoreSchematicSource {
  documentByName(fileName: string): {
    pageCount: number;
    textPages: SchematicPdfTextItem[][];
  } | null;
}

/**
 * Read only text already present in PdfStore's extraction cache.
 * Returns null when the named PDF is not open. It never triggers PDF loading
 * or extraction, so callers can wait for PdfStore.textExtracting to become false.
 */
export function extractSchematicFromPdfStore(
  store: PdfStoreSchematicSource,
  fileName: string,
): SchematicDocumentExtraction | null {
  const document = store.documentByName(fileName);
  if (!document) return null;
  return extractSchematicDocument(fileName, document.textPages, document.pageCount);
}
