import type { Part } from '../parsers/types';
import { msg, t, type MessageRef } from '../i18n';
import { reasonOf } from '../editor/suggested';

/** Display names of the row labels; the rows keep the English label as their id. */
export const META_LABELS: Readonly<Record<string, MessageRef>> = {
  Value: msg('sidebar.search.sort.value', 'Value'),
  'Part number': msg('sidebar.search.sort.partNumber', 'Part number'),
  Description: msg('sidebar.info.meta.description', 'Description'),
  Package: msg('sidebar.search.sort.package', 'Package'),
  // i18n: row in a part's metadata: the component type the file gives (e.g. "Capacitor")
  Type: msg('sidebar.info.meta.type', 'Type'),
  // i18n: row in a part's metadata: the schematic sheet the part is on
  Sheet: msg('sidebar.info.meta.sheet', 'Sheet'),
  // i18n: row in a part's metadata: the component's height above the board
  Height: msg('sidebar.info.meta.height', 'Height'),
  Rotation: msg('sidebar.info.meta.rotation', 'Rotation'),
  Note: msg('edit.field.note', 'Note'),
  // i18n: row in a part's metadata: its name or value was worked out, not taken from the maker; the row says why
  Suggestion: msg('sidebar.info.meta.suggestion', 'Suggestion'),
};

export type MetaRow = [label: string, value: string];

/** Exporter placeholders that name nothing: `Device2949`, `DEV_298`. */
const PLACEHOLDER = /^(device|dev_?)\d+$/i;

const norm = (s: string) => s.toLowerCase().replace(/[\s_\-./,]+/g, '');

/**
 * Component Info's metadata, split in two. `main` holds what helps a repair —
 * the value, the part number, a description, a note, a doubt — and only when it says
 * something: a value that repeats the refdes or the package, an exporter
 * placeholder, or a part number / description that repeats the value is moved
 * to `more`. `more` holds everything else the file carried (package, type,
 * sheet, height, rotation), shown behind a disclosure.
 */
export function splitPartMeta(part: Pick<Part, 'name' | 'meta' | 'angleDeg'>): { main: MetaRow[]; more: MetaRow[] } {
  const m = part.meta ?? {};
  const main: MetaRow[] = [];
  const more: MetaRow[] = [];
  const shown: string[] = [];
  const says = (v: string, ...same: Array<string | undefined>) =>
    !PLACEHOLDER.test(v.trim()) && !same.some(s => s && norm(s) === norm(v)) && !shown.some(s => norm(s) === norm(v));

  const put = (label: string, v: string | undefined, ...same: Array<string | undefined>) => {
    if (!v) return;
    if (says(v, ...same)) { main.push([label, v]); shown.push(v); }
    else more.push([label, v]);
  };
  put('Value', m.value, part.name, m.package);
  put('Part number', m.serial, part.name);
  put('Description', m.description, part.name);
  if (m.note) main.push(['Note', m.note]);
  if (m.suggested) main.push(['Suggestion', reasonOf(m.suggested) || t('sidebar.info.suggested.plain', 'not certain')]);

  if (m.package) more.push(['Package', m.package]);
  if (m.partType) more.push(['Type', m.partType]);
  if (m.sheet) more.push(['Sheet', m.sheet]);
  if (m.heightMils != null) more.push(['Height', `${m.heightMils.toFixed(2)} mils`]);
  const angle = m.angleDeg ?? part.angleDeg;
  if (angle != null) more.push(['Rotation', `${angle}°`]);
  return { main, more };
}
