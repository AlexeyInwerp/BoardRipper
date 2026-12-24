/**
 * Every edited board there is, from both places one can be: the copies this
 * browser keeps (`edit-drafts.ts`) and the saved files in the library, which
 * say themselves what they are (`editor/edit-trail.ts`) — so a copy is listed
 * whoever saved it, on whatever device. A kept copy and the library file it
 * was saved to are one entry.
 */
import { Emitter } from './emitter';
import { databankStore, type DatabankFile } from './databank-store';
import { draftName, editDrafts, markWith, unsavedSince, type Draft } from './edit-drafts';
import { readStamp, splitName, versionedTitle } from '../editor/edit-trail';

export interface EditedBoard {
  key: string;
  /** "820-02652 (edited) v3" */
  title: string;
  /** Name of the file it was made from. */
  original: string;
  /** The copy in this browser. */
  draft?: Draft;
  /** The library file. */
  row?: DatabankFile;
  /** Changes in no file yet. */
  unsaved: number;
  /** Last change or save, ms. */
  at: number;
}

/** A library file's name with its version — also when the file was renamed and the number went. */
export function rowTitle(r: DatabankFile): string {
  const { title, version } = splitName(r.filename), v = readStamp(r.edited_copy ?? '').version;
  return versionedTitle(title, v ?? version);
}

export function mergeEdited(drafts: readonly Draft[], rows: readonly DatabankFile[]): EditedBoard[] {
  const left = new Map(rows.map(r => [r.id, r]));
  const out: EditedBoard[] = [];
  for (const d of drafts) {
    // the file Save writes, else any library file that holds what was saved
    const at = d.saved?.where === 'library' && d.saved.fileId !== undefined ? left.get(d.saved.fileId) : undefined;
    const own = at?.edited_copy?.split(' ')[0] === d.copy ? at : undefined;
    // (a row no newer than our save is ours, its marks may be a moment behind)
    const row = own && (own.mod_time <= (d.saved!.modTime ?? 0) || markWith(d, own.edited_copy!)) ? own : [...left.values()].find(r => markWith(d, r.edited_copy!));
    const { n: unsaved, diverged } = unsavedSince(d.ops, d.saved ?? d.downloaded);
    // another device saved on into the file: it has all this copy has, and more
    if (!row && own && !unsaved && !diverged) continue;
    if (row) left.delete(row.id);
    out.push({ key: d.id, title: draftName(d), original: d.original.name, draft: d, row, unsaved, at: Math.max(d.updatedAt, d.saved?.at ?? 0) });
  }
  for (const r of left.values()) out.push({ key: `f${r.id}`, title: rowTitle(r), original: r.edited_from ?? '', row: r, unsaved: 0, at: r.mod_time * 1000 });
  return out.sort((a, b) => b.at - a.at);
}

class EditedCopies extends Emitter {
  private rows: { version: number; list: DatabankFile[] } = { version: -1, list: [] };
  private built: { drafts: readonly Draft[]; rows: DatabankFile[]; list: EditedBoard[]; of: Map<string, EditedBoard> } | null = null;

  constructor() {
    super();
    editDrafts.subscribe(() => this.notify());
    databankStore.subscribe(() => { if (databankStore.filesVersion !== this.rows.version) this.notify(); });
  }
  private build() {
    if (this.rows.version !== databankStore.filesVersion) {
      const list = databankStore.files.filter(f => f.edited_copy), was = this.rows.list;
      // the list streams in by the thousand; most batches bring none of these
      const same = list.length === was.length && list.every((f, i) => f === was[i]) && this.built?.list.every(e => !e.row || e.row.edited_copy);
      this.rows = { version: databankStore.filesVersion, list: same ? was : list };
      if (same && list.length) this.built = null;   // rows are updated in place
    }
    const drafts = editDrafts.list;
    if (!this.built || this.built.drafts !== drafts || this.built.rows !== this.rows.list) {
      const list = mergeEdited(drafts, this.rows.list), of = new Map<string, EditedBoard>();
      for (const e of list) if (e.original && !of.has(e.original.toLowerCase())) of.set(e.original.toLowerCase(), e);
      this.built = { drafts, rows: this.rows.list, list, of };
    }
    return this.built;
  }
  /** The library's files that are edited copies. */
  get files(): readonly DatabankFile[] { this.build(); return this.rows.list; }
  /** Newest first; the same array while nothing changed. */
  get list(): EditedBoard[] { return this.build().list; }
  /** The newest edited copy made from a file of this name. */
  ofOriginal(name: string): EditedBoard | undefined { return this.build().of.get(name.toLowerCase()); }
}

export const editedCopies = new EditedCopies();
