package handlers

import (
	"bufio"
	"encoding/json"
	"fmt"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"

	"boardripper/databank"
)

type streamLine struct {
	Type      string
	Signature string
	Total     int64
	Count     int64
	ID        int64
	Path      string
}

func readStream(t *testing.T, h *DatabankHandler) (begin, done streamLine, files []streamLine) {
	t.Helper()
	w := httptest.NewRecorder()
	h.ListFilesStream(w, httptest.NewRequest("GET", "/api/databank/files/stream", nil))
	if w.Code != 200 {
		t.Fatalf("HTTP %d: %s", w.Code, w.Body.String())
	}
	sc := bufio.NewScanner(w.Body)
	for sc.Scan() {
		var l streamLine
		if err := json.Unmarshal(sc.Bytes(), &l); err != nil {
			t.Fatalf("%s: %v", sc.Text(), err)
		}
		switch l.Type {
		case "begin":
			begin = l
		case "done":
			done = l
		case "file":
			files = append(files, l)
		default:
			t.Fatalf("unexpected line %s", sc.Text())
		}
	}
	return begin, done, files
}

// The advertised total is the number of files, whatever fields the version tag
// has. It used to be cut out of the tag's text, and once the tag ended in
// files_rev the Library read "0 / 121 (0%)" for 120,241 files (2026-12-31).
func TestListFilesStream_TotalIsTheFileCount(t *testing.T) {
	root := t.TempDir()
	for i := 0; i < 30; i++ {
		if err := os.WriteFile(filepath.Join(root, fmt.Sprintf("820-%05d.brd", 100-i)), []byte("x"), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	db, err := databank.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	sc := databank.NewScanner(db, root, root)
	st := sc.Scan()
	if st.Total != 30 || st.Found != 0 {
		t.Fatalf("scan status after the scan: %+v", st)
	}
	h := NewDatabankHandler(db, sc, root)

	begin, done, files := readStream(t, h)
	if begin.Total != 30 || done.Count != 30 || len(files) != 30 {
		t.Fatalf("before a revision: total %d, count %d, files %d", begin.Total, done.Count, len(files))
	}
	// A change outside a scan gives the tag a third field.
	before := begin.Signature
	if err := db.RenameFile(files[0].ID, "renamed.brd"); err != nil {
		t.Fatal(err)
	}
	begin, _, files = readStream(t, h)
	if begin.Signature == before {
		t.Fatal("the rename did not change the tag; this test needs a revision in it")
	}
	if begin.Total != 30 || len(files) != 30 {
		t.Fatalf("with a revision (%s): total %d, files %d", begin.Signature, begin.Total, len(files))
	}
}
