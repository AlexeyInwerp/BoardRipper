package licensing

import (
	"reflect"
	"testing"
)

func TestFeaturesForPlanReturnsExpectedGrants(t *testing.T) {
	if got := FeaturesForPlan("professional"); !HasFeature(got, FeatureMCP) || !HasFeature(got, FeatureSchematicAI) {
		t.Fatalf("professional grants incomplete: %v", got)
	}
	if got := FeaturesForPlan("standard"); HasFeature(got, FeatureMCP) || HasFeature(got, FeatureSchematicAI) {
		t.Fatalf("standard received premium features: %v", got)
	}
	if got := FeaturesForPlan("unrecognized"); len(got) != 0 {
		t.Fatalf("unknown plan must fail closed, got %v", got)
	}
}

func TestNormalizeFeaturesValidatesDeduplicatesAndSorts(t *testing.T) {
	got, err := NormalizeFeatures([]string{"MCP", "board_viewer", "mcp"})
	if err != nil { t.Fatal(err) }
	want := []string{"board_viewer", "mcp"}
	if !reflect.DeepEqual(got, want) { t.Fatalf("got %v, want %v", got, want) }
	if _, err := NormalizeFeatures([]string{"not_a_feature"}); err == nil {
		t.Fatal("unknown feature accepted")
	}
}
