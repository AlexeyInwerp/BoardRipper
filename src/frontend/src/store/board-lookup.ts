/**
 * Board lookup — the answer of `GET /api/lookup` (backend package `lookup`):
 * which board a board number, a library folder or model data means, and
 * which library files show it. One server-side rule set serves the deep link
 * (`/?board=`, `/?q=`), the toolbar search and outside callers such as a
 * ticket system; the API is described at `GET /api/docs`.
 */
import { hasHttpBackend } from './build-mode';
import { log } from './log-store';

export interface LookupFile {
  id: number;
  filename: string;
  path: string;
  file_type: 'board' | 'pdf';
  format_id?: string;
  size: number;
  board_number?: string;
  manufacturer?: string;
  model?: string;
  /** Further byte-identical copies in the library, not listed. */
  copies?: number;
  open_url: string;
}

export type LookupMatch =
  | 'board_number' | 'board_alias' | 'library_key' | 'library_model'
  | 'model_number' | 'model_alias' | 'model_name';

export interface LookupBoard {
  board_number: string;
  numbers?: string[];
  brand?: string;
  family?: string;
  model?: string;
  model_number?: string;
  odm?: string;
  in_reference_db: boolean;
  match: LookupMatch;
  score: number;
  files: LookupFile[];
  /** Distinct boardview files; `files` may be cut to the limit. */
  file_count: number;
  pdfs: LookupFile[];
  pdf_count: number;
  open_url: string;
}

export interface BoardLookup {
  query: { board?: string; q?: string; brand?: string };
  /** The file a link with this query opens without asking; null = it opens the search. */
  direct: { file: LookupFile; board_number?: string; of: number } | null;
  boards: LookupBoard[];
  /** Files found by name that belong to no entry of `boards`. */
  files: LookupFile[];
  file_count: number;
}

export interface LookupQuery { board?: string; q?: string; brand?: string; limit?: number }

/** Ask the server. Resolves null when there is no server to ask, it cannot
 *  be reached, or the request was aborted — never "nothing found", which is
 *  an answer with empty lists. */
export async function lookupBoards(query: LookupQuery, signal?: AbortSignal): Promise<BoardLookup | null> {
  if (!hasHttpBackend()) return null;
  const params = new URLSearchParams();
  if (query.board) params.set('board', query.board);
  if (query.q) params.set('q', query.q);
  if (query.brand) params.set('brand', query.brand);
  if (query.limit) params.set('limit', String(query.limit));
  try {
    const res = await fetch(`/api/lookup?${params}`, { signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const body = await res.json() as Partial<BoardLookup>;
    // A server from before the lookup answers something else under /api.
    if (!Array.isArray(body.boards) || !Array.isArray(body.files)) throw new Error('not a lookup answer');
    return { query: body.query ?? {}, direct: body.direct ?? null, boards: body.boards, files: body.files, file_count: body.file_count ?? body.files.length };
  } catch (err) {
    if (signal?.aborted) return null;
    log.ui.warn(`board lookup failed for ${params}:`, err);
    return null;
  }
}

/** One line naming a board: "820-02020 · MacBook Pro 13" M1 Late 2020 · A2338". */
export function lookupBoardLabel(b: LookupBoard): string {
  const model = b.model && b.model !== b.model_number && b.model !== b.board_number ? b.model : '';
  const number = b.model_number && b.model_number !== b.board_number ? b.model_number : '';
  return [b.board_number, model, number].filter(Boolean).join(' · ');
}
