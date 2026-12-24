package databank

import (
	"os"
	"path/filepath"
	"testing"
)

func TestScannerIndexesEnabledBIOSAndImageExtensions(t *testing.T) {
	root := t.TempDir()
	db, err := Open(t.TempDir())
	if err != nil { t.Fatal(err) }
	defer db.Close()

	for name, data := range map[string]string{"firmware.bin":"bios", "board-photo.png":"image"} {
		if err := os.WriteFile(filepath.Join(root, name), []byte(data), 0600); err != nil { t.Fatal(err) }
	}
	scanner := NewScanner(db, t.TempDir(), root)
	status := scanner.Scan()
	if status.Errors != 0 { t.Fatalf("scan errors: %+v", status) }
	for name, want := range map[string]string{"firmware.bin":"bios", "board-photo.png":"image"} {
		rec, err := db.GetFileByPath(name)
		if err != nil { t.Fatalf("lookup %s: %v", name, err) }
		if rec == nil || rec.FileType != want { t.Fatalf("%s indexed as %+v; want type %s", name, rec, want) }
	}
}

func TestScannerIndexFileHonorsDisabledExtension(t *testing.T) {
	root := t.TempDir()
	db, err := Open(t.TempDir())
	if err != nil { t.Fatal(err) }
	defer db.Close()
	path := filepath.Join(root, "hidden.bin")
	if err := os.WriteFile(path, []byte("bios"), 0600); err != nil { t.Fatal(err) }

	items, err := db.FileExtensionRegistry()
	if err != nil { t.Fatal(err) }
	for i := range items {
		if items[i].Extension == ".bin" { items[i].Enabled = false }
	}
	if err := db.SaveFileExtensionRegistry(items); err != nil { t.Fatal(err) }

	scanner := NewScanner(db, t.TempDir(), root)
	if _, err := scanner.IndexFile("hidden.bin", nil); err == nil {
		t.Fatal("disabled extension should not be indexed")
	}
}

func TestScannerBrowseUsesRegistryFileTypes(t *testing.T) {
	root := t.TempDir()
	db, err := Open(t.TempDir())
	if err != nil { t.Fatal(err) }
	defer db.Close()
	if err := os.WriteFile(filepath.Join(root, "dump.rom"), []byte("bios"), 0600); err != nil { t.Fatal(err) }
	scanner := NewScanner(db, t.TempDir(), root)
	result, err := scanner.BrowseDir("")
	if err != nil { t.Fatal(err) }
	if len(result.Entries) != 1 || result.Entries[0].FileType != "bios" {
		t.Fatalf("unexpected browse result: %+v", result.Entries)
	}
}
