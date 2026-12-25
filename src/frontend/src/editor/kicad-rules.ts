/**
 * What KiCad accepts in a `.kicad_pcb`, for the forms the exporter writes.
 *
 * KiCad's reader stops at the first word it does not expect, and the whole
 * board does not open. Ours is forgiving, so reading a file back proves
 * nothing about KiCad: until 2026-12-25 every file with a trace was refused
 * there, because tracks named their net by number *and* name, and a board with
 * an odd number of copper layers was refused as well. The table follows
 * `pcb_io_kicad_sexpr_parser.cpp` of KiCad 8.0 (9 and 10 read the same forms);
 * a form not listed here is one nobody has checked there.
 *
 * Pure: no stores, no DOM.
 */
import { parseSExpr, type SNode } from '../parsers/kicad-parser';

/** Longest line KiCad reads (`LINE_READER_LINE_DEFAULT_MAX`). */
const MAX_LINE = 1_000_000;

/** `n` = plain number, `s` = any word, `?` after it = optional, `+` = one or more. A list = one of these words. */
type Arg = 'n' | 'n?' | 's' | 's+' | readonly string[];
interface Rule { args: readonly Arg[]; in?: Readonly<Record<string, Rule>> }
const r = (args: readonly Arg[], inside?: Rule['in']): Rule => ({ args, in: inside });
const XY = r(['n', 'n']), N = r(['n']), S = r(['s']), YES = r([['yes', 'no']]);
const PTS = r([], { xy: XY });
const FIELD = r(['s', 's'], { at: r(['n', 'n', 'n?']), layer: S, hide: YES, effects: r([], { font: r([], { size: XY, thickness: N }), justify: r([['mirror']]) }) });

const ROOT = r([], {
  version: N, generator: S, generator_version: S, paper: S,
  general: r([], { thickness: N, legacy_teardrops: YES }),
  title_block: r([], { title: S, date: S, rev: S }),
  setup: r([], { pad_to_mask_clearance: N }),
  property: r(['s', 's']),
  net: r(['n', 's']),
  net_class: r(['s', 's'], { clearance: N, trace_width: N, via_dia: N, via_drill: N, uvia_dia: N, uvia_drill: N, add_net: S }),
  footprint: r(['s'], {
    layer: S, at: r(['n', 'n', 'n?']), attr: r(['s+']), property: FIELD,
    pad: r(['s', ['smd', 'thru_hole', 'np_thru_hole', 'connect'], ['circle', 'rect', 'oval', 'roundrect', 'custom']], {
      at: r(['n', 'n', 'n?']), size: XY, drill: N, layers: r(['s+']), roundrect_rratio: N, net: r(['n', 's']), pinfunction: S, pintype: S,
      options: r([], { clearance: r([['outline', 'convexhull']]), anchor: r([['circle', 'rect']]) }),
      primitives: r([], { gr_poly: r([], { pts: PTS, width: N, fill: YES }) }),
    }),
  }),
  gr_line: r([], { start: XY, end: XY, stroke: r([], { width: N, type: r([['solid', 'default', 'dash', 'dot']]) }), layer: S }),
  segment: r([], { start: XY, end: XY, width: N, layer: S, net: N }),
  via: r([], { at: XY, size: N, drill: N, layers: r(['s', 's']), net: N }),
  zone: r([], {
    net: N, net_name: S, layer: S, hatch: r([['none', 'edge', 'full'], 'n']), connect_pads: r([], { clearance: N }), min_thickness: N, fill: YES,
    polygon: r([], { pts: PTS }), filled_polygon: r([], { layer: S, pts: PTS }),
  }),
});
const ATTR = new Set(['smd', 'through_hole', 'board_only', 'exclude_from_pos_files', 'exclude_from_bom']);
const NUM = /^-?\d+(\.\d+)?$/;

/** What KiCad would stop at, the first of each kind, plain text. Empty = it opens. */
export function kicadProblems(text: string): string[] {
  const found = new Map<string, string>();
  const say = (kind: string, what: string) => { if (!found.has(kind)) found.set(kind, what); };
  for (let i = 0; i < text.length;) {
    let e = text.indexOf('\n', i); if (e < 0) e = text.length;
    if (e - i >= MAX_LINE) say('line', `a line of ${e - i} characters`);
    i = e + 1;
  }
  const board = parseSExpr(text).find((n): n is SNode[] => Array.isArray(n) && n[0] === 'kicad_pcb');
  if (!board) return ['not a KiCad board'];

  // The layers come before everything that names one.
  const layers = new Set(['*.Cu', '*.Mask', '*.Paste']);
  const table = board.find((n): n is SNode[] => Array.isArray(n) && n[0] === 'layers');
  let copper = 0;
  for (const l of table?.slice(1) ?? []) {
    if (!Array.isArray(l) || l.some(a => typeof a !== 'string') || l.length < 3 || l.length > 4 || !NUM.test(l[0] as string)) { say('layers', 'a layer entry that is not number, name, type, own name'); continue; }
    layers.add(l[1] as string);
    if (/\.Cu$/.test(l[1] as string)) copper++;
  }
  if (copper < 2 || copper % 2) say('copper', `${copper} copper layers: KiCad takes an even number only`);
  if (copper > 32) say('copper', `${copper} copper layers: KiCad has 32`);
  const nets = new Map<string, string>([['0', '']]);
  for (const n of board) if (Array.isArray(n) && n[0] === 'net') nets.set(n[1] as string, n[2] as string);

  const walk = (node: SNode[], rule: Rule, path: string) => {
    const words: string[] = [];
    for (let i = 1; i < node.length; i++) {
      const c = node[i];
      if (typeof c === 'string') { words.push(c); continue; }
      const name = typeof c[0] === 'string' ? c[0] : '';
      if (path === 'kicad_pcb' && name === 'layers') continue;
      const next = rule.in?.[name];
      if (next) walk(c, next, `${path}/${name}`); else say(`${path}/${name}`, `${path}: "${name}" is not known there`);
    }
    if (path.endsWith('/via') && words[0] === 'blind') words.shift();
    let k = 0;
    for (const a of rule.args) {
      const w = words[k];
      if (a === 'n?') { if (w !== undefined && NUM.test(w)) k++; continue; }
      if (a === 's+') { if (!words.length) say(path, `${path}: empty`); k = words.length; continue; }
      if (w === undefined || (a === 'n' && !NUM.test(w)) || (typeof a !== 'string' && !a.includes(w))) { say(path, `${path}: ${w === undefined ? 'something is missing' : `"${w}" is not allowed`}`); return; }
      k++;
    }
    if (k < words.length) { say(path, `${path}: "${words[k]}" is one word too many`); return; }
    if (/\/layers?$/.test(path)) for (const w of words) if (!layers.has(w)) say(`layer ${w}`, `layer ${w} is used but not listed`);
    if (/\/net$/.test(path) && path !== 'kicad_pcb/net') {
      if (!nets.has(words[0])) say('net', `net ${words[0]} is used but not listed`);
      else if (words.length > 1 && nets.get(words[0]) !== words[1]) say('net name', `net ${words[0]} is called ${words[1]} at a pad and ${nets.get(words[0])} in the list`);
    }
    if (/\/attr$/.test(path)) for (const w of words) if (!ATTR.has(w)) say(`attr ${w}`, `${path}: "${w}" is not known`);
  };
  walk(board, ROOT, 'kicad_pcb');
  return [...found.values()];
}
