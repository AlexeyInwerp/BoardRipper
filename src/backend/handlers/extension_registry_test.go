package handlers

import (
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"

	"boardripper/databank"
)

func testRegistry() []databank.FileExtension {
	return []databank.FileExtension{
		{Extension: ".brd", FileType: "board", Enabled: true},
		{Extension: ".pdf", FileType: "pdf", Enabled: true, ReadOnly: true},
		{Extension: ".bin", FileType: "bios", Enabled: true, ReadOnly: true},
		{Extension: ".png", FileType: "image", Enabled: true, ReadOnly: true},
	}
}

func testFileHandler(t *testing.T) (*FileHandler, string) {
	t.Helper()
	root := t.TempDir()
	h := NewFileHandler(root, func() string { return root }, nil, nil)
	h.SetExtensionRegistry(testRegistry)
	return h, root
}

func TestDeleteRejectsReadOnlyBIOS(t *testing.T) {
	h, root := testFileHandler(t)
	p := filepath.Join(root, "board.bin")
	if err := os.WriteFile(p, []byte("bios"), 0600); err != nil { t.Fatal(err) }
	req := httptest.NewRequest("DELETE", "/api/files/board.bin", nil)
	req.SetPathValue("name", "board.bin")
	rec := httptest.NewRecorder()
	h.Delete(rec, req)
	if rec.Code != 403 { t.Fatalf("expected 403, got %d: %s", rec.Code, rec.Body.String()) }
	if _, err := os.Stat(p); err != nil { t.Fatalf("BIOS file was changed or removed: %v", err) }
}

func TestGetByPathServesImageWithSafeMIME(t *testing.T) {
	h, root := testFileHandler(t)
	if err := os.WriteFile(filepath.Join(root, "photo.png"), []byte("png-data"), 0600); err != nil { t.Fatal(err) }
	req := httptest.NewRequest("GET", "/api/files/path/photo.png", nil)
	req.SetPathValue("path", "photo.png")
	rec := httptest.NewRecorder()
	h.GetByPath(rec, req)
	if rec.Code != 200 { t.Fatalf("expected 200, got %d: %s", rec.Code, rec.Body.String()) }
	if got := rec.Header().Get("Content-Type"); got != "image/png" { t.Fatalf("expected image/png, got %q", got) }
	if got := rec.Header().Get("X-Content-Type-Options"); got != "nosniff" { t.Fatalf("expected nosniff, got %q", got) }
}

func TestGetByPathRejectsDisabledExtension(t *testing.T) {
	h, root := testFileHandler(t)
	if err := os.WriteFile(filepath.Join(root, "hidden.png"), []byte("png-data"), 0600); err != nil { t.Fatal(err) }
	h.SetExtensionRegistry(func() []databank.FileExtension {
		return []databank.FileExtension{{Extension: ".png", FileType: "image", Enabled: false, ReadOnly: true}}
	})
	req := httptest.NewRequest("GET", "/api/files/path/hidden.png", nil)
	req.SetPathValue("path", "hidden.png")
	rec := httptest.NewRecorder()
	h.GetByPath(rec, req)
	if rec.Code != 404 { t.Fatalf("expected 404, got %d", rec.Code) }
}

func TestLegacyBoardAndPDFStillServed(t *testing.T) {
	h, root := testFileHandler(t)
	for name, want := range map[string]string{"board.brd":"text/plain; charset=utf-8", "manual.pdf":"application/pdf"} {
		if err := os.WriteFile(filepath.Join(root, name), []byte("fixture"), 0600); err != nil { t.Fatal(err) }
		req := httptest.NewRequest("GET", "/api/files/path/"+name, nil)
		req.SetPathValue("path", name)
		rec := httptest.NewRecorder()
		h.GetByPath(rec, req)
		if rec.Code != 200 { t.Fatalf("%s: expected 200, got %d", name, rec.Code) }
		if got := rec.Header().Get("Content-Type"); got != want { t.Fatalf("%s: expected %q, got %q", name, want, got) }
	}
}
