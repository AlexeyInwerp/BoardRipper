/**
 * The VRAM marking catalog: 349 markings of five manufacturers, written by
 * `scripts/vram-catalog-import.mjs` from the RipperDoc Werkstatt decoder page.
 * Edit the source page and re-import; do not edit the JSON by hand.
 *
 * Kept apart from `vram.ts` so the ~100 KB of data is loaded with the tool
 * (the Tools panel imports the tool lazily), not with the app.
 */
import raw from './vram-catalog.json';
import type { VramRecord } from './vram';

export const VRAM_CATALOG = raw as unknown as VramRecord[];
