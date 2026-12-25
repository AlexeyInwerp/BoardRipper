package databank

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"strings"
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
	// KiCad saved it since: still that copy, no longer the content the stamp names
	kicad := strings.Replace(editedHead, `(generator "boardripper")`, `(generator "pcbnew") (generator_version "10.0")`, 1)
	for from, want := range map[string]string{"abc123 4 op4": "abc123 4 op4~", "abc123 4 op4 v3": "abc123 4 op4~ v3"} {
		s, _ := SniffEditedHead([]byte(strings.Replace(kicad, "abc123 4 op4", from, 1)))
		if s != want || EditedCopyID(s) != "abc123" {
			t.Fatalf("saved by KiCad: %q instead of %q", s, want)
		}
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
	db.writer.Exec(`UPDATE files SET edited_copy = 'abc123 3 op3'`)
	tag, _ := db.FilesETag()
	if rec, err = s.IndexFile(rel, nil); err != nil || rec.EditedCopy != "abc123 4 op4" {
		t.Fatalf("IndexFile: %+v %v", rec, err)
	}
	again, _ := db.FilesETag()
	if again == tag {
		t.Fatal("a replaced file must change the list's ETag")
	}
	// what the browser builds from the stats must be the same string, or its
	// stored list never matches again
	if st, _ := db.Stats(t.TempDir()); again != fmt.Sprintf(`"%d:%d:%d"`, st.LastFileScanAt, st.Boards+st.Pdfs, st.FilesRev) {
		t.Fatalf("stats %+v do not spell %s", st, again)
	}
	os.WriteFile(abs, []byte("(kicad_pcb)"), 0o644)
	s.Scan()
	if rec, _ = db.GetFileByID(context.Background(), rec.ID); rec.EditedCopy != "" || rec.EditedFrom != "" {
		t.Fatalf("overwritten with a plain board: %+v", rec)
	}
}

// A board known by its folder only: the copy in incoming/edited/ has nothing
// in its path that says so, and files under the original's device.
func TestEditedCopyTakesTheOriginalsDevice(t *testing.T) {
	root := t.TempDir()
	db, err := Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	s := NewScanner(db, root, root)
	write := func(rel, body string) {
		abs := filepath.Join(root, filepath.FromSlash(rel))
		os.MkdirAll(filepath.Dir(abs), 0o755)
		if err := os.WriteFile(abs, []byte(body), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	copyOf := func(id, name string) string {
		return `(kicad_pcb (generator "boardripper") (property "BoardRipper.copy" "` + id + ` 1 a") (property "BoardRipper.original" "` + name + `"))`
	}
	write("Consoles/main layer.kicad_pcb", "(kicad_pcb)")
	write("A/same.kicad_pcb", "(kicad_pcb )")
	write("B/same.kicad_pcb", "(kicad_pcb  )")
	s.Scan()
	db.writer.Exec(`UPDATE files SET manufacturer = 'Sony', model = 'PlayStation 5' WHERE path LIKE 'Consoles/%'`)
	db.writer.Exec(`UPDATE files SET manufacturer = 'X', model = substr(path, 1, 1) WHERE path LIKE '%same%'`)

	up := "incoming/edited/main layer (edited).kicad_pcb"
	write(up, copyOf("c1", "Main Layer.kicad_pcb"))
	rec, err := s.IndexFile(up, nil)
	if err != nil || rec.Model != "PlayStation 5" || rec.Manufacturer != "Sony" || rec.EditedCopy != "c1 1 a" {
		t.Fatalf("upload: %+v %v", rec, err)
	}
	// put there by hand, found by a scan
	write("incoming/copied.kicad_pcb", copyOf("c2", "main layer.kicad_pcb"))
	write("incoming/edited/same (edited).kicad_pcb", copyOf("c3", "same.kicad_pcb"))
	s.Scan()
	if rec, _ = db.GetFileByPath("incoming/copied.kicad_pcb"); rec == nil || rec.Model != "PlayStation 5" {
		t.Fatalf("scan: %+v", rec)
	}
	if rec, _ = db.GetFileByPath("incoming/edited/same (edited).kicad_pcb"); rec == nil || rec.Model != "" {
		t.Fatalf("two different originals: must stay without a device: %+v", rec)
	}
}

func TestEditedTitle(t *testing.T) {
	for name, want := range map[string]string{
		"820-02652 (edited) v3.kicad_pcb":      "820-02652 (edited)",
		"820-02652 (edited) v12 (1).kicad_pcb": "820-02652 (edited)",
		"820-02652 (edited 2).kicad_pcb":       "820-02652 (edited 2)",
		"rebuilt v1.KICAD_PCB":                 "rebuilt",
		"v2.kicad_pcb":                         "v2",
	} {
		if got := EditedTitle(name); got != want {
			t.Errorf("%s: %q", name, got)
		}
	}
}
