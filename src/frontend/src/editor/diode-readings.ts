/** Diode readings of a part in a `.kicad_pcb`: one footprint field, `1=359 A7=OL`.
 *
 *  Keyed by pad number, not by the pad's place in the footprint: KiCad sorts the
 *  pads when it saves a board. Pads that share a number share the entry when they
 *  read the same, else they are told apart (`5#1`, `5#2`) by where they sit in the
 *  footprint, which a sort does not change either. */
export const READINGS_FIELD = 'Diode readings';
/** Until 0.58.1: the same list keyed by the pad's place in the file. Right only in a file we wrote last. */
export const READINGS_BY_PLACE_FIELD = 'Diode';

/** A pad as the file has it: its number, and its position inside the footprint. */
export interface PadRef { number: string; x: number; y: number }

const esc = (s: string) => s.replace(/[\s=#%]/g, c => '%' + c.charCodeAt(0).toString(16).padStart(2, '0'));

/** Each pad's key when no two pads may share one, and its number alone. */
function keysOf(pads: readonly PadRef[]): { number: string; key: string }[] {
  const groups = new Map<string, number[]>();
  pads.forEach((p, i) => { const g = groups.get(p.number); if (g) g.push(i); else groups.set(p.number, [i]); });
  const out: { number: string; key: string }[] = new Array(pads.length);
  for (const [number, list] of groups) {
    list.sort((a, b) => pads[a].x - pads[b].x || pads[a].y - pads[b].y);
    list.forEach((i, k) => { out[i] = { number: esc(number), key: `${esc(number)}#${k + 1}` }; });
  }
  return out;
}

export function writeReadings(pads: readonly PadRef[], raw: readonly (string | undefined)[]): string {
  const keys = keysOf(pads), byNumber = new Map<string, Set<string | undefined>>();
  keys.forEach((k, i) => { const s = byNumber.get(k.number); if (s) s.add(raw[i]); else byNumber.set(k.number, new Set([raw[i]])); });
  const out: string[] = [], done = new Set<string>();
  keys.forEach((k, i) => {
    if (!raw[i]) return;
    const one = byNumber.get(k.number)!.size === 1, key = one ? k.number : k.key;
    if (!done.has(key)) { done.add(key); out.push(`${key}=${raw[i]}`); }
  });
  return out.join(' ');
}

/** The raw reading of each pad, in the pads' own order. */
export function readReadings(pads: readonly PadRef[], value: string): (string | undefined)[] {
  const map = new Map(value.split(' ').map(e => { const at = e.indexOf('='); return [e.slice(0, at), e.slice(at + 1)] as const; }));
  return keysOf(pads).map(k => map.get(k.key) ?? map.get(k.number));
}

export function readReadingsByPlace(count: number, value: string): (string | undefined)[] {
  const out: (string | undefined)[] = new Array(count).fill(undefined);
  for (const e of value.split(' ')) { const [i, raw] = e.split('='); if (Number(i) < count) out[Number(i)] = raw; }
  return out;
}
