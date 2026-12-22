package licensing

import (
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestFeatureForPathMapsProtectedAPI(t *testing.T) {
	cases := map[string]string{
		"/api/mcp/bridge": FeatureMCP,
		"/api/agents": FeatureMCP,
		"/api/worklists/123": FeatureWorklists,
		"/api/pdfindex/stats": FeaturePDFViewer,
		"/api/boards/resolve": FeatureBoardViewer,
		"/api/databank/search": FeatureDatabank,
		"/api/files/a.brd": FeatureDatabank,
		"/api/upload": FeatureDatabank,
		"/api/assistant/chat": FeatureSchematicAI,
		"/api/health": "",
		"/": "",
	}
	for path, want := range cases {
		if got := FeatureForPath(path); got != want { t.Errorf("FeatureForPath(%q)=%q, want %q", path, got, want) }
	}
}

func TestFeatureGateMiddlewareAllowsGrantedAndDeniesMissing(t *testing.T) {
	next := http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(http.StatusNoContent) })
	h := FeatureGateMiddleware(`["board_viewer","databank"]`, next)
	allowed := httptest.NewRecorder()
	h.ServeHTTP(allowed, httptest.NewRequest(http.MethodGet, "/api/databank/files", nil))
	if allowed.Code != http.StatusNoContent { t.Fatalf("granted feature status=%d", allowed.Code) }
	denied := httptest.NewRecorder()
	h.ServeHTTP(denied, httptest.NewRequest(http.MethodGet, "/api/mcp", nil))
	if denied.Code != http.StatusForbidden { t.Fatalf("missing feature status=%d, want 403", denied.Code) }
}

func TestFeatureGateMiddlewareFailsClosedOnInvalidConfiguration(t *testing.T) {
	next := http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(http.StatusNoContent) })
	h := FeatureGateMiddleware("not-json", next)
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/worklists", nil))
	if rec.Code != http.StatusForbidden { t.Fatalf("invalid config status=%d, want 403", rec.Code) }
}
