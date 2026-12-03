/**
 * Part and net names in free text — an assistant's answer — as links onto the
 * open board. Models are asked to write `[p:U2]` / `[n:PP3V3_S5]` chips
 * (NoteBody renders those), but most write plain `U2`, **U2** or `U2`; any
 * word that is exactly a part or a net of the open board becomes a link here.
 * A part link selects the part and frames it (turning the board to its side),
 * a net link lights the net and frames its pins; a second click clears it.
 */
import type React from 'react';
import type { BoardData } from '../parsers';
import { boardStore } from '../store/board-store';
import { useT } from '../i18n/react';

interface RefIndex {
  parts: Map<string, number>;      // exact name → index
  partsUpper: Map<string, string>; // upper-case name → exact name
  nets: Set<string>;
}

const indexCache = new WeakMap<BoardData, RefIndex>();

export function boardRefIndex(board: BoardData): RefIndex {
  let ix = indexCache.get(board);
  if (ix) return ix;
  const parts = new Map<string, number>();
  const partsUpper = new Map<string, string>();
  board.parts.forEach((p, i) => {
    if (!p.name || parts.has(p.name)) return;
    parts.set(p.name, i);
    const u = p.name.toUpperCase();
    if (!partsUpper.has(u)) partsUpper.set(u, p.name);
  });
  const nets = new Set<string>();
  for (const n of board.nets.keys()) if (n) nets.add(n);
  ix = { parts, partsUpper, nets };
  indexCache.set(board, ix);
  return ix;
}

/** A net name only links when it looks like one — capitals, digits or an
 *  underscore — so a net called `reset` or `data` does not turn prose into
 *  links. */
const NETLIKE = /[A-Z0-9_]/;

export type BoardRef = { kind: 'part'; name: string } | { kind: 'net'; name: string };

/** What a word refers to on this board, if anything. */
export function resolveRef(word: string, ix: RefIndex): BoardRef | null {
  if (ix.parts.has(word)) return { kind: 'part', name: word };
  if (ix.nets.has(word) && NETLIKE.test(word)) return { kind: 'net', name: word };
  // Refdes written in another case (u2 for U2); only names with a digit, so
  // a part named like a word is never matched loosely.
  if (/\d/.test(word)) {
    const exact = ix.partsUpper.get(word.toUpperCase());
    if (exact) return { kind: 'part', name: exact };
  }
  return null;
}

// A name: letters, digits and the characters nets use (PP3V3_S5, MEM_A<7>,
// +5V, 1V8/AUX). Trailing punctuation (a full stop, a comma) is not part of it.
const WORD = /[A-Za-z0-9_+<>#$][A-Za-z0-9_+\-./<>#$]*/g;

/** `text` with every part / net name of `board` as a link. */
export function linkBoardRefs(text: string, board: BoardData | null, keyBase = 'r'): React.ReactNode[] {
  if (!board) return [text];
  const ix = boardRefIndex(board);
  const out: React.ReactNode[] = [];
  let cursor = 0, k = 0;
  WORD.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = WORD.exec(text)) !== null) {
    let word = m[0];
    // Try the word as written, then without trailing punctuation ("U2." "PP3V3_S5/").
    let ref = resolveRef(word, ix);
    while (!ref && /[.\-/]$/.test(word)) { word = word.slice(0, -1); ref = resolveRef(word, ix); }
    if (!ref) continue;
    if (m.index > cursor) out.push(text.slice(cursor, m.index));
    out.push(<RefLink key={`${keyBase}${k++}`} r={ref} />);
    cursor = m.index + word.length;
    WORD.lastIndex = cursor;
  }
  if (cursor < text.length) out.push(text.slice(cursor));
  return out;
}

export function RefLink({ r, code = false }: { r: BoardRef; code?: boolean }) {
  const t = useT();
  // The same paths as the ribbon's Find part / Find net: the view flips to
  // the part's side and frames it, or frames every pin of the net; history
  // records it as a lookup from the assistant.
  const click = () => {
    const nav = { cause: 'lookup' as const, from: 'Assistant' };
    if (r.kind === 'part') boardStore.focusPart(r.name, nav);
    else if (boardStore.selection.highlightedNet === r.name) boardStore.highlightNet(null);
    else boardStore.focusNet(r.name, nav);
  };
  return (
    <button
      type="button"
      className={`asst-ref asst-ref-${r.kind}${code ? ' asst-ref-code' : ''}`}
      data-testid={`asst-ref-${r.kind}`}
      data-ref={r.name}
      translate="no"
      title={r.kind === 'part'
        ? t('sidebar.net.showPartOnBoard', 'Show {name} on the board', { name: r.name })
        : t('sidebar.net.showNetOnBoard', 'Show net {name} on the board', { name: r.name })}
      onClick={click}
    >
      {r.name}
    </button>
  );
}
