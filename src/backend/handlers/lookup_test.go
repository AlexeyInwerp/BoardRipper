package handlers

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"boardripper/databank"
	"boardripper/lookup"
)

func newLookupHandler(t *testing.T) *LookupHandler {
	t.Helper()
	db, err := databank.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })
	for _, f := range []databank.FileRecord{
		{Path: "mac/820-02016.bvr", Filename: "820-02016.bvr", Extension: ".bvr", FileType: "board", Size: 10, BoardNumber: "820-02016", Manufacturer: "Apple"},
		{Path: "mac/820-02016_V1.0.bvr", Filename: "820-02016_V1.0.bvr", Extension: ".bvr", FileType: "board", Size: 11, BoardNumber: "820-02016", Manufacturer: "Apple"},
	} {
		if _, err := db.InsertFile(&f); err != nil {
			t.Fatal(err)
		}
	}
	return NewLookupHandler(&lookup.Service{DB: db})
}

func TestLookupNeedsAQuery(t *testing.T) {
	h := newLookupHandler(t)
	rec := httptest.NewRecorder()
	h.Lookup(rec, httptest.NewRequest(http.MethodGet, "/api/lookup", nil))
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("status = %d", rec.Code)
	}
	var body map[string]string
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil || body["error"] == "" {
		t.Errorf("body = %s", rec.Body.String())
	}
}

func TestLookupAnswer(t *testing.T) {
	h := newLookupHandler(t)
	rec := httptest.NewRecorder()
	h.Lookup(rec, httptest.NewRequest(http.MethodGet, "/api/lookup?board=820-02016-a&limit=1", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d: %s", rec.Code, rec.Body.String())
	}
	var res struct {
		Query  map[string]string `json:"query"`
		Direct *struct {
			File struct {
				ID       int64  `json:"id"`
				Filename string `json:"filename"`
				OpenURL  string `json:"open_url"`
			} `json:"file"`
			Of int `json:"of"`
		} `json:"direct"`
		Boards []struct {
			BoardNumber string            `json:"board_number"`
			Match       string            `json:"match"`
			InRef       bool              `json:"in_reference_db"`
			Files       []json.RawMessage `json:"files"`
			FileCount   int               `json:"file_count"`
			Pdfs        []json.RawMessage `json:"pdfs"`
			OpenURL     string            `json:"open_url"`
		} `json:"boards"`
		Files []json.RawMessage `json:"files"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &res); err != nil {
		t.Fatal(err)
	}
	if res.Query["board"] != "820-02016-a" {
		t.Errorf("query = %v", res.Query)
	}
	if res.Direct == nil || res.Direct.File.Filename != "820-02016.bvr" || res.Direct.Of != 2 || res.Direct.File.OpenURL == "" {
		t.Errorf("direct = %+v", res.Direct)
	}
	if len(res.Boards) != 1 {
		t.Fatalf("boards = %d", len(res.Boards))
	}
	b := res.Boards[0]
	if b.BoardNumber != "820-02016" || b.Match != lookup.MatchBoardNumber || b.InRef || b.OpenURL != "/?board=820-02016" {
		t.Errorf("board = %+v", b)
	}
	// limit=1 cuts the list, not the count.
	if len(b.Files) != 1 || b.FileCount != 2 {
		t.Errorf("files = %d, file_count = %d", len(b.Files), b.FileCount)
	}
	if b.Pdfs == nil || res.Files == nil {
		t.Error("empty lists must be [] in JSON")
	}
}
