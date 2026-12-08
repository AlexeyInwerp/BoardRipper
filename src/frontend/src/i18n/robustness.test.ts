/**
 * Hostile and malformed input — the formatter runs inside React renders and
 * must never throw or loop; the scripts' placeholder port must agree with it.
 */
import { describe, it, expect } from 'vitest';
import { formatMessage, placeholdersOf, messageProblems, mapLiterals } from './format';
import { pseudoLocalize, setLanguage, getLanguage, t, msg, missingTranslations } from './index';
// @ts-expect-error — plain ESM script, no declaration; the parity test is the point of importing it
import { placeholders as scriptPlaceholders } from '../../scripts/i18n/lib.mjs';
import en from './locales/en.json';
import de from './locales/de.json';
import zhCN from './locales/zh-CN.json';
import ru from './locales/ru.json';
import es from './locales/es.json';

const HOSTILE = [
  '{', '}', '{{', '{n', '{n,', '{n, plural', '{n, plural,', '{n, plural, one', '{n, plural, one {', '{n, plural, one {x}',
  '{n, plural, one {x} other {y}} {', 'a {b c}', '{n, plural, =0 {none} one {x} other {y}}', '{n, select}', '{x, select, a {{n, plural, one {#} other {##}}} other {}}',
  'Pin #1', '{n, plural, one {Pin #1} other {Pins #}}', "{n, plural, one {Pin '#'1} other {x}}", '{n, plural, one {x}\t other {y}}', '{n, plural, one {x}\r\n other {y}}',
  '{constructor}', '{__proto__}', '{side, select, top {T} other {O}}', '{n, plural, other {# {n} {m}}}', '{{n}}', '{n}}', '{ n }', 'unicode {名字}', '',
];

describe('formatter never throws', () => {
  const params: Record<string, unknown>[] = [{}, { n: 1, side: 'constructor' }, { n: 'x', side: '__proto__' }, { constructor: 1, __proto__: 2 }, { n: 2, m: 3, side: 'toString' }, { n: NaN }, { n: -1 }, { n: 1e21 }];
  for (const text of HOSTILE) {
    it(JSON.stringify(text), () => {
      for (const p of params) for (const lang of ['en', 'de', 'ru', 'zh-CN', 'pseudo']) {
        expect(() => formatMessage(text, p, lang)).not.toThrow();
        expect(typeof formatMessage(text, p, lang)).toBe('string');
      }
      expect(() => placeholdersOf(text)).not.toThrow();
      expect(() => messageProblems(text)).not.toThrow();
      expect(() => pseudoLocalize(text)).not.toThrow();
    });
  }
  it('prototype-named options and params are plain data', () => {
    expect(formatMessage('{side, select, top {T} other {O}}', { side: 'constructor' }, 'en')).toBe('O');
    expect(formatMessage('{constructor}', {}, 'en')).toBe('{constructor}');
    expect(formatMessage('{side, select, top {T} other {O}}', { side: 'toString' }, 'en')).toBe('O');
  });
  it("'#' is a literal hash in a plural body, and a bare # followed by a digit is flagged", () => {
    expect(formatMessage("{n, plural, one {Pin '#'1} other {x}}", { n: 1 }, 'en')).toBe('Pin #1');
    expect(messageProblems('{n, plural, one {Pin #1} other {x}}')).toContain("'#' followed by a digit inside a plural: escape it as '#'");
    expect(messageProblems('{n, plural}')).toContain('a plural/select argument without options');
  });
  it('tabs and CRLF between options are whitespace', () => {
    expect(formatMessage('{n, plural, one {x}\t other {y}}', { n: 2 }, 'en')).toBe('y');
    expect(formatMessage('{n, plural, one {x}\r\n other {y}}', { n: 1 }, 'en')).toBe('x');
  });
});

describe('scripts/i18n/lib.mjs placeholders agrees with format.ts', () => {
  const corpus = [...HOSTILE, ...Object.values(en), ...Object.values(de), ...Object.values(zhCN), ...Object.values(ru), ...(Object.values(es) as string[])];
  it(`on ${corpus.length} strings`, () => {
    for (const text of corpus) expect(scriptPlaceholders(text), text).toEqual(placeholdersOf(text));
  });
});

describe('pseudo-locale', () => {
  it('accents inside plural bodies and keeps the syntax parseable', () => {
    const p = pseudoLocalize('{n, plural, one {# file} other {# files}} in {folder}');
    expect(p).toMatch(/ƒïłë/);
    expect(p).toContain('{folder}');
    expect(formatMessage(p, { n: 2, folder: 'x' }, 'pseudo')).toMatch(/2 ƒïłëš/);
    expect(mapLiterals('{x, select, a {A} other {B}} c', s => s.toUpperCase())).toBe('{x, select, a {A} other {B}} C');
  });
});

describe('setLanguage', () => {
  it('refuses unknown ids and pseudo outside dev, and switches otherwise', () => {
    expect(getLanguage()).toBe('en');
    setLanguage('fr' as never);
    expect(getLanguage()).toBe('en');
    setLanguage('de');
    expect(getLanguage()).toBe('de');
    expect(t('sidebar.tab.library', 'Library')).toBe('Bibliothek');
    expect(t('no.such.key', 'Fallback {n}', { n: 1 })).toBe('Fallback 1');
    expect(missingTranslations('de')).toEqual(['no.such.key']);
    expect(missingTranslations('ru')).toEqual([]);
    setLanguage('en');
  });
  it('a MessageRef used as a string names its key instead of [object Object]', () => {
    expect(`${msg('a.b', 'x')}`).toBe('[i18n ref a.b]');
    expect(JSON.stringify(msg('a.b', 'x'))).toBe('{"key":"a.b","en":"x"}');
  });
});
