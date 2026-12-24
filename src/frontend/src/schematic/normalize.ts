/** Normalize schematic identifiers without changing the retained source text. */
export function normalizeSchematicText(value: string): string {
  return value
    .normalize('NFKC')
    .replace(/[\u2010-\u2015\u2212]/g, '-')
    .replace(/[\u00a0\t\r\n]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toUpperCase();
}

export function isUsefulSchematicText(value: string): boolean {
  const normalized = normalizeSchematicText(value);
  return normalized.length > 0 && /[A-Z0-9]/.test(normalized);
}
