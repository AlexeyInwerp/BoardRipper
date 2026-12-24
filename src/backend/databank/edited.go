package databank

import (
	"io"
	"os"
	"regexp"
	"strings"
)

// Boards saved by the board editor are KiCad files that say so near their top
// (src/frontend/src/editor/edit-trail.ts):
//
//	(property "BoardRipper.copy" "<copy id> <edits> <last edit id>")
//	(property "BoardRipper.original" "820-02652.cad")
//
// The library lists them as edited copies and marks the board they came from,
// wherever the file lies and whoever put it there.

// EditedHeadBytes is how much of a file is read to recognise one.
const EditedHeadBytes = 64 << 10

// EditedSubdir is where they are saved under incoming/.
const EditedSubdir = "edited"

var (
	editedCopyRe = regexp.MustCompile(`\(property\s+"BoardRipper\.copy"\s+"([^"\\]+)"`)
	editedFromRe = regexp.MustCompile(`\(property\s+"BoardRipper\.original"\s+"((?:[^"\\]|\\.)*)"`)
	unescapeRe   = regexp.MustCompile(`\\(.)`)
)

// SniffEditedHead reads the marks from the first bytes of a file; both are
// empty when it is not an edited copy.
func SniffEditedHead(head []byte) (copyStamp, from string) {
	c := editedCopyRe.FindSubmatch(head)
	if c == nil {
		return "", ""
	}
	if o := editedFromRe.FindSubmatch(head); o != nil {
		from = unescapeRe.ReplaceAllString(string(o[1]), "$1")
	}
	return string(c[1]), from
}

// SniffEdited is SniffEditedHead for a file on disk. Only .kicad_pcb files are
// opened; an unreadable one is not an edited copy.
func SniffEdited(abs string) (copyStamp, from string) {
	if !strings.HasSuffix(strings.ToLower(abs), ".kicad_pcb") {
		return "", ""
	}
	f, err := os.Open(abs)
	if err != nil {
		return "", ""
	}
	defer f.Close()
	head, err := io.ReadAll(io.LimitReader(f, EditedHeadBytes))
	if err != nil {
		return "", ""
	}
	return SniffEditedHead(head)
}

// EditedCopyID is the part of the stamp that stays the same through every
// save of one copy.
func EditedCopyID(stamp string) string {
	id, _, _ := strings.Cut(stamp, " ")
	return id
}

// SetEdited stores what a changed file says about itself.
func (db *DB) SetEdited(id int64, copyStamp, from string) error {
	db.mu.Lock()
	defer db.mu.Unlock()
	_, err := db.writer.Exec(`UPDATE files SET edited_from = ?, edited_copy = ? WHERE id = ?`, nullStr(from), nullStr(copyStamp), id)
	return err
}
