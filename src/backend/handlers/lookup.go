package handlers

import (
	"encoding/json"
	"net/http"
	"strconv"
	"strings"

	"boardripper/lookup"
)

// LookupHandler serves the board lookup: which board a board number, a
// library folder or model data means, and which library files show it.
// Described for outside callers in apidocs/API.md (GET /api/docs).
type LookupHandler struct {
	svc *lookup.Service
}

func NewLookupHandler(svc *lookup.Service) *LookupHandler {
	return &LookupHandler{svc: svc}
}

// Lookup handles GET /api/lookup?board=<key> and GET /api/lookup?q=<text>[&brand=<brand>][&limit=<n>].
func (h *LookupHandler) Lookup(w http.ResponseWriter, r *http.Request) {
	p := r.URL.Query()
	q := lookup.Query{
		Board: strings.TrimSpace(p.Get("board")),
		Q:     strings.TrimSpace(p.Get("q")),
		Brand: strings.TrimSpace(p.Get("brand")),
	}
	w.Header().Set("Content-Type", "application/json")
	enc := json.NewEncoder(w)
	enc.SetEscapeHTML(false) // file names and messages are data, not HTML
	if q.Board == "" && q.Q == "" {
		w.WriteHeader(http.StatusBadRequest)
		enc.Encode(map[string]string{"error": "give board=<board number or library folder> or q=<model data or any text>"})
		return
	}
	if n, err := strconv.Atoi(p.Get("limit")); err == nil {
		q.Limit = n
	}
	res, err := h.svc.Lookup(r.Context(), q)
	if err != nil {
		w.WriteHeader(http.StatusInternalServerError)
		enc.Encode(map[string]string{"error": err.Error()})
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	enc.Encode(res)
}
