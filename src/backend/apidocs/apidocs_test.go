package apidocs

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestIndex(t *testing.T) {
	rec := httptest.NewRecorder()
	Index("v9.9.9")(rec, httptest.NewRequest(http.MethodGet, "/api", nil))
	if rec.Code != 200 || !strings.HasPrefix(rec.Header().Get("Content-Type"), "application/json") {
		t.Fatalf("status %d, type %q", rec.Code, rec.Header().Get("Content-Type"))
	}
	var body struct {
		Name      string     `json:"name"`
		Version   string     `json:"version"`
		Docs      string     `json:"docs"`
		Features  []string   `json:"features"`
		Endpoints []Endpoint `json:"endpoints"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	if body.Name != "BoardRipper" || body.Version != "v9.9.9" || body.Docs != "/api/docs" {
		t.Errorf("index = %+v", body)
	}
	if len(body.Features) != len(Features) || len(body.Endpoints) != len(Endpoints) {
		t.Errorf("features %d, endpoints %d", len(body.Features), len(body.Endpoints))
	}
}

func TestDocs(t *testing.T) {
	rec := httptest.NewRecorder()
	Docs(rec, httptest.NewRequest(http.MethodGet, "/api/docs", nil))
	if rec.Code != 200 || !strings.HasPrefix(rec.Header().Get("Content-Type"), "text/markdown") {
		t.Fatalf("status %d, type %q", rec.Code, rec.Header().Get("Content-Type"))
	}
	if !strings.HasPrefix(rec.Body.String(), "# BoardRipper integration API") {
		t.Errorf("unexpected start: %q", rec.Body.String()[:40])
	}
}

// The index and the text are two views of one surface: whatever the index
// lists has to be described, or a caller reading only one of them is misled.
func TestIndexAndTextAgree(t *testing.T) {
	text := string(Markdown())
	for _, f := range Features {
		if !strings.Contains(text, "`"+f+"`") {
			t.Errorf("feature %q is in the index but not described in API.md", f)
		}
	}
	for _, e := range Endpoints {
		path, _, _ := strings.Cut(e.Path, "?")
		// "{id}" and "{path}" are written with their own placeholders in the text.
		path, _, _ = strings.Cut(path, "{")
		if !strings.Contains(text, path) {
			t.Errorf("endpoint %s %s is in the index but not described in API.md", e.Method, e.Path)
		}
	}
}
