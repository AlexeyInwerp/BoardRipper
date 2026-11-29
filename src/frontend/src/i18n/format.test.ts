import { describe, it, expect } from 'vitest';
import { formatMessage, placeholdersOf, messageProblems, fmtBytes, fmtNumber } from './format';

describe('formatMessage', () => {
  it('inserts parameters as-is and leaves unknown ones visible', () => {
    expect(formatMessage('Pin: {pin} → {net}', { pin: 'A1', net: 'GND' }, 'en')).toBe('Pin: A1 → GND');
    expect(formatMessage('Hello {name}', {}, 'en')).toBe('Hello {name}');
    expect(formatMessage('Count {n}', { n: 4077 }, 'de')).toBe('Count 4077');
    expect(formatMessage('Count {n, number}', { n: 4077 }, 'de')).toBe('Count 4.077');
  });

  it('returns text without braces untouched and keeps literal braces', () => {
    expect(formatMessage("board's file", undefined, 'de')).toBe("board's file");
    expect(formatMessage('a { b } c', { b: 1 }, 'en')).toBe('a { b } c');
    expect(formatMessage('{"json": 1}', {}, 'en')).toBe('{"json": 1}');
  });

  it('selects plural categories per language', () => {
    const en = '{n, plural, one {# file} other {# files}}';
    expect(formatMessage(en, { n: 1 }, 'en')).toBe('1 file');
    expect(formatMessage(en, { n: 2 }, 'en')).toBe('2 files');
    expect(formatMessage(en, { n: 0 }, 'en')).toBe('0 files');
    const ru = '{n, plural, one {# файл} few {# файла} many {# файлов} other {# файла}}';
    expect(formatMessage(ru, { n: 1 }, 'ru')).toBe('1 файл');
    expect(formatMessage(ru, { n: 3 }, 'ru')).toBe('3 файла');
    expect(formatMessage(ru, { n: 5 }, 'ru')).toBe('5 файлов');
    expect(formatMessage(ru, { n: 21 }, 'ru')).toBe('21 файл');
    expect(formatMessage(ru, { n: 1234 }, 'ru')).toMatch(/^1[\s\u00A0\u202F]234 файла$/);
    expect(formatMessage('{n, plural, other {{n} 个文件}}', { n: 7 }, 'zh-CN')).toBe('7 个文件');
    expect(formatMessage('{n, plural, one {eine Datei} other {# Dateien}}', { n: 1 }, 'de')).toBe('eine Datei');
  });

  it('honours exact cases and the other fallback', () => {
    const m = '{n, plural, =0 {no files} one {one file} other {# files}}';
    expect(formatMessage(m, { n: 0 }, 'en')).toBe('no files');
    expect(formatMessage(m, { n: 1 }, 'en')).toBe('one file');
    expect(formatMessage(m, { n: 'x' }, 'en')).toBe('# files');
  });

  it('selects by value and nests', () => {
    const m = '{side, select, top {Top} bottom {Bottom} other {Both}}';
    expect(formatMessage(m, { side: 'top' }, 'en')).toBe('Top');
    expect(formatMessage(m, { side: 'left' }, 'en')).toBe('Both');
    const nested = '{kind, select, part {{n, plural, one {# part} other {# parts}}} other {{n} items}}';
    expect(formatMessage(nested, { kind: 'part', n: 2 }, 'en')).toBe('2 parts');
    expect(formatMessage(nested, { kind: 'net', n: 2 }, 'en')).toBe('2 items');
  });

  it('lists placeholders and syntax problems', () => {
    expect(placeholdersOf('{n, plural, one {# of {total}} other {# of {total}}} in {folder}')).toEqual(['folder', 'n', 'total']);
    expect(placeholdersOf('plain')).toEqual([]);
    expect(messageProblems('{n, plural, one {x}}')).toEqual(['{n, plural} has no "other" case']);
    expect(messageProblems('{n, plural, one {x} other {y}}')).toEqual([]);
  });
});

describe('Intl helpers', () => {
  it('formats numbers and sizes per language', () => {
    expect(fmtNumber(1234.5, 'en')).toBe('1,234.5');
    expect(fmtNumber(1234.5, 'de')).toBe('1.234,5');
    expect(fmtBytes(0, 'en')).toBe('0 B');
    expect(fmtBytes(1536, 'en')).toBe('1.5 KB');
    expect(fmtBytes(1536, 'de')).toBe('1,5 KB');
    expect(fmtBytes(50 * 1024 * 1024, 'ru')).toBe('50 MB');
  });
});
