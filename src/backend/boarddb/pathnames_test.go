package boarddb

import (
	"database/sql"
	"path/filepath"
	"reflect"
	"testing"
)

func TestPathTokens(t *testing.T) {
	cases := map[string][]string{
		"surface pro4 Vertex U":      {"surface", "pro", "4", "vertex", "u"},
		"surface laptop 3代Edan和Hook": {"surface", "laptop", "3", "edan", "hook"},
		"surface pro7+ bayside_DV":   {"surface", "pro", "7", "plus", "bayside", "dv"},
		"surfacelaptop5 5k-indi_mb":  {"surfacelaptop", "5", "5", "k", "indi", "mb"},
		"GA-H97M-D3HP r1.0":          {"ga", "h", "97", "m", "d", "3", "hp", "r", "1", "0"},
		"":                           nil,
	}
	for in, want := range cases {
		if got, _ := pathTokens(in); !reflect.DeepEqual(got, want) {
			t.Errorf("pathTokens(%q) = %v, want %v", in, got, want)
		}
	}
	_, glued := pathTokens("pro7+ D3V x")
	if want := []bool{false, true, true, false, true, true, false}; !reflect.DeepEqual(glued, want) {
		t.Errorf("glued = %v, want %v", glued, want)
	}
}

// pathTestDB seeds the product lines the path rule is tested on.
//
//	Microsoft / Surface: Pro 4 (boards X911788-008, Vertex), Pro 7, Pro 7+
//	  (Bayside), Laptop 3 (Edan, Hook), Laptop 5 (Indi), Laptop Studio,
//	  Book 1, Book 2 (Shield)
//	Vivo / X: X60, X21S; Vivo / S: S1
//	OPPO / A: A52        Samsung / Galaxy A: A52
func pathTestDB(t *testing.T) *DB {
	t.Helper()
	dbPath := filepath.Join(t.TempDir(), "boards.db")
	w, err := sql.Open("sqlite", "file:"+dbPath)
	if err != nil {
		t.Fatal(err)
	}
	exec := func(q string, args ...any) {
		if _, err := w.Exec(q, args...); err != nil {
			w.Close()
			t.Fatalf("seed %q: %v", q, err)
		}
	}
	exec(schemaDDL)
	exec(`INSERT INTO brands (uuid,name) VALUES ('ms','Microsoft'),('vivo','Vivo'),('oppo','OPPO'),('sam','Samsung'),('honor','Honor')`)
	exec(`INSERT INTO families (uuid,brand_uuid,name) VALUES ('sf','ms','Surface'),('vx','vivo','X'),('vs','vivo','S'),('oa','oppo','A'),('ga','sam','Galaxy A'),('hp','honor','Play')`)
	models := [][4]string{
		{"p4", "sf", "Pro 4", "Surface Pro 4"}, {"p7", "sf", "Pro 7", "Surface Pro 7"},
		{"p7p", "sf", "Pro 7+", "Surface Pro 7+"}, {"l3", "sf", "Laptop 3", "Surface Laptop 3"},
		{"l5", "sf", "Laptop 5", "Surface Laptop 5"}, {"ls", "sf", "Laptop Studio", "Surface Laptop Studio"},
		{"b1", "sf", "Book 1", "Surface Book 1"}, {"b2", "sf", "Book 2", "Surface Book 2"},
		{"x60", "vx", "X60", "Vivo X60"}, {"x21s", "vx", "X21S", "Vivo X21S"}, {"s1", "vs", "S1", "Vivo S1"},
		{"oa52", "oa", "A52", "OPPO A52"}, {"ga52", "ga", "A52", "Galaxy A52"},
		{"hplay", "hp", "Play", "Honor Play"}, {"hpower", "hp", "Power", "Honor Power"},
		{"hmagicv", "hp", "Magic V Flip", "Honor Magic V Flip"},
	}
	for _, m := range models {
		exec(`INSERT INTO models (uuid,family_uuid,model_number,display_name) VALUES (?,?,?,?)`, m[0], m[1], m[2], m[3])
	}
	names := [][3]string{
		{"p4", "surface pro 4", "path_name"}, {"p7", "surface pro 7", "path_name"},
		{"p7p", "surface pro 7+", "path_name"}, {"l3", "surface laptop 3", "path_name"},
		{"l5", "surface laptop 5", "path_name"}, {"ls", "surface laptop studio", "path_name"},
		{"b1", "surface book 1", "path_name"}, {"b2", "surface book 2", "path_name"},
		{"x60", "vivo x60", "path_model"}, {"x21s", "vivo x21s", "path_model"}, {"s1", "vivo s1", "path_model"},
		{"oa52", "oppo a52", "path_model"}, {"ga52", "samsung a52", "path_model"},
		{"hplay", "honor play", "path_model"}, {"hpower", "honor power", "path_model"},
		{"hmagicv", "honor magic v flip", "path_model"},
	}
	for i, n := range names {
		exec(`INSERT INTO model_aliases (uuid,model_uuid,alias,alias_type) VALUES (?,?,?,?)`, "ma"+string(rune('a'+i)), n[0], n[1], n[2])
	}
	boards := [][3]string{
		{"b-x9", "p4", "X911788-008"}, {"b-vertex", "p4", "Vertex"}, {"b-bayside", "p7p", "Bayside"},
		{"b-edan", "l3", "Edan"}, {"b-hook", "l3", "Hook"}, {"b-indi", "l5", "Indi"}, {"b-shield", "b2", "Shield"},
	}
	for _, b := range boards {
		exec(`INSERT INTO boards (uuid,model_uuid,board_number) VALUES (?,?,?)`, b[0], b[1], b[2])
	}
	if err := w.Close(); err != nil {
		t.Fatal(err)
	}
	db := Open(dbPath)
	if db == nil {
		t.Fatal("Open returned nil")
	}
	t.Cleanup(db.Close)
	return db
}

func TestMatchPath(t *testing.T) {
	db := pathTestDB(t)
	cases := []struct {
		path, model, board string
	}{
		// The file name spells the product; a word of it names the board.
		{"xzz/Computers/1 Laptop/Surface/surface pro 4/Schematic and boardview/surface pro4 Vertex U.pcb", "Surface Pro 4", "Vertex"},
		{"x/Surface/surface pro 4/Schematic and boardview/surface pro4 vertex-touch-DV.pcb", "Surface Pro 4", "Vertex"},
		// Only the folder names it.
		{"boards_stuff/surface pro 4 boardview/surface pro 4 boardview/Format.asc", "Surface Pro 4", ""},
		{"x/Surface/surface book 1/card/IO-R1.05.pcb", "Surface Book 1", ""},
		// "7+" is not "7", and the longer phrase wins.
		{"x/Surface/surface pro 7+/Schematic and boardview/surface pro7+ bayside_DV DV_LTE L.J-TS.pcb", "Surface Pro 7+", "Bayside"},
		{"x/Surface/surface pro 7/Schematic and boardview/surface Pro7 TS_Jalama DV2.0B(MCRB_PV).pcb", "Surface Pro 7", ""},
		{"x/Surface/surface laptop studio(1964)/Surface Laptop Studio(1964) boardview.pcb", "Surface Laptop Studio", ""},
		// Glued words, and words split by other scripts.
		{"x/Surface/surface laptop 5/surfacelaptop5 5k-indi_mb.301-Eng-0424-Basic.pcb", "Surface Laptop 5", "Indi"},
		{"x/Surface/surface laptop 3代Edan和Hook/Schematic and boardview/surface laptop3代 amd HOOK.pcb", "Surface Laptop 3", "Hook"},
		// The folder names two boards: the model is known, the board is not.
		{"x/Surface/surface laptop 3代Edan和Hook/Schematic and boardview/surface laptop3代 intel 5k-enh_mb.30-Eng.pcb", "Surface Laptop 3", ""},
		// An everyday word is a board name inside its model only.
		{"x/Surface/surface book 2/shield card/Shield TS_SIO.pcb", "Surface Book 2", "Shield"},
		{"x/NVIDIA/Shield TV/Shield TS_SIO.pcb", "", ""},
		// Not a Surface at all.
		{"xzz/Phones/iPhone/iPhone11/Diode value/iPhone 11-A surface.pcb", "", ""},
		{"x/Surface/surface pro 40/board.pcb", "", ""},

		// Brand-bound model names.
		{"xzz/Phones/Vivo/X Series/X60/Schematic and boardview/X60-ET3036AM PCB layer.pcb", "Vivo X60", ""},
		{"xzz/Computers/1 Laptop/Lenovo ThinkPad/X60/X60 schematic.pdf", "", ""},
		{"xzz/Phones/Vivo/S Series/S1/Diode value/S1 ET2025AM.pcb", "Vivo S1", ""},
		// A short name must begin its file or folder name.
		{"xzz/Phones/Vivo/X Series/X21S/X21S 1.0.pdf", "Vivo X21S", ""},
		{"xzz/Phones/Vivo/Other/board S1.pdf", "", ""},
		// The brand in the path decides between two A52s.
		{"xzz/Phones/OPPO/A Series/A52/Schematic and boardview/A52-2FA136 image.pdf", "OPPO A52", ""},
		{"phones/Samsung/A52/A52 schematic.pdf", "Galaxy A52", ""},
		{"phones/A52/A52 schematic.pdf", "", ""},
		{"phones/OPPO vs Samsung/A52 schematic.pdf", "", ""},
		// A name without a digit: not when a number follows, not mid-sentence.
		{"xzz/Phones/HONOR/honor Play Series/honor Play/honor Play-COR-AL00 PCB layer.pcb", "Honor Play", ""},
		{"xzz/Phones/HONOR/Playfreely 4X/Play 4X_(UL00) Unicom case set.pdf", "", ""},
		{"xzz/Phones/HONOR/honor 7/honor 7 unable to power on repair case.pdf", "", ""},
		{"xzz/Phones/HONOR/honor Power/Power-HN2XXXM image.pdf", "Honor Power", ""},
		// More name after a one-word name makes it another model.
		{"xzz/Phones/HONOR/honor Play Pro/honor Play Magic-COR PCB layer.pcb", "", ""},
		{"xzz/Phones/HONOR/x/honor Play PCB layer.pcb", "Honor Play", ""},
		// The folder decides when it names a model; the file name decides
		// between the models of a folder that names two, or where no folder
		// names one.
		{"xzz/Phones/Vivo/X Series/X60/S1 comparison.pdf", "Vivo X60", ""},
		{"xzz/Phones/Vivo/X60 X21S/X21S ET2025 PCB layer.pcb", "Vivo X21S", ""},
		{"xzz/Phones/Vivo/X60 X21S/ET2025 PCB layer.pcb", "Vivo X60", ""},
		{"xzz/Phones/Vivo/0 SCH/X21S schematic.pdf", "Vivo X21S", ""},
		// A name of several plain words may be followed by a revision.
		{"xzz/Phones/HONOR/x/Magic V Flip 1.0 PCB layer.pcb", "Honor Magic V Flip", ""},
		// Brand and model written together need nothing else.
		{"docs/Vivo X60 teardown.pdf", "Vivo X60", ""},
		// A model code is not read out of a longer one.
		{"xzz/Phones/Vivo/X Series/X60 Pro/X60Pro-ET3040 PCB layer.pcb", "", ""},
		{"xzz/Phones/Vivo/X Series/X60t/X60t schematic.pdf", "", ""},
	}
	for _, c := range cases {
		got := db.MatchPath(c.path)
		model, board := "", ""
		if got != nil {
			model = got.Model
			if got.Board != nil {
				board = got.Board.BoardNumber
			}
		}
		if model != c.model || board != c.board {
			t.Errorf("MatchPath(%q) = %q / %q, want %q / %q", c.path, model, board, c.model, c.board)
		}
	}
}

// A database with no path names behaves as before the rule existed.
func TestMatchPathInertWithoutRows(t *testing.T) {
	db := newTestDB(t)
	if got := db.MatchPath("x/Surface/surface pro 4/surface pro4 Vertex U.pcb"); got != nil {
		t.Fatalf("MatchPath on a database without path names = %+v, want nil", got)
	}
}

func TestMicrosoftPartNumbers(t *testing.T) {
	cases := map[string]string{
		"surface pro5 M1007506-015_A Physical scanning image.pdf": "M1007506",
		"M1098028-008.pdf":                  "M1098028",
		"surface Laptop1 M1029273.pcb":      "M1029273",
		"X948669-005_PV_ORIO_20JUL2016.pdf": "X948669-005",
		"M10075061.pdf":                     "",
		"MS-7A12 M1234 rev1.pdf":            "",
	}
	for name, want := range cases {
		got := ""
		for _, e := range ExtractBoardNumbers(name) {
			if e.ODM == "Microsoft" {
				got = e.Number
			}
		}
		if got != want {
			t.Errorf("ExtractBoardNumbers(%q) Microsoft number = %q, want %q", name, got, want)
		}
	}
}

func TestMSICodes(t *testing.T) {
	prefixed := map[string]string{
		"MS-7A21-1.1.pcb":                  "MS-7A21",
		"MS-16H81-20.pcb":                  "MS-16H81",
		"MS16F21 0C.pdf":                   "MS-16F21",
		"MS_17A31_0911_1730_5020_R162.pdf": "MS-17A31",
		"MSI_RTX_2060_2070_TU106_MS-V379_Rev_7.0_BoardView.cad": "MS-V379",
		"MSI zh77a-g41 CPU power supply chip.pdf":               "",
		"MS-DOS boot disk.pdf":                                  "",
		"MSATA1234 pinout.pdf":                                  "",
	}
	for name, want := range prefixed {
		got := ""
		for _, e := range ExtractBoardNumbers(name) {
			if e.ODM == "MSI" {
				got = e.Number
				break
			}
		}
		if got != want {
			t.Errorf("ExtractBoardNumbers(%q) MSI number = %q, want %q", name, got, want)
		}
	}
	bare := map[string]string{
		"7C95_0C.pcb":                "MS-7C95",
		"7529-1.3.cad":               "MS-7529",
		"7309v10.cad":                "MS-7309",
		"16371-01S.pcb":              "MS-16371",
		"163B1-01S-002.pcb":          "MS-163B1",
		"V379_70.pcb":                "MS-V379",
		"13511.pcb":                  "MS-13511",
		"9834-20- (521452) 1016.pdf": "MS-9834",
		"1080 Ti schematic.pdf":      "",
		"6800 XT.pdf":                "",
		"116JD1-0A.pcb":              "",
		"N0821-10.pdf":               "",
	}
	for name, want := range bare {
		if got := MSIBareCode(name); got != want {
			t.Errorf("MSIBareCode(%q) = %q, want %q", name, got, want)
		}
	}
}

func TestNumbersWithoutHyphen(t *testing.T) {
	cases := map[string]string{
		"LA7852PR10-0319.cad":            "LA-7852P",
		"LAC351P-R1A.BDV":                "LA-C351P",
		"LAD804PR10-0616A_DellRTE.pcb":   "LA-D804P",
		"Y520-15IKBA NSB192R10-1125.tvw": "NS-B192",
		"NSC227R01.tvw":                  "NS-C227",
		"LA-K371P r1.0.cad":              "LA-K371P",
		"LAPTOP 1234P notes.pdf":         "",
		"PLASMA1234P.pdf":                "",
	}
	for name, want := range cases {
		got := ""
		for _, e := range ExtractBoardNumbers(name) {
			if e.ODM == "Compal" || e.ODM == "LCFC" {
				got = e.Number
				break
			}
		}
		if got != want {
			t.Errorf("ExtractBoardNumbers(%q) = %q, want %q", name, got, want)
		}
	}
}
