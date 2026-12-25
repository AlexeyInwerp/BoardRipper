package databank

import (
	"io"
	"os"
	"path"
	"regexp"
	"strings"
)

// Boards saved by the board editor are KiCad files that say so near their top
// (src/frontend/src/editor/edit-trail.ts):
//
//	(property "BoardRipper.copy" "<copy id> <edits> <last edit id> v<version>")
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
	editedByUsRe = regexp.MustCompile(`\(generator\s+"boardripper"\)`)
	stampEndRe   = regexp.MustCompile(`( v\d+)?$`)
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
	copyStamp = string(c[1])
	if !editedByUsRe.Match(head) {
		// KiCad keeps our properties when it saves the file, but the content is
		// no longer what the stamp names: "~" after the last edit id says so
		// (RESAVED in edit-trail.ts).
		at := stampEndRe.FindStringIndex(copyStamp)
		copyStamp = copyStamp[:at[0]] + "~" + copyStamp[at[0]:]
	}
	return copyStamp, from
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

var versionRe = regexp.MustCompile(`^(.*\S) v\d{1,5}(?: ?\(\d+\))?$`)

// EditedTitle is the name of an edited copy without its version number and
// ending: "820-02652 (edited) v3.kicad_pcb" is "820-02652 (edited)". The same
// rule as splitName in edit-trail.ts.
func EditedTitle(name string) string {
	if strings.HasSuffix(strings.ToLower(name), ".kicad_pcb") {
		name = name[:len(name)-len(".kicad_pcb")]
	}
	if m := versionRe.FindStringSubmatch(name); m != nil {
		return m[1]
	}
	return name
}

// RenameFile gives a row the new path of its file, so that links, worklists
// and PDF bindings made to the row keep pointing at the board.
func (db *DB) RenameFile(id int64, relPath string) error {
	db.mu.Lock()
	defer db.mu.Unlock()
	if _, err := db.writer.Exec(`UPDATE files SET path = ?, filename = ? WHERE id = ?`, relPath, path.Base(relPath), id); err != nil {
		return err
	}
	return db.bumpFilesRevLocked()
}

// SetEdited stores what a changed file says about itself.
func (db *DB) SetEdited(id int64, copyStamp, from string) error {
	db.mu.Lock()
	defer db.mu.Unlock()
	_, err := db.writer.Exec(`UPDATE files SET edited_from = ?, edited_copy = ? WHERE id = ?`, nullStr(from), nullStr(copyStamp), id)
	return err
}

// InheritFromOriginals files edited copies under the device of the board they
// were made from. A copy named after its board number sorts itself; most
// boards of a library are known by their folder only ("Game Consoles/PS5/…"),
// and a copy lies in incoming/edited/. The original is found by its file name
// and is taken only when every file of that name says the same. Zero as id
// goes over all copies without a device.
func (db *DB) InheritFromOriginals(id int64) (int64, error) {
	db.mu.Lock()
	defer db.mu.Unlock()
	const known = `(COALESCE(o.board_number,'') <> '' OR COALESCE(o.model,'') <> '' OR COALESCE(o.manufacturer,'') <> '')`
	rows, err := db.writer.Query(`
		SELECT c.id, MIN(o.id) FROM files c JOIN files o
			ON o.filename = c.edited_from COLLATE NOCASE AND o.edited_copy IS NULL AND `+known+`
		WHERE c.edited_from IS NOT NULL AND (? = 0 OR c.id = ?)
			AND COALESCE(c.board_number,'') = '' AND COALESCE(c.model,'') = ''
		GROUP BY c.id
		HAVING COUNT(DISTINCT COALESCE(o.board_number,'') || char(1) || COALESCE(o.model,'') || char(1) || COALESCE(o.manufacturer,'')) = 1`, id, id)
	if err != nil {
		return 0, err
	}
	var pairs [][2]int64
	for rows.Next() {
		var p [2]int64
		if err := rows.Scan(&p[0], &p[1]); err != nil {
			rows.Close()
			return 0, err
		}
		pairs = append(pairs, p)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return 0, err
	}
	const cols = `board_number, manufacturer, model, board_manufacturer, resolution_status, board_uuid, board_color, board_color_hex`
	var n int64
	for _, p := range pairs {
		r, err := db.writer.Exec(`UPDATE files SET (`+cols+`) = (SELECT `+cols+` FROM files WHERE id = ?) WHERE id = ?`, p[1], p[0])
		if err != nil {
			return n, err
		}
		c, _ := r.RowsAffected()
		n += c
	}
	return n, nil
}
