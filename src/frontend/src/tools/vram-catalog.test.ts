/**
 * The catalog is data someone else's page produced; these checks are what
 * stands between a slip in a later import and a technician reading the wrong
 * capacity off the screen. Everything here held for all 349 records of the
 * first import (2026-12-19).
 */
import { describe, it, expect } from 'vitest';
import { VRAM_CATALOG } from './vram-catalog';
import { VRAM_GENS, VRAM_VENDORS, vramCsv, normalizeMarking, type VramRecord } from './vram';

const isHttps = (u: string) => { try { const url = new URL(u); return url.protocol === 'https:' && !url.username && !url.password; } catch { return false; } };

describe('vram catalog: shape', () => {
  it('has unique markings, and part numbers that belong to one marking', () => {
    const codes = VRAM_CATALOG.map(r => r.code);
    expect(new Set(codes).size).toBe(codes.length);
    const parts = VRAM_CATALOG.map(r => r.part);
    expect(new Set(parts).size).toBe(parts.length);
  });
  it('has no two records that are the same marking once case and punctuation are ignored', () => {
    // The search keeps one record per normalised marking and part number.
    const owner = new Map<string, string>();
    for (const r of VRAM_CATALOG) {
      for (const key of new Set([normalizeMarking(r.code), normalizeMarking(r.part)])) {
        expect(owner.get(key) ?? r.code, `"${key}" belongs to two records`).toBe(r.code);
        owner.set(key, r.code);
      }
      expect(r.code, r.code).toBe(r.code.trim());
      expect(r.part, r.code).toBe(r.part.trim());
    }
  });
  it('lists no board example and no faster grade twice', () => {
    for (const r of VRAM_CATALOG) {
      const boards = r.boards.map(b => `${b.name}\n${b.url}`);
      expect(new Set(boards).size, `${r.code} boards`).toBe(boards.length);
      const donors = r.donors ?? [];
      expect(new Set(donors).size, `${r.code} donors`).toBe(donors.length);
      expect(donors, r.code).not.toContain(r.code);
    }
  });
  it('uses only the known manufacturers, types and widths', () => {
    for (const r of VRAM_CATALOG) {
      expect(VRAM_VENDORS, r.code).toContain(r.vendor);
      expect(VRAM_GENS, r.code).toContain(r.gen);
      expect([16, 32], r.code).toContain(r.width);
      expect(Number.isInteger(r.mb) && r.mb > 0, r.code).toBe(true);
      expect(r.rate > 0, r.code).toBe(true);
      expect(r.volts === '' || /^\d+(\.\d+)?$/.test(r.volts), r.code).toBe(true);
      expect(r.balls === null || r.balls > 0, r.code).toBe(true);
      expect(typeof r.note, r.code).toBe('string');
    }
  });
  it('links only to https addresses', () => {
    for (const r of VRAM_CATALOG) {
      expect(isHttps(r.source), `${r.code} source`).toBe(true);
      for (const b of r.boards) expect(isHttps(b.url), `${r.code} board ${b.name}`).toBe(true);
    }
  });
  it('names only faster grades that are in the catalog', () => {
    const codes = new Set(VRAM_CATALOG.map(r => r.code));
    for (const r of VRAM_CATALOG) for (const d of r.donors ?? []) expect(codes.has(d), `${r.code} → ${d}`).toBe(true);
  });
  it('marks every engineering sample of Micron by its Z code, and only those', () => {
    for (const r of VRAM_CATALOG) {
      if (r.vendor === 'Micron' && /^Z[89]/.test(r.code)) expect(r.es, r.code).toBe(true);
      if (r.es) expect(/^Z[89]/.test(r.code), r.code).toBe(true);
    }
  });
  it('holds nothing a spreadsheet would run as a formula', () => {
    // vramCsv defuses such cells with a leading apostrophe; the catalog should need none.
    expect(vramCsv(VRAM_CATALOG, 8)).not.toMatch(/"'[=+\-@]/);
  });
});

/** Capacity per chip in MB as the part number itself states it, or null when no rule covers the part. */
function capacityFromPart(r: VramRecord): number | null {
  const p = r.part.toUpperCase();
  let m: RegExpExecArray | null;
  // Micron: MT61K256M32… = 256M words × 32 bits; "1G32" = 1024M.
  if ((m = /^MT\d\d[A-Z](\d+)([MG])(\d\d)/.exec(p))) return Number(m[1]) * (m[2] === 'G' ? 1024 : 1) * Number(m[3]) / 8;
  // Samsung: the two characters after the family are the density.
  if (/^K4[GJUWZV]/.test(p)) {
    const table: Record<string, number> = { '55': 32, '52': 64, '10': 128, '1G': 128, '20': 256, '2G': 256, '41': 512, '4G': 512, '80': 1024, AF: 2048, CF: 3072 };
    return table[p.slice(3, 5)] ?? null;
  }
  // SK hynix.
  if ((m = /^H5G[QC](\d)H/.exec(p))) return Number(m[1]) * 128;
  if ((m = /^H5RS(1H|52)/.exec(p))) return m[1] === '1H' ? 128 : 64;
  if ((m = /^H5T[QCS](\d)G/.exec(p))) return Number(m[1]) * 128;
  if ((m = /^H56C(8H|BM)/.exec(p))) return m[1] === '8H' ? 1024 : 2048;
  if ((m = /^H5[67]G(32|42)/.exec(p))) return m[1] === '32' ? 1024 : 2048;
  // Elpida: EDW1032 = 1 Gb, x32.
  if ((m = /^EDW(\d)0\d\d/.exec(p))) return Number(m[1]) * 128;
  // Qimonda.
  if (/^HYB18H512/.test(p) || /^IDGV51/.test(p)) return 64;
  if (/^IDGV1G/.test(p)) return 128;
  return null;
}

describe('vram catalog: the stated capacity is the one in the part number', () => {
  it('for every record', () => {
    const uncovered: string[] = [];
    for (const r of VRAM_CATALOG) {
      const fromPart = capacityFromPart(r);
      if (fromPart === null) { uncovered.push(r.part); continue; }
      expect(r.mb, `${r.code} (${r.part})`).toBe(fromPart);
    }
    // A part no rule reads is a new naming scheme: add its rule here, with
    // the datasheet that explains it, before trusting its capacity.
    expect(uncovered).toEqual([]);
  });
  it('x16 is graphics DDR3 and nothing else', () => {
    for (const r of VRAM_CATALOG) expect(r.width === 16, r.code).toBe(r.gen === 'DDR3');
  });
  it('a board example never runs a chip above its rated speed', () => {
    for (const r of VRAM_CATALOG) for (const b of r.boards) {
      if (b.rate) expect(Number(b.rate), `${r.code} on ${b.name}`).toBeLessThanOrEqual(r.rate);
    }
  });
});
