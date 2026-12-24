/**
 * The edit log as it is kept: what makes a stored edit find its part again,
 * and how two copies of one log become one. Pure — the store does the I/O.
 *
 * An op names its part by a key that is an index into the parsed file. An
 * index alone is not an identity: a parser update, a revision switch or a
 * filter that hides parts shifts it, and an edit then lands on a neighbour in
 * silence. So every logged op carries a `ref` — the part's name, pin count and
 * place in the file — and is checked against it before it is replayed. An op
 * whose part is not there is `held`: kept, listed, not applied.
 */
import type { BoardData, Part } from '../parsers/types';
import { applyEdits, describeOp, type EditOp } from './board-edit';

/** What the file said about a part, before any edit. */
export interface PartRef { n: string; p: number; x: number; y: number }

export type LoggedOp = EditOp & {
  at: number;
  by?: 'user' | 'mcp';
  /** Identity of this log entry — what tells two windows' entries apart. */
  id?: string;
  ref?: PartRef;
  /** Why this entry is not applied to the board as it is now. */
  held?: string;
};

export const newOpId = () => Math.random().toString(36).slice(2, 10);

export const refOf = (p: Part): PartRef => ({ n: p.name, p: p.pins.length, x: Math.round(p.origin.x * 10) / 10, y: Math.round(p.origin.y * 10) / 10 });

const keyIndexOf = (key: string): number => (/^o:\d+$/.test(key) ? Number(key.slice(2)) : -1);
const dist = (p: Part, r: PartRef) => Math.hypot(p.origin.x - r.x, p.origin.y - r.y);

/** The part of `base` an op was made on: at its index when that still is the
 *  same part, else by name (the nearest of that name and pin count), else the
 *  part in exactly that place. Null when the board has none. */
export function findRef(base: BoardData, index: number, ref: PartRef): number | null {
  const at = base.parts[index];
  if (at && at.name === ref.n && at.pins.length === ref.p && dist(at, ref) < 5) return index;
  let best = -1, bd = Infinity;
  base.parts.forEach((p, i) => {
    if (p.name !== ref.n || p.pins.length !== ref.p) return;
    const d = dist(p, ref);
    if (d < bd) { bd = d; best = i; }
  });
  if (best >= 0) return best;
  best = base.parts.findIndex(p => p.pins.length === ref.p && dist(p, ref) < 1);
  return best >= 0 ? best : null;
}

/** Replay a log on a freshly parsed board. Returns the board and the log with
 *  its keys brought up to date; entries that do not fit are marked `held`. */
export function replayLog(base: BoardData, log: readonly LoggedOp[]): { board: BoardData; ops: LoggedOp[]; held: number } {
  const cache = new Map<string, number | null>();
  const ops: LoggedOp[] = log.map(op => {
    const { held: _was, ...rest } = op;
    const o = rest as LoggedOp;
    if (!('part' in o) || !o.ref) return o;
    const i = keyIndexOf(o.part);
    if (i < 0) return o;
    const ck = `${i}|${o.ref.n}|${o.ref.p}|${o.ref.x}|${o.ref.y}`;
    let k = cache.get(ck);
    if (k === undefined) { k = findRef(base, i, o.ref); cache.set(ck, k); }
    if (k === null) return { ...o, held: `${o.ref.n} is not on this board` };
    return k === i ? o : { ...o, part: `o:${k}` };
  });
  const live = ops.map((o, i) => ({ o, i })).filter(x => !x.o.held);
  const board = applyEdits(base, live.map(x => x.o), (k, e) => { const { i } = live[k]; ops[i] = { ...ops[i], held: e.message }; });
  return { board, ops, held: ops.filter(o => o.held).length };
}

/** Give entries written before ids existed one, so logs can be compared. */
export function withIds(ops: LoggedOp[]): LoggedOp[] {
  return ops.map(o => (o.id ? o : { ...o, id: newOpId() }));
}

/**
 * Two windows edited one file. `stored` is what the other one wrote, `synced`
 * what both started from, `mine` this window's log. Both sides' new entries
 * are kept, an entry either side undid stays undone.
 */
export function mergeLogs(stored: readonly LoggedOp[], synced: readonly LoggedOp[], mine: readonly LoggedOp[]): LoggedOp[] {
  const had = new Set(synced.map(o => o.id)), have = new Set(mine.map(o => o.id));
  return [...stored.filter(o => !had.has(o.id) || have.has(o.id)), ...mine.filter(o => !had.has(o.id) && !stored.some(s => s.id === o.id))];
}

/** One line per entry, parts named as they were when each edit was made. Needs
 *  only the log itself — for the entries a saved file brought along, whose keys
 *  belong to a board that is not here. */
export function describeLog(log: readonly LoggedOp[]): string[] {
  const names = new Map<string, string>();
  return log.map(o => {
    const at = (k: string) => `${k}|${o.ref?.n ?? ''}`;
    const line = describeOp(o, k => names.get(at(k)) ?? o.ref?.n ?? k);
    if (o.op === 'addPart') names.set(`n:${o.id}|`, o.name);
    if (o.op === 'renamePart') names.set(at(o.part), o.to);
    return line;
  });
}
