package databank

import (
	"encoding/json"
	"fmt"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
)

const extensionRegistryConfigKey = "file_extension_registry_v1"

var extensionPattern = regexp.MustCompile(`^\.[a-z0-9][a-z0-9._-]{0,15}$`)

// FileExtension describes a server-approved library file extension.
// BIOS entries are always read-only; this registry never enables execution
// or firmware flashing.
type FileExtension struct {
	Extension string `json:"extension"`
	FileType  string `json:"file_type"`
	Enabled   bool   `json:"enabled"`
	ReadOnly  bool   `json:"read_only"`
}

type extensionRegistryDocument struct {
	Version    int             `json:"version"`
	Extensions []FileExtension `json:"extensions"`
}

func defaultFileExtensions() []FileExtension {
	out := make([]FileExtension, 0, len(boardExtensions)+len(pdfExtensions)+11)
	for ext := range boardExtensions {
		out = append(out, FileExtension{Extension: ext, FileType: "board", Enabled: true})
	}
	for ext := range pdfExtensions {
		out = append(out, FileExtension{Extension: ext, FileType: "pdf", Enabled: true, ReadOnly: true})
	}
	for _, ext := range []string{".bin", ".rom", ".fd", ".cap", ".bios"} {
		out = append(out, FileExtension{Extension: ext, FileType: "bios", Enabled: true, ReadOnly: true})
	}
	for _, ext := range []string{".png", ".jpg", ".jpeg", ".webp", ".bmp", ".gif"} {
		out = append(out, FileExtension{Extension: ext, FileType: "image", Enabled: true, ReadOnly: true})
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Extension < out[j].Extension })
	return out
}

// NormalizeFileExtension validates and canonicalizes an extension.
func NormalizeFileExtension(ext string) (string, error) {
	ext = strings.ToLower(strings.TrimSpace(ext))
	if !strings.HasPrefix(ext, ".") {
		ext = "." + ext
	}
	if !extensionPattern.MatchString(ext) {
		return "", fmt.Errorf("invalid file extension")
	}
	switch ext {
	case ".exe", ".dll", ".com", ".msi", ".bat", ".cmd", ".ps1", ".vbs", ".js", ".jse", ".wsf", ".scr", ".sh", ".php", ".html", ".htm", ".svg":
		return "", fmt.Errorf("active or executable file extensions are not permitted")
	}
	return ext, nil
}

func validateFileExtensions(items []FileExtension) ([]FileExtension, error) {
	if len(items) == 0 || len(items) > 256 {
		return nil, fmt.Errorf("extension registry must contain between 1 and 256 entries")
	}
	seen := make(map[string]bool, len(items))
	out := make([]FileExtension, 0, len(items))
	for _, item := range items {
		ext, err := NormalizeFileExtension(item.Extension)
		if err != nil {
			return nil, fmt.Errorf("%s: %w", item.Extension, err)
		}
		if seen[ext] {
			return nil, fmt.Errorf("duplicate extension: %s", ext)
		}
		seen[ext] = true
		item.Extension = ext
		item.FileType = strings.ToLower(strings.TrimSpace(item.FileType))
		switch item.FileType {
		case "board", "pdf", "bios", "image":
		default:
			return nil, fmt.Errorf("unsupported file type for %s", ext)
		}
		if item.FileType == "bios" || item.FileType == "pdf" || item.FileType == "image" {
			item.ReadOnly = true
		}
		out = append(out, item)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Extension < out[j].Extension })
	return out, nil
}

// FileExtensionRegistry returns the persisted registry, initializing it from
// safe built-in defaults on first use. Invalid persisted JSON fails closed.
func (db *DB) FileExtensionRegistry() ([]FileExtension, error) {
	raw, err := db.GetConfig(extensionRegistryConfigKey)
	if err != nil { return nil, err }
	if raw == "" {
		defaults := defaultFileExtensions()
		if err := db.SaveFileExtensionRegistry(defaults); err != nil { return nil, err }
		return defaults, nil
	}
	var doc extensionRegistryDocument
	if err := json.Unmarshal([]byte(raw), &doc); err != nil {
		return nil, fmt.Errorf("decode persisted extension registry: %w", err)
	}
	if doc.Version != 1 { return nil, fmt.Errorf("unsupported extension registry version %d", doc.Version) }
	return validateFileExtensions(doc.Extensions)
}

// SaveFileExtensionRegistry validates and persists the complete registry.
func (db *DB) SaveFileExtensionRegistry(items []FileExtension) error {
	validated, err := validateFileExtensions(items)
	if err != nil { return err }
	raw, err := json.Marshal(extensionRegistryDocument{Version: 1, Extensions: validated})
	if err != nil { return err }
	return db.SetConfig(extensionRegistryConfigKey, string(raw))
}

// FileTypeFromRegistry returns the enabled file type for a filename.
func FileTypeFromRegistry(name string, items []FileExtension) string {
	ext := strings.ToLower(filepath.Ext(name))
	for _, item := range items {
		if item.Extension == ext && item.Enabled { return item.FileType }
	}
	return ""
}
