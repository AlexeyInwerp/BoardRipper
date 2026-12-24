package databank

import (
	"context"
	"os"
	"path/filepath"
	"testing"
	"time"
)

const editedHead = `(kicad_pcb (version 20240108) (generator "boardripper")
  (setup (pad_to_mask_clearance 0))
  (property "BoardRipper.copy" "abc123 4 op4")
  (property "BoardRipper.original" "820 \"x\" \\ y.cad")
  (property "BoardRipper.log.1" "H4sI")
  (net 0 "")
)`

func TestSniffEdited(t *testing.T) {
	stamp, from := SniffEditedHead([]byte(editedHead))
	if stamp != "abc123 4 op4" || from != `820 "x" \ y.cad` || EditedCopyID(stamp) != "abc123" {
		t.Fatalf("got %q %q", stamp, from)
	}
	if s, f := SniffEditedHead([]byte(`(kicad_pcb (generator "pcbnew") (property "Rev" "A"))`)); s != "" || f != "" {
		t.Fatalf("a plain KiCad board is not an edited copy: %q %q", s, f)
	}
}

func TestEditedMarksFollowTheFile(t *testing.T) {
	root := t.TempDir()
	db, err := Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	s := NewScanner(db, root, root)
	rel := "incoming/edited/820-02652 (edited).kicad_pcb"
	abs := filepath.Join(root, filepath.FromSlash(rel))
	os.MkdirAll(filepath.Dir(abs), 0o755)
	os.WriteFile(abs, []byte(editedHead), 0o644)
	os.WriteFile(filepath.Join(root, "plain.kicad_pcb"), []byte("(kicad_pcb)"), 0o644)

	s.Scan()
	rec, err := db.GetFileByPath(rel)
	if err != nil {
		t.Fatal(err)
	}
	if rec.EditedCopy != "abc123 4 op4" || rec.EditedFrom == "" {
		t.Fatalf("scan: %+v", rec)
	}
	if rec.BoardNumber != "820-02652" || rec.Manufacturer == "edited" {
		t.Fatalf("the copy must sort with its board: number %q manufacturer %q", rec.BoardNumber, rec.Manufacturer)
	}
	if p, _ := db.GetFileByPath("plain.kicad_pcb"); p == nil || p.EditedCopy != "" {
		t.Fatalf("plain file marked: %+v", p)
	}

	// Saved again: IndexFile (upload) and a later scan both follow.
	os.WriteFile(abs, []byte(editedHead[:len(editedHead)-1]+"  ; longer\n)"), 0o644)
	os.Chtimes(abs, time.Now(), time.Now().Add(5*time.Second))
	db.writer.Exec(`UPDATE files SET edited_copy = 'abc123 3 op3', scan_time = 1`)
	tag, _ := db.FilesETag()
	if rec, err = s.IndexFile(rel, nil); err != nil || rec.EditedCopy != "abc123 4 op4" {
		t.Fatalf("IndexFile: %+v %v", rec, err)
	}
	if again, _ := db.FilesETag(); again == tag {
		t.Fatal("a replaced file must change the list's ETag")
	}
	os.WriteFile(abs, []byte("(kicad_pcb)"), 0o644)
	s.Scan()
	if rec, _ = db.GetFileByID(context.Background(), rec.ID); rec.EditedCopy != "" || rec.EditedFrom != "" {
		t.Fatalf("overwritten with a plain board: %+v", rec)
	}
}
