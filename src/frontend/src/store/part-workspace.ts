import type { DatabankFile } from './databank-store';

export type PartMatchReason = 'exact_board_number' | 'exact_model' | 'exact_filename_token';
export interface PartWorkspaceMatch {
  file: DatabankFile;
  reason: PartMatchReason;
}

/**
 * Normalize a board/part identifier for comparison only.
 * This value must never be used to construct a filesystem path.
 */
export function normalizePartNumber(value: string): string {
  return value.normalize('NFKC').toUpperCase().replace(/[^A-Z0-9]/g, '');
}

function filenameMatchesPartNumber(filename: string, key: string): boolean {
  const base = filename.replace(/\.[^.]+$/, '').normalize('NFKC').toUpperCase();
  // Permit punctuation inside the identifier (48.4WQ02.001) and separators
  // around it (Dell_48.4WQ02.001_schematic), but never substring matches.
  const identifier = key.split('').join('[^A-Z0-9]*');
  return new RegExp(`(?:^|[^A-Z0-9])${identifier}(?:[^A-Z0-9]|$)`).test(base);
}

/**
 * Deterministic, explainable matching for a Part Number workspace.
 * Manufacturer is intentionally excluded: it is not sufficient evidence
 * to associate a file with a board. Fuzzy matches are not auto-included.
 */
export function findExactPartWorkspaceMatches(
  query: string,
  files: readonly DatabankFile[],
): PartWorkspaceMatch[] {
  const key = normalizePartNumber(query);
  if (!key) return [];

  const matches: PartWorkspaceMatch[] = [];
  for (const file of files) {
    const boardNumber = normalizePartNumber(file.board_number || '');
    const model = normalizePartNumber(file.model || '');

    let reason: PartMatchReason | null = null;

    if (boardNumber && boardNumber === key) reason = 'exact_board_number';
    else if (model && model === key) reason = 'exact_model';
    else if (filenameMatchesPartNumber(file.filename, key)) reason = 'exact_filename_token';

    if (reason) matches.push({ file, reason });
  }

  return matches.sort((a, b) =>
    a.file.path.localeCompare(b.file.path) || a.file.id - b.file.id,
  );
}
