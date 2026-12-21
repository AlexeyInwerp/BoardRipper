/**
 * The search rules of the CPU and chipset code decoder, and a guard over the
 * catalog they run on. The catalog is written by
 * `scripts/chip-codes-import.mjs`; the guard is what a later import has to
 * pass.
 */
import { describe, expect, test } from 'vitest';
import { CHIP_CATALOG } from './chip-codes-catalog';
import {
  buildChipIndex, searchChips, filterChips, chipStats, chipsSharingCode, looksLike, normalizeChipCode,
  intelSearchUrl, formatClock, formatPower, formatCores, formatCode, NO_CHIP_FILTERS, type ChipRecord,
} from './chip-codes';

const INDEX = buildChipIndex(CHIP_CATALOG);
const names = (query: string) => searchChips(INDEX, query).map(r => r.name).sort();

describe('search', () => {
  test('nothing typed lists the whole catalog', () => {
    expect(searchChips(INDEX, '')).toBe(CHIP_CATALOG);
    expect(searchChips(INDEX, '  - ')).toBe(CHIP_CATALOG);
  });

  test('a code is found whatever its case, spaces and hyphens', () => {
    expect(names('SRKMA')).toEqual(['HM570']);
    expect(names('srm8m')).toEqual(['HM770']);
    expect(names('100-000000295')).toEqual(names('100 000000295'));
    expect(names('100000000295')).toEqual(['Ryzen 7 5800H', 'Ryzen 7 5800HS']);
  });

  test('a code the maker lists for two models returns both', () => {
    expect(names('YM3500C4T4MFG')).toEqual(['Ryzen 5 3500U', 'Ryzen 5 3550H']);
  });

  test('an exact code is not widened to the codes that merely contain it', () => {
    // HM570 is a name inside "HM570E"; SRKMA is one code and stays one part.
    expect(names('HM570')).toEqual(['HM570', 'HM570E']);
    expect(names('SRKMA')).toHaveLength(1);
  });

  test('? stands for exactly one unreadable character', () => {
    expect(names('SRKM?')).toEqual(['HM570', 'QM580', 'W580']);
    expect(names('SRK?A')).toContain('HM570');
    // One character, not none and not two.
    expect(searchChips(INDEX, 'SRKMA?')).toEqual([]);
    expect(searchChips(INDEX, 'Q?ZZ')).toEqual([]);
  });

  test('a model, a codename and a socket are found as part of a name', () => {
    expect(names('5800H')).toEqual(['Ryzen 7 5800H', 'Ryzen 7 5800HS']);
    expect(searchChips(INDEX, 'cezanne').every(r => r.codename === 'Cezanne')).toBe(true);
    expect(searchChips(INDEX, 'cezanne').length).toBeGreaterThan(10);
    expect(searchChips(INDEX, 'FP6').every(r => r.socket?.includes('FP6'))).toBe(true);
  });

  test('several words each have to occur in one entry', () => {
    expect(names('ryzen 5800h')).toEqual(['Ryzen 7 5800H', 'Ryzen 7 5800HS']);
    expect(searchChips(INDEX, 'ryzen zzzzz')).toEqual([]);
  });

  test('a code that is not in the catalog finds nothing', () => {
    expect(searchChips(INDEX, 'ZZZZZ')).toEqual([]);
    // An Intel processor S-Spec: not included yet, and said so by the tool.
    expect(searchChips(INDEX, 'SR2C4')).toEqual([]);
  });

  test('a box code finds the part it names', () => {
    const boxed = CHIP_CATALOG.find(r => r.aliases?.length)!;
    expect(searchChips(INDEX, boxed.aliases![0])).toContain(boxed);
  });
});

describe('what a query looks like', () => {
  test.each([
    ['SR2C4', 'intel-sspec'],
    ['sr2c4', 'intel-sspec'],
    ['QNVH', 'intel-sspec'],
    ['100-000000295', 'amd-order-code'],
    ['YM3500C4T4MFG', 'amd-order-code'],
    ['HM570', 'other'],
    ['ryzen 5 5600h', 'other'],
    ['', 'other'],
  ] as const)('%s → %s', (query, kind) => {
    expect(looksLike(query)).toBe(kind);
  });

  test('the Intel lookup address carries the normalised code', () => {
    expect(intelSearchUrl('sr 2c4')).toMatch(/^https:\/\/ark\.intel\.com\/.*[?&]q=SR2C4$/);
  });
});

describe('filters, counts and shared codes', () => {
  test('kind and maker narrow a result', () => {
    expect(filterChips(CHIP_CATALOG, NO_CHIP_FILTERS)).toHaveLength(CHIP_CATALOG.length);
    const chipsets = filterChips(CHIP_CATALOG, { kind: 'pch', vendor: '' });
    expect(chipsets.every(r => r.kind === 'pch')).toBe(true);
    expect(filterChips(CHIP_CATALOG, { kind: 'cpu', vendor: 'Intel' })).toEqual([]);
    expect(filterChips(searchChips(INDEX, 'SRKM?'), { kind: 'cpu', vendor: '' })).toEqual([]);
  });

  test('the counts shown above the list add up', () => {
    const stats = chipStats(CHIP_CATALOG);
    expect(stats.processors + stats.chipsets).toBe(CHIP_CATALOG.length);
    expect(stats.codes).toBe(CHIP_CATALOG.reduce((n, r) => n + r.codes.length, 0));
    expect(stats.processors).toBeGreaterThan(400);
    expect(stats.chipsets).toBeGreaterThan(30);
  });

  test('a part names the others its maker lists under the same code', () => {
    const rec = CHIP_CATALOG.find(r => r.name === 'Ryzen 5 3500U')!;
    expect(chipsSharingCode(INDEX, rec).map(r => r.name)).toEqual(['Ryzen 5 3550H']);
    const alone = CHIP_CATALOG.find(r => r.name === 'HM770')!;
    expect(chipsSharingCode(INDEX, alone)).toEqual([]);
  });
});

describe('how values are written', () => {
  test('clock, power, cores and codes', () => {
    expect(formatClock({ baseGHz: 2.1, boostGHz: 3.7 })).toBe('2.1 – 3.7 GHz');
    expect(formatClock({ baseGHz: 3.4, boostGHz: 3.4 })).toBe('3.4 GHz');
    expect(formatClock({ baseGHz: 3.4 })).toBe('3.4 GHz');
    expect(formatClock({})).toBe('');
    expect(formatPower(15)).toBe('15 W');
    expect(formatPower(undefined)).toBe('');
    expect(formatCores({ cores: 4, threads: 8 })).toBe('4 / 8');
    expect(formatCores({ cores: 4 })).toBe('4');
    expect(formatCores({})).toBe('');
    expect(formatCode({ code: '100-000001375', pkg: 'FP7' })).toBe('100-000001375 (FP7)');
    expect(formatCode({ code: 'SRKMA' })).toBe('SRKMA');
  });

  test('normalising keeps letters, digits and ?', () => {
    expect(normalizeChipCode(' sr-km a?')).toBe('SRKMA?');
  });
});

describe('the catalog', () => {
  const problems = (check: (rec: ChipRecord) => string | false | undefined) =>
    CHIP_CATALOG.map(rec => { const p = check(rec); return p ? `${rec.name}: ${p}` : ''; }).filter(Boolean);

  test('every entry names a part, its maker and at least one code', () => {
    expect(problems(r => !r.name.trim() && 'no name')).toEqual([]);
    expect(problems(r => r.kind !== 'cpu' && r.kind !== 'pch' && `kind ${r.kind}`)).toEqual([]);
    expect(problems(r => r.vendor !== 'AMD' && r.vendor !== 'Intel' && `maker ${r.vendor}`)).toEqual([]);
    expect(problems(r => r.codes.length === 0 && 'no code')).toEqual([]);
  });

  test('a code is written as printed: no outer spaces, at least four characters, once per entry', () => {
    expect(problems(r => r.codes.some(c => c.code !== c.code.trim()) && 'a code with spaces around it')).toEqual([]);
    expect(problems(r => r.codes.some(c => normalizeChipCode(c.code).length < 4) && 'a code under four characters')).toEqual([]);
    expect(problems(r => new Set(r.codes.map(c => normalizeChipCode(c.code))).size !== r.codes.length && 'a code listed twice')).toEqual([]);
  });

  test('a list row is told apart by kind, name and first code', () => {
    // The tool uses exactly this as the row key; two equal ones would unfold together.
    const keys = CHIP_CATALOG.map(r => `${r.kind}:${r.name}:${r.codes[0].code}`);
    expect(keys.filter((k, i) => keys.indexOf(k) !== i)).toEqual([]);
  });

  test('every entry links to its source over https, with no user name in the address', () => {
    expect(problems(r => {
      let url: URL;
      try { url = new URL(r.source); } catch { return `source is not an address: ${r.source}`; }
      return (url.protocol !== 'https:' || url.username !== '' || url.password !== '') && `source ${r.source}`;
    })).toEqual([]);
  });

  test('an entry not read from the maker says so, and only those do', () => {
    expect(problems(r => r.sourceKind !== 'manufacturer' && r.sourceKind !== 'secondary' && `source kind ${r.sourceKind}`)).toEqual([]);
    const makerHosts: Record<string, RegExp> = { AMD: /(^|\.)amd\.com$/, Intel: /(^|\.)intel\.com$/ };
    expect(problems(r => {
      const fromMaker = makerHosts[r.vendor].test(new URL(r.source).hostname);
      return (r.sourceKind === 'manufacturer') !== fromMaker && `marked ${r.sourceKind}, source ${new URL(r.source).hostname}`;
    })).toEqual([]);
  });

  test('numbers are numbers a processor can have', () => {
    expect(problems(r => r.cores !== undefined && !(Number.isInteger(r.cores) && r.cores >= 1 && r.cores <= 128) && `cores ${r.cores}`)).toEqual([]);
    expect(problems(r => r.threads !== undefined && r.cores !== undefined && r.threads < r.cores && `threads ${r.threads} under cores ${r.cores}`)).toEqual([]);
    expect(problems(r => r.baseGHz !== undefined && !(r.baseGHz > 0.5 && r.baseGHz < 7) && `base ${r.baseGHz} GHz`)).toEqual([]);
    expect(problems(r => r.boostGHz !== undefined && r.baseGHz !== undefined && r.boostGHz < r.baseGHz && `boost ${r.boostGHz} under base ${r.baseGHz}`)).toEqual([]);
    expect(problems(r => r.tdpW !== undefined && !(r.tdpW > 0 && r.tdpW <= 400) && `power ${r.tdpW} W`)).toEqual([]);
  });
});
