// Package apidocs serves the description of BoardRipper's integration API —
// the part of /api another program is meant to use: links, the board lookup,
// the reference database, library files, worklists.
//
// The description lives in API.md beside this file and is compiled into the
// binary, so a running server always describes itself: someone wiring a
// ticket system to BoardRipper needs its address and nothing from this
// repository. Change an endpoint listed here → change API.md and, when it is
// something a caller has to test for, the Features list.
package apidocs

import (
	_ "embed"
	"encoding/json"
	"net/http"
)

//go:embed API.md
var markdown []byte

// Features names what this server can do, for callers to test instead of
// comparing versions. Add, never rename.
var Features = []string{
	"link.board", "link.file", "link.net", "link.part", "link.pin", "link.side",
	"link.q", "link.first-file",
	"lookup",
	"boards.resolve", "boards.hierarchy",
	"files",
	"worklists",
}

// Endpoint is one line of the machine-readable index.
type Endpoint struct {
	Method  string `json:"method"`
	Path    string `json:"path"`
	Summary string `json:"summary"`
}

// Endpoints is the integration surface. The full parameter and answer
// description is API.md.
var Endpoints = []Endpoint{
	{"GET", "/api", "this index"},
	{"GET", "/api/docs", "the integration API described in full (Markdown)"},
	{"GET", "/api/health", `{"status":"ok"} once the server is up`},
	{"GET", "/api/lookup?board=<key>", "one board by number, alias, model code or library folder, with its files"},
	{"GET", "/api/lookup?q=<text>&brand=<brand>", "boards and files for model data or any text"},
	{"GET", "/api/boards/resolve?q=<text>", "board numbers in a string, resolved against the reference database"},
	{"GET", "/api/boards/hierarchy", "the reference database: brand → family → model → board"},
	{"GET", "/api/databank/files/{id}", "one library file with its schematic links"},
	{"GET", "/api/databank/files?ids=<id,id>", "library files by id"},
	{"GET", "/api/files/path/{path}", "a library file's bytes"},
	{"GET", "/api/worklists?since=<ms>", "worklists changed since a time"},
	{"GET", "/api/worklists/{id}", "one worklist"},
	{"PUT", "/api/worklists/{id}", "store a worklist (send the rev you read; 409 returns the newer copy)"},
}

// Links are the address forms that open a board in the user's browser.
var Links = map[string]string{
	"board":  "/?board={board number}",
	"search": "/?q={model data}&brand={brand}",
	"file":   "/?file={library file id}",
	"extras": "&net={net}&part={part}&pin={pin}&side=top|bottom",
}

// index is the answer of GET /api, in reading order.
type index struct {
	Name      string            `json:"name"`
	Version   string            `json:"version"`
	Docs      string            `json:"docs"`
	Features  []string          `json:"features"`
	Links     map[string]string `json:"links"`
	Endpoints []Endpoint        `json:"endpoints"`
}

// Index answers GET /api with the version, the features and the endpoint list.
func Index(version string) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.Header().Set("Cache-Control", "no-store")
		enc := json.NewEncoder(w)
		enc.SetEscapeHTML(false) // "<key>" in a path, not "\u003ckey\u003e"
		enc.SetIndent("", "  ")
		enc.Encode(index{
			Name: "BoardRipper", Version: version, Docs: "/api/docs",
			Features: Features, Links: Links, Endpoints: Endpoints,
		})
	}
}

// Docs answers GET /api/docs with API.md.
func Docs(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "text/markdown; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.Write(markdown)
}

// Markdown returns the description, for tests.
func Markdown() []byte { return markdown }
