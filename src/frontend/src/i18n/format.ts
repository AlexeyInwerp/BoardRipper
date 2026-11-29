/**
 * Message formatting — the ICU MessageFormat subset BoardRipper uses, and the
 * Intl helpers every number, date and size on the interface goes through.
 *
 *   {name}                         a parameter, inserted as-is (numbers unformatted)
 *   {name, number}                 a number in the language's digits and grouping
 *   {n, plural, one {# file} few {…} many {…} other {# files}}
 *                                  `#` is the count, formatted; `=0 {…}` exact cases first
 *   {x, select, top {Top} bottom {Bottom} other {Both}}
 *
 * Options nest (a plural inside a select is fine). A `{` that does not begin
 * a `{identifier` is a literal brace; there is no apostrophe escaping — the
 * interface is full of apostrophes and ICU's rule would eat them.
 *
 * No dependency: the lite build is one file shipped without a network, and
 * the whole feature set above is ~150 lines. Plural categories come from
 * `Intl.PluralRules`, which already knows that Russian has one/few/many.
 */

export type Params = Readonly<Record<string, unknown>>;

type Node =
  | string
  | { kind: 'arg'; name: string; style?: string }
  | { kind: 'plural' | 'select'; name: string; options: Record<string, Node[]> };

const parsed = new Map<string, Node[]>();

/** Parse a message once; the cache is keyed by the text itself. */
export function parseMessage(text: string): Node[] {
  let nodes = parsed.get(text);
  if (!nodes) {
    nodes = parseNodes(text, false);
    parsed.set(text, nodes);
  }
  return nodes;
}

const IDENT = /^[A-Za-z_][A-Za-z0-9_]*/;

function parseNodes(src: string, inPlural: boolean): Node[] {
  const out: Node[] = [];
  let lit = '';
  let i = 0;
  const flush = () => { if (lit) { out.push(lit); lit = ''; } };
  while (i < src.length) {
    const ch = src[i];
    if (ch === '#' && inPlural) {
      flush();
      out.push({ kind: 'arg', name: '#', style: 'number' });
      i++;
      continue;
    }
    if (ch !== '{') { lit += ch; i++; continue; }
    const m = IDENT.exec(src.slice(i + 1));
    if (!m) { lit += ch; i++; continue; }
    const name = m[0];
    let j = i + 1 + name.length;
    while (src[j] === ' ') j++;
    if (src[j] === '}') {
      flush();
      out.push({ kind: 'arg', name });
      i = j + 1;
      continue;
    }
    if (src[j] !== ',') { lit += ch; i++; continue; }
    j++;
    while (src[j] === ' ') j++;
    const tm = IDENT.exec(src.slice(j));
    if (!tm) { lit += ch; i++; continue; }
    const type = tm[0];
    j += type.length;
    while (src[j] === ' ') j++;
    if (src[j] === '}') {
      // {name, number}
      flush();
      out.push({ kind: 'arg', name, style: type });
      i = j + 1;
      continue;
    }
    if (src[j] !== ',' || (type !== 'plural' && type !== 'select')) { lit += ch; i++; continue; }
    j++;
    // options: key {…} key {…} … until the closing brace of this argument
    const options: Record<string, Node[]> = {};
    let ok = true;
    for (;;) {
      while (src[j] === ' ' || src[j] === '\n') j++;
      if (src[j] === '}') { j++; break; }
      const km = /^(=\d+|[A-Za-z_][A-Za-z0-9_]*)/.exec(src.slice(j));
      if (!km) { ok = false; break; }
      const key = km[0];
      j += key.length;
      while (src[j] === ' ') j++;
      if (src[j] !== '{') { ok = false; break; }
      // find the matching close brace
      let depth = 0;
      let k = j;
      for (; k < src.length; k++) {
        if (src[k] === '{') depth++;
        else if (src[k] === '}') { depth--; if (depth === 0) break; }
      }
      if (k >= src.length) { ok = false; break; }
      options[key] = parseNodes(src.slice(j + 1, k), type === 'plural');
      j = k + 1;
    }
    if (!ok) { lit += ch; i++; continue; }
    flush();
    out.push({ kind: type, name, options });
    i = j;
  }
  flush();
  return out;
}

/** The placeholders a message needs: `{name}` arguments, plural and select names. */
export function placeholdersOf(text: string): string[] {
  const names = new Set<string>();
  const walk = (nodes: Node[]) => {
    for (const n of nodes) {
      if (typeof n === 'string') continue;
      if (n.name !== '#') names.add(n.name);
      if (n.kind === 'plural' || n.kind === 'select') Object.values(n.options).forEach(walk);
    }
  };
  walk(parseMessage(text));
  return [...names].sort();
}

/** Syntax problems a translator can make: an option list without `other`. */
export function messageProblems(text: string): string[] {
  const problems: string[] = [];
  const walk = (nodes: Node[]) => {
    for (const n of nodes) {
      if (typeof n === 'string') continue;
      if (n.kind === 'plural' || n.kind === 'select') {
        if (!n.options.other) problems.push(`{${n.name}, ${n.kind}} has no "other" case`);
        Object.values(n.options).forEach(walk);
      }
    }
  };
  walk(parseMessage(text));
  return problems;
}

// ── Intl helpers ──────────────────────────────────────────────────────────────

const intlLang = (lang: string) => (lang === 'pseudo' ? 'en' : lang);

const pluralRules = new Map<string, Intl.PluralRules>();
function pluralRule(lang: string): Intl.PluralRules {
  let r = pluralRules.get(lang);
  if (!r) { r = new Intl.PluralRules(intlLang(lang)); pluralRules.set(lang, r); }
  return r;
}

const numberFormats = new Map<string, Intl.NumberFormat>();
export function fmtNumber(n: number, lang: string, opts?: Intl.NumberFormatOptions): string {
  const key = lang + (opts ? JSON.stringify(opts) : '');
  let f = numberFormats.get(key);
  if (!f) { f = new Intl.NumberFormat(intlLang(lang), opts ?? { maximumFractionDigits: 3 }); numberFormats.set(key, f); }
  return f.format(n);
}

export function fmtDate(d: Date | number, lang: string, opts: Intl.DateTimeFormatOptions = { dateStyle: 'medium' }): string {
  return new Intl.DateTimeFormat(intlLang(lang), opts).format(d);
}

export function fmtDateTime(d: Date | number, lang: string): string {
  return fmtDate(d, lang, { dateStyle: 'medium', timeStyle: 'short' });
}

/** "3 minutes ago", "in 2 days" — `deltaMs` is target − now. */
export function fmtRelative(deltaMs: number, lang: string): string {
  const abs = Math.abs(deltaMs);
  const units: [Intl.RelativeTimeFormatUnit, number][] = [
    ['year', 365 * 864e5], ['month', 30 * 864e5], ['day', 864e5], ['hour', 36e5], ['minute', 6e4], ['second', 1e3],
  ];
  const rtf = new Intl.RelativeTimeFormat(intlLang(lang), { numeric: 'auto' });
  for (const [unit, ms] of units) {
    if (abs >= ms || unit === 'second') return rtf.format(Math.round(deltaMs / ms), unit);
  }
  return rtf.format(0, 'second');
}

/** 1536 → "1.5 KB" with the language's decimal separator. */
export function fmtBytes(bytes: number, lang: string): string {
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let v = bytes;
  let u = 0;
  while (v >= 1024 && u < units.length - 1) { v /= 1024; u++; }
  const digits = u === 0 ? 0 : v < 10 ? 1 : 0;
  return `${fmtNumber(v, lang, { maximumFractionDigits: digits, minimumFractionDigits: digits })} ${units[u]}`;
}

// ── Formatting ────────────────────────────────────────────────────────────────

function formatValue(v: unknown, style: string | undefined, lang: string): string {
  if (v === undefined || v === null) return '';
  if (typeof v === 'number') return style === 'number' ? fmtNumber(v, lang) : String(v);
  if (v instanceof Date) return fmtDateTime(v, lang);
  return String(v);
}

function render(nodes: Node[], params: Params, lang: string, count: number | undefined): string {
  let s = '';
  for (const n of nodes) {
    if (typeof n === 'string') { s += n; continue; }
    if (n.kind === 'arg') {
      if (n.name === '#') { s += count === undefined ? '#' : fmtNumber(count, lang); continue; }
      s += n.name in params ? formatValue(params[n.name], n.style, lang) : `{${n.name}}`;
      continue;
    }
    const raw = params[n.name];
    if (n.kind === 'plural') {
      const c = typeof raw === 'number' ? raw : Number(raw);
      const branch = n.options[`=${c}`] ?? n.options[Number.isFinite(c) ? pluralRule(lang).select(c) : 'other'] ?? n.options.other ?? [];
      s += render(branch, params, lang, Number.isFinite(c) ? c : undefined);
    } else {
      const branch = n.options[String(raw)] ?? n.options.other ?? [];
      s += render(branch, params, lang, count);
    }
  }
  return s;
}

/** Format `text` for `lang`. Without params and without a brace it is returned as-is. */
export function formatMessage(text: string, params: Params | undefined, lang: string): string {
  if (!params && !text.includes('{')) return text;
  return render(parseMessage(text), params ?? {}, lang, undefined);
}
