/**
 * CPU and chipset code decoder — the logic behind Tools ▸ CPU and chipset
 * code decoder.
 *
 * A processor or chipset carries a code that says nothing by itself: Intel
 * prints an S-Spec (SRKMA), AMD an order code (YM3500C4T4MFG, 100-000000295).
 * The catalog (`chip-codes-catalog.json`, written by
 * `scripts/chip-codes-import.mjs`) maps each listed code to the part, and
 * records for every entry where it comes from and whether that is the
 * manufacturer or a secondary source. This module searches it.
 *
 * Pure: no DOM, no stores.
 */

export type ChipKind = 'cpu' | 'pch';
export type ChipVendor = 'AMD' | 'Intel';

/** One code a part is marked with, and the package that variant comes in when the maker says. */
export interface ChipCode { code: string; pkg?: string }

export interface ChipRecord {
  kind: ChipKind;
  vendor: ChipVendor;
  /** What is printed on the chip. A part can have several (one per package variant, one per stepping). */
  codes: ChipCode[];
  /** "Ryzen 5 3500U", "HM570". */
  name: string;
  family?: string;
  series?: string;
  codename?: string;
  /** The maker's own market words: "Laptops", "Desktops", "Mobile", "Entry Workstation". */
  segments?: string[];
  cores?: number;
  threads?: number;
  baseGHz?: number;
  boostGHz?: number;
  tdpW?: number;
  /** Socket or BGA package, as the maker writes it: "FP6", "AM4", "FP7, FP7r2". */
  socket?: string;
  node?: string;
  /** Launch date as the maker writes it ("Q1 2019", "1/12/2021"). */
  launch?: string;
  graphics?: string;
  stepping?: string;
  /** Intel's part number for a chipset: "FH82HM570". */
  part?: string;
  /** Codes that name this part but are not printed on it (the retail box's). Found by search. */
  aliases?: string[];
  /** Where the entry comes from. */
  source: string;
  /** `manufacturer`: read from the maker's own page or document. `secondary`: not — shown with a Check flag. */
  sourceKind: 'manufacturer' | 'secondary';
  /** The document, its revision and date. */
  sourceNote?: string;
}

/** Upper-case, letters and digits only; `?` (one unreadable character) is kept. */
export function normalizeChipCode(value: string): string {
  return String(value).toUpperCase().replace(/[^A-Z0-9?]/g, '');
}

interface IndexEntry {
  rec: ChipRecord;
  /** Normalised codes, box codes and part number. */
  keys: string[];
  /** Normalised name, codename, series, family, socket. */
  text: string[];
}

export interface ChipIndex {
  records: ChipRecord[];
  entries: IndexEntry[];
  /** Normalised code → every record that carries it (a maker may list one code for two models). */
  direct: Map<string, ChipRecord[]>;
}

export function buildChipIndex(records: ChipRecord[]): ChipIndex {
  const entries = records.map(rec => ({
    rec,
    keys: [...rec.codes.map(c => c.code), ...(rec.aliases ?? []), ...(rec.part ? [rec.part] : [])].map(normalizeChipCode),
    text: [rec.name, rec.codename, rec.series, rec.family, rec.socket, rec.vendor].filter((s): s is string => !!s).map(normalizeChipCode),
  }));
  const direct = new Map<string, ChipRecord[]>();
  for (const e of entries) for (const k of e.keys) direct.set(k, [...(direct.get(k) ?? []), e.rec]);
  return { records, entries, direct };
}

/**
 * Find what a typed code or name means. In order:
 *
 * 1. nothing typed → everything;
 * 2. the text is exactly one code → the part or parts that carry it;
 * 3. the text (with `?` standing for one unreadable character) occurs in a
 *    code, a model name, a codename, a series or a socket;
 * 4. several words, each of which occurs somewhere in one entry
 *    ("ryzen 5800h" finds the Ryzen 7 5800H).
 */
export function searchChips(index: ChipIndex, query: string): ChipRecord[] {
  const t = normalizeChipCode(query);
  if (!t) return index.records;
  const exact = index.direct.get(t);
  if (exact) return exact;

  // `t` holds only A–Z, 0–9 and ?, so it is safe as a pattern.
  const wild = new RegExp(t.replaceAll('?', '[A-Z0-9]'));
  const found = index.entries.filter(e => e.keys.some(k => wild.test(k)) || e.text.some(k => wild.test(k)));
  if (found.length) return found.map(e => e.rec);
  if (t.includes('?')) return [];

  const words = query.split(/\s+/).map(normalizeChipCode).filter(Boolean);
  if (words.length < 2) return [];
  return index.entries
    .filter(e => words.every(w => e.keys.some(k => k.includes(w)) || e.text.some(k => k.includes(w))))
    .map(e => e.rec);
}

export interface ChipFilters { kind: ChipKind | ''; vendor: ChipVendor | '' }
export const NO_CHIP_FILTERS: ChipFilters = { kind: '', vendor: '' };

export function filterChips(records: ChipRecord[], f: ChipFilters): ChipRecord[] {
  return records.filter(r => (!f.kind || r.kind === f.kind) && (!f.vendor || r.vendor === f.vendor));
}

// A type, not an interface: it is passed to t() as message parameters.
export type ChipStats = { processors: number; chipsets: number; codes: number };

export function chipStats(records: ChipRecord[]): ChipStats {
  return {
    processors: records.filter(r => r.kind === 'cpu').length,
    chipsets: records.filter(r => r.kind === 'pch').length,
    codes: records.reduce((n, r) => n + r.codes.length, 0),
  };
}

/** The other parts a maker lists under one of this part's codes. */
export function chipsSharingCode(index: ChipIndex, rec: ChipRecord): ChipRecord[] {
  const others = new Set<ChipRecord>();
  for (const c of rec.codes) for (const r of index.direct.get(normalizeChipCode(c.code)) ?? []) if (r !== rec) others.add(r);
  return [...others];
}

/** What kind of code a query looks like, for saying something useful when it is not in the catalog. */
export function looksLike(query: string): 'intel-sspec' | 'amd-order-code' | 'other' {
  const t = normalizeChipCode(query);
  // S-Spec: five characters starting with S (SR…, SL…); a Q-code marks an engineering sample.
  if (/^S[A-Z][A-Z0-9]{3}$/.test(t) || /^Q[A-Z0-9]{3}$/.test(t)) return 'intel-sspec';
  if (/^100\d{9}$/.test(t) || /^[A-Z]{2}\d{3,4}[A-Z0-9]{6,8}$/.test(t)) return 'amd-order-code';
  return 'other';
}

/**
 * Intel's product database (ARK) searched for a code — the one place Intel
 * publishes which part an S-Spec is. ARK refuses automated reading, so this
 * address could not be opened from the build machine; it is ARK's own search
 * form address.
 */
export function intelSearchUrl(code: string): string {
  return `https://ark.intel.com/content/www/us/en/ark/search.html?_charset_=UTF-8&q=${encodeURIComponent(normalizeChipCode(code))}`;
}

/** "2.1 – 3.7 GHz", "3.4 GHz". */
export function formatClock(rec: Pick<ChipRecord, 'baseGHz' | 'boostGHz'>): string {
  if (rec.baseGHz && rec.boostGHz && rec.boostGHz !== rec.baseGHz) return `${rec.baseGHz} – ${rec.boostGHz} GHz`;
  const one = rec.baseGHz ?? rec.boostGHz;
  return one ? `${one} GHz` : '';
}

/** "15 W". */
export function formatPower(watts: number | undefined): string {
  return watts ? `${watts} W` : '';
}

/** "4 / 8": cores and threads. */
export function formatCores(rec: Pick<ChipRecord, 'cores' | 'threads'>): string {
  if (!rec.cores) return '';
  return rec.threads ? `${rec.cores} / ${rec.threads}` : String(rec.cores);
}

/** A code as shown: with its package when the maker gives one — "100-000001375 (FP7)". */
export function formatCode(c: ChipCode): string {
  return c.pkg ? `${c.code} (${c.pkg})` : c.code;
}
