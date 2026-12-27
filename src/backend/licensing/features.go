package licensing

import (
	"errors"
	"sort"
	"strings"
)

// Feature identifiers are stable API values shared by the license server,
// desktop client and backend permission middleware.
const (
	FeatureBoardViewer = "board_viewer"
	FeaturePDFViewer = "pdf_viewer"
	FeatureDatabank = "databank"
	FeatureWorklists = "worklists"
	FeatureSchematicAI = "schematic_ai"
	FeatureMCP = "mcp"
)

var knownFeatures = map[string]struct{}{
	FeatureBoardViewer: {}, FeaturePDFViewer: {}, FeatureDatabank: {},
	FeatureWorklists: {}, FeatureSchematicAI: {}, FeatureMCP: {},
}

var planFeatures = map[string][]string{
	"trial": {FeatureBoardViewer, FeaturePDFViewer, FeatureDatabank, FeatureWorklists, FeatureSchematicAI},
	"standard": {FeatureBoardViewer, FeaturePDFViewer, FeatureDatabank, FeatureWorklists},
	"professional": {FeatureBoardViewer, FeaturePDFViewer, FeatureDatabank, FeatureWorklists, FeatureSchematicAI, FeatureMCP},
	"enterprise": {FeatureBoardViewer, FeaturePDFViewer, FeatureDatabank, FeatureWorklists, FeatureSchematicAI, FeatureMCP},
}

// NormalizeFeatures rejects unknown feature names instead of silently granting
// access to misspelled or future features.
func NormalizeFeatures(input []string) ([]string, error) {
	seen := make(map[string]bool, len(input))
	out := make([]string, 0, len(input))
	for _, raw := range input {
		name := strings.ToLower(strings.TrimSpace(raw))
		if _, ok := knownFeatures[name]; !ok { return nil, errors.New("unknown_feature: " + name) }
		if !seen[name] { seen[name] = true; out = append(out, name) }
	}
	sort.Strings(out)
	return out, nil
}

// FeaturesForPlan returns a copy. Unknown plans intentionally receive no
// entitlements: adding a plan must be an explicit policy change.
func FeaturesForPlan(plan string) []string {
	src, ok := planFeatures[strings.ToLower(strings.TrimSpace(plan))]
	if !ok { return []string{} }
	out := append([]string(nil), src...)
	sort.Strings(out)
	return out
}

func HasFeature(features []string, feature string) bool {
	for _, f := range features { if f == feature { return true } }
	return false
}
