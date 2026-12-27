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


export interface PartWorkspaceGroup {
  partNumber: string;
  files: DatabankFile[];
}

/**
 * Group indexed files by an explicit board number first, then model, then
 * the containing folder name. Folder fallback is accepted only when the
 * folder token is a plausible part identifier and never merges on manufacturer.
 */
export function groupFilesByPartNumber(files: readonly DatabankFile[]): PartWorkspaceGroup[] {
  const groups = new Map<string, { label: string; files: DatabankFile[] }>();
  for (const file of files) {
    const parent = file.path.includes('/') ? file.path.slice(0, file.path.lastIndexOf('/')).split('/').pop() ?? '' : '';
    const candidates = [
      { value: file.board_number || '', priority: 0 },
      { value: file.model || '', priority: 1 },
      { value: parent, priority: 2 },
    ];
    const chosen = candidates.find(candidate => normalizePartNumber(candidate.value).length >= 5);
    if (!chosen) continue;
    const key = normalizePartNumber(chosen.value);
    const current = groups.get(key) ?? { label: chosen.value, files: [] };
    current.files.push(file);
    groups.set(key, current);
  }
  return [...groups.values()]
    .filter(group => group.files.length > 1)
    .map(group => ({ partNumber: group.label, files: group.files.sort((a, b) => a.path.localeCompare(b.path) || a.id - b.id) }))
    .sort((a, b) => normalizePartNumber(a.partNumber).localeCompare(normalizePartNumber(b.partNumber)));
}
