import { describe, it, expect } from 'vitest';
import en from './locales/en.json';
import de from './locales/de.json';
import zhCN from './locales/zh-CN.json';
import ru from './locales/ru.json';
import es from './locales/es.json';
import deState from './locales/de.state.json';
import zhState from './locales/zh-CN.state.json';
import ruState from './locales/ru.state.json';
import esState from './locales/es.state.json';
import { placeholdersOf, messageProblems, formatMessage } from './format';

const CATALOGS: [string, Record<string, string>, Record<string, { state: string; src: string }>][] = [
  ['de', de, deState], ['zh-CN', zhCN, zhState], ['ru', ru, ruState], ['es', es, esState],
];
const enMap = en as Record<string, string>;

describe('catalogs', () => {
  it('every English message parses and has an "other" case where it branches', () => {
    for (const [k, v] of Object.entries(enMap)) expect(messageProblems(v), k).toEqual([]);
  });

  for (const [lang, cat, state] of CATALOGS) {
    describe(lang, () => {
      it('has only keys the code has', () => {
        for (const k of Object.keys(cat)) expect(enMap, `${lang}: ${k}`).toHaveProperty(k);
      });
      it('keeps every placeholder and parses', () => {
        for (const [k, v] of Object.entries(cat)) {
          expect(placeholdersOf(v), `${lang}: ${k}`).toEqual(placeholdersOf(enMap[k]));
          expect(messageProblems(v), `${lang}: ${k}`).toEqual([]);
          expect(v.trim(), `${lang}: ${k} is empty`).not.toBe('');
        }
      });
      it('has a state entry for every translation, with a known state', () => {
        for (const k of Object.keys(cat)) {
          expect(state, `${lang}: ${k}`).toHaveProperty(k);
          expect(['machine', 'vetted'], `${lang}: ${k}`).toContain(state[k].state);
        }
      });
      it('formats its plurals for the sample counts', () => {
        for (const [k, v] of Object.entries(cat)) {
          if (!/plural/.test(v)) continue;
          for (const n of [0, 1, 2, 5, 21]) expect(formatMessage(v, { n, count: n }, lang), `${lang}: ${k} n=${n}`).not.toMatch(/\{\w+, plural/);
        }
      });
    });
  }
});
