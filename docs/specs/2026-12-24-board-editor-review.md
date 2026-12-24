# Board editor: how edits are saved, and how it compares to KiCad and Altium

Date: 2026-12-24. An independent review of commit d508744c plus a comparison
with the KiCad 9 and Altium Designer manuals, and what was done about both.

## 1. When is an edit saved?

| Moment | What happens |
|---|---|
| A board opens | It is parsed as always. If this browser holds edits for the file (same name and size, and the same revision), they are put back on it and a message says so. |
| Every edit | Written at once to an edit log in this browser (IndexedDB). The original file is never changed. |
| Undo, redo | The log is written again. The redo list lives until the page is reloaded. |
| Closing the tab, reload, quitting | Nothing is lost: the log stays. If the browser refuses to store it, the panel says so in red and closing the page asks first. |
| Download / Save to Incoming | The only moments a **file** is written: a new KiCad file, `<name>.edited 2026-12-24 1106.kicad_pcb`. It is read back and compared with the board before it counts as saved. |
| Saving again | Another new file with its own time. Nothing is overwritten. |
| After saving | The tab still shows the original plus its log. The message offers *Open* for the new file, which then has a log of its own. |
| The same file in two windows | Both hold all edits: a window that finds the other's entries merges them. |
| Another browser or device, cleared browser data | No edits. The log is **only in this browser**; a saved file is what travels. |

## 2. Compared with KiCad and Altium

Read from docs.kicad.org/9.0 (PCB Editor, Actions Reference) and
altium.com/documentation (PCB editor shortcuts). EasyEDA's documentation could
not be read (rendered by script).

| | KiCad 9 | Altium | BoardRipper |
|---|---|---|---|
| Add a part | `A`, chooser, click to place | `P` (Place menu) | `P`, or right-click ▸ *Add a part here* (one click). `A` is taken: pan left |
| Turn | `R` left, `Shift+R` right, step in preferences | `Space` left, `Shift+Space` right, step in preferences | `R` left, `Shift+R` right, step beside the angle (90 … 1°) |
| Any angle | Properties, *Move Exactly* | Properties | Type it in the panel; right-click ▸ *Turn to* 0 … 315° |
| Move | `M`, part on the pointer | drag, or a Move command | `M` puts it on the pointer; the Move tool drags |
| Other side | `F` | `L` while dragging | `F`, pads mirrored |
| Delete | `Del` | `Del` | `Del` or ⌫, with *Undo* in the message |
| Duplicate | `Ctrl+D` | `Ctrl+R` (rubber stamp) | ⌘D / `Ctrl+D`, nets and value included |
| Cancel | `Esc` | `Esc` or right-click | `Esc` |
| Several parts at once | box select, group move | box select | **not yet** |
| Snap to a grid | `n` / `N`, `Ctrl` to ignore | `Ctrl+G` | **not yet** |
| Save | `Ctrl+S`, optional periodic auto save and backups | own versions | every edit kept in the browser; a file when asked |

The first version turned right on `R`. It was changed to match both programs
before the release.

Missing against both, in the order they would help a repair board: selecting
several parts for one move or delete; a snap to pads and a grid; lining a new
part up with the pads under it.

## 3. Review findings

Fixed before the release:

1. Saved files were the mirror image for GenCAD, Allegro, TVW, XZZ, FZ, Mentor
   and EAGLE boards: the exporter looked for the Y direction on the board, those
   formats declare it on the format. 36 boards of all formats now read back as
   shown; every save checks itself.
2. Edits were left out of the file, or a stored log was wiped, after Re-parse,
   a revision switch, a second window, or one entry that no longer applied.
3. An edit could land on another part when a file's part order changed. Entries
   carry the part's name, pin count and place, and are held when it is not there.
4. The panel said "saved" after a failed upload, or after undoing and editing
   again.
5. Fields: Tab took the first suggested net, Escape committed, text could go to
   the part selected next.
6. On XZZ boards in *Show all sides* or with swapped sides a moved part went the
   wrong way. Pad angles were not mirrored in those views, nor when the parser
   folds the bottom half: diagonal parts there were drawn tilted, edited or not.
7. The file lost diode readings, free copper, holes in pours and polygon pads,
   halved via sizes with every save and counted silkscreen layers as copper.
   What KiCad's format has no place for is now named after each save.
8. Pads and silkscreen stayed behind on delete, flip and half turns; turning by
   45° twice doubled the pad boxes. Moving a 2,197-ball chip took 8 s.
9. An agent's undo could take back the user's edit; its new parts replaced the
   user's draft.

Open:

- The log is only in the browser. Worklists live on the server for this reason
  (`2026-11-10-worklist-storage-redesign.md`); the edit log should follow. On
  the desktop app, switching MCP on or off changes the page's origin and hides
  the log until it is switched back.
- Opened in BoardRipper only. The files have not been opened in KiCad itself.
- A board pack is written as one board, probe points (nails) and the file's
  notes are not written.
