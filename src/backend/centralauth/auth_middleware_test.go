package centralauth

import (
	"net/http"
	"net/http/httptest"
	"testing"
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
			resource, permission, ok := vaultACLRequest(r)
			if ok != tt.wantOK || resource != tt.wantResource || permission != tt.wantPermission {
				t.Fatalf("vaultACLRequest() = (%q, %q, %v), want (%q, %q, %v)",
					resource, permission, ok, tt.wantResource, tt.wantPermission, tt.wantOK)
			}
		})
	}
}
