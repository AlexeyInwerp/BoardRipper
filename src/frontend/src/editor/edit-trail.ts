/**
 * The edit log inside the saved file.
 *
 * A board saved from the editor is a new `.kicad_pcb`. Without more, what was
 * changed and which file it came from end there: whoever opens it sees a board
 * like any other. So the file carries both, as board-level text properties —
 * the one place in the format for a foreign program's data that KiCad reads
 * and writes back:
 *
 *   (property "BoardRipper.copy" "<copy id> <edits> <last edit id> v<version>")
 *   (property "BoardRipper.original" "820-02652.cad")
 *   (property "BoardRipper.log.1" "<base64 of the gzipped log>")
 *
 * The first two stand near the top of the file, so the library recognises an
 * edited copy from its first kilobytes (`databank/edited.go`, `desktop/main.js`,
 * `sniffEdited` here) wherever the file is moved to.
 *
 * Every file written of a copy has a version number, in its name ("… v3") and
 * in the file: here, and as the revision in KiCad's title block. Another
 * content is another number, the same content keeps the one it has — so two
 * people with a "v3" of one copy have the same board (`nextVersion`).
 *
 * Pure: no stores, no DOM.
 */
import { gzip, ungzip } from 'pako';
import type { LoggedOp } from './edit-log';

export interface EditTrail {
  /** Identity of the edited copy, the same through every later save. */
  copy: string;
  /** The file it was made from. */
  original: { name: string; size: number };
  savedAt: number;
  /** Number of this version of the copy, counted from 1. Files from before
   *  there were numbers have none. */
  version?: number;
  /** Every edit in the file, oldest first. Part keys are those of the board
   *  each edit was made on, not of this file: show them, never replay them. */
  ops: LoggedOp[];
}

/** One line of a KiCad string: long ones are split, KiCad reads by the line. */
const CHUNK = 60_000;

export const newCopyId = () => Math.random().toString(36).slice(2, 12).padEnd(10, '0');

/** What tells two versions of one edited copy apart: their content, not the number. */
export const trailStamp = (t: Pick<EditTrail, 'copy' | 'ops'>) => `${t.copy} ${t.ops.length} ${t.ops[t.ops.length - 1]?.id ?? '-'}`;

/** A stamp as it stands in a file or a library row: what it identifies, and the version number. */
export function readStamp(stamp: string): { key: string; copy: string; version?: number } {
  const m = / v(\d+)$/.exec(stamp), key = m ? stamp.slice(0, m.index) : stamp;
  return { key, copy: key.split(' ')[0], ...(m ? { version: Number(m[1]) } : {}) };
}

function toBase64(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
const fromBase64 = (s: string) => Uint8Array.from(atob(s), c => c.charCodeAt(0));

/** The properties to write, in file order. */
export function encodeTrail(t: EditTrail): [string, string][] {
  const packed = toBase64(gzip(JSON.stringify({ v: 1, original: t.original, savedAt: t.savedAt, ops: t.ops })));
  const out: [string, string][] = [['BoardRipper.copy', trailStamp(t) + (t.version ? ` v${t.version}` : '')], ['BoardRipper.original', t.original.name]];
  for (let i = 0, k = 1; i < packed.length; i += CHUNK, k++) out.push([`BoardRipper.log.${k}`, packed.slice(i, i + CHUNK)]);
  return out;
}

/** Read the properties back; null when they are not there or not whole. The
 *  parts of the log may come in any order (KiCad sorts them by name). */
export function decodeTrail(props: ReadonlyMap<string, string>): EditTrail | null {
  const { copy, version } = readStamp(props.get('BoardRipper.copy') ?? '');
  if (!copy) return null;
  let packed = '';
  for (let k = 1; props.has(`BoardRipper.log.${k}`); k++) packed += props.get(`BoardRipper.log.${k}`);
  try {
    const d = JSON.parse(ungzip(fromBase64(packed), { to: 'string' })) as { original?: EditTrail['original']; savedAt?: number; ops?: LoggedOp[] };
    if (!Array.isArray(d.ops)) return null;
    return { copy, original: { name: d.original?.name ?? props.get('BoardRipper.original') ?? '', size: d.original?.size ?? 0 }, savedAt: d.savedAt ?? 0, ...(version ? { version } : {}), ops: d.ops };
  } catch { return null; }
}

/** How much of a file's start is enough to recognise an edited copy. */
export const EDITED_HEAD_BYTES = 65536;

/** Put after the last edit id of a stamp read from a file another program wrote
 *  since: KiCad keeps our properties, so the stamp alone would still name the
 *  content we saved, and a browser that keeps that copy would show it in place
 *  of what KiCad changed. Same rule in `databank/edited.go` and `desktop/save-board.js`. */
export const RESAVED = '~';

/** Recognise an edited copy from the first bytes of a `.kicad_pcb`. */
export function sniffEdited(head: string): { stamp: string; from: string } | null {
  const c = /\(property\s+"BoardRipper\.copy"\s+"([^"\\]+)"/.exec(head);
  if (!c) return null;
  const o = /\(property\s+"BoardRipper\.original"\s+"((?:[^"\\]|\\.)*)"/.exec(head);
  const stamp = /\(generator\s+"boardripper"\)/.test(head) ? c[1] : c[1].replace(/( v\d+)?$/, `${RESAVED}$1`);
  return { stamp, from: (o?.[1] ?? '').replace(/\\(.)/g, '$1') };
}

/** Name of an edited copy: `820-02652 (edited)`, and `(edited 2)` when that is taken. */
export function editedTitle(original: string, taken: (title: string) => boolean = () => false): string {
  const stem = original.replace(/\.[^.]+$/, '').replace(/ \(edited(?: \d+)?\)(?: v\d+)?$/, '');
  for (let n = 1; n < 100; n++) {
    const title = `${stem} (edited${n > 1 ? ` ${n}` : ''})`;
    if (!taken(title)) return title;
  }
  return `${stem} (edited ${Date.now()})`;
}

/** The copy's name with a version number: `820-02652 (edited) v3`. */
export const versionedTitle = (title: string, version?: number) => (version ? `${title} v${version}` : title);

/** A saved file's name taken apart: `820-02652 (edited) v3.kicad_pcb` → the
 *  copy's name and 3. The `(1)` a browser adds to a second download goes too.
 *  The same rule as `EditedTitle` in `databank/edited.go`. */
export function splitName(file: string): { title: string; version?: number } {
  const stem = file.replace(/\.kicad_pcb$/i, '');
  const m = /^(.*\S) v(\d{1,5})(?: ?\(\d+\))?$/.exec(stem);
  return m ? { title: m[1], version: Number(m[2]) } : { title: stem };
}
