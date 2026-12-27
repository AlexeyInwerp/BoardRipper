import { describe, expect, it } from 'vitest';
import type { DatabankFile } from './databank-store';
import { findExactPartWorkspaceMatches, groupFilesByPartNumber, normalizePartNumber } from './part-workspace';
import { classifyFolderAsset } from './folder-library';

function file(overrides: Partial<DatabankFile>): DatabankFile {
  return {
    id: 1, path: 'Lenovo/48.4WQ02.001/board.brd', filename: 'board.brd',
    extension: '.brd', file_type: 'board', size: 10, mod_time: 1, scan_time: 1,
    board_number: '', manufacturer: '', model: '', format_id: '', part_count: null,
    net_count: null, donor_pool: false, has_preview: false, board_manufacturer: '',
    resolution_status: '', ...overrides,
  };
}

describe('Part Number workspace matching', () => {
  it('normalizes punctuation and case without changing the source value', () => {
    expect(normalizePartNumber('48.4WQ02-001')).toBe('484WQ02001');
  });

  it('matches exact board metadata and reports the reason', () => {
    const row = file({ id: 2, board_number: '48.4WQ02.001' });
    expect(findExactPartWorkspaceMatches('48.4WQ02.001', [row])).toEqual([
      { file: row, reason: 'exact_board_number' },
    ]);
  });

  it('matches an exact filename token, not an embedded substring', () => {
    const exact = file({ id: 3, filename: '48.4WQ02.001.pdf', path: 'a/48.4WQ02.001.pdf', file_type: 'pdf' });
    const partial = file({ id: 4, filename: 'DellX48.4WQ02.001.pdf', path: 'b/DellX48.4WQ02.001.pdf', file_type: 'pdf' });
    expect(findExactPartWorkspaceMatches('48.4WQ02.001', [exact, partial]).map(x => x.file.id)).toEqual([3]);
  });

  it('matches an identifier embedded as a delimited filename token', () => {
    const schematic = file({ id: 6, filename: 'Dell_48.4WQ02.001_schematic.pdf', path: 'Lenovo/48.4WQ02.001/Dell_48.4WQ02.001_schematic.pdf', file_type: 'pdf' });
    const embedded = file({ id: 7, filename: 'DellX48.4WQ02.001.pdf', path: 'x/DellX48.4WQ02.001.pdf', file_type: 'pdf' });
    expect(findExactPartWorkspaceMatches('48.4WQ02.001', [schematic, embedded]).map(x => x.file.id)).toEqual([6]);
  });

  it('does not match on manufacturer alone or silently include fuzzy candidates', () => {
    const unrelated = file({ id: 5, manufacturer: 'Lenovo', filename: 'G480-schematic.pdf' });
    expect(findExactPartWorkspaceMatches('48.4WQ02.001', [unrelated])).toEqual([]);
  });

  it('returns deterministic path order', () => {
    const z = file({ id: 9, path: 'z/48.4WQ02.001.pdf', filename: '48.4WQ02.001.pdf' });
    const a = file({ id: 8, path: 'a/48.4WQ02.001.brd', filename: '48.4WQ02.001.brd' });
    expect(findExactPartWorkspaceMatches('48.4WQ02.001', [z, a]).map(x => x.file.id)).toEqual([8, 9]);
  });
  it('groups assets with the same exact board number and ignores manufacturer-only matches', () => {
    const board = file({ id: 20, board_number: '820-02016', filename: 'board.brd', path: '820-02016/board.brd' });
    const schematic = file({ id: 21, board_number: '820.02016', filename: 'schematic.pdf', path: '820-02016/schematic.pdf', file_type: 'pdf' });
    const unrelated = file({ id: 22, manufacturer: 'Dell', filename: 'other.pdf', path: 'Dell/other.pdf', file_type: 'pdf' });
    expect(groupFilesByPartNumber([board, schematic, unrelated])).toEqual([
      { partNumber: '820-02016', files: [board, schematic] },
    ]);
  });

  it('uses an exact containing folder identifier when explicit board metadata is absent', () => {
    const board = file({ id: 23, filename: 'board.brd', path: '48.4WQ02.001/board.brd' });
    const image = file({ id: 24, filename: 'reference.pdf', path: '48.4WQ02.001/reference.pdf', file_type: 'pdf' });
    expect(groupFilesByPartNumber([image, board]).map(group => ({
      partNumber: group.partNumber,
      ids: group.files.map(item => item.id),
    }))).toEqual([{ partNumber: '48.4WQ02.001', ids: [23, 24] }]);
  });

});

describe('local folder asset indexing', () => {
  const boardExtensions = new Set(['.brd', '.bdv', '.pcb']);
  it.each([
    ['board.brd', 'board'],
    ['schematic.PDF', 'pdf'],
    ['bios.bin', 'bios'],
    ['backup.rom', 'bios'],
    ['firmware.fd', 'bios'],
    ['bios.cap', 'bios'],
    ['bios.bios', 'bios'],
    ['reference.png', 'image'],
    ['photo.JPG', 'image'],
    ['diagram.jpeg', 'image'],
    ['reference.webp', 'image'],
    ['photo.bmp', 'image'],
    ['animation.gif', 'image'],
    ['unsafe.svg', null],
    ['installer.exe', null],
    ['notes.txt', null],
  ] as const)('classifies %s as %s', (name, expected) => {
    expect(classifyFolderAsset(name, boardExtensions)).toBe(expected);
  });
});
