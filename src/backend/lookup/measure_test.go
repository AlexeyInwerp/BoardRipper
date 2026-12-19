package lookup

import (
	"context"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"boardripper/boarddb"
	"boardripper/databank"
)

// TestMeasureOnLibraryDump runs the lookup over a real library: set
// BR_LOOKUP_MEASURE to a folder holding boards.json and pdfs.json (the
// answers of GET /api/databank/files?type=board and ?type=pdf) and
// BR_LOOKUP_QUERIES to a file with one query per line ("board=…" or free
// text, optional "| brand"). Prints what each query finds and how long it
// took. Skipped without the folder — it is a measurement, not a test.
func TestMeasureOnLibraryDump(t *testing.T) {
	dir := os.Getenv("BR_LOOKUP_MEASURE")
	if dir == "" {
		t.Skip("BR_LOOKUP_MEASURE not set")
	}
	db, err := databank.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	n := 0
	for _, name := range []string{"boards.json", "pdfs.json"} {
		raw, err := os.ReadFile(filepath.Join(dir, name))
		if err != nil {
			t.Logf("%s: %v (skipped)", name, err)
			continue
		}
		var files []databank.FileRecord
		if err := json.Unmarshal(raw, &files); err != nil {
			t.Fatal(err)
		}
		err = db.WriteTx(func(tx *sql.Tx) error {
			for i := range files {
				f := &files[i]
				id, err := databank.InsertFileTx(tx, f)
				if err != nil {
					return err
				}
				// Keep the library's own ids and content hashes.
				hash, _ := hex.DecodeString(f.ContentHash)
				var h any
				if len(hash) > 0 {
					h = hash
				}
				if _, err := tx.Exec(`UPDATE files SET id = ?, content_hash = ? WHERE id = ?`, f.ID+1_000_000, h, id); err != nil {
					return err
				}
				n++
			}
			_, err := tx.Exec(`UPDATE files SET id = id - 1000000 WHERE id > 1000000`)
			return err
		})
		if err != nil {
			t.Fatal(err)
		}
	}
	bdbPath := os.Getenv("BR_LOOKUP_BOARDS_DB")
	if bdbPath == "" {
		bdbPath = "../../../Board Database/boards.db"
	}
	svc := &Service{BDB: boarddb.Open(bdbPath), DB: db}
	t.Logf("%d library rows loaded", n)

	queries := []string{"board=820-02016", "MacBook Pro A2338 | Apple"}
	if p := os.Getenv("BR_LOOKUP_QUERIES"); p != "" {
		raw, err := os.ReadFile(p)
		if err != nil {
			t.Fatal(err)
		}
		queries = nil
		for _, l := range strings.Split(string(raw), "\n") {
			if l = strings.TrimSpace(l); l != "" && !strings.HasPrefix(l, "#") {
				queries = append(queries, l)
			}
		}
	}
	for _, line := range queries {
		q := Query{}
		text, brand, _ := strings.Cut(line, "|")
		text, q.Brand = strings.TrimSpace(text), strings.TrimSpace(brand)
		if rest, ok := strings.CutPrefix(text, "board="); ok {
			q.Board = rest
		} else {
			q.Q = text
		}
		start := time.Now()
		res, err := svc.Lookup(context.Background(), q)
		took := time.Since(start)
		if err != nil {
			t.Fatal(err)
		}
		var b strings.Builder
		fmt.Fprintf(&b, "\n%-44s %4dms  ", line, took.Milliseconds())
		if res.Direct != nil {
			fmt.Fprintf(&b, "OPENS %s (1 of %d)", res.Direct.File.Filename, res.Direct.Of)
		} else {
			b.WriteString("no direct open")
		}
		for i, bd := range res.Boards {
			if i == 6 {
				fmt.Fprintf(&b, "\n    … %d more boards", len(res.Boards)-i)
				break
			}
			first := ""
			if len(bd.Files) > 0 {
				first = bd.Files[0].Filename
			}
			fmt.Fprintf(&b, "\n    %-14s %-12s %3d  %s %s [%s]  files %d pdfs %d  %s", bd.BoardNumber, bd.Match, bd.Score, bd.Brand, bd.Model, bd.ModelNumber, bd.FileCount, bd.PdfCount, first)
		}
		for i, f := range res.Files {
			if i == 4 {
				fmt.Fprintf(&b, "\n    … %d files by name in all", res.FileCount)
				break
			}
			fmt.Fprintf(&b, "\n    file  %s  (%s)", f.Filename, f.Path)
		}
		t.Log(b.String())
	}
}
