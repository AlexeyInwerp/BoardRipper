package databank

import (
	"database/sql"
	"fmt"
	"os"
	"path/filepath"
	"testing"

	"boardripper/boarddb"

	_ "modernc.org/sqlite"
)

const pathsSchemaDDL = `
CREATE TABLE colors (id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE, hex TEXT, sort_order INTEGER NOT NULL DEFAULT 0);
CREATE TABLE brands (uuid TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE, notes TEXT);
CREATE TABLE families (uuid TEXT PRIMARY KEY, brand_uuid TEXT NOT NULL, name TEXT NOT NULL, notes TEXT);
CREATE TABLE models (uuid TEXT PRIMARY KEY, family_uuid TEXT NOT NULL, model_number TEXT NOT NULL, display_name TEXT, notes TEXT);
CREATE TABLE boards (uuid TEXT PRIMARY KEY, model_uuid TEXT NOT NULL, board_number TEXT NOT NULL, board_name TEXT, odm TEXT, board_number_type TEXT, source TEXT, source_url TEXT, notes TEXT);
CREATE TABLE board_aliases (uuid TEXT PRIMARY KEY, board_uuid TEXT NOT NULL, alias TEXT NOT NULL, alias_type TEXT);
CREATE TABLE model_aliases (uuid TEXT PRIMARY KEY, model_uuid TEXT NOT NULL, alias TEXT NOT NULL, alias_type TEXT);
CREATE TABLE entity_color (scope_type TEXT NOT NULL, scope_uuid TEXT NOT NULL, color_id INTEGER NOT NULL, PRIMARY KEY (scope_type, scope_uuid));
`

// pathsTestDB: Microsoft Surface Pro 4 (board Vertex, path name "surface pro
// 4"), Huawei Mate 40 Pro (path_model), MSI MS-7C95 under a real model and
// MS-7548 under a curation placeholder.
func pathsTestDB(t *testing.T) *boarddb.DB {
	t.Helper()
	db, _ := pathsTestDBAt(t)
	return db
}

func pathsTestDBAt(t *testing.T) (*boarddb.DB, string) {
	t.Helper()
	dbPath := filepath.Join(t.TempDir(), "boards.db")
	w, err := sql.Open("sqlite", "file:"+dbPath)
	if err != nil {
		t.Fatal(err)
	}
	for _, q := range []string{
		pathsSchemaDDL,
		`INSERT INTO brands (uuid,name) VALUES ('ms','Microsoft'),('hw','Huawei'),('msi','MSI')`,
		`INSERT INTO families (uuid,brand_uuid,name) VALUES ('sf','ms','Surface'),('mate','hw','Mate'),('mb','msi','Motherboard'),('todo','msi','(unknown family — research needed)')`,
		`INSERT INTO models (uuid,family_uuid,model_number,display_name) VALUES ('p4','sf','Pro 4','Surface Pro 4'),('m40p','mate','Mate 40 Pro','Mate 40 Pro'),
			('b450','mb','B450 TOMAHAWK MAX','Motherboard B450 TOMAHAWK MAX'),('res','todo','MS-XXXX','MSI MS-XXXX residue (TODO: curate per code)')`,
		`INSERT INTO model_aliases (uuid,model_uuid,alias,alias_type) VALUES ('a1','p4','surface pro 4','path_name'),('a2','m40p','huawei mate40 pro','path_model')`,
		`INSERT INTO boards (uuid,model_uuid,board_number,board_number_type) VALUES ('vx','p4','Vertex','ms_codename'),('c95','b450','MS-7C02','msi_ms'),('r48','res','MS-7548','msi_ms')`,
	} {
		if _, err := w.Exec(q); err != nil {
			w.Close()
			t.Fatalf("seed: %v", err)
		}
	}
	w.Close()
	db := boarddb.Open(dbPath)
	if db == nil {
		t.Fatal("boarddb.Open returned nil")
	}
	t.Cleanup(db.Close)
	return db, dbPath
}

func TestExtractMetadata_DeviceNamedInPath(t *testing.T) {
	bdb := pathsTestDB(t)
	cases := []struct {
		path, brand, model, number, status string
	}{
		// Named by product: model from the path, board from a word of it.
		{"xzz/Computers/1 Laptop/Surface/surface pro 4/Schematic and boardview/surface pro4 Vertex U.pcb", "Microsoft", "Surface Pro 4", "Vertex", "resolved"},
		{"boards_stuff/surface pro 4 boardview/surface pro 4 boardview/Format.asc", "Microsoft", "Surface Pro 4", "", "resolved"},
		{"xzz/Phones/HUAWEI/Mate Series/Mate40 Pro/Mate40 Pro-HL1JADEM MB PCB layer.pcb", "Huawei", "Mate 40 Pro", "", "resolved"},
		// An unknown number keeps its number and takes the device from the path.
		{"xzz/Computers/1 Laptop/Surface/surface pro 4/X948669-005_PV.pdf", "Microsoft", "Surface Pro 4", "X948669-005", "resolved"},
		// MSI codes: with letters, and bare inside an MSI folder.
		{"xzz/Computers/2 PC Motherboard/MSI/PCB/7C02_11.pcb", "MSI", "Motherboard B450 TOMAHAWK MAX", "MS-7C02", "resolved"},
		{"xzz/Computers/2 PC Motherboard/MSI/PCB/7C95_0C.pcb", "MSI", "", "MS-7C95", "pattern_matched"},
		{"docs/MS-7C02 r1.1.cad", "MSI", "Motherboard B450 TOMAHAWK MAX", "MS-7C02", "resolved"},
		// Outside an MSI folder a bare number is not a code.
		{"xzz/Computers/3 Graphics card/0 Public Edition/7C02_11.pcb", "xzz", "", "", "pattern_matched"},
		// A curation note is never a device name.
		{"xzz/Computers/2 PC Motherboard/MSI/PCB/7548V10.cad", "MSI", "", "MS-7548", "resolved"},
		// Short keywords are whole words; new brands are known.
		{"xzz/Computers/2 PC Motherboard/GIGABYTE/LGA 1150 series/97/GA-H97M-D3HP r1.0.tvw", "Gigabyte", "", "", "pattern_matched"},
		{"xzz/Phones/HUAWEI/Mate Series/Mate40RS/MATE40 RS-HN1NOAHPSLFB SUB-B YiDianTong.pcb", "Huawei", "", "", "pattern_matched"},
		{"xzz/Computers/2 PC Motherboard/ASRock/Z170/Z170 PROF. GAMING I7_R1.02(70-MXB110-A02).fz", "ASRock", "", "", "pattern_matched"},
		{"docs/HP15 schematic.pdf", "HP", "", "", "pattern_matched"},
		// A daughter board in its mainboard's folder takes that board's device.
		{"docs/MS-7C02 r1.1/NSC263 R10.tvw", "MSI", "Motherboard B450 TOMAHAWK MAX", "NS-C263", "resolved"},
		// Asus: a part-number tail or a plain word is not a model.
		{"xzz/Computers/2 PC Motherboard/server/ASUS server FZ/Z9PE-D8/59SB01A0-SB0A04S.FZ", "Asus", "", "", "pattern_matched"},
		{"docs/Asus ROG-STRIX-RTX3090 GAMING boardview.fz", "Asus", "", "", "pattern_matched"},
		{"docs/Asus X555LD rev 2.0.fz", "Asus", "X555LD", "", "pattern_matched"},
		{"docs/Asus A88XM-A_1.01.fz", "Asus", "", "", "pattern_matched"},
	}
	for _, c := range cases {
		m := ExtractMetadataWithBoardDB(c.path, bdb)
		if m.Manufacturer != c.brand || m.Model != c.model || m.BoardNumber != c.number || m.ResolutionStatus != c.status {
			t.Errorf("%s\n  got  %q / %q / %q / %s\n  want %q / %q / %q / %s", c.path,
				m.Manufacturer, m.Model, m.BoardNumber, m.ResolutionStatus, c.brand, c.model, c.number, c.status)
		}
	}
}

// A re-resolve writes its rows in one transaction, and a failing row takes
// none of the batch with it half-way.
func TestUpdateFileResolutionTx_Batch(t *testing.T) {
	db, err := Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	var ids []int64
	err = db.WriteTx(func(tx *sql.Tx) error {
		for _, name := range []string{"a.pcb", "b.pcb", "c.pcb"} {
			id, err := InsertFileTx(tx, &FileRecord{Path: "x/" + name, Filename: name, Extension: ".pcb", FileType: "board", ResolutionStatus: "unresolved"})
			if err != nil {
				return err
			}
			ids = append(ids, id)
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	err = db.WriteTx(func(tx *sql.Tx) error {
		for _, id := range ids {
			if err := UpdateFileResolutionTx(tx, id, "VERTEX", "Microsoft", "Surface Pro 4", "", "resolved", "u1", "", ""); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	var n int
	if err := db.reader.QueryRow(`SELECT count(*) FROM files WHERE model = 'Surface Pro 4' AND manufacturer = 'Microsoft' AND board_number = 'VERTEX' AND resolution_status = 'resolved'`).Scan(&n); err != nil {
		t.Fatal(err)
	}
	if n != 3 {
		t.Fatalf("%d rows updated, want 3", n)
	}
	// The single-row form still works.
	if err := db.UpdateFileResolution(ids[0], "", "Vivo", "X60", "", "resolved", "", "", ""); err != nil {
		t.Fatal(err)
	}
	if err := db.reader.QueryRow(`SELECT count(*) FROM files WHERE model = 'X60' AND board_number IS NULL`).Scan(&n); err != nil || n != 1 {
		t.Fatalf("single update: n=%d err=%v", n, err)
	}
}

// A new reference database renames files that did not change on disk: the
// next scan re-resolves every one of them, more than one batch's worth.
func TestScanReresolvesUnchangedFilesInBatches(t *testing.T) {
	dir := t.TempDir()
	db, err := Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	const n = 1203 // batchSize is 1000: one full batch and a remainder
	for _, d := range []string{"lib/Surface/surface pro 4", "lib/other"} {
		if err := os.MkdirAll(filepath.Join(dir, d), 0o755); err != nil {
			t.Fatal(err)
		}
	}
	for i := 0; i < n; i++ {
		writeFile(t, dir, fmt.Sprintf("lib/Surface/surface pro 4/board %04d.pcb", i), []byte("x"))
	}
	writeFile(t, dir, "lib/other/plain.pcb", []byte("x"))

	s := NewScanner(db, dir, dir)
	s.Scan()
	var named int
	if err := db.reader.QueryRow(`SELECT count(*) FROM files WHERE model IS NOT NULL`).Scan(&named); err != nil {
		t.Fatal(err)
	}
	if named != 0 {
		t.Fatalf("%d files named before the reference database knows the device", named)
	}

	bdb, path := pathsTestDBAt(t)
	s.SetBoardDB(bdb)
	s.SetBoardDBPath(path)
	s.Scan()
	if err := db.reader.QueryRow(`SELECT count(*) FROM files WHERE manufacturer = 'Microsoft' AND model = 'Surface Pro 4' AND resolution_status = 'resolved'`).Scan(&named); err != nil {
		t.Fatal(err)
	}
	if named != n {
		t.Fatalf("%d of %d files re-resolved to their device", named, n)
	}
	var other int
	if err := db.reader.QueryRow(`SELECT count(*) FROM files WHERE path = 'lib/other/plain.pcb' AND model IS NULL`).Scan(&other); err != nil || other != 1 {
		t.Fatalf("the file that names no device: n=%d err=%v", other, err)
	}
}
