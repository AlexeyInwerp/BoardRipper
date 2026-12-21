/**
 * The CPU and chipset code catalog, written by `scripts/chip-codes-import.mjs`
 * from the makers' own pages and documents (and, for a few older Intel
 * chipsets, from a secondary source marked as such). Re-import; do not edit
 * the JSON by hand.
 *
 * Kept apart from `chip-codes.ts` so the data is loaded with the tool, not
 * with the app.
 */
import raw from './chip-codes-catalog.json';
import type { ChipRecord } from './chip-codes';

export const CHIP_CATALOG = raw as unknown as ChipRecord[];
