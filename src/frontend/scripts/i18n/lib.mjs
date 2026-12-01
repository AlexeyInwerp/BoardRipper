// Shared by the i18n scripts: source scan (TypeScript AST), catalogs, state, hashes.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

export const FRONTEND = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
export const SRC = path.join(FRONTEND, 'src');
export const LOCALES = path.join(SRC, 'i18n', 'locales');
export const EN_PATH = path.join(LOCALES, 'en.json');
export const GLOSSARY_PATH = path.join(LOCALES, 'GLOSSARY.md');

/** The non-English languages, read from the runtime's LANGUAGES table so there is one list. */
export function languages() {
  const src = fs.readFileSync(path.join(SRC, 'i18n', 'index.ts'), 'utf8');
  const block = src.slice(src.indexOf('export const LANGUAGES'), src.indexOf('] as const'));
  return [...block.matchAll(/id: '([A-Za-z-]+)'/g)].map(m => m[1]).filter(l => l !== 'en');
}

export const KEY_RE = /^[a-z][A-Za-z0-9]*(\.[A-Za-z0-9]+)+$/;

export function hashOf(text) {
  return crypto.createHash('sha1').update(text, 'utf8').digest('hex').slice(0, 8);
}

export function today() {
  return new Date().toISOString().slice(0, 10);
}

export function readJson(p, fallback = {}) {
  try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return fallback; }
}

export function writeJson(p, obj) {
  const sorted = Object.fromEntries(Object.keys(obj).sort().map(k => [k, obj[k]]));
  fs.writeFileSync(p, JSON.stringify(sorted, null, 2) + '\n');
}

export const catalogPath = lang => path.join(LOCALES, `${lang}.json`);
export const statePath = lang => path.join(LOCALES, `${lang}.state.json`);

/**
 * The placeholders a message needs — a port of format.ts's parser that only
 * collects names: `{name}` arguments plus plural/select argument names, into
 * option bodies recursively. Option bodies that start with a word
 * (`one {Ignored file}`) are text, not placeholders. The exact check with the
 * TypeScript parser itself is the vitest suite (catalogs.test.ts).
 */
export function placeholders(text) {
  const names = new Set();
  const IDENT = /^[A-Za-z_][A-Za-z0-9_]*/;
  const scan = src => {
    let i = 0;
    while (i < src.length) {
      if (src[i] !== '{') { i++; continue; }
      const m = IDENT.exec(src.slice(i + 1));
      if (!m) { i++; continue; }
      const name = m[0];
      let j = i + 1 + name.length;
      while (src[j] === ' ') j++;
      if (src[j] === '}') { names.add(name); i = j + 1; continue; }
      if (src[j] !== ',') { i++; continue; }
      j++;
      while (src[j] === ' ') j++;
      const tm = IDENT.exec(src.slice(j));
      if (!tm) { i++; continue; }
      const type = tm[0];
      j += type.length;
      while (src[j] === ' ') j++;
      if (src[j] === '}') { names.add(name); i = j + 1; continue; }
      if (src[j] !== ',' || (type !== 'plural' && type !== 'select')) { i++; continue; }
      j++;
      // options: key {body} … }
      let ok = true;
      const bodies = [];
      for (;;) {
        while (j < src.length && /\s/.test(src[j])) j++;
        if (src[j] === '}') { j++; break; }
        const km = /^(=\d+|[A-Za-z_][A-Za-z0-9_]*)/.exec(src.slice(j));
        if (!km) { ok = false; break; }
        j += km[0].length;
        while (src[j] === ' ') j++;
        if (src[j] !== '{') { ok = false; break; }
        let depth = 0, k = j;
        for (; k < src.length; k++) {
          if (src[k] === '{') depth++;
          else if (src[k] === '}') { depth--; if (depth === 0) break; }
        }
        if (k >= src.length) { ok = false; break; }
        bodies.push(src.slice(j + 1, k));
        j = k + 1;
      }
      if (!ok) { i++; continue; }
      names.add(name);
      bodies.forEach(scan);
      i = j;
    }
  };
  scan(text);
  return [...names].sort();
}

export function listSourceFiles() {
  const out = [];
  const walk = dir => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) { if (p !== LOCALES) walk(p); continue; }
      if (!/\.(ts|tsx)$/.test(e.name) || /\.test\.ts$/.test(e.name) || /\.d\.ts$/.test(e.name)) continue;
      out.push(p);
    }
  };
  walk(SRC);
  return out.sort();
}

const IMPORTS_I18N = /from\s+['"][^'"]*\/i18n(?:\/index|\/react)?(?:\.ts)?['"]/;

function literalText(node) {
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text;
  return null;
}

/**
 * Every `t('key', 'English', …)` and `msg('key', 'English')` in the source.
 * Returns { messages: Map<key, {en, sites: [{file, line}]}>, errors: string[],
 *           componentFilesWithoutUseT: string[], shadowedT: string[] }.
 * `shadowedT`: files that bind `const t = useT()` and also declare another
 * binding named `t` (a lambda parameter, a destructured prop, a loop variable)
 * — that binding silently replaces the translator in its scope.
 */
export function scanMessages() {
  const messages = new Map();
  const errors = [];
  const componentFilesWithoutUseT = [];
  const shadowedT = [];
  for (const file of listSourceFiles()) {
    const text = fs.readFileSync(file, 'utf8');
    if (!IMPORTS_I18N.test(text)) continue;
    const rel = path.relative(FRONTEND, file);
    const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
    const importsT = /import\s*\{[^}]*\bt\b[^}]*\}\s*from\s+['"][^'"]*\/i18n(?:\/index)?(?:\.ts)?['"]/.test(text);
    const usesUseT = /\buseT\(\)/.test(text) && !file.endsWith('i18n/react.ts');
    if (file.endsWith('.tsx') && importsT && !/\buseT\b/.test(text) && !/i18n:\s*t-outside-render/.test(text)) {
      componentFilesWithoutUseT.push(rel);
    }
    const lineOf = node => sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
    const srcLines = text.split('\n');
    // Translator note: a `// i18n: …` (or `{/* i18n: … */}` in JSX) comment on the
    // same line as the call or on the line above it — gettext's "TRANSLATORS:"
    // comment. It lands in locales/en.notes.json, the fill prompt and the review
    // page, where a bare "Up" or "Page" otherwise has no context.
    const NOTE_RE = /(?:\/\/|\/\*)\s*i18n:\s*(?!t-outside-render)(.+?)\s*(?:\*\/|$)/;
    const noteFor = node => {
      const ln = lineOf(node) - 1;
      const same = NOTE_RE.exec(srcLines[ln] ?? '');
      if (same) return same[1].trim();
      // The line above counts only when it is nothing but a comment — an inline
      // note on the previous call must not leak onto this one.
      const above = srcLines[ln - 1] ?? '';
      if (/^\s*(?:\/\/|\/\*|\{\s*\/\*)/.test(above)) { const m = NOTE_RE.exec(above); if (m) return m[1].trim(); }
      return '';
    };
    const record = (key, en, node) => {
      if (!KEY_RE.test(key)) { errors.push(`${rel}:${lineOf(node)} key "${key}" is not <surface>.<thing>[.part] (lowerCamel segments)`); return; }
      const cur = messages.get(key);
      if (cur && cur.en !== en) {
        errors.push(`${rel}:${lineOf(node)} key "${key}" has two English texts:\n    "${cur.en}" (${cur.sites[0].file}:${cur.sites[0].line})\n    "${en}"`);
        return;
      }
      const note = noteFor(node);
      if (cur) { cur.sites.push({ file: rel, line: lineOf(node) }); if (note && !cur.note) cur.note = note; }
      else messages.set(key, { en, note, sites: [{ file: rel, line: lineOf(node) }] });
    };
    const insideFunction = node => {
      for (let p = node.parent; p; p = p.parent) if (ts.isFunctionLike(p)) return true;
      return false;
    };
    const visit = node => {
      if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
        const name = node.expression.text;
        if (name === 'msg' || name === 't') {
          const [a, b] = node.arguments;
          const key = a ? literalText(a) : null;
          if (name === 'msg') {
            const en = b ? literalText(b) : null;
            if (key === null || en === null) errors.push(`${rel}:${lineOf(node)} msg() needs two string literals`);
            else record(key, en, node);
          } else if (key === null && a && b && literalText(b) !== null) {
            errors.push(`${rel}:${lineOf(node)} t() with a computed key: the extractor cannot read it — list every key as a msg() in a registry instead`);
          } else if (key !== null) {
            // t('key', 'English', params?) — the ref form t(ref, params?) records nothing.
            const en = b ? literalText(b) : null;
            if (en === null) {
              if (b && ts.isTemplateExpression(b)) errors.push(`${rel}:${lineOf(node)} t("${key}") English is a template with \${}; use {name} parameters`);
              else errors.push(`${rel}:${lineOf(node)} t("${key}") needs its English as a string literal`);
            } else {
              record(key, en, node);
              if (!insideFunction(node)) errors.push(`${rel}:${lineOf(node)} t("${key}") at module top level cannot follow a language switch; use msg() and t(ref) where shown`);
            }
          }
        }
      }
      if (usesUseT && ts.isIdentifier(node) && node.text === 't' && node.parent) {
        const par = node.parent;
        const isType = ts.isParameter(par) && par.parent && (ts.isFunctionTypeNode(par.parent) || ts.isMethodSignature(par.parent) || ts.isConstructorTypeNode(par.parent));
        const declares = !isType && (ts.isParameter(par) || ts.isBindingElement(par) || ts.isVariableDeclaration(par)) && par.name === node;
        const isUseT = ts.isVariableDeclaration(par) && par.initializer && ts.isCallExpression(par.initializer)
          && ts.isIdentifier(par.initializer.expression) && par.initializer.expression.text === 'useT';
        if (declares && !isUseT) {
          // A problem only inside a scope that binds t = useT(): walk up and look
          // for that declaration in an enclosing function body.
          let scope = par.parent;
          let shadows = false;
          while (scope && !shadows) {
            if (ts.isFunctionLike(scope) && scope.body && ts.isBlock(scope.body)) {
              for (const st of scope.body.statements) {
                if (ts.isVariableStatement(st) && st.declarationList.declarations.some(d => ts.isIdentifier(d.name) && d.name.text === 't'
                  && d.initializer && ts.isCallExpression(d.initializer) && ts.isIdentifier(d.initializer.expression) && d.initializer.expression.text === 'useT')) { shadows = true; break; }
              }
            }
            scope = scope.parent;
          }
          if (shadows) shadowedT.push(`${rel}:${lineOf(node)}`);
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
  }
  return { messages, errors, componentFilesWithoutUseT, shadowedT };
}

export function englishFromScan(messages) {
  return Object.fromEntries([...messages].map(([k, v]) => [k, v.en]));
}

/** The translator notes, key → text, only for keys that have one. */
export function notesFromScan(messages) {
  return Object.fromEntries([...messages].filter(([, v]) => v.note).map(([k, v]) => [k, v.note]));
}
export const NOTES_PATH = path.join(LOCALES, 'en.notes.json');

/** `ANTHROPIC_API_KEY` etc. from the environment, else from the maintainer's release.env. */
export function secret(name) {
  if (process.env[name]) return process.env[name];
  try {
    const env = fs.readFileSync(path.join(os.homedir(), '.config', 'boardripper', 'release.env'), 'utf8');
    const m = env.match(new RegExp(`^${name}=["']?([^"'\\n]+)`, 'm'));
    return m ? m[1] : null;
  } catch { return null; }
}

export function glob2re(pattern) {
  return new RegExp('^' + pattern.split('*').map(s => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*') + '$');
}
