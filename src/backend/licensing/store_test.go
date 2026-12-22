package licensing

import (
	"encoding/json"
	"path/filepath"
	"testing"
	"time"
)

func TestCreateLicenseStoresOnlyHashedKeyAndEnforcesUniqueKeys(t *testing.T) {
	store, err := OpenStore(filepath.Join(t.TempDir(), "license.db"))
	if err != nil { t.Fatal(err) }
	defer store.Close()
	record := LicenseRecord{LicenseID:"lic-1", KeyHash:"sha256-hash-only", Plan:"professional", Features:FeaturesForPlan("professional"), MaxDevices:1}
	if err := store.CreateLicense(record, time.Now()); err != nil { t.Fatal(err) }
	if err := store.CreateLicense(LicenseRecord{LicenseID:"lic-2", KeyHash:"sha256-hash-only", Plan:"professional", MaxDevices:1}, time.Now()); err == nil {
		t.Fatal("duplicate activation key hash was accepted")
	}
	var count int
	if err := store.db.QueryRow("SELECT COUNT(*) FROM license_keys WHERE key_hash = ?", "sha256-hash-only").Scan(&count); err != nil { t.Fatal(err) }
	if count != 1 { t.Fatalf("expected one hashed key, got %d", count) }
	var raw string
	if err := store.db.QueryRow("SELECT features FROM license_keys WHERE license_id='lic-1'").Scan(&raw); err != nil { t.Fatal(err) }
	var stored []string
	if err := json.Unmarshal([]byte(raw), &stored); err != nil { t.Fatal(err) }
	if !HasFeature(stored, FeatureMCP) || !HasFeature(stored, FeatureSchematicAI) { t.Fatalf("feature entitlements not persisted: %v", stored) }
}
