package centralauth

import (
	"net/http"
	"net/http/httptest"
	"testing"
	"strings"
)

func TestVaultACLRequest(t *testing.T) {
	tests := []struct {
		name, method, path, query, wantResource, wantPermission string
		wantOK bool
	}{
		{"library listing", http.MethodGet, "/api/files", "", "*", "read", true},
		{"nested file preview", http.MethodGet, "/api/files/path/Apple/820-0001/board.brd", "", "Apple/820-0001/board.brd", "read", true},
		{"direct file download", http.MethodGet, "/api/files/board.brd", "download=1", "board.brd", "download", true},
		{"upload target", http.MethodPost, "/api/upload", "", "incoming", "upload", true},
		{"unrelated API", http.MethodGet, "/api/databank/files", "", "", "", false},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			r := httptest.NewRequest(tt.method, tt.path+"?"+tt.query, nil)
			targets, ok := vaultACLRequests(r)
			resource, permission := "", ""
			if len(targets) == 1 { resource, permission = targets[0].resource, targets[0].permission }
			if ok != tt.wantOK || resource != tt.wantResource || permission != tt.wantPermission {
				t.Fatalf("vaultACLRequest() = (%q, %q, %v), want (%q, %q, %v)",
					resource, permission, ok, tt.wantResource, tt.wantPermission, tt.wantOK)
			}
		})
	}
}

func TestVaultFolderRenameChecksBothPaths(t *testing.T) {
	r := httptest.NewRequest(http.MethodPatch, "/api/vault/folders", strings.NewReader(`{"path":"Apple/old","new_path":"Apple/new"}`))
	targets, ok := vaultACLRequests(r)
	if !ok || len(targets) != 2 {
		t.Fatalf("folder rename ACL targets = %#v, %v; want source and destination", targets, ok)
	}
	if targets[0].resource != "Apple/old" || targets[1].resource != "Apple/new" {
		t.Fatalf("folder rename ACL paths = %#v", targets)
	}
	if r.Body == nil { t.Fatal("request body must be restored for downstream folder handler") }
}
