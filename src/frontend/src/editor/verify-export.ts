/**
 * Read a saved `.kicad_pcb` back and hold it against the board it was written
 * from: every part, pin, net and side, and each pin where the viewer draws it.
 * A saved file nobody can trust is worse than none, and the exporter was once
 * mirrored for seven formats with every unit test green — so the check runs on
 * the real board, at every save, not only on a sample. Our reader forgives
 * what KiCad does not, so KiCad's own rules are checked beside it.
 */
import type { BoardData } from '../parsers/types';
import { parseKiCadPCB } from '../parsers/kicad-parser';
import { trailStamp, type EditTrail } from './edit-trail';
import { kicadProblems } from './kicad-rules';
import { drawsYUp } from './export-kicad';

export interface ExportCheck {
  ok: boolean;
  /** Pins compared. */
  pins: number;
  /** What does not match, first few of each kind, plain text for the log. */
  problems: string[];
}

export function verifyExport(board: BoardData, text: string, trail?: EditTrail): ExportCheck {
  let back: BoardData;
  try { back = parseKiCadPCB(new TextEncoder().encode(text).buffer as ArrayBuffer); }
  catch (e) { return { ok: false, pins: 0, problems: [`does not open: ${(e as Error).message}`] }; }
  const problems: string[] = kicadProblems(text).map(p => `KiCad would not open it: ${p}`);
  const say = (s: string) => { if (problems.length < 12) problems.push(s); };
  const want = board.parts.filter(p => p.pins.length > 0);
  if (back.parts.length !== want.length) say(`${back.parts.length} parts instead of ${want.length}`);
  // Both on screen: y down.
  const ys = drawsYUp(board) ? -1 : 1, yb = drawsYUp(back) ? -1 : 1;
  const swap = board.primarySide === 'bottom';
  let pins = 0;
  for (let i = 0; i < want.length && i < back.parts.length; i++) {
    const a = want[i], b = back.parts[i];
    if (a.name !== b.name) { say(`part ${i}: ${b.name} instead of ${a.name}`); continue; }
    if (a.pins.length !== b.pins.length) { say(`${a.name}: ${b.pins.length} pins instead of ${a.pins.length}`); continue; }
    if (a.side !== 'both' && (a.side === 'bottom') !== swap !== (b.side === 'bottom')) say(`${a.name} is on the other side`);
    if ((a.meta?.suggested ?? '') !== (b.meta?.suggested ?? '')) say(`${a.name}: the suggestion mark does not read back`);
    for (let k = 0; k < a.pins.length; k++) {
      const p = a.pins[k], q = b.pins[k];
      pins++;
      if (Math.abs(p.position.x - q.position.x) > 0.1 || Math.abs(p.position.y * ys - q.position.y * yb) > 0.1) { say(`${a.name}.${p.number} is elsewhere`); break; }
      if ((p.net || '') !== (q.net || '')) { say(`${a.name}.${p.number}: net ${q.net || '∅'} instead of ${p.net || '∅'}`); break; }
      if (p.diode && p.diode.kind !== 'none' && p.diode.raw.trim() !== q.diode?.raw) { say(`${a.name}.${p.number}: the diode reading does not read back`); break; }
    }
  }
  if ((back.vias?.length ?? 0) !== (board.vias?.length ?? 0)) say(`${back.vias?.length ?? 0} vias instead of ${board.vias?.length ?? 0}`);
  for (const [n, why] of board.suggestedNets ?? []) {
    if (board.nets.has(n) && back.suggestedNets?.get(n) !== why) { say(`net ${n}: the suggestion mark does not read back`); break; }
  }
  if (trail && (!back.editTrail || trailStamp(back.editTrail) !== trailStamp(trail) || back.editTrail.version !== trail.version)) say('the edit log does not read back');
  return { ok: problems.length === 0, pins, problems };
}
