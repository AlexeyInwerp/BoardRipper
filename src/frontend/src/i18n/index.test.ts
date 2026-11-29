import { describe, it, expect } from 'vitest';
import { detectLanguage, pseudoLocalize, t, msg, getLanguage } from './index';

describe('detectLanguage', () => {
  it('prefers the URL, then the stored choice', () => {
    expect(detectLanguage({ url: 'de', stored: 'ru', browser: ['zh-CN'] })).toBe('de');
    expect(detectLanguage({ stored: 'ru', browser: ['zh-CN'] })).toBe('ru');
  });
  it('is English under WebDriver unless told otherwise', () => {
    expect(detectLanguage({ webdriver: true, browser: ['de-DE'] })).toBe('en');
    expect(detectLanguage({ webdriver: true, stored: 'de', browser: ['ru'] })).toBe('de');
  });
  it('matches browser languages by base and knows which Chinese it has', () => {
    expect(detectLanguage({ browser: ['fr', 'de-AT', 'en'] })).toBe('de');
    expect(detectLanguage({ browser: ['zh-TW', 'en'] })).toBe('en');
    expect(detectLanguage({ browser: ['zh-Hans-CN'] })).toBe('zh-CN');
    expect(detectLanguage({ browser: ['zh'] })).toBe('en');
    expect(detectLanguage({ browser: ['ru-RU'] })).toBe('ru');
    expect(detectLanguage({})).toBe('en');
  });
  it('ignores unknown and dev-only values', () => {
    expect(detectLanguage({ url: 'fr', stored: 'xx' })).toBe('en');
    expect(detectLanguage({ url: 'pseudo' })).toBe('en');
    expect(detectLanguage({ url: 'pseudo', dev: true })).toBe('pseudo');
  });
});

describe('t', () => {
  it('is English outside a browser and formats', () => {
    expect(getLanguage()).toBe('en');
    expect(t('x.y', 'Hello {name}', { name: 'U1' })).toBe('Hello U1');
    expect(t(msg('x.z', 'Open File'))).toBe('Open File');
  });
});

describe('pseudoLocalize', () => {
  it('accents letters, keeps placeholders, pads', () => {
    const p = pseudoLocalize('Open {name} now');
    expect(p.startsWith('[')).toBe(true);
    expect(p).toContain('{name}');
    expect(p).toMatch(/Öþëñ/);
    expect(p.length).toBeGreaterThan('Open {name} now'.length + 2);
  });
});
