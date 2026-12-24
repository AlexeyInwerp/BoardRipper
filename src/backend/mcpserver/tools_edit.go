package mcpserver

import (
	"context"

	"github.com/modelcontextprotocol/go-sdk/mcp"
)

// Board editor tools (frontend: store/mcp-edit-ops.ts → store/board-edit-store.ts).
//
// Every write goes through the same edit log the Edit panel uses: logged,
// undoable with edit_undo, kept in the browser as an edited copy of the file,
// and written out by edit_export_kicad. Writes are gated like every other drive-UI tool.

type editStatusArgs struct {
	Session string `json:"session,omitempty"`
}

func (a editStatusArgs) session() string { return a.Session }

type editOpenArgs struct {
	Copy    string `json:"copy,omitempty" jsonschema:"title of an edited copy from edit_status, e.g. '820-02652 (edited)'"`
	What    string `json:"what,omitempty" jsonschema:"'original' opens the untouched original of the active edited copy instead"`
	Session string `json:"session,omitempty"`
}

func (a editOpenArgs) session() string { return a.Session }

type editHistoryArgs struct {
	Limit   int    `json:"limit,omitempty" jsonschema:"newest edits to return (default 100, max 1000)"`
	Session string `json:"session,omitempty"`
}

func (a editHistoryArgs) session() string { return a.Session }

type partGeometryArgs struct {
	Side    string `json:"side,omitempty" jsonschema:"top or bottom"`
	MinPins int    `json:"min_pins,omitempty" jsonschema:"only parts with at least this many pins"`
	MaxPins int    `json:"max_pins,omitempty" jsonschema:"only parts with at most this many pins"`
	Filter  string `json:"filter,omitempty" jsonschema:"substring of the refdes"`
	Limit   int    `json:"limit,omitempty" jsonschema:"rows per call (default 500, max 2000)"`
	Offset  int    `json:"offset,omitempty"`
	Session string `json:"session,omitempty"`
}

func (a partGeometryArgs) session() string { return a.Session }

type netlistArgs struct {
	Limit   int    `json:"limit,omitempty" jsonschema:"parts per call (default and max 20000)"`
	Offset  int    `json:"offset,omitempty"`
	Session string `json:"session,omitempty"`
}

func (a netlistArgs) session() string { return a.Session }

type pdfWordsArgs struct {
	Page    int    `json:"page,omitempty" jsonschema:"1-based page (default: current page)"`
	File    string `json:"file,omitempty" jsonschema:"which open PDF, by file name or part of it (default: the active PDF)"`
	Match   string `json:"match,omitempty" jsonschema:"optional regular expression the word must match, e.g. ^[A-Z]{1,3}[0-9]{3,5}$ for reference designators"`
	Limit   int    `json:"limit,omitempty" jsonschema:"max words (default 3000, max 10000)"`
	Session string `json:"session,omitempty"`
}

func (a pdfWordsArgs) session() string { return a.Session }

type editModeArgs struct {
	On      *bool  `json:"on,omitempty" jsonschema:"turn edit mode on (default) or off"`
	Tool    string `json:"tool,omitempty" jsonschema:"select | move | place"`
	Session string `json:"session,omitempty"`
}

func (a editModeArgs) session() string { return a.Session }

type editBatchArgs struct {
	Ops     []map[string]any `json:"ops" jsonschema:"edits, applied in order. Each is an object with op and its fields: {op:'renamePart',part:'N123',to:'C1001'} · {op:'renameNet',from:'Net45',to:'PP1V8',merge?:bool,suggested?:'why'} · {op:'markNet',net,suggested:'why'|null} · {op:'setPartMeta',part,value?,package?,description?,note?,partType?,serial?,suggested?:'why'} (null clears a field) · {op:'setPinNet',part,pin,net} · {op:'setPinName',part,pin,name} · {op:'rotatePart',part,deg} · {op:'setPartSide',part,side} · {op:'deletePart',part}. part is the CURRENT refdes; pin is the pin number (or #n for the n-th pin). suggested says why a name or value is worked out rather than printed by the maker; the board and the saved KiCad file mark it. Always set it on a guess."`
	Session string           `json:"session,omitempty"`
}

func (a editBatchArgs) session() string { return a.Session }

type movePartArgs struct {
	Refdes  string   `json:"refdes"`
	Dx      *float64 `json:"dx,omitempty" jsonschema:"move by, mils, in the board as shown"`
	Dy      *float64 `json:"dy,omitempty"`
	X       *float64 `json:"x,omitempty" jsonschema:"or move the part's centre to x,y (mils, as part_geometry reports)"`
	Y       *float64 `json:"y,omitempty"`
	Session string   `json:"session,omitempty"`
}

func (a movePartArgs) session() string { return a.Session }

type addPartPin struct {
	Number string  `json:"number"`
	Name   string  `json:"name,omitempty"`
	Dx     float64 `json:"dx" jsonschema:"offset from the part centre, mils"`
	Dy     float64 `json:"dy"`
	Net    string  `json:"net,omitempty"`
	W      float64 `json:"w,omitempty" jsonschema:"pad width, mils (default 20)"`
	H      float64 `json:"h,omitempty"`
}

type addPartArgs struct {
	Name     string       `json:"name" jsonschema:"refdes of the new part"`
	X        float64      `json:"x" jsonschema:"centre, mils, the board as shown"`
	Y        float64      `json:"y"`
	Side     string       `json:"side,omitempty" jsonschema:"top (default) or bottom"`
	Rotation float64      `json:"rotation,omitempty" jsonschema:"any angle, degrees counter-clockwise as shown (45 for a diagonal part)"`
	Pins     []addPartPin `json:"pins,omitempty" jsonschema:"explicit pins; or give count+layout"`
	Count    int          `json:"count,omitempty" jsonschema:"pin count for a generated layout"`
	Preset   string       `json:"preset,omitempty" jsonschema:"a footprint preset: R-0201 R-0402 R-0603 R-0805 R-1206, C-… (same sizes), L-0603 L-0805 L-1008 L-4x4mm, FB-0402, F-0603, D-SOD323, D-SOD523, Q-SOT23, U-SOT23-5, U-SOT23-6, U-SOIC8, U-TSSOP14, U-QFN16, U-QFN32, U-QFN48, U-BGA; other fields override it"`
	Layout   string       `json:"layout,omitempty" jsonschema:"row | dual | quad | grid | sot23"`
	Span     float64      `json:"span,omitempty" jsonschema:"dual/sot23: distance between the two pin rows; quad: between opposite sides (mils)"`
	Rows     int          `json:"rows,omitempty" jsonschema:"grid (BGA): rows"`
	Cols     int          `json:"cols,omitempty" jsonschema:"grid (BGA): columns"`
	Hole     int          `json:"hole,omitempty" jsonschema:"grid (BGA): balls a side left out in the centre"`
	Pitch    float64      `json:"pitch,omitempty" jsonschema:"pin pitch, mils (default 40)"`
	PadW     float64      `json:"pad_w,omitempty"`
	PadH     float64      `json:"pad_h,omitempty"`
	Nets     []string     `json:"nets,omitempty" jsonschema:"net per generated pin, in pin order"`
	Value    string       `json:"value,omitempty"`
	Package  string       `json:"package,omitempty"`
	Session  string       `json:"session,omitempty"`
}

func (a addPartArgs) session() string { return a.Session }

type stepsArgs struct {
	Steps   int    `json:"steps,omitempty" jsonschema:"how many edits (default 1)"`
	Session string `json:"session,omitempty"`
}

func (a stepsArgs) session() string { return a.Session }

type exportArgs struct {
	SaveToLibrary bool   `json:"save_to_library,omitempty" jsonschema:"store the file in the library's incoming/edited folder (server installs); saving again updates the same file"`
	Session       string `json:"session,omitempty"`
}

func (a exportArgs) session() string { return a.Session }

func registerEditTools(s *mcp.Server, b *Bridge, gate func(context.Context) bool) {
	liveTool[editStatusArgs](s, b, "edit_status", "Board editor state on the active board. A file is never edited: the first edit turns the tab into an edited copy, kept in the browser until it is saved as a file. Answers the copy's title, original and version number, how many edits it has, how many are in no file yet, where it was saved last, where a save can go, and every edited copy there is (in this browser and in the library).", "edit_status", true, nil)
	liveTool[editHistoryArgs](s, b, "edit_history", "The active board's edit log, newest last, each as one readable line and who made it (user or mcp). For a saved copy opened from its file it includes the edits the file brought along (from_file: true; they cannot be undone here).", "edit_history", true, nil)
	liveTool[partGeometryArgs](s, b, "part_geometry", "Positions of parts on the active board as shown (mils, y down): refdes, side, centre x/y, box w/h, pin count, value. Filter by side and pin count; paginate with limit/offset. Use it to match parts against a placement drawing.", "part_geometry", true, nil)
	liveTool[netlistArgs](s, b, "board_netlist", "Every part of the active board with every pin's net in one compact list: [refdes, side, value, [[pin, net], …]]. For tools that match a schematic or a netlist against the board.", "board_netlist", true, nil)
	liveTool[pdfWordsArgs](s, b, "pdf_page_words", "The words of a page of an open PDF with their positions (PDF points, origin top-left). match filters by regular expression. Use it to read where reference designators sit on a placement drawing, or which labels sit next to which pins on a schematic.", "pdf_page_words", true, nil)

	liveTool[editModeArgs](s, b, "edit_mode", "Open or close the board editor's panel for the user, and pick its tool (select, move, place). Edits work without it.", "edit_mode", false, gate)
	liveToolTimeout[editOpenArgs](s, b, "edit_open", "Open an edited copy by its title (edit_status lists them), or with what='original' the untouched original of the active copy, in a tab of its own.", "edit_open", false, gate, bridgeRenderTimeout)
	liveToolTimeout[editBatchArgs](s, b, "edit_batch", "Apply many edits in one call: rename parts and nets, set value/package/description/note, reassign a pin's net, name pins, rotatePart (deg, any angle, counter-clockwise as shown), flipPart (over to the other side, pads mirrored), setPartSide (only corrects the side it is listed on), deletePart. Applied in order; ops that fail are reported by index and the rest still apply. One call can carry thousands of renames. Undo with edit_undo.", "edit_batch", false, gate, bridgeRenderTimeout)
	liveTool[movePartArgs](s, b, "move_part", "Move a part on the active board, by dx/dy or to x/y (mils, as part_geometry reports). Its pads move with it; traces stay.", "move_part", false, gate)
	liveTool[addPartArgs](s, b, "add_part", "Add a part to the active board: name, centre x/y, side, and either explicit pins (number, offset, net) or count+layout (row, dual, quad, grid) with optional nets per pin. Nets may be existing names (joins that net) or new ones.", "add_part", false, gate)
	liveTool[stepsArgs](s, b, "edit_undo", "Undo your own last edit(s) on the active board. Stops at an edit the user made; the user undoes those.", "edit_undo", false, gate)
	liveTool[stepsArgs](s, b, "edit_redo", "Redo edit(s) undone with edit_undo.", "edit_redo", false, gate)
	liveToolTimeout[exportArgs](s, b, "edit_export_kicad", "Write the edited board as a KiCad .kicad_pcb (all copper layers, traces, vias, parts with nets and values). With save_to_library it is stored in the library under incoming/edited, the first time as '<original> (edited) v1.kicad_pcb' and after that into the same file, renamed to its next version number (v2, v3 …; the number is in the file too, and content already in a file keeps the number it has); without it nothing is saved and the answer only describes the file. The whole edit log is inside the file. The answer says what the format cannot carry and whether the file read back as the same board.", "edit_export_kicad", false, gate, bridgeRenderTimeout)
}
