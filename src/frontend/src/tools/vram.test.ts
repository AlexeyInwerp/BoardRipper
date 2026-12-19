import { describe, it, expect } from 'vitest';
import {
  buildVramIndex, searchVram, normalizeMarking, formatCapacity, formatDensity, formatOrganization, formatRate, boardExampleLabel,
  parseChipCount, filterVram, sortVram, vramSizes, vramStats, vramFasterGrades, vramCsv, vramNoteEnglish,
  micronDecoderUrl, hasSamsungTimingTables, isDisputedCode, NO_VRAM_FILTERS, VRAM_CSV_HEAD,
  type VramRecord,
} from './vram';
import { VRAM_CATALOG } from './vram-catalog';
import en from '../i18n/locales/en.json';
import de from '../i18n/locales/de.json';
import ru from '../i18n/locales/ru.json';
import zhCN from '../i18n/locales/zh-CN.json';
import es from '../i18n/locales/es.json';

const index = buildVramIndex(VRAM_CATALOG);
const codes = (q: string) => searchVram(index, q).map(r => r.code);
const one = (code: string): VramRecord => {
  const r = VRAM_CATALOG.find(x => x.code === code);
  if (!r) throw new Error(`${code} is not in the catalog`);
  return r;
};

describe('formatting', () => {
  it('normalises a marking: upper case, letters and digits, ? kept', () => {
    expect(normalizeMarking(' k4zaf325bc-sc20 ')).toBe('K4ZAF325BCSC20');
    expect(normalizeMarking('d8b?x')).toBe('D8B?X');
    expect(normalizeMarking('MT61K256M32JE-21:T')).toBe('MT61K256M32JE21T');
  });
  it('shows capacity in bytes and density in bits', () => {
    expect(formatCapacity(1024)).toBe('1 GB');
    expect(formatCapacity(512)).toBe('512 MB');
    expect(formatCapacity(1536)).toBe('1.5 GB');
    expect(formatCapacity(6144 * 8)).toBe('48 GB');
    expect(formatDensity(1024)).toBe('8 Gb');
    expect(formatDensity(3072)).toBe('24 Gb');
    expect(formatDensity(64)).toBe('512 Mb');
    expect(formatDensity(32)).toBe('256 Mb');
  });
  it('gives the organisation as words × width', () => {
    expect(formatOrganization({ mb: 1024, width: 32 })).toBe('256M × 32');
    expect(formatOrganization({ mb: 6144, width: 32 })).toBe('1536M × 32');
    expect(formatOrganization({ mb: 128, width: 16 })).toBe('64M × 16');
    expect(formatOrganization({ mb: 1024, width: 32 }, 'x')).toBe('256M x 32');
  });
  it('writes a rate and a board example with their unit', () => {
    expect(formatRate(21)).toBe('21 Gb/s');
    expect(formatRate(1.866)).toBe('1.866 Gb/s');
    expect(boardExampleLabel({ name: 'RTX 3090 24 GB · Gigabyte Eagle OC', url: 'https://example.org', rate: '19.5' })).toBe('RTX 3090 24 GB · Gigabyte Eagle OC · 19.5 Gb/s');
    expect(boardExampleLabel({ name: 'GTX 1050 Ti', url: 'https://example.org' })).toBe('GTX 1050 Ti');
  });
  it('accepts a chip count from 1 to 128 and nothing else', () => {
    expect(parseChipCount('8')).toBe(8);
    expect(parseChipCount(24)).toBe(24);
    expect(parseChipCount('128')).toBe(128);
    for (const bad of ['', ' ', '0', '129', '-2', '2.5', 'abc']) expect(parseChipCount(bad), bad).toBe(0);
  });
});

describe('searchVram', () => {
  it('returns everything for an empty query', () => {
    expect(searchVram(index, '')).toHaveLength(VRAM_CATALOG.length);
    expect(searchVram(index, ' - ')).toHaveLength(VRAM_CATALOG.length);
  });
  it('finds one record by its exact marking or part number, however it is typed', () => {
    expect(codes('D8BGX')).toEqual(['D8BGX']);
    expect(codes('d8bgx')).toEqual(['D8BGX']);
    expect(codes('MT61K256M32JE-21:T')).toEqual(['D8BGX']);
    expect(codes('mt61k256m32je 21 t')).toEqual(['D8BGX']);
    expect(codes('K4ZAF325BC SC20')).toEqual(['K4ZAF325BC-SC20']);
    // Elpida prints W… for EDW…: both find the record.
    expect(codes('W2032BBBG-60-F')).toEqual(['W2032BBBG-60-F']);
    expect(codes('EDW2032BBBG-60-F')).toEqual(['W2032BBBG-60-F']);
  });
  it('an exact marking is not widened to the longer markings that contain it', () => {
    // H56G32CS2DX005 is a part number and the start of H56G32CS2DX005N.
    expect(codes('H56G32CS2DX005')).toEqual(['H56G32CS2D-X005']);
    expect(codes('H56G32CS2DX005N')).toEqual(['H56G32CS2DX005N']);
  });
  it('finds every marking that contains a stem', () => {
    const k4zaf = codes('K4ZAF');
    expect(k4zaf.length).toBe(9);
    expect(k4zaf.every(c => c.startsWith('K4ZAF'))).toBe(true);
    // Counted, so an empty answer cannot pass for "every one matches".
    const h56g42 = codes('H56G42');
    expect(h56g42).toHaveLength(VRAM_CATALOG.filter(r => r.code.startsWith('H56G42')).length);
    expect(h56g42.length).toBeGreaterThan(3);
    expect(h56g42.every(c => c.startsWith('H56G42'))).toBe(true);
    const w2032 = codes('W2032');
    expect(w2032).toHaveLength(8);
    expect(w2032.every(c => c.startsWith('W2032'))).toBe(true);
  });
  it('reads ? as exactly one unreadable character', () => {
    expect(codes('D8B?X')).toEqual(['D8BGX', 'D8BTX']);
    expect(codes('D8BG?')).toEqual(['D8BGW', 'D8BGX']);
    expect(codes('K4ZAF325B?-SC20')).toEqual(['K4ZAF325BC-SC20']);
    // No such marking: a wildcard query never falls through to the looser rules.
    expect(codes('D8?QQ')).toEqual([]);
  });
  it('finds parts by memory type, manufacturer and board name', () => {
    expect(searchVram(index, 'GDDR7').every(r => r.gen === 'GDDR7')).toBe(true);
    expect(searchVram(index, 'GDDR7')).toHaveLength(VRAM_CATALOG.filter(r => r.gen === 'GDDR7').length);
    // "GDDR6" is also the start of "GDDR6X".
    expect(new Set(searchVram(index, 'GDDR6').map(r => r.gen))).toEqual(new Set(['GDDR6', 'GDDR6X']));
    const qimonda = searchVram(index, 'qimonda');
    expect(qimonda).toHaveLength(9);
    expect(qimonda.every(r => r.vendor === 'Qimonda')).toBe(true);
    const rtx3090 = searchVram(index, 'RTX 3090');
    expect(rtx3090.length).toBeGreaterThan(0);
    expect(rtx3090.every(r => r.boards.some(b => normalizeMarking(b.name).includes('RTX3090')))).toBe(true);
  });
  it('takes the Micron code out of a two-line marking', () => {
    expect(codes('9YA77 D9WCR')).toEqual(['D9WCR']);
    expect(codes('2SA17\nD8BGX')).toEqual(['D8BGX']);
  });
  it('finds a whole part number with a date code after it, and prefers the longer part', () => {
    expect(codes('K4ZAF325BC-SC20 2134')).toEqual(['K4ZAF325BC-SC20']);
    // …AS4DX014 and …AS4DX014N are both in the text; the N part is the one printed.
    expect(codes('H56G42AS4DX014N 503A')).toEqual(['H56G42AS4DX014N']);
    expect(codes('H57G42MP2AX004 503A')).toEqual(['H57G42MP2AX004']);
  });
  it('returns nothing for a marking that is not listed', () => {
    expect(codes('ZZZZZ')).toEqual([]);
    expect(codes('D8JCK')).toEqual([]);
    expect(isDisputedCode(' d8jck ')).toBe(true);
    expect(isDisputedCode('D8JCH')).toBe(true);
    expect(isDisputedCode('D8JCM')).toBe(false);
  });
});

describe('filter, sort, totals', () => {
  it('filters by manufacturer, type, size and board examples together', () => {
    const got = filterVram(VRAM_CATALOG, { vendor: 'Samsung', gen: 'GDDR6', mb: 2048, withBoards: true });
    expect(got.length).toBeGreaterThan(0);
    expect(got.every(r => r.vendor === 'Samsung' && r.gen === 'GDDR6' && r.mb === 2048 && r.boards.length > 0)).toBe(true);
    expect(filterVram(VRAM_CATALOG, NO_VRAM_FILTERS)).toHaveLength(VRAM_CATALOG.length);
  });
  it('sorts numbers as numbers, text with its digits as numbers, and leaves the input alone', () => {
    const before = VRAM_CATALOG.map(r => r.code);
    const byRate = sortVram(VRAM_CATALOG, 'rate');
    expect(byRate[0].rate).toBe(Math.min(...VRAM_CATALOG.map(r => r.rate)));
    expect(byRate.at(-1)!.rate).toBe(Math.max(...VRAM_CATALOG.map(r => r.rate)));
    expect(sortVram(VRAM_CATALOG, 'rate', true)[0].rate).toBe(byRate.at(-1)!.rate);
    expect(sortVram(VRAM_CATALOG, 'mb').map(r => r.mb)).toEqual([...VRAM_CATALOG.map(r => r.mb)].sort((a, b) => a - b));
    // Unverified voltage sorts first.
    expect(sortVram(VRAM_CATALOG, 'volts')[0].volts).toBe('');
    expect(sortVram(VRAM_CATALOG, '')).toBe(VRAM_CATALOG);
    expect(VRAM_CATALOG.map(r => r.code)).toEqual(before);
  });
  it('sorts text by its letters with digits as numbers, and keeps the catalog order among equals', () => {
    const byCode = sortVram(VRAM_CATALOG, 'code').map(r => r.code);
    expect(byCode).toEqual([...VRAM_CATALOG.map(r => r.code)].sort((a, b) => a.localeCompare(b, undefined, { numeric: true })));
    // "D8…" before "D9…", and both before the part numbers that start with H or K.
    expect(byCode[0]).toBe('D8BGW');
    expect(byCode.indexOf('D8JTK')).toBeLessThan(byCode.indexOf('D9SSX'));
    expect(sortVram(VRAM_CATALOG, 'code', true).map(r => r.code)).toEqual([...byCode].reverse());

    // By manufacturer: the makers in order, and inside one maker the catalog's own order.
    const byVendor = sortVram(VRAM_CATALOG, 'vendor');
    expect([...new Set(byVendor.map(r => r.vendor))]).toEqual(['Elpida', 'Micron', 'Qimonda', 'Samsung', 'SK hynix']);
    for (const vendor of new Set(VRAM_CATALOG.map(r => r.vendor))) {
      expect(byVendor.filter(r => r.vendor === vendor).map(r => r.code), vendor)
        .toEqual(VRAM_CATALOG.filter(r => r.vendor === vendor).map(r => r.code));
    }
    // The same when the order is reversed: equals keep their order, they are not flipped.
    const byGenDown = sortVram(VRAM_CATALOG, 'gen', true);
    expect(byGenDown.filter(r => r.gen === 'GDDR7').map(r => r.code))
      .toEqual(VRAM_CATALOG.filter(r => r.gen === 'GDDR7').map(r => r.code));

    // By example board: parts without one first, then by the first board's name.
    const byBoard = sortVram(VRAM_CATALOG, 'board');
    const without = VRAM_CATALOG.filter(r => r.boards.length === 0).length;
    expect(byBoard.slice(0, without).every(r => r.boards.length === 0)).toBe(true);
    const named = byBoard.slice(without).map(r => r.boards[0].name);
    expect(named).toEqual([...named].sort((a, b) => a.localeCompare(b, undefined, { numeric: true })));
    // By width: the x16 parts first.
    expect(sortVram(VRAM_CATALOG, 'width')[0].width).toBe(16);
  });
  it('lists the sizes in the catalog and counts what the header states', () => {
    expect(vramSizes(VRAM_CATALOG)).toEqual([32, 64, 128, 256, 512, 1024, 2048, 3072, 4096, 6144]);
    expect(vramStats(VRAM_CATALOG)).toEqual({ codes: 349, samples: 52, vendors: 5, boards: 146 });
  });
  it('groups the permitted faster grades by part family', () => {
    const groups = vramFasterGrades(VRAM_CATALOG);
    expect(groups.map(g => g.family)).toEqual(['MT51J256M32HF :A', 'MT58K256M32JA :A', 'MT58K256M321JA :A']);
    expect(groups[0].steps).toEqual([
      { code: 'D9SXC', donors: ['D9SXD', 'D9TCB'] },
      { code: 'D9SXD', donors: ['D9TCB'] },
    ]);
    for (const g of groups) expect(g.url.startsWith('https://')).toBe(true);
  });
  it('links Micron codes to Micron’s decoder and nothing else', () => {
    expect(micronDecoderUrl('D8BGX')).toBe('https://www.micron.com/sales-support/design-tools/fbga-parts-decoder?fbga=D8BGX');
    expect(micronDecoderUrl('Z9ZSD')).toContain('fbga=Z9ZSD');
    expect(micronDecoderUrl('K4ZAF325BC-SC20')).toBeNull();
    expect(micronDecoderUrl('EDW4032BABG-80-F')).toBeNull();
    expect(hasSamsungTimingTables('K4Z80325BC-HC14')).toBe(true);
    expect(hasSamsungTimingTables('K4Z80325BM-HC16')).toBe(false);
  });
});

describe('vramCsv', () => {
  const parse = (csv: string) => csv.slice(1).split('\r\n').map(line => line.slice(1, -1).split('","'));
  it('writes a BOM, CRLF lines, quoted cells and the English header', () => {
    const csv = vramCsv([one('D8BGX')], 24);
    expect(csv.charCodeAt(0)).toBe(0xfeff);
    const rows = parse(csv);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toEqual([...VRAM_CSV_HEAD]);
    expect(rows[1].slice(0, 13)).toEqual([
      'D8BGX', 'MT61K256M32JE-21:T', 'Micron', 'GDDR6X', '8 Gb', '1024', 'x32', '256M x 32', '180', '21', '1.35', '24', '24576',
    ]);
    expect(rows[1][16]).toBe('RTX 3090 24 GB · Gigabyte Eagle OC @ 19.5 Gb/s');
    expect(rows[1][17].startsWith('https://')).toBe(true);
  });
  it('leaves the totals empty without a chip count, and unverified values empty', () => {
    const row = parse(vramCsv([one('Z8BGT')], 0))[1];
    expect(row[8]).toBe('');   // balls
    expect(row[10]).toBe('');  // volts
    expect(row[11]).toBe('');  // chip count
    expect(row[12]).toBe('');  // total
    expect(row[13]).toBe('Engineering sample. Confirm the final specification separately.');
  });
  it('lists the faster grades and rebuilds the whole English note', () => {
    const row = parse(vramCsv([one('D9SXC')], 8))[1];
    expect(row[14]).toBe('D9SXD / D9TCB');
    expect(vramNoteEnglish(one('D8GWD'))).toBe('Secondary cross-reference only. Confirm the FBGA code with Micron.');
    expect(vramNoteEnglish(one('D8BTR'))).toBe('Specialty grade. Retain the full application and revision suffix.');
    expect(vramNoteEnglish(one('D8BGW'))).toBe('');
  });
  it('doubles quotes and defuses a cell a spreadsheet would run as a formula', () => {
    const rec: VramRecord = { ...one('D8BGW'), part: '=HYPERLINK("http://x","y")', note: 'say "hi"', boards: [] };
    const csv = vramCsv([rec], 0);
    expect(csv).toContain(`"'=HYPERLINK(""http://x"",""y"")"`);
    expect(csv).toContain('"say ""hi"""');
  });
});

/**
 * The stand-alone page's search, transcribed line for line from its script
 * (only `r.boards.map(b => b[0])` became `b.name`). `searchVram` is a port of
 * it; this is the proof that the port changed nothing.
 */
function pageSearch(db: VramRecord[], q: string): VramRecord[] {
  const norm = (v: string) => String(v).toUpperCase().replace(/[^A-Z0-9?]/g, '');
  const idx = db.map(r => ({ r, codes: [norm(r.code), norm(r.part)], other: [r.gen, r.vendor, ...r.boards.map(b => b.name)].map(norm) }));
  const direct = new Map<string, typeof idx[number]>();
  for (const x of idx) for (const k of x.codes) direct.set(k, x);
  const t = norm(q); if (!t) return db;
  if (direct.has(t)) return [direct.get(t)!.r];
  const wild = new RegExp(t.replaceAll('?', '[A-Z0-9]'));
  const found = idx.filter(x => x.codes.some(k => wild.test(k)) || x.other.some(k => wild.test(k)));
  if (found.length) return found.map(x => x.r);
  if (t.includes('?')) return [];
  const groups = q.toUpperCase().match(/[A-Z0-9]+/g) || [];
  if (groups.length > 1) {
    const byLine = groups.flatMap(k => /^([DZ][89])[A-Z0-9]{3}$/.test(k) && direct.has(k) ? [direct.get(k)!.r] : []);
    if (byLine.length) return [...new Set(byLine)];
  }
  const joined = idx.filter(x => x.codes.some(k => k.length >= 10 && t.includes(k)));
  return joined.filter(x => !joined.some(y => x !== y && y.codes.some(a => x.codes.some(b => a !== b && a.includes(b))))).map(x => x.r);
}

describe('searchVram is the page’s search', () => {
  it('gives the same records in the same order for every kind of query', () => {
    const queries = new Set<string>(['', ' ', '?', '??', 'RTX', 'rtx 3070', 'GTX 1050 Ti', 'Radeon', 'micron', 'sk hynix', 'gddr5x', 'ddr3', 'D8', 'Z9', 'K4', 'H5', 'W', '9YA77 D9WCR', 'D9WCR 9YA77', 'D8BGX D8BZC', 'D8BGX Z8BGT xx', 'nothing here']);
    for (const r of VRAM_CATALOG) {
      for (const s of [r.code, r.part]) {
        queries.add(s);
        queries.add(s.toLowerCase());
        queries.add(s.replace(/[^A-Za-z0-9]/g, ' '));
        queries.add(`${s} 2134`);          // a date code after the marking
        queries.add(`9YA77 ${s}`);         // a first line before it
        queries.add(`${s}X`);              // one character too many
        for (let n = 3; n <= Math.min(9, s.length); n += 2) queries.add(s.slice(0, n));
        for (let i = 0; i < s.length; i += 3) queries.add(s.slice(0, i) + '?' + s.slice(i + 1));
      }
      for (const b of r.boards) queries.add(b.name.split(' · ')[0]);
    }
    expect(queries.size).toBeGreaterThan(5000);
    let differing = 0;
    for (const q of queries) {
      const mine = searchVram(index, q).map(r => r.code);
      const theirs = pageSearch(VRAM_CATALOG, q).map(r => r.code);
      if (mine.join('|') !== theirs.join('|')) {
        differing++;
        if (differing <= 5) expect(mine, `query ${JSON.stringify(q)}`).toEqual(theirs);
      }
    }
    expect(differing).toBe(0);
  });
});

describe('the reading guide in every language', () => {
  // The guide marks chip codes with backticks and the view shows them as
  // code. A translation that drops a backtick or alters a code would teach a
  // technician the wrong marking; i18n:check does not look inside backticks.
  const catalogs: Record<string, Record<string, string>> = { en, de, ru, 'zh-CN': zhCN, es };
  const fragments = (text: string) => text.split('`').filter((_, i) => i % 2 === 1).sort();
  const guideKeys = Object.keys(en).filter(k => k.startsWith('tools.vram.guide.'));

  it('has guide texts to check', () => {
    expect(guideKeys.length).toBeGreaterThan(10);
    expect(guideKeys.some(k => en[k as keyof typeof en].includes('`'))).toBe(true);
  });
  for (const lang of ['de', 'ru', 'zh-CN', 'es']) {
    it(`${lang}: the same codes between backticks as in English`, () => {
      for (const key of guideKeys) {
        const english = (en as Record<string, string>)[key];
        const translated = catalogs[lang][key];
        expect(translated, `${lang} ${key} is missing`).toBeTruthy();
        expect(translated.split('`').length % 2, `${lang} ${key}: unpaired backtick`).toBe(1);
        expect(fragments(translated), `${lang} ${key}`).toEqual(fragments(english));
      }
    });
  }
});
