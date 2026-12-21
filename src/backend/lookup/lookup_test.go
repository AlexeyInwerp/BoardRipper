package lookup

import (
	"context"
	"database/sql"
	"encoding/hex"
	"path/filepath"
	"strings"
	"testing"

	_ "modernc.org/sqlite"

	"boardripper/boarddb"
	"boardripper/databank"
)

// The reference database, as far as Hierarchy() reads it.
const refSchema = `
CREATE TABLE brands (uuid TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE, notes TEXT);
CREATE TABLE families (uuid TEXT PRIMARY KEY, brand_uuid TEXT NOT NULL, name TEXT NOT NULL, notes TEXT);
CREATE TABLE models (uuid TEXT PRIMARY KEY, family_uuid TEXT NOT NULL, model_number TEXT NOT NULL, display_name TEXT, notes TEXT);
CREATE TABLE boards (uuid TEXT PRIMARY KEY, model_uuid TEXT NOT NULL, board_number TEXT NOT NULL, board_name TEXT,
                     odm TEXT, board_number_type TEXT, source TEXT, source_url TEXT, notes TEXT);
CREATE TABLE board_aliases (uuid TEXT PRIMARY KEY, board_uuid TEXT NOT NULL, alias TEXT NOT NULL, alias_type TEXT);
CREATE TABLE model_aliases (uuid TEXT PRIMARY KEY, model_uuid TEXT NOT NULL, alias TEXT NOT NULL, alias_type TEXT);
`

type refModel struct {
	brand, family, number, display string
	aliases                        []string
	boards                         []string // "NUMBER" or "NUMBER=alias"
}

var refModels = []refModel{
	{"Apple", "MacBook Air", "A2337", `MacBook Air 13" M1 Late 2020`, []string{"MacBookAir10,1"}, []string{"820-02016", "820-02016-A"}},
	{"Apple", "MacBook Pro", "A2338", `MacBook Pro 13" M1 Late 2020`, []string{"MacBookPro17,1"}, []string{"820-02020", "820-02773"}},
	{"Lenovo", "Legion", "Legion 5 Pro-16ITH6H", "Legion 5 Pro-16ITH6H", nil, []string{"NM-D711=HY568"}},
	{"Lenovo", "ThinkPad", "T14", "T14", nil, []string{"NM-C901"}},
	{"Lenovo", "ThinkPad", "T14 Gen 3", "T14 Gen 3", nil, []string{"NM-E131"}},
	{"Dell", "Latitude", "E6410", "E6410", nil, []string{"LA-5471P"}},
	{"Dell", "Latitude", "5490", "5490", nil, []string{"LA-F401P"}},
	{"Dell", "Inspiron", "5490", "5490", nil, []string{"18778-1"}},
	{"Dell", "Latitude", "3490/3590", "3490/3590", nil, []string{"LA-F116P"}},
	{"Acer", "Aspire", "5490", "5490", nil, []string{"LA-9999P"}},
	// Macs are filed under the model number and named by size and years; a
	// phone whose name holds the same number must not answer for them.
	{"Apple", "MacBook Pro", "A1990", `MacBook Pro 15" (Mid 2018 – 2019)`, nil, []string{"820-01041"}},
	{"Apple", "MacBook Pro", "A1398", `MacBook Pro 15" Retina (Mid 2012 – Mid 2015)`, nil, []string{"820-3332"}},
	{"Apple", "iPhone", "15 Pro / 15 Pro Max", "iPhone 15 Pro / 15 Pro Max", nil, []string{"820-03081"}},
}

func newRefDB(t *testing.T) *boarddb.DB {
	t.Helper()
	path := filepath.Join(t.TempDir(), "boards.db")
	raw, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := raw.Exec(refSchema); err != nil {
		t.Fatal(err)
	}
	brands, families := map[string]string{}, map[string]string{}
	n := 0
	id := func(prefix string) string {
		n++
		return prefix + "-" + strings.Repeat("0", 3) + string(rune('a'+n%26)) + string(rune('a'+(n/26)%26)) + string(rune('a'+(n/676)%26))
	}
	must := func(q string, args ...any) {
		t.Helper()
		if _, err := raw.Exec(q, args...); err != nil {
			t.Fatal(err)
		}
	}
	for _, m := range refModels {
		if brands[m.brand] == "" {
			brands[m.brand] = id("br")
			must(`INSERT INTO brands (uuid, name) VALUES (?, ?)`, brands[m.brand], m.brand)
		}
		fk := m.brand + "/" + m.family
		if families[fk] == "" {
			families[fk] = id("fa")
			must(`INSERT INTO families (uuid, brand_uuid, name) VALUES (?, ?, ?)`, families[fk], brands[m.brand], m.family)
		}
		mu := id("mo")
		must(`INSERT INTO models (uuid, family_uuid, model_number, display_name) VALUES (?, ?, ?, ?)`, mu, families[fk], m.number, m.display)
		for _, a := range m.aliases {
			must(`INSERT INTO model_aliases (uuid, model_uuid, alias) VALUES (?, ?, ?)`, id("ma"), mu, a)
		}
		for _, b := range m.boards {
			number, alias, _ := strings.Cut(b, "=")
			bu := id("bo")
			must(`INSERT INTO boards (uuid, model_uuid, board_number, odm) VALUES (?, ?, ?, 'ODM')`, bu, mu, number)
			if alias != "" {
				must(`INSERT INTO board_aliases (uuid, board_uuid, alias) VALUES (?, ?, ?)`, id("ba"), bu, alias)
			}
		}
	}
	raw.Close()
	db := boarddb.Open(path)
	if !db.Available() {
		t.Fatal("reference db not available")
	}
	t.Cleanup(db.Close)
	return db
}

type libFile struct {
	path, number, manufacturer, model, hash string
}

// The library: what the scanner would have stored for these paths.
var libFiles = []libFile{
	// 820-02016: two deliveries of one file (same hash), a renamed copy and an XZZ revision file.
	{"mac/820-02016_V1.0.bvr", "820-02016", "Apple", "", "aa"},
	{"mac/820-02016.bvr", "820-02016", "Apple", "", "aa"},
	{"mac/copy/820-02016.bvr", "820-02016", "Apple", "", "aa"},
	{"xzz/820-02016-07_MacBook Air (M1, A2337).pcb", "820-02016-A", "Apple", "", ""},
	{"mac/820-02016.pdf", "820-02016", "Apple", "", ""},
	// A2338's two boards.
	{"mac/820-02020.bvr", "820-02020", "Apple", "", ""},
	{"mac/A2338 820-02773(M2) boardview.pcb", "820-02773", "Apple", "", ""},
	// Lenovo, number written without its hyphen in the name.
	{"lenovo/HY568_NMD711R20_View.tvw", "NM-D711", "Lenovo", "Legion 5 Pro-16ITH6H", ""},
	// A number the reference database does not have, in two spellings.
	{"compal/LA-Z999P rev1.cad", "LA-Z999P", "", "", ""},
	{"compal/LAZ999P rev2.cad", "LAZ999P", "", "", ""},
	// ASUS: no board number, the model code is the board — in the model
	// column for one file, only in the name for the other. GA503QSR is
	// another model.
	{"asus/GA503QS_2.0.fz", "", "Asus", "", ""},
	{"asus/new/GA503QS R9-5900.fz", "", "Asus", "GA503QS", ""},
	{"asus/GA503QSR_1.0.fz", "", "Asus", "", ""},
	{"asus/X555QG.pcb", "", "Asus", "X555QG", ""},
	// Phones: named, never numbered.
	{"phones/iPhone13ProMAX/iPhone13ProMax Boardview.pcb", "", "Apple", "iPhone 13 Pro Max", ""},
	{"phones/iPhone13Pro/iPhone13Pro Boardview.pcb", "", "Apple", "iPhone 13 Pro", ""},
	{"phones/iPhone18Pro_ProMax/iPhone18Pro-820-04304-13_AP PCB layer.pcb", "", "Apple", "iPhone 18 Pro / 18 Pro Max", ""},
	// A folder that is one board, and a folder that is two.
	{"tomu/tomu-fpga.kicad_pcb", "TOMU-1", "tomu", "", ""},
	{"pair/first.kicad_pcb", "PAIR-1", "pair", "", ""},
	{"pair/second.kicad_pcb", "PAIR-2", "pair", "", ""},
}

func newLibrary(t *testing.T) *databank.DB {
	t.Helper()
	db, err := databank.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })
	err = db.WriteTx(func(tx *sql.Tx) error {
		for _, f := range libFiles {
			ext := filepath.Ext(f.path)
			id, err := databank.InsertFileTx(tx, &databank.FileRecord{
				Path: f.path, Filename: filepath.Base(f.path), Extension: ext,
				FileType: databank.FileTypeFromExt(f.path), Size: 1000,
				BoardNumber: f.number, Manufacturer: f.manufacturer, Model: f.model,
			})
			if err != nil {
				return err
			}
			if f.hash != "" {
				raw, _ := hex.DecodeString(f.hash)
				if _, err := tx.Exec(`UPDATE files SET content_hash = ? WHERE id = ?`, raw, id); err != nil {
					return err
				}
			}
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	return db
}

func newService(t *testing.T) *Service {
	return &Service{BDB: newRefDB(t), DB: newLibrary(t)}
}

func run(t *testing.T, s *Service, q Query) *Result {
	t.Helper()
	res, err := s.Lookup(context.Background(), q)
	if err != nil {
		t.Fatal(err)
	}
	return res
}

func numbers(res *Result) string {
	var out []string
	for _, b := range res.Boards {
		out = append(out, b.BoardNumber)
	}
	return strings.Join(out, ",")
}

func opens(res *Result) string {
	if res.Direct == nil {
		return ""
	}
	return res.Direct.File.Filename
}

func TestBoardKey(t *testing.T) {
	s := newService(t)

	t.Run("exact number opens the plainly named file, copies counted once, revisions folded in", func(t *testing.T) {
		res := run(t, s, Query{Board: "820-02016"})
		if got := numbers(res); got != "820-02016" {
			t.Fatalf("boards = %q", got)
		}
		b := res.Boards[0]
		if b.Match != MatchBoardNumber || !b.InReferenceDB || b.ModelNumber != "A2337" || b.Brand != "Apple" {
			t.Errorf("board = %+v", b)
		}
		// Three byte-identical .bvr files are one; the XZZ revision file is the second.
		if b.FileCount != 2 || len(b.Files) != 2 {
			t.Fatalf("file_count = %d, files = %d", b.FileCount, len(b.Files))
		}
		if b.Files[0].Filename != "820-02016.bvr" || b.Files[0].Copies != 2 {
			t.Errorf("first file = %+v", b.Files[0])
		}
		if len(b.Numbers) != 1 || b.Numbers[0] != "820-02016-A" {
			t.Errorf("numbers = %v", b.Numbers)
		}
		if b.PdfCount != 1 || b.Pdfs[0].Filename != "820-02016.pdf" {
			t.Errorf("pdfs = %+v", b.Pdfs)
		}
		if res.Direct == nil || res.Direct.File.Filename != "820-02016.bvr" || res.Direct.Of != 2 {
			t.Errorf("direct = %+v", res.Direct)
		}
		if b.OpenURL != "/?board=820-02016" || !strings.HasPrefix(b.Files[0].OpenURL, "/?file=") {
			t.Errorf("open urls = %q, %q", b.OpenURL, b.Files[0].OpenURL)
		}
	})

	for _, key := range []string{"820-02016-A", "820-02016-07", "820-02016-a", " 820-02016 "} {
		t.Run("revision or spelling "+key, func(t *testing.T) {
			res := run(t, s, Query{Board: key})
			if numbers(res) != "820-02016" || opens(res) != "820-02016.bvr" {
				t.Errorf("boards = %q, opens %q", numbers(res), opens(res))
			}
		})
	}

	for _, key := range []string{"NM-D711", "nmd711", "NMD711"} {
		t.Run("hyphen and case "+key, func(t *testing.T) {
			res := run(t, s, Query{Board: key})
			if numbers(res) != "NM-D711" || opens(res) != "HY568_NMD711R20_View.tvw" {
				t.Errorf("boards = %q, opens %q", numbers(res), opens(res))
			}
		})
	}

	t.Run("alias", func(t *testing.T) {
		res := run(t, s, Query{Board: "HY568"})
		if numbers(res) != "NM-D711" || res.Boards[0].Match != MatchBoardAlias {
			t.Errorf("boards = %q (%+v)", numbers(res), res.Boards)
		}
	})

	t.Run("a number only the library knows, in both spellings", func(t *testing.T) {
		res := run(t, s, Query{Board: "LA-Z999P"})
		if len(res.Boards) != 1 || res.Boards[0].InReferenceDB || res.Boards[0].FileCount != 2 {
			t.Fatalf("boards = %+v", res.Boards)
		}
		if opens(res) != "LA-Z999P rev1.cad" {
			t.Errorf("opens %q", opens(res))
		}
	})

	t.Run("a reference board with no file is found and opens nothing", func(t *testing.T) {
		res := run(t, s, Query{Board: "LA-5471P"})
		if numbers(res) != "LA-5471P" || res.Direct != nil || res.Boards[0].FileCount != 0 {
			t.Errorf("boards = %+v, direct = %+v", res.Boards, res.Direct)
		}
		if res.Boards[0].Files == nil || res.Boards[0].Pdfs == nil {
			t.Error("files and pdfs must be [] in JSON, not null")
		}
	})

	t.Run("a model code the library files boards under", func(t *testing.T) {
		res := run(t, s, Query{Board: "ga503qs"})
		if numbers(res) != "GA503QS" || res.Boards[0].Match != MatchLibraryModel || res.Boards[0].FileCount != 2 {
			t.Fatalf("boards = %+v", res.Boards)
		}
		if res.Direct == nil || res.Direct.Of != 2 {
			t.Errorf("direct = %+v", res.Direct)
		}
	})

	t.Run("a folder that is one board opens it", func(t *testing.T) {
		res := run(t, s, Query{Board: "tomu"})
		if numbers(res) != "TOMU-1" || res.Boards[0].Match != MatchLibraryKey || opens(res) != "tomu-fpga.kicad_pcb" {
			t.Errorf("boards = %+v, opens %q", res.Boards, opens(res))
		}
	})

	t.Run("a folder that is two boards opens neither", func(t *testing.T) {
		res := run(t, s, Query{Board: "pair"})
		if numbers(res) != "PAIR-1,PAIR-2" || res.Direct != nil {
			t.Errorf("boards = %q, direct = %+v", numbers(res), res.Direct)
		}
	})

	t.Run("nothing", func(t *testing.T) {
		res := run(t, s, Query{Board: "NM-A251"})
		if len(res.Boards) != 0 || len(res.Files) != 0 || res.Direct != nil {
			t.Errorf("result = %+v", res)
		}
		if res.Boards == nil || res.Files == nil {
			t.Error("boards and files must be [] in JSON, not null")
		}
	})
}

func TestModelData(t *testing.T) {
	s := newService(t)

	cases := []struct {
		name, q, brand string
		boards, opens  string
		match          string
	}{
		{"A-number with one board", "MacBook Air A2337", "Apple", "820-02016", "820-02016.bvr", MatchModelNumber},
		{"A-number alone", "a2337", "", "820-02016", "820-02016.bvr", MatchModelNumber},
		{"A-number with two boards lists both and opens neither", "MacBook Pro A2338", "Apple", "820-02020,820-02773", "", MatchModelNumber},
		{"model identifier", "MacBookAir10,1", "", "820-02016", "820-02016.bvr", MatchModelAlias},
		{"model identifier among words", "Apple MacBookPro17,1", "", "820-02020,820-02773", "", MatchModelAlias},
		{"model name in other punctuation", "Lenovo Legion 5 Pro 16ITH6H", "", "NM-D711", "HY568_NMD711R20_View.tvw", MatchModelName},
		{"a code keeps its board whatever family is named", "Dell Inspiron E6410", "", "LA-5471P", "", MatchModelNumber},
		{"the longer model name wins over the one inside it", "ThinkPad T14 Gen 3", "Lenovo", "NM-E131", "", MatchModelNumber},
		{"the short model name alone", "ThinkPad T14", "Lenovo", "NM-C901", "", MatchModelNumber},
		{"a bare number needs its family: Latitude", "Latitude 5490", "Dell", "LA-F401P", "", MatchModelNumber},
		{"a bare number needs its family: Inspiron", "Dell Inspiron 5490", "", "18778-1", "", MatchModelNumber},
		{"alternatives in one model number", "Dell Latitude 3590", "", "LA-F116P", "", MatchModelName},
		{"a Mac by size and year", "MacBook Pro 15 2018", "", "820-01041", "", MatchModelName},
		{"a year inside the span of the name", "Apple MacBook Pro 15 Retina 2014", "", "820-3332", "", MatchModelName},
		{"a Mac by size and chip", "MacBook Pro 13 M1", "Apple", "820-02020,820-02773", "", MatchModelName},
		{"a phone by its name, next to a Mac of the same number", "iPhone 15 Pro", "", "820-03081", "", MatchModelName},
		{"a board number among words", "820-02016 MacBook Air", "", "820-02016", "820-02016.bvr", MatchBoardNumber},
		{"a board number without its hyphen among words", "Lenovo nmd711", "", "NM-D711", "HY568_NMD711R20_View.tvw", MatchBoardNumber},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			res := run(t, s, Query{Q: c.q, Brand: c.brand})
			if got := numbers(res); got != c.boards {
				t.Fatalf("boards = %q, want %q", got, c.boards)
			}
			if got := opens(res); got != c.opens {
				t.Errorf("opens %q, want %q", got, c.opens)
			}
			if res.Boards[0].Match != c.match {
				t.Errorf("match = %q, want %q", res.Boards[0].Match, c.match)
			}
		})
	}

	t.Run("a bare number without brand or family is every model of that number", func(t *testing.T) {
		res := run(t, s, Query{Q: "5490"})
		if len(res.Boards) != 3 || res.Direct != nil {
			t.Errorf("boards = %q, direct = %+v", numbers(res), res.Direct)
		}
	})

	t.Run("a described Mac needs every word covered", func(t *testing.T) {
		// No 17-inch model, no 2021 model, no word "Unibody" in a name: the
		// Macs must not answer.
		for _, q := range []string{"MacBook Pro 17 2018", "MacBook Pro 15 2021", "MacBook Pro 15 Unibody"} {
			res := run(t, s, Query{Q: q})
			if got := numbers(res); strings.Contains(got, "820-01041") || strings.Contains(got, "820-3332") {
				t.Errorf("%q: boards = %q", q, got)
			}
		}
		// The family alone is every model of it that is described.
		if res := run(t, s, Query{Q: "MacBook Pro 15"}); numbers(res) != "820-01041,820-3332" {
			t.Errorf("boards = %q", numbers(res))
		}
	})

	t.Run("a model of another brand is not returned", func(t *testing.T) {
		res := run(t, s, Query{Q: "Aspire 5490", Brand: "Acer"})
		if numbers(res) != "LA-9999P" {
			t.Errorf("boards = %q", numbers(res))
		}
		res = run(t, s, Query{Q: "HP 5490"})
		if len(res.Boards) != 0 {
			t.Errorf("an unknown brand in the text must not fall back to other brands: %q", numbers(res))
		}
	})
}

func TestNames(t *testing.T) {
	s := newService(t)

	t.Run("a model code written as one word is one board", func(t *testing.T) {
		res := run(t, s, Query{Q: "ASUS GA503QS"})
		if numbers(res) != "GA503QS" || res.Boards[0].Match != MatchLibraryModel || res.Boards[0].FileCount != 2 {
			t.Fatalf("boards = %+v", res.Boards)
		}
		if res.Direct == nil {
			t.Error("expected a direct open")
		}
		// GA503QSR is found by name (the code is in it) but is another model:
		// listed apart, never folded into the board.
		if len(res.Files) != 1 || res.Files[0].Filename != "GA503QSR_1.0.fz" {
			t.Errorf("loose files = %+v", res.Files)
		}
		for _, f := range res.Boards[0].Files {
			if strings.HasPrefix(f.Filename, "GA503QSR") {
				t.Errorf("GA503QSR folded into GA503QS")
			}
		}
	})

	t.Run("a file of another brand than the one asked for is not an answer", func(t *testing.T) {
		// The Apple file's name carries "A2338"; with brand Dell neither the
		// model nor the file may come back.
		res := run(t, s, Query{Q: "A2338", Brand: "Dell"})
		if len(res.Boards) != 0 || len(res.Files) != 0 || res.Direct != nil {
			t.Errorf("boards = %q, files = %+v, direct = %+v", numbers(res), res.Files, res.Direct)
		}
		// Without the hint the model resolves as usual.
		if res := run(t, s, Query{Q: "A2338"}); numbers(res) != "820-02020,820-02773" {
			t.Errorf("boards = %q", numbers(res))
		}
	})

	t.Run("marketing words the file names do not carry fall back to the code", func(t *testing.T) {
		res := run(t, s, Query{Q: "Vivobook X555QG", Brand: "Asus"})
		if opens(res) != "X555QG.pcb" {
			t.Errorf("opens %q (boards %q, files %d)", opens(res), numbers(res), len(res.Files))
		}
	})

	t.Run("a phone model is a list, closest name first, and a number is a whole number", func(t *testing.T) {
		res := run(t, s, Query{Q: "iPhone 13 Pro Max"})
		if res.Direct != nil && res.FileCount != 1 {
			t.Errorf("direct = %+v with %d files", res.Direct, res.FileCount)
		}
		if len(res.Files) == 0 || res.Files[0].Filename != "iPhone13ProMax Boardview.pcb" {
			t.Fatalf("files = %+v", res.Files)
		}
		res = run(t, s, Query{Q: "iPhone 13"})
		for _, f := range res.Files {
			if strings.Contains(f.Filename, "iPhone18") {
				// "13" is in "820-04304-13" there: a whole number, so it is
				// found — but the phones named 13 come first.
				if res.Files[0].Filename == f.Filename {
					t.Errorf("iPhone 18 ranked first for iPhone 13")
				}
			}
		}
		res = run(t, s, Query{Q: "iPhone 3"})
		if len(res.Files) != 0 {
			t.Errorf("'3' must not be found inside 13: %+v", res.Files)
		}
	})

	t.Run("brand alone finds nothing", func(t *testing.T) {
		res := run(t, s, Query{Q: "Apple"})
		if len(res.Boards) != 0 || len(res.Files) != 0 {
			t.Errorf("result = %+v", res)
		}
	})

	t.Run("limit cuts the list and keeps the count", func(t *testing.T) {
		res := run(t, s, Query{Q: "iPhone", Limit: 1})
		if len(res.Files) != 1 || res.FileCount != 3 {
			t.Errorf("files = %d, file_count = %d", len(res.Files), res.FileCount)
		}
	})
}

func TestWithoutReferenceDatabase(t *testing.T) {
	s := &Service{BDB: nil, DB: newLibrary(t)}
	res := run(t, s, Query{Board: "820-02016"})
	if numbers(res) != "820-02016" || res.Boards[0].InReferenceDB || opens(res) != "820-02016.bvr" {
		t.Errorf("boards = %+v, opens %q", res.Boards, opens(res))
	}
	res = run(t, s, Query{Q: "MacBook Air A2337"})
	// No reference database: the A-number resolves to nothing, the name finds the XZZ file.
	if len(res.Boards) != 0 || len(res.Files) != 1 {
		t.Errorf("boards = %q, files = %d", numbers(res), len(res.Files))
	}
}

func TestContainsBounded(t *testing.T) {
	cases := []struct {
		hay, tok string
		want     bool
	}{
		{"IPHONE13PROMAX", "13", true},
		{"820-01300", "13", false},
		{"IPHONE113", "13", false},
		{"A13B", "13", true},
		{"IPHONE X", "X", true},
		{"IPHONE XS MAX", "X", false},
		{"PROMAX", "PRO", true},
		{"T480S", "T480", true},
		{"T4801", "T480", false},
		{"", "A", false},
		{"13 AND 113", "13", true},
	}
	for _, c := range cases {
		if got := containsBounded(c.hay, c.tok); got != c.want {
			t.Errorf("containsBounded(%q, %q) = %v, want %v", c.hay, c.tok, got, c.want)
		}
	}
}
