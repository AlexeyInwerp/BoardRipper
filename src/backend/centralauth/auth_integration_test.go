package centralauth

import (
	"context"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"
	"time"
)

func TestCentralMiddlewareRequiresSessionAndProtectsDelete(t *testing.T) {
	store, err := Open(filepath.Join(t.TempDir(), "central"))
	if err != nil { t.Fatal(err) }
	defer store.Close()

	ctx := context.Background()
	accounts := []AccountInput{
		{Username: "rootadmin", Password: "a-very-long-test-password-1", Role: RoleSuperAdmin},
		{Username: "repairuser", Password: "a-very-long-test-password-2", Role: RoleUser},
	}
	if err := store.bootstrap(ctx, "bootstrap-secret", "bootstrap-secret", accounts, nil); err != nil {
		t.Fatalf("bootstrap: %v", err)
	}
	// Library file APIs are gated by the databank product entitlement. Keep this
	// middleware test representative of an activated Central Server deployment.
	if _, err := store.db.ExecContext(ctx, `INSERT INTO central_entitlement(id,license_id,plan,device_fingerprint,features,expires_at,verified_at) VALUES(1,?,?,?,?,?,?)`, "test-license", "enterprise", "test-device", `["databank"]`, time.Now().UTC().Add(24*time.Hour).Unix(), time.Now().UTC().Format(time.RFC3339Nano)); err != nil {
		t.Fatalf("seed test entitlement: %v", err)
	}
	userToken, _, err := store.Login(ctx, "repairuser", accounts[1].Password)
	if err != nil { t.Fatalf("user login: %v", err) }
	adminToken, _, err := store.Login(ctx, "rootadmin", accounts[0].Password)
	if err != nil { t.Fatalf("admin login: %v", err) }

	next := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusNoContent)
	})
	handler := NewHandler(store, "bootstrap-secret").Middleware(next)

	request := func(method, path, token string) int {
		t.Helper()
		req := httptest.NewRequest(method, path, nil)
		if token != "" { req.Header.Set("Authorization", "Bearer "+token) }
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, req)
		return rec.Code
	}

	if got := request(http.MethodGet, "/api/files/path/Apple/board.brd", ""); got != http.StatusUnauthorized {
		t.Fatalf("unauthenticated library read = %d, want 401", got)
	}
	if got := request(http.MethodGet, "/api/files/path/Apple/board.brd", userToken); got != http.StatusNoContent {
		t.Fatalf("authenticated library read = %d, want 204", got)
	}
	if got := request(http.MethodDelete, "/api/files/path/Apple/board.brd", userToken); got != http.StatusForbidden {
		t.Fatalf("regular-user delete = %d, want 403", got)
	}
	if got := request(http.MethodDelete, "/api/files/path/Apple/board.brd", adminToken); got != http.StatusNoContent {
		t.Fatalf("Super Admin delete = %d, want 204", got)
	}
	if err := store.Logout(ctx, userToken); err != nil { t.Fatal(err) }
	if got := request(http.MethodGet, "/api/files/path/Apple/board.brd", userToken); got != http.StatusUnauthorized {
		t.Fatalf("revoked session read = %d, want 401", got)
	}
}

func TestCentralMiddlewareFailsClosedForUnmappedAPI(t *testing.T) {
	store, err := Open(filepath.Join(t.TempDir(), "central"))
	if err != nil { t.Fatal(err) }
	defer store.Close()
	ctx := context.Background()
	accounts := []AccountInput{
		{Username: "rootadmin", Password: "a-very-long-test-password-1", Role: RoleSuperAdmin},
		{Username: "repairuser", Password: "a-very-long-test-password-2", Role: RoleUser},
	}
	if err := store.bootstrap(ctx, "bootstrap-secret", "bootstrap-secret", accounts, nil); err != nil { t.Fatal(err) }
	token, _, err := store.Login(ctx, "repairuser", accounts[1].Password)
	if err != nil { t.Fatal(err) }
	handler := NewHandler(store, "bootstrap-secret").Middleware(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusNoContent)
	}))
	req := httptest.NewRequest(http.MethodGet, "/api/not-yet-authorized", nil)
	req.Header.Set("Authorization", "Bearer "+token)
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)
	if rec.Code != http.StatusForbidden { t.Fatalf("unmapped API = %d, want 403", rec.Code) }
}
