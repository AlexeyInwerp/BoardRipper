/**
 * VRAM marking decoder — the logic behind Tools ▸ VRAM marking decoder.
 *
 * A graphics-memory chip prints either its part number (Samsung, SK hynix,
 * Qimonda), a shortened one (Elpida drops "ED") or a five-character FBGA code
 * that says nothing by itself (Micron: D9WCR). The catalog
 * (`vram-catalog.json`, written by `scripts/vram-catalog-import.mjs`) maps
 * every listed marking to its part, memory type, capacity, speed grade and the
 * boards it was seen on; this module searches it and does the arithmetic.
 *
 * Pure: no DOM, no stores. Ported from the stand-alone RipperDoc Werkstatt
 * page; `searchVram` keeps that page's matching rules one for one.
 */

export const VRAM_VENDORS = ['Micron', 'Samsung', 'SK hynix', 'Elpida', 'Qimonda'] as const;
export type VramVendor = typeof VRAM_VENDORS[number];

/** Newest first — the order of the type filter. */
export const VRAM_GENS = ['GDDR7', 'GDDR6X', 'GDDR6', 'GDDR5X', 'GDDR5', 'GDDR4', 'GDDR3', 'DDR3'] as const;
export type VramGen = typeof VRAM_GENS[number];

/** A board or device the chip was documented on. */
export interface VramBoardExample {
  /** "RTX 3080 10 GB · Gigabyte Vision OC" — the capacity is the board's total. */
  name: string;
  url: string;
  /** Gb/s the board runs the chip at, when the source states it ("19.5"). */
  rate?: string;
}

export interface VramRecord {
  vendor: VramVendor;
  /** The marking as printed: a Micron FBGA code, or the part number itself. */
  code: string;
  /** Full part number. Equals `code` where the chip prints it. */
  part: string;
  gen: VramGen;
  /** Capacity of one chip in MB. */
  mb: number;
  /** Rated data rate per pin in Gb/s. */
  rate: number;
  /** Device width in bits. */
  width: 16 | 32;
  /** Nominal supply for the listed grade, as the source writes it; '' = unverified. */
  volts: string;
  /** BGA ball count; null = unverified. */
  balls: number | null;
  /** Where the part's data comes from. */
  source: string;
  /** Remark specific to this part, in English. '' when there is none. */
  note: string;
  /** Engineering sample. */
  es?: true;
  /** Specialty grade: the application and revision suffix are part of the part. */
  specialty?: true;
  /** Known only from a secondary source — shown with a "Check" flag. */
  verify?: true;
  /** `verify`, and the secondary source is a cross-reference list. */
  crossRef?: true;
  /** Faster grades Micron permits in place of this one, at this one's limits. */
  donors?: string[];
  boards: VramBoardExample[];
}

/** Upper-case, letters and digits only; `?` (one unreadable character) is kept. */
export function normalizeMarking(value: string): string {
  return String(value).toUpperCase().replace(/[^A-Z0-9?]/g, '');
}

/** Capacity in bytes: 1024 → "1 GB", 512 → "512 MB", 1536 → "1.5 GB". */
export function formatCapacity(mb: number): string {
  return mb >= 1024 ? `${+(mb / 1024).toFixed(5)} GB` : `${mb} MB`;
}

/** Density in bits, as datasheets give it: 1024 MB → "8 Gb", 64 MB → "512 Mb". */
export function formatDensity(mb: number): string {
  return mb >= 128 ? `${mb / 128} Gb` : `${mb * 8} Mb`;
}

/** Data rate per pin with its unit: 21 → "21 Gb/s". */
export function formatRate(rate: number | string): string {
  return `${rate} Gb/s`;
}

/** A board example as shown: its name, and the rate it runs the chip at when the source states one. */
export function boardExampleLabel(b: VramBoardExample): string {
  return b.rate ? `${b.name} · ${formatRate(b.rate)}` : b.name;
}

/** Words × width: a 1 GB x32 chip is "256M × 32". */
export function formatOrganization(rec: Pick<VramRecord, 'mb' | 'width'>, times = '×'): string {
  return `${rec.mb * 8 / rec.width}M ${times} ${rec.width}`;
}

/** A usable chip count: a whole number from 1 to 128, else 0 ("no total"). */
export function parseChipCount(value: string | number): number {
  const n = Number(value);
  return String(value).trim() !== '' && Number.isInteger(n) && n >= 1 && n <= 128 ? n : 0;
}

interface IndexEntry {
  rec: VramRecord;
  /** Normalised marking and part number. */
  codes: string[];
  /** Normalised memory type, manufacturer and board names. */
  other: string[];
}

export interface VramIndex {
  records: VramRecord[];
  entries: IndexEntry[];
  /** Normalised marking or part number → record. */
  direct: Map<string, VramRecord>;
}

export function buildVramIndex(records: VramRecord[]): VramIndex {
  const entries = records.map(rec => ({
    rec,
    codes: [normalizeMarking(rec.code), normalizeMarking(rec.part)],
    other: [rec.gen, rec.vendor, ...rec.boards.map(b => b.name)].map(normalizeMarking),
  }));
  const direct = new Map<string, VramRecord>();
  for (const e of entries) for (const k of e.codes) direct.set(k, e.rec);
  return { records, entries, direct };
}

/** A Micron FBGA code: D8/D9 (production) or Z8/Z9 (engineering sample) plus three characters. */
const MICRON_FBGA = /^[DZ][89][A-Z0-9]{3}$/;

/**
 * Find the records a typed marking means. In order:
 *
 * 1. nothing typed → everything;
 * 2. the text is exactly one marking or part number → that record;
 * 3. the text (with `?` standing for one unreadable character) occurs in a
 *    marking, a part number, a memory type, a manufacturer or a board name;
 * 4. several groups were typed and one is a Micron code — a Micron package
 *    prints two lines ("9YA77 D9WCR") and only the second is the code;
 * 5. the text contains a whole part number (ten characters or more) with
 *    more around it, e.g. a date code — the longest such part wins.
 */
export function searchVram(index: VramIndex, query: string): VramRecord[] {
  const t = normalizeMarking(query);
  if (!t) return index.records;
  const exact = index.direct.get(t);
  if (exact) return [exact];

  // `t` holds only A–Z, 0–9 and ?, so it is safe as a pattern.
  const wild = new RegExp(t.replaceAll('?', '[A-Z0-9]'));
  const found = index.entries.filter(e => e.codes.some(k => wild.test(k)) || e.other.some(k => wild.test(k)));
  if (found.length) return found.map(e => e.rec);
  if (t.includes('?')) return [];

  const groups = query.toUpperCase().match(/[A-Z0-9]+/g) ?? [];
  if (groups.length > 1) {
    const byLine = groups.flatMap(g => {
      const rec = MICRON_FBGA.test(g) ? index.direct.get(g) : undefined;
      return rec ? [rec] : [];
    });
    if (byLine.length) return [...new Set(byLine)];
  }

  const joined = index.entries.filter(e => e.codes.some(k => k.length >= 10 && t.includes(k)));
  return joined
    .filter(e => !joined.some(o => o !== e && o.codes.some(a => e.codes.some(b => a !== b && a.includes(b)))))
    .map(e => e.rec);
}

export interface VramFilters {
  vendor: VramVendor | '';
  gen: VramGen | '';
  /** Capacity per chip in MB; 0 = any. */
  mb: number;
  /** Only parts with at least one board example. */
  withBoards: boolean;
}

export const NO_VRAM_FILTERS: VramFilters = { vendor: '', gen: '', mb: 0, withBoards: false };

export function filterVram(records: VramRecord[], f: VramFilters): VramRecord[] {
  return records.filter(r =>
    (!f.withBoards || r.boards.length > 0)
    && (!f.vendor || r.vendor === f.vendor)
    && (!f.gen || r.gen === f.gen)
    && (!f.mb || r.mb === f.mb));
}

/** '' keeps the catalog's own order. */
export type VramSortField = '' | 'code' | 'vendor' | 'gen' | 'mb' | 'width' | 'rate' | 'volts' | 'board';

/** Sorted copy. Unverified voltage sorts as 0; a part without a board example sorts as ''. */
export function sortVram(records: VramRecord[], field: VramSortField, descending = false): VramRecord[] {
  if (!field) return records;
  const value = (r: VramRecord): string | number =>
    field === 'board' ? (r.boards[0]?.name ?? '') : field === 'volts' ? Number(r.volts) : r[field];
  const dir = descending ? -1 : 1;
  return [...records].sort((a, b) => {
    const x = value(a), y = value(b);
    return dir * (typeof x === 'number' && typeof y === 'number'
      ? x - y
      : String(x).localeCompare(String(y), undefined, { numeric: true }));
  });
}

/** Capacities present in the catalog, smallest first — the size filter. */
export function vramSizes(records: VramRecord[]): number[] {
  return [...new Set(records.map(r => r.mb))].sort((a, b) => a - b);
}

// A type, not an interface: it is passed to t() as message parameters, which wants an index signature.
export type VramStats = { codes: number; samples: number; vendors: number; boards: number };

export function vramStats(records: VramRecord[]): VramStats {
  return {
    codes: records.length,
    samples: records.filter(r => r.es).length,
    vendors: new Set(records.map(r => r.vendor)).size,
    boards: records.reduce((n, r) => n + r.boards.length, 0),
  };
}

/** Micron's own decoder, opened on a code. Only FBGA codes have one. */
export function micronDecoderUrl(code: string): string | null {
  return /^[DZ][89]/.test(code)
    ? `https://www.micron.com/sales-support/design-tools/fbga-parts-decoder?fbga=${encodeURIComponent(code)}`
    : null;
}

export const VRAM_LINKS = {
  micronDecoder: 'https://www.micron.com/sales-support/design-tools/fbga-parts-decoder',
  fbgaIndex: 'https://xdevs.com/article/micron_fbga/',
  micronMarkings: 'https://in.micron.com/content/dam/micron/global/public/products/customer-service-note/csn11.pdf#page=6',
  samsungGddr6: 'https://datasheet.lcsc.com/lcsc/2204251615_Samsung-K4Z80325BC-HC14_C2920181.pdf#page=6',
  samsungTimings: 'https://datasheet.lcsc.com/lcsc/2204251615_Samsung-K4Z80325BC-HC14_C2920181.pdf#page=157',
  hynixCodes: 'https://datasheet.chipset.com.tr/datasheet/vram/skhynix/skhynix-gddr6-decoder.pdf#page=1',
  forterfix: 'https://forterfix.com/gddr_cheatsheet',
} as const;

/** The Samsung K4Z80325BC datasheet has per-grade timing tables worth a link. */
export function hasSamsungTimingTables(code: string): boolean {
  return /^K4Z80325BC/.test(code);
}

/** Codes whose published capacity listings contradict each other; deliberately not in the catalog. */
export function isDisputedCode(query: string): boolean {
  return /^D8J(CK|CH)$/.test(normalizeMarking(query));
}

export interface VramFasterGrades {
  /** "MT51J256M32HF :A" — the part family the permission covers. */
  family: string;
  /** The datasheet that states it. */
  url: string;
  /** Original → permitted replacements. */
  steps: { code: string; donors: string[] }[];
}

/** The faster-grade permissions in the catalog, grouped by part family. */
export function vramFasterGrades(records: VramRecord[]): VramFasterGrades[] {
  const groups = new Map<string, VramFasterGrades>();
  for (const r of records) {
    if (!r.donors?.length) continue;
    // "MT51J256M32HF-60:A" → "MT51J256M32HF :A": the speed grade is what varies.
    const family = r.part.replace(/-[0-9A-Z ]+:/, ' :');
    let g = groups.get(family);
    if (!g) { g = { family, url: r.source, steps: [] }; groups.set(family, g); }
    g.steps.push({ code: r.code, donors: r.donors });
  }
  return [...groups.values()];
}

const NOTE_ES = 'Engineering sample. Confirm the final specification separately.';
const NOTE_SPECIALTY = 'Specialty grade. Retain the full application and revision suffix.';
const NOTE_CROSSREF = 'Secondary cross-reference only. Confirm the FBGA code with Micron.';

/** The record's whole remark in English — the flag sentences plus its own note — for the export. */
export function vramNoteEnglish(r: VramRecord): string {
  return [r.es && NOTE_ES, r.specialty && NOTE_SPECIALTY, r.crossRef && NOTE_CROSSREF, r.note]
    .filter(Boolean).join(' ');
}

export const VRAM_CSV_HEAD = [
  'Marking', 'Part number', 'Vendor', 'Memory', 'Density', 'MB per chip', 'Width', 'Organization',
  'BGA balls', 'Gbps per pin', 'Nominal V', 'Chip count', 'Calculated total MB', 'Notes',
  'Approved faster grades at original limits', 'Part source', 'Board examples', 'Board links',
] as const;

/** A cell a spreadsheet would run as a formula is made plain text. */
function csvCell(value: string | number): string {
  let s = String(value);
  if (typeof value === 'string' && /^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return `"${s.replaceAll('"', '""')}"`;
}

/**
 * The records as a CSV file: UTF-8 with a byte-order mark and CRLF lines, so
 * Excel opens it as it is. Column names are English whatever the interface
 * language — the file is data. `chips` 0 leaves the two total columns empty.
 */
export function vramCsv(records: VramRecord[], chips: number): string {
  const rows = records.map(r => [
    r.code, r.part, r.vendor, r.gen, formatDensity(r.mb), r.mb, `x${r.width}`, formatOrganization(r, 'x'),
    r.balls ?? '', r.rate, r.volts, chips || '', chips ? r.mb * chips : '',
    vramNoteEnglish(r), (r.donors ?? []).join(' / '), r.source,
    r.boards.map(b => b.name + (b.rate ? ` @ ${b.rate} Gb/s` : '')).join(' | '),
    r.boards.map(b => b.url).join(' | '),
  ]);
  return '\uFEFF' + [[...VRAM_CSV_HEAD], ...rows].map(row => row.map(csvCell).join(',')).join('\r\n');
}
