package licensing

import (
	"encoding/json"
	"net/http"
	"strings"
)

// FeatureForPath maps backend API families to the entitlement required to
// invoke them. Static frontend assets and health checks are intentionally
// un-gated so users can reach the activation UI and diagnostics.
func FeatureForPath(path string) string {
	switch {
	case path == "/api/mcp" || strings.HasPrefix(path, "/api/mcp/") ||
		path == "/api/agents" || strings.HasPrefix(path, "/api/agents/"):
		return FeatureMCP
	case path == "/api/pdfindex" || strings.HasPrefix(path, "/api/pdfindex/"):
		return FeaturePDFViewer
	case path == "/api/boards" || strings.HasPrefix(path, "/api/boards/"):
		return FeatureBoardViewer
	case path == "/api/worklists" || strings.HasPrefix(path, "/api/worklists/"):
		return FeatureWorklists
	case path == "/api/vault/folders" ||
		path == "/api/databank" || strings.HasPrefix(path, "/api/databank/") ||
		path == "/api/files" || strings.HasPrefix(path, "/api/files/") ||
		path == "/api/upload":
		return FeatureDatabank
	case path == "/api/assistant" || strings.HasPrefix(path, "/api/assistant/"):
		return FeatureSchematicAI
	default:
		return ""
	}
}

// FeatureGateMiddleware is enabled only by the desktop sidecar. Hosted/NAS
// deployments remain unchanged. An empty or malformed feature list denies all
// protected API families (fail closed).
func FeatureGateMiddleware(featuresJSON string, next http.Handler) http.Handler {
	var features []string
	if err := json.Unmarshal([]byte(featuresJSON), &features); err != nil {
		features = []string{}
	}
	features, err := NormalizeFeatures(features)
	if err != nil { features = []string{} }
	granted := make(map[string]bool, len(features))
	for _, feature := range features { granted[feature] = true }

	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		feature := FeatureForPath(r.URL.Path)
		if feature != "" && !granted[feature] {
			w.Header().Set("Content-Type", "application/json")
			w.Header().Set("Cache-Control", "no-store")
			w.WriteHeader(http.StatusForbidden)
			_ = json.NewEncoder(w).Encode(map[string]string{"error":"feature_not_licensed", "feature":feature})
			return
		}
		next.ServeHTTP(w, r)
	})
}
