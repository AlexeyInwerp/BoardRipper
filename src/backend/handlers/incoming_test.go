package handlers

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"

	"boardripper/databank"
)

func editedBoard(copyID string, n int) []byte {
	return []byte(fmt.Sprintf("(kicad_pcb (generator \"boardripper\")\n  (property \"BoardRipper.copy\" \"%s %d op\")\n  (property \"BoardRipper.original\" \"X.cad\")\n%s)", copyID, n, bytes.Repeat([]byte(" "), n)))
}

func editedUpload(t *testing.T, name string, body []byte, form map[string]string) *http.Request {
	t.Helper()
	var buf bytes.Buffer
	mw := multipart.NewWriter(&buf)
	for k, v := range form {
		mw.WriteField(k, v)
	}
	fw, _ := mw.CreateFormFile("file", name)
	fw.Write(body)
	mw.Close()
	r := httptest.NewRequest("POST", "/api/upload", &buf)
	r.Header.Set("Content-Type", mw.FormDataContentType())
	return r
}

func TestUpload_EditedCopy(t *testing.T) {
	root := t.TempDir()
	db, err := databank.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	sc := databank.NewScanner(db, root, root)
	h := NewFileHandler(root, func() string { return root }, sc.ExtractMetadata, sc.IndexFile)
	h.SetFileLookup(db.GetFileByID, db.RenameFile)

	type reply struct {
		Status, Path, Reason string
		ID, Size             int64
		ModTime              int64 `json:"mod_time"`
	}
	send := func(name string, body []byte, form map[string]string, code int) reply {
		t.Helper()
		w := httptest.NewRecorder()
		h.Upload(w, editedUpload(t, name, body, form))
		if w.Code != code {
			t.Fatalf("%s: HTTP %d: %s", name, w.Code, w.Body.String())
		}
		var r reply
		json.Unmarshal(w.Body.Bytes(), &r)
		return r
	}
	over := func(r reply) map[string]string {
		return map[string]string{"replace": fmt.Sprint(r.ID), "replace_size": fmt.Sprint(r.Size), "replace_mod_time": fmt.Sprint(r.ModTime)}
	}

	first := send("X (edited).kicad_pcb", editedBoard("aaa", 1), nil, 200)
	if first.Path != "incoming/edited/X (edited).kicad_pcb" || first.Status != "ok" || first.Size == 0 {
		t.Fatalf("first save: %+v", first)
	}
	// Saving on goes into the same file, the same row.
	second := send("X (edited).kicad_pcb", editedBoard("aaa", 2), over(first), 200)
	if second.Status != "replaced" || second.ID != first.ID || second.Path != first.Path || second.Size == first.Size {
		t.Fatalf("second save: %+v", second)
	}
	if rec, _ := db.GetFileByID(context.Background(), first.ID); rec.EditedCopy != "aaa 2 op" || rec.EditedFrom != "X.cad" {
		t.Fatalf("row: %+v", rec)
	}
	// Another copy with the name taken gets the editor's own numbering.
	if o := send("X (edited).kicad_pcb", editedBoard("bbb", 3), nil, 200); o.Path != "incoming/edited/X (edited 2).kicad_pcb" {
		t.Fatalf("other copy: %+v", o)
	}

	refused := func(what string, body []byte, form map[string]string) {
		t.Helper()
		before, _ := os.ReadFile(filepath.Join(root, "incoming", "edited", "X (edited).kicad_pcb"))
		if r := send("X (edited).kicad_pcb", body, form, http.StatusConflict); r.Reason == "" {
			t.Fatalf("%s: no reason", what)
		}
		after, _ := os.ReadFile(filepath.Join(root, "incoming", "edited", "X (edited).kicad_pcb"))
		if !bytes.Equal(before, after) {
			t.Fatalf("%s: the file was written", what)
		}
	}
	refused("an older version than what is there", editedBoard("aaa", 4), over(first))
	refused("another copy's file", editedBoard("ccc", 4), over(second))
	refused("a row that is gone", editedBoard("aaa", 4), map[string]string{"replace": "999"})

	// A library file outside incoming/ is never written, whatever it says.
	os.WriteFile(filepath.Join(root, "mine.kicad_pcb"), editedBoard("aaa", 5), 0o644)
	rec, err := sc.IndexFile("mine.kicad_pcb", nil)
	if err != nil {
		t.Fatal(err)
	}
	refused("a file outside incoming", editedBoard("aaa", 6), over(reply{ID: rec.ID, Size: rec.Size, ModTime: rec.ModTime}))
	if left, _ := filepath.Glob(filepath.Join(root, "incoming", "edited", ".*")); len(left) != 0 {
		t.Fatalf("left behind: %v", left)
	}
}

// Every version has its number in the name: saving on renames the file, the row
// stays, and no other file is touched.
func TestUpload_EditedVersions(t *testing.T) {
	root := t.TempDir()
	db, err := databank.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	sc := databank.NewScanner(db, root, root)
	h := NewFileHandler(root, func() string { return root }, sc.ExtractMetadata, sc.IndexFile)
	h.SetFileLookup(db.GetFileByID, db.RenameFile)
	type reply struct {
		Status, Path, Name, Reason string
		ID, Size                   int64
		ModTime                    int64 `json:"mod_time"`
	}
	send := func(name string, body []byte, over *reply, code int) *reply {
		t.Helper()
		var form map[string]string
		if over != nil {
			form = map[string]string{"replace": fmt.Sprint(over.ID), "replace_size": fmt.Sprint(over.Size), "replace_mod_time": fmt.Sprint(over.ModTime)}
		}
		w := httptest.NewRecorder()
		h.Upload(w, editedUpload(t, name, body, form))
		if w.Code != code {
			t.Fatalf("%s: HTTP %d: %s", name, w.Code, w.Body.String())
		}
		r := &reply{}
		json.Unmarshal(w.Body.Bytes(), r)
		return r
	}
	files := func() []string {
		all, _ := os.ReadDir(filepath.Join(root, "incoming", "edited"))
		names := []string{}
		for _, e := range all {
			names = append(names, e.Name())
		}
		return names
	}

	// A file from before there were numbers gets its first one.
	v0 := send("X (edited).kicad_pcb", editedBoard("aaa", 1), nil, 200)
	rev := func() string { s, _ := db.FilesETag(); return s }
	before := rev()
	v1 := send("X (edited) v1.kicad_pcb", editedBoard("aaa", 2), v0, 200)
	v2 := send("X (edited) v2.kicad_pcb", editedBoard("aaa", 3), v1, 200)
	if v2.ID != v0.ID || v2.Status != "replaced" || v2.Path != "incoming/edited/X (edited) v2.kicad_pcb" || v2.Name != "X (edited) v2.kicad_pcb" {
		t.Fatalf("v2: %+v", v2)
	}
	if got := files(); len(got) != 1 || got[0] != "X (edited) v2.kicad_pcb" {
		t.Fatalf("files: %v", got)
	}
	if rec, _ := db.GetFileByID(context.Background(), v0.ID); rec.Filename != "X (edited) v2.kicad_pcb" || rec.Path != v2.Path || rec.EditedCopy != "aaa 3 op" || rec.Size != v2.Size {
		t.Fatalf("row: %+v", rec)
	}
	if rev() == before {
		t.Fatal("the file list a browser kept would still have the old name")
	}

	// Someone else's first version is not an older version of this copy …
	if o := send("X (edited) v1.kicad_pcb", editedBoard("bbb", 4), nil, 200); o.Path != "incoming/edited/X (edited 2) v1.kicad_pcb" {
		t.Fatalf("other copy: %+v", o)
	}
	if o := send("X (edited) v1.kicad_pcb", editedBoard("ccc", 5), nil, 200); o.Path != "incoming/edited/X (edited 3) v1.kicad_pcb" {
		t.Fatalf("third copy: %+v", o)
	}
	// … while another version of the same copy stands beside it.
	if o := send("X (edited) v5.kicad_pcb", editedBoard("aaa", 6), nil, 200); o.Path != "incoming/edited/X (edited) v5.kicad_pcb" {
		t.Fatalf("same copy: %+v", o)
	}
	// A name that is taken is never overwritten.
	if o := send("X (edited) v5.kicad_pcb", editedBoard("aaa", 7), v2, http.StatusConflict); o.Reason == "" {
		t.Fatalf("taken: %+v", o)
	}
	if b, _ := os.ReadFile(filepath.Join(root, filepath.FromSlash(v2.Path))); !bytes.Equal(b, editedBoard("aaa", 3)) {
		t.Fatal("the refused save was written")
	}
}

func TestIncomingState(t *testing.T) {
	root := t.TempDir()
	h := NewFileHandler(root, func() string { return root }, nil, nil)
	if s := h.incomingState(); s != incomingOK {
		t.Fatalf("a writable folder without incoming/ yet: %s", s)
	}
	os.WriteFile(filepath.Join(root, "incoming"), nil, 0o644)
	if s := h.incomingState(); s != incomingReadOnly {
		t.Fatalf("a file in the way: %s", s)
	}

	const mounts = `600 500 0:90 / / rw,relatime - overlay overlay rw
601 600 0:93 / /proc rw - proc proc rw
610 600 8:1 /vol/boards /library ro,relatime - btrfs /dev/md2 rw
611 600 8:1 /vol/in /library/incoming rw,relatime - btrfs /dev/md2 rw
612 600 8:1 /vol/in /my\040boards rw,relatime - ext4 /dev/sda rw
613 600 0:99 / /scratch rw - tmpfs tmpfs rw`
	for dir, want := range map[string]bool{
		"/library/incoming": false, "/library/incoming/edited": false, "/library": false,
		"/data": true, "/libraryx/incoming": true, "/my boards/incoming": false, "/scratch/incoming": true,
	} {
		if got := onContainerLayer(mounts, dir); got != want {
			t.Errorf("%s: %v", dir, got)
		}
	}
}
