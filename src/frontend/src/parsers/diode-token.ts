import type { DiodeReading } from './types';

/** `359`, `OL` — the spelling XZZ files and our own KiCad export use.
 * Classify one raw diode token: "OL" → open, numeric (including "0") →
 *  value (millivolts). Tolerates a trailing dot ("312."). Returns null for an
 *  unparseable token (counted as unmatched by the caller). A literal "0" is a
 *  real measurement (short to ground) — XZZ's own viewer draws it on the pin,
 *  and on connector diode maps it can be the majority of records (776/1144 on
 *  820-03097), so it must not be classified 'none'/suppressed. */
export function classifyXzzDiode(tok: string): DiodeReading | null {
  if (tok === '') return null;
  if (/^OL$/i.test(tok)) return { raw: tok, kind: 'open', mv: null, source: 'xzz-pcb' };
  const n = Number(tok.replace(/\.$/, ''));     // tolerate trailing dot
  if (!Number.isFinite(n)) return null;
  return { raw: tok, kind: 'value', mv: Math.round(n), source: 'xzz-pcb' };
}
