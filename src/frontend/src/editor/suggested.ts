/**
 * Names that are a suggestion, not a certainty, and how a `.kicad_pcb` says so.
 *
 * Most boards come without names; a repairer, an agent or a script then works
 * them out from datasheets, a sister board or the wiring. Whoever opens the
 * file next must be able to tell those from the maker's own.
 *
 * In memory: `BoardData.suggestedNets` (net → why) and `PartMeta.suggested`
 * (why). In the file, twice for nets:
 * - the net class "Suggested", which KiCad 8–10 take over from the board file
 *   into the project (`BOARD::SetProject`): the nets can be listed, filtered
 *   and coloured there. It holds no reasons and is gone from the file once
 *   KiCad has saved it, so nothing is read back from it;
 * - the board property `BoardRipper.suggested.<k>`, readable JSON
 *   `{why: [net, …]}`, which is what comes back.
 * A part carries the footprint field `Suggested`, which KiCad shows with the
 * other fields.
 *
 * Pure: no stores, no DOM.
 */

/** The mark without a reason. */
export const NO_REASON = '?';
export const SUGGESTED_FIELD = 'Suggested';
const CLASS_NOTE = 'Names worked out, not taken from the maker. Check before relying on them.';
/** Nets per property, so no line gets long. */
const PER_LINE = 1500;

/** What the mark says about itself; empty when no reason was given. */
export const reasonOf = (why: string | undefined): string => (!why || why === NO_REASON ? '' : why);

/** Board properties to write, in file order. `has` tells which nets the board still has. */
export function encodeSuggested(nets: ReadonlyMap<string, string> | undefined, has: (net: string) => boolean): [string, string][] {
  const list = [...(nets ?? [])].filter(([n]) => has(n));
  const out: [string, string][] = [];
  for (let i = 0; i < list.length; i += PER_LINE) {
    const by: Record<string, string[]> = {};
    for (const [n, why] of list.slice(i, i + PER_LINE)) (by[why || NO_REASON] ??= []).push(n);
    out.push([`BoardRipper.suggested.${out.length + 1}`, JSON.stringify(by)]);
  }
  return out;
}

/** The net class for KiCad, null when nothing is marked. `q` quotes a string. */
export function suggestedClass(nets: ReadonlyMap<string, string> | undefined, has: (net: string) => boolean, q: (s: string) => string): string | null {
  const list = [...(nets?.keys() ?? [])].filter(has);
  if (!list.length) return null;
  return [`  (net_class ${q(SUGGESTED_FIELD)} ${q(CLASS_NOTE)}`,
    // KiCad's own defaults: the class says something about names, not about rules.
    '    (clearance 0.2) (trace_width 0.2) (via_dia 0.6) (via_drill 0.3) (uvia_dia 0.3) (uvia_drill 0.1)',
    ...list.map(n => `    (add_net ${q(n)})`), '  )'].join('\n');
}

/** Read the properties back. A damaged one is skipped, the rest still count. */
export function decodeSuggested(props: ReadonlyMap<string, string>): Map<string, string> | undefined {
  const out = new Map<string, string>();
  for (let k = 1; props.has(`BoardRipper.suggested.${k}`); k++) {
    try {
      const by = JSON.parse(props.get(`BoardRipper.suggested.${k}`)!) as Record<string, unknown>;
      for (const [why, list] of Object.entries(by)) if (Array.isArray(list)) for (const n of list) if (typeof n === 'string') out.set(n, why);
    } catch { /* not ours to repair */ }
  }
  return out.size ? out : undefined;
}
