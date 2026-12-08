/**
 * Interface languages.
 *
 *   t('ribbon.sideTop', 'Top')                      key + the English, written where it is used
 *   t('library.count', '{n, plural, one {# file} other {# files}}', { n })
 *   const ref = msg('shortcut.open.label', 'Open File');  a reference for registries; t(ref) resolves it
 *
 * The key is the identity, the English in the code is the source text;
 * `locales/en.json` is GENERATED from the code by `npm run i18n:extract` and
 * the other catalogs are keyed by it. A missing translation falls back to the
 * English default. Design: docs/specs/2026-11-25-i18n-review-and-design.md.
 *
 * Rules the scripts enforce (`npm run i18n:check`):
 *  - the key and the English are string literals (the extractor reads them);
 *  - `t()` is never called at module top level — a constant cannot follow a
 *    language switch; use `msg()` there and `t(ref)` where the text is shown;
 *  - a component that calls `t()` calls `useT()` (from './react') so it
 *    re-renders on a switch.
 *
 * This module imports nothing from the stores, so every store may import it.
 */
import de from './locales/de.json' with { type: 'json' };
import es from './locales/es.json' with { type: 'json' };
import zhCN from './locales/zh-CN.json' with { type: 'json' };
import ru from './locales/ru.json' with { type: 'json' };
import { formatMessage, mapLiterals, type Params } from './format';

export type { Params } from './format';
export { fmtNumber, fmtDate, fmtDateTime, fmtRelative, fmtBytes } from './format';

export const LANGUAGES = [
  { id: 'en', name: 'English' },
  { id: 'de', name: 'Deutsch' },
  { id: 'zh-CN', name: '简体中文' },
  { id: 'ru', name: 'Русский' },
  { id: 'es', name: 'Español' },
] as const;

export type Lang = (typeof LANGUAGES)[number]['id'];
/** `pseudo` is the dev-only layout-test locale: English, accented and 35 % longer. */
export type UiLang = Lang | 'pseudo';

export const LANGUAGE_STORAGE_KEY = 'boardripper-language';

type Catalog = Readonly<Record<string, string>>;
const CATALOGS: Record<Exclude<Lang, 'en'>, Catalog> = { de, 'zh-CN': zhCN, ru, es };

export interface MessageRef {
  readonly key: string;
  readonly en: string;
}

/** A message for a registry (labels, hints): data, resolved by `t(ref)` where shown. */
export function msg(key: string, en: string): MessageRef {
  const ref: MessageRef = { key, en };
  // A ref that lands in a template or JSX text unresolved used to print
  // "[object Object]" (SidebarCycleButton, 2026-11-29). Make it visible and
  // say which key — tests asserting the English text fail on it.
  Object.defineProperty(ref, 'toString', {
    enumerable: false,
    value: () => {
      if (DEV) console.error(`[i18n] MessageRef ${key} used as a string — resolve it with t(ref)`);
      return `[i18n ref ${key}]`;
    },
  });
  return ref;
}

export function isLang(v: unknown): v is Lang {
  return typeof v === 'string' && LANGUAGES.some(l => l.id === v);
}

const DEV = typeof import.meta !== 'undefined' && !!import.meta.env?.DEV;

/**
 * Which language to start in. Pure, so the order is testable:
 * `?lang=` → stored choice → (WebDriver ⇒ English, so the text-asserting
 * tests never depend on the machine's locale) → the browser's languages → en.
 * `zh-TW`/`zh-HK` are not Simplified Chinese and fall through to English.
 */
export function detectLanguage(input: {
  url?: string | null;
  stored?: string | null;
  webdriver?: boolean;
  browser?: readonly string[];
  dev?: boolean;
}): UiLang {
  const want = (v: string | null | undefined): UiLang | null => {
    if (!v) return null;
    if (v === 'pseudo') return input.dev ? 'pseudo' : null;
    if (isLang(v)) return v;
    const base = v.toLowerCase().split(/[-_]/)[0];
    if (base === 'zh') return /^zh[-_](cn|hans|sg)/i.test(v) ? 'zh-CN' : null;
    return isLang(base) ? base : null;
  };
  const fromUrl = want(input.url);
  if (fromUrl) return fromUrl;
  const fromStore = want(input.stored);
  if (fromStore) return fromStore;
  if (input.webdriver) return 'en';
  for (const b of input.browser ?? []) {
    const l = want(b);
    if (l) return l;
  }
  return 'en';
}

function readInitial(): UiLang {
  if (typeof window === 'undefined') return 'en';
  let url: string | null = null;
  let stored: string | null = null;
  try { url = new URLSearchParams(window.location.search).get('lang'); } catch { /* no location */ }
  try { stored = localStorage.getItem(LANGUAGE_STORAGE_KEY); } catch { /* storage blocked */ }
  return detectLanguage({
    url,
    stored,
    webdriver: !!navigator.webdriver,
    browser: navigator.languages ?? [navigator.language],
    dev: DEV,
  });
}

let current: UiLang = readInitial();
const listeners = new Set<() => void>();
const reported = new Map<UiLang, Set<string>>();

export function getLanguage(): UiLang { return current; }

export function subscribeLanguage(cb: () => void): () => void {
  listeners.add(cb);
  return () => { listeners.delete(cb); };
}

/** Switch live: catalogs are in the bundle, subscribers re-render, no reload. */
export function setLanguage(next: UiLang): void {
  if (next === current) return;
  if (next === 'pseudo' ? !DEV : !isLang(next)) return; // an unknown id would make every t() fall back silently; refuse it
  current = next;
  rendered.clear();
  try { localStorage.setItem(LANGUAGE_STORAGE_KEY, next); } catch { /* storage blocked: the choice lasts this page */ }
  applyDocumentLanguage();
  listeners.forEach(cb => cb());
}

/** `<html lang>` drives the CJK font stack and the browser's own hyphenation/translation offer. */
export function applyDocumentLanguage(): void {
  if (typeof document === 'undefined') return;
  document.documentElement.lang = current === 'pseudo' ? 'en' : current;
}

/** The keys whose translation was missing in the given (default: current) language, for the Debug panel. */
export function missingTranslations(lang: UiLang = current): string[] { return [...(reported.get(lang) ?? [])].sort(); }

function lookup(key: string, en: string): string {
  if (current === 'en') return en;
  if (current === 'pseudo') return pseudoLocalize(en);
  const text = CATALOGS[current]?.[key];
  if (text !== undefined) return text;
  let seen = reported.get(current);
  if (!seen) { seen = new Set(); reported.set(current, seen); }
  if (!seen.has(key)) {
    seen.add(key);
    // Dev only, once per key: the fallback is the English, which is correct, just untranslated.
    if (DEV) console.warn(`[i18n] no ${current} text for ${key}`);
  }
  return en;
}

export function t(key: string, en: string, params?: Params): string;
export function t(ref: MessageRef, params?: Params): string;
export function t(a: string | MessageRef, b?: string | Params, c?: Params): string {
  let key: string, en: string, params: Params | undefined;
  if (typeof a === 'string') { key = a; en = b as string; params = c; }
  else { key = a.key; en = a.en; params = b as Params | undefined; }
  const out = formatMessage(lookup(key, en), params, current);
  if (current !== 'en' && current !== 'pseudo') remember(out, key, en);
  return out;
}

// ── what is on screen, for "correct this translation" ────────────────────────
// In a translated interface every string t() returns is remembered with its key,
// so a right-click can tell which message the clicked text came from. Bounded:
// the oldest entries go first; a re-render refreshes an entry.
export interface RenderedMessage { key: string; en: string; text: string }
const rendered = new Map<string, RenderedMessage>();
const RENDERED_MAX = 6000;
function remember(text: string, key: string, en: string): void {
  const s = text.trim();
  if (s.length < 2) return;
  if (rendered.has(s)) rendered.delete(s);
  rendered.set(s, { key, en, text: s });
  if (rendered.size > RENDERED_MAX) rendered.delete(rendered.keys().next().value as string);
}
/** The message a piece of on-screen text came from: an exact match, else the longest message it contains. */
export function messageForText(shown: string): RenderedMessage | null {
  const s = shown.replace(/\s+/g, ' ').trim();
  if (!s) return null;
  const exact = rendered.get(s) ?? rendered.get(shown.trim());
  if (exact) return exact;
  let best: RenderedMessage | null = null;
  for (const m of rendered.values()) {
    if (m.text.length >= 3 && m.text.length > (best?.text.length ?? 0) && s.includes(m.text.replace(/\s+/g, ' '))) best = m;
  }
  return best;
}
/** Every remembered message, newest first — the correction dialog's search. */
export function renderedMessages(): RenderedMessage[] { return [...rendered.values()].reverse(); }
/** The current catalog text for a key (the translation, or the English when none). */
export function catalogText(key: string, en: string): string { return lookup(key, en); }

// ── pseudo-locale ─────────────────────────────────────────────────────────────

const ACCENTS: Record<string, string> = {
  a: 'å', b: 'ƀ', c: 'ç', d: 'ð', e: 'ë', f: 'ƒ', g: 'ĝ', h: 'ĥ', i: 'ï', j: 'ĵ', k: 'ķ', l: 'ł', m: 'ṁ',
  n: 'ñ', o: 'ö', p: 'þ', q: 'ɋ', r: 'ŕ', s: 'š', t: 'ţ', u: 'ü', v: 'ṿ', w: 'ŵ', x: 'ẍ', y: 'ÿ', z: 'ž',
  A: 'Å', B: 'Ɓ', C: 'Ç', D: 'Ð', E: 'Ë', F: 'Ƒ', G: 'Ĝ', H: 'Ĥ', I: 'Ï', J: 'Ĵ', K: 'Ķ', L: 'Ł', M: 'Ṁ',
  N: 'Ñ', O: 'Ö', P: 'Þ', Q: 'Q', R: 'Ŕ', S: 'Š', T: 'Ţ', U: 'Ü', V: 'Ṿ', W: 'Ŵ', X: 'Ẍ', Y: 'Ÿ', Z: 'Ž',
};

/**
 * Accent every letter of every literal run — inside plural and select bodies
 * too, which is where the length varies most — keep the syntax, and pad to
 * +35 %: truncation shows without a translator.
 */
export function pseudoLocalize(en: string): string {
  let letters = 0;
  const out = mapLiterals(en, run => {
    let r = '';
    for (const ch of run) {
      if (ACCENTS[ch]) { r += ACCENTS[ch]; letters++; } else r += ch;
    }
    return r;
  });
  const pad = Math.ceil(letters * 0.35);
  return `[${out}${'~'.repeat(pad)}]`;
}
