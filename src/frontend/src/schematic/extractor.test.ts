import { describe, expect, it } from 'vitest';
import { extractSchematicDocument, extractSchematicFromPdfStore, extractSchematicPage } from './extractor';
import { normalizeSchematicText } from './normalize';
import type { SchematicPdfTextItem } from './types';

function item(str: string, x = 10, y = 20): SchematicPdfTextItem {
  return { str, transform: [10, 0, 0, 10, x, y], width: Math.max(1, str.length * 6), height: 10, fontName: 'F1' };
}

describe('schematic text normalization', () => {
  it('normalizes unicode compatibility forms, whitespace and case', () => {
    expect(normalizeSchematicText('  pp3v3\u00a0_s5  ')).toBe('PP3V3 _S5');
    expect(normalizeSchematicText('VBAT−IN')).toBe('VBAT-IN');
  });
});

describe('native schematic extraction', () => {
  it('finds component references and rail candidates while retaining evidence', () => {
    const result = extractSchematicPage(2, [
      item('U7001'),
      item('PP3V3_S5 GND VBAT'),
    ]);
    expect(result.tokens.filter(t => t.kind === 'component-reference').map(t => t.normalized)).toContain('U7001');
    expect(result.tokens.filter(t => t.kind === 'pin-label-candidate').map(t => t.normalized)).toEqual(\n      expect.arrayContaining(['GND']),\n    );\n    expect(result.tokens.filter(t => t.kind === 'net-label-candidate').map(t => t.normalized)).toEqual(
      expect.arrayContaining(['PP3V3_S5', 'GND', 'VBAT']),
    );
    const evidence = result.tokens[0].evidence;
    expect(evidence.pageIndex).toBe(2);
    expect(evidence.method).toBe('native-pdf-text');
    expect(evidence.status).toBe('candidate');
    expect(evidence.bounds.x).toBeGreaterThanOrEqual(10);
  });

  it('does not promote text matches to verified connectivity', () => {
    const result = extractSchematicPage(0, [item('U1 connected to PP3V3_S5')]);
    expect(result.tokens.every(t => t.evidence.status === 'candidate')).toBe(true);
  });

  it('keeps page indexes zero-based and warns for pages without native text', () => {
    const result = extractSchematicDocument('board.pdf', [[item('U1')], [], [item('GND')]], 4);
    expect(result.pages.map(page => page.pageIndex)).toEqual([0, 1, 2]);
    expect(result.pages[1].warnings[0]).toMatch(/OCR fallback/i);
    expect(result.warnings.join(' ')).toMatch(/3 of 4 pages/);
  });

  it('handles empty pages and ignores whitespace-only items', () => {
    const result = extractSchematicPage(0, [item('  '), item('---')]);
    expect(result.textItemCount).toBe(0);
    expect(result.tokens).toHaveLength(0);
  });

  it('detects common pin-function labels as candidates, not verified pins', () => {\n    const result = extractSchematicPage(0, [item('EN PGOOD SCL SDA')]);\n    expect(result.tokens.filter(t => t.kind === 'pin-label-candidate').map(t => t.normalized)).toEqual(\n      expect.arrayContaining(['EN', 'PGOOD', 'SCL', 'SDA']),\n    );\n    expect(result.tokens.every(token => token.evidence.status === 'candidate')).toBe(true);\n  });\n\n  it('does not treat ordinary pin numbers as net labels', () => {
    const result = extractSchematicPage(0, [item('1 2 3 4 5')]);
    expect(result.tokens.filter(t => t.kind === 'net-label-candidate')).toHaveLength(0);
  });
});

describe('PdfStore cache adapter', () => {
  it('reads cached text pages without initiating another extraction', () => {
    const cachedPages = [[item('U2 PP5V_S0')]];
    const store = {
      documentByName: (fileName: string) => fileName === 'schematic.pdf'
        ? { pageCount: 1, textPages: cachedPages }
        : null,
    };
    const result = extractSchematicFromPdfStore(store, 'schematic.pdf');
    expect(result?.pages[0].tokens.map(token => token.normalized)).toEqual(
      expect.arrayContaining(['U2', 'PP5V_S0']),
    );
    expect(extractSchematicFromPdfStore(store, 'missing.pdf')).toBeNull();
  });
});
