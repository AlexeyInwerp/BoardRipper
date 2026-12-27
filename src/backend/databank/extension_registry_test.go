package databank

import (
	"testing"
)

func TestNormalizeFileExtension(t *testing.T) {
	for _, tc := range []struct{ input, want string }{
		{"BIN", ".bin"}, {".JPG", ".jpg"}, {"kicad_pcb", ".kicad_pcb"},
	} {
		got, err := NormalizeFileExtension(tc.input)
		if err != nil || got != tc.want { t.Fatalf("NormalizeFileExtension(%q) = %q, %v; want %q", tc.input, got, err, tc.want) }
	}
	for _, input := range []string{"", ".", "..", ".exe", ".svg", ".bad/ext", ".toolongextensionname"} {
		if _, err := NormalizeFileExtension(input); err == nil { t.Errorf("NormalizeFileExtension(%q) should reject input", input) }
	}
}

func TestValidateFileExtensions(t *testing.T) {
	items, err := validateFileExtensions([]FileExtension{
		{Extension: "BIN", FileType: "bios", Enabled: true},
		{Extension: ".png", FileType: "image", Enabled: true},
	})
	if err != nil { t.Fatal(err) }
	if items[0].Extension != ".bin" || !items[0].ReadOnly { t.Fatalf("BIOS extension not normalized/read-only: %+v", items[0]) }
	if !items[1].ReadOnly { t.Fatalf("image extension must be read-only: %+v", items[1]) }
	if _, err := validateFileExtensions([]FileExtension{{Extension: ".bin", FileType: "bios"}, {Extension: "BIN", FileType: "bios"}}); err == nil { t.Fatal("duplicate extensions should be rejected") }
	if _, err := validateFileExtensions([]FileExtension{{Extension: ".bin", FileType: "unknown"}}); err == nil { t.Fatal("unknown file types should be rejected") }
}

func TestFileExtensionRegistryPersists(t *testing.T) {
	dir := t.TempDir()
	db, err := Open(dir)
	if err != nil { t.Fatal(err) }
	first, err := db.FileExtensionRegistry()
	if err != nil { t.Fatal(err) }
	if len(first) == 0 { t.Fatal("default registry is empty") }
	custom := append(first, FileExtension{Extension: ".testboard", FileType: "board", Enabled: true})
	if err := db.SaveFileExtensionRegistry(custom); err != nil { t.Fatal(err) }
	if err := db.Close(); err != nil { t.Fatal(err) }

	db2, err := Open(dir)
	if err != nil { t.Fatal(err) }
	defer db2.Close()
	got, err := db2.FileExtensionRegistry()
	if err != nil { t.Fatal(err) }
	found := false
	for _, item := range got { if item.Extension == ".testboard" && item.Enabled { found = true } }
	if !found { t.Fatal("custom extension was not persisted across database reopen") }
}

func TestFileTypeFromRegistry(t *testing.T) {
	items := []FileExtension{{Extension: ".bin", FileType: "bios", Enabled: true}, {Extension: ".rom", FileType: "bios", Enabled: false}}
	if got := FileTypeFromRegistry("backup.BIN", items); got != "bios" { t.Fatalf("got %q", got) }
	if got := FileTypeFromRegistry("backup.rom", items); got != "" { t.Fatalf("disabled extension returned %q", got) }
}
