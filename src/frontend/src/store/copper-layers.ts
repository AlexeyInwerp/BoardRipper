/** Copper layers by name: everything a CAD export lists that is not copper — silkscreen, solder mask, paste, drill,
 *  outline, assembly / documentation, placement bounds, keep-outs, mechanical — is not part of the stack. */
export function isCopperLayerName(name: string): boolean {
  return !/silk|solder\s*mask|soldermask|\bmask\b|paste|drill|\bdrl\b|outline|assembly|document|place_?bound|keep\s*-?out|dimension|mechanical|courtyard|\bfab\b|edge\.cuts|legend/i.test(name);
}

/** Formats whose silkscreen paths are art printed on the board. Every other
 *  format's are body outlines drawn for assembly. */
const PRINTED = new Set(['EAGLE_BRD', 'KICAD']);
export function isPrintedArt(board: { format: string }, path: { assembly?: boolean }): boolean {
  return PRINTED.has(board.format) && !path.assembly;
}
