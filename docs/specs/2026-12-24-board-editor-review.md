# Board editor: how edits are saved, and how it compares to KiCad and Altium

Date: 2026-12-24. An independent review of commit d508744c plus a comparison
with the KiCad 9 and Altium Designer manuals, and what was done about both.

## 1. Where edits live, and when a file is written

Reworked the same day after Alexey's test ("where is it stored? did i edit cad
or there was a substitute created?"). Three directions were mocked up in
`2026-12-24-edit-mode-mockup.html`; decided:

- Editing starts in the side rail, *Edit*. No button on the board.
- The first change makes an **edited copy**; the file that was opened never
  changes and always opens clean.
- A copy sits in the browser until it is saved. That is deliberate: a draft is
  private, a saved file is for everybody.
- Saving, downloading and the list of changes are one card at the top of the
  Edit panel.
- The library has a group *Edited boards*, and the list of changes travels
  inside the saved file.

| Moment | What happens |
|---|---|
| A board opens | As it is in the file. If this browser holds an edited copy of it, a message and the Edit panel offer to open that. |
| First change | The tab becomes the copy, "820-02652 (edited)", with a pencil and a dot for unsaved changes. The copy is written to this browser (IndexedDB) with every change, and the original's bytes are kept beside it, so it opens again without the original. |
| Undoing everything | A copy that was never saved is gone again, the tab shows the original. |
| Closing the tab, reload, quitting | Nothing is lost. The session brings the copy back, and it is listed in Library ▸ *Edited boards* ("3 changes, only in this browser"). |
| Save to Incoming | A new KiCad file `incoming/edited/<name> (edited) v1.kicad_pcb`, read back and compared with the board before it counts as saved. |
| Saving again (⌘S) | The same file, renamed to its next version (`v2`, `v3` …), but only while it still is the version saved last. If somebody else changed or moved it, a new file is made beside it. |
| Download | The same file to the computer. It does not change where Save goes. |
| Opening the saved file, same browser | The copy itself: every change can still be undone. |
| … another browser or device | The file, with the full list of changes to read. They cannot be undone one by one there, new ones can. Save goes on into the same file. |
| … after another device saved on into it | The newer file opens. A copy that has unsaved changes stays its own entry, and says that the file moved on. |
| The same copy in two windows | Both hold all changes: a window that finds the other's entries merges them. |

**Version numbers.** Every file written of a copy has one, in its name
(`820-02652 (edited) v3.kicad_pcb`) and inside: `v3` at the end of the
`BoardRipper.copy` property, and as the revision and date of KiCad's own title
block. The rule is about content, not about saving: what is in a file already
keeps that file's number (a download after a save is the same v3), anything
else gets a number no version has had — also when another device saved the copy
on. So two people who both have a "v3" have the same board. The library keeps
one file per copy, the newest; its row, links and PDF bindings stay when the
name moves on. Files saved before there were numbers have none, their next
save is v1. Two copies of one board never share a name: the second person's is
"(edited 2) v1".

What is in the file: board properties `BoardRipper.copy` (id, number of
changes, last change, version), `BoardRipper.original` (the file it was made from) and
`BoardRipper.log.1…` (the whole list, compressed). They are ordinary KiCad
board properties. The library recognises an edited copy by them wherever the
file is moved or renamed, and files it under the device of its original.

Where Save goes:

| Installation | Main button |
|---|---|
| Server with a folder mounted at `/library/incoming` | *Save to Incoming* |
| Server without one | *Download*; the "?" says why and shows the `-v` line. Before, BoardRipper answered "saved" and the file was gone with the next container update; dropped files had the same fault and now warn once. |
| Desktop app | *Save*: asks where the first time, starting next to the original, then writes that file |
| Lite | *Download* |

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
| Save | `Ctrl+S`, optional periodic auto save and backups | own versions | ⌘S / `Ctrl+S`; until then every edit is kept in the browser |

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

- On the desktop app, switching the AI server on or off changes the page's
  origin, and with it which unsaved copies are visible. The switch says so
  when there are any; saved files are not affected.
- Opened in BoardRipper only. The files have not been opened in KiCad itself.
- A board pack is written as one board, probe points (nails) and the file's
  notes are not written.
