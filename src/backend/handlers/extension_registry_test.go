package handlers

import (
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"

	"boardripper/databank"
)

func TestRegistryPolicyServesImageWithSafeMIME(t *testing.T) {
	root := t.TempDir()
	h := NewFileHandler(root, func() string { return root }, nil, nil)
	h.SetExtensionRegistry(func() []databank.FileExtension {
		return []databank.FileExtension{{Extension: ".png", FileType: "image", Enabled: true, ReadOnly: true}}
	})
	if err := os.WriteFile(filepath.Join(root, "board-photo.png"), []byte("png-data"), 0600); err != nil { t.Fatal(err) }
	req := httptest.NewRequest("GET", "/api/files/path/board-photo.png", nil)
	req.SetPathValue("path", "board-photo.png")
	rec := httptest.NewRecorder()
	h.GetByPath(rec, req)
	if rec.Code != 200 { t.Fatalf("expected 200, got %d: %s", rec.Code, rec.Body.String()) }
	if got := rec.Header().Get("Content-Type"); got != "image/png" { t.Fatalf("expected image/png, got %q", got) }
	if got := rec.Header().Get("X-Content-Type-Options"); got != "nosniff" { t.Fatalf("expected nosniff, got %q", got) }
}

func TestRegistryPolicyRejectsDisabledExtension(t *testing.T) {
	root := t.TempDir()
	h := NewFileHandler(root, func() string { return root }, nil, nil)
	h.SetExtensionRegistry(func() []databank.FileExtension {
		return []databank.FileExtension{{Extension: ".png", FileType: "image", Enabled: false, ReadOnly: true}}
	})
	if err := os.WriteFile(filepath.Join(root, "hidden.png"), []byte("png-data"), 0600); err != nil { t.Fatal(err) }
	req := httptest.NewRequest("GET", "/api/files/path/hidden.png", nil)
	req.SetPathValue("path", "hidden.png")
	rec := httptest.NewRecorder()
	h.GetByPath(rec, req)
	if rec.Code != 404 { t.Fatalf("expected 404, got %d", rec.Code) }
}

func TestRegistryPolicyProtectsBIOSFromDelete(t *testing.T) {
	root := t.TempDir()
	h := NewFileHandler(root, func() string { return root }, nil, nil)
	h.SetExtensionRegistry(func() []databank.FileExtension {
		return []databank.FileExtension{{Extension: ".bin", FileType: "bios", Enabled: true, ReadOnly: true}}
	})
	p := filepath.Join(root, "firmware.bin")
	if err := os.WriteFile(p, []byte("bios"), 0600); err != nil { t.Fatal(err) }
	req := httptest.NewRequest("DELETE", "/api/files/firmware.bin", nil)
	req.SetPathValue("name", "firmware.bin")
	rec := httptest.NewRecorder()
	h.Delete(rec, req)
	if rec.Code != 403 { t.Fatalf("expected 403, got %d: %s", rec.Code, rec.Body.String()) }
	if _, err := os.Stat(p); err != nil { t.Fatalf("BIOS file was changed or removed: %v", err) }
}
