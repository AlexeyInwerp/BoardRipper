// DTIT Owner License Generator — Windows portable CLI.
// The executable writes license hashes into the same SQLite database used by
// the DTIT license server. It never stores plaintext activation keys.
package main

import (
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"flag"
	"fmt"
	"log"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"

	"boardripper/licensing"
	"github.com/google/uuid"
)

func main() {
	dbPath := flag.String("db", "./data/dtit-licenses.db", "path to the license server SQLite database")
	plan := flag.String("plan", "professional", "license plan")
	days := flag.Int("days", 365, "validity in days; 0 = lifetime")
	devices := flag.Int("devices", 1, "maximum activated devices")
	count := flag.Int("count", 1, "number of keys to generate (1..100)")
	featuresArg := flag.String("features", "", "comma-separated feature IDs; empty uses the plan policy")
	fingerprint := flag.String("fingerprint", "", "optional 64-character installation fingerprint to bind this key to one installation")
	flag.Parse()

	if *days < 0 || *devices < 1 || *count < 1 || *count > 100 {
		log.Fatal("invalid settings: days >= 0, devices >= 1, count 1..100")
	}
	if value := strings.TrimSpace(*fingerprint); value != "" && !regexp.MustCompile(`(?i)^[a-f0-9]{64}// DTIT Owner License Generator — Windows portable CLI.
// The executable writes license hashes into the same SQLite database used by
// the DTIT license server. It never stores plaintext activation keys.
package main

import (
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"flag"
	"fmt"
	"log"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"

	"boardripper/licensing"
	"github.com/google/uuid"
)

func main() {
	dbPath := flag.String("db", "./data/dtit-licenses.db", "path to the license server SQLite database")
	plan := flag.String("plan", "professional", "license plan")
	days := flag.Int("days", 365, "validity in days; 0 = lifetime")
	devices := flag.Int("devices", 1, "maximum activated devices")
	count := flag.Int("count", 1, "number of keys to generate (1..100)")
	featuresArg := flag.String("features", "", "comma-separated feature IDs; empty uses the plan policy")
	fingerprint := flag.String("fingerprint", "", "optional 64-character installation fingerprint to bind this key to one installation")
	flag.Parse()

	if *days < 0 || *devices < 1 || *count < 1 || *count > 100 {
		log.Fatal("invalid settings: days >= 0, devices >= 1, count 1..100")
	}
	).MatchString(value) { log.Fatal("invalid fingerprint: expected exactly 64 hexadecimal characters copied from DTIT Repair AI Device ID") }
	if strings.TrimSpace(*dbPath) == "" {
		log.Fatal("database path is required")
	}
	if err := os.MkdirAll(filepath.Dir(*dbPath), 0700); err != nil {
		log.Fatalf("create database directory: %v", err)
	}
	store, err := licensing.OpenStore(*dbPath)
	if err != nil {
		log.Fatalf("open license database: %v", err)
	}
	defer store.Close()

	features := licensing.FeaturesForPlan(*plan)
	if strings.TrimSpace(*featuresArg) != "" {
		features, err = licensing.NormalizeFeatures(strings.Split(*featuresArg, ","))
		if err != nil {
			log.Fatalf("invalid features: %v", err)
		}
	}
	if len(features) == 0 {
		log.Fatalf("plan %q has no configured entitlements; provide -features explicitly", *plan)
	}

	now := time.Now().UTC()
	for i := 0; i < *count; i++ {
		random := make([]byte, 16)
		if _, err := rand.Read(random); err != nil {
			log.Fatalf("secure random generation failed: %v", err)
		}
		raw := strings.ToUpper(hex.EncodeToString(random))
		key := "DTIT-" + raw[0:8] + "-" + raw[8:16] + "-" + raw[16:24] + "-" + raw[24:32]
		keyHash := sha256.Sum256([]byte(key))
		record := licensing.LicenseRecord{
			LicenseID: uuid.NewString(),
			KeyHash: hex.EncodeToString(keyHash[:]),
			Plan: *plan,
			Features: features,
			MaxDevices: *devices,
			BoundFingerprint: strings.ToLower(strings.TrimSpace(*fingerprint)),
		}
		if *days > 0 {
			expiry := now.Add(time.Duration(*days) * 24 * time.Hour)
			record.ExpiresAt = &expiry
		}
		if err := store.CreateLicense(record, now); err != nil {
			log.Fatalf("save license record: %v", err)
		}
		fmt.Printf("\nACTIVATION KEY (shown once): %s\n", key)
		if record.BoundFingerprint != "" { fmt.Printf("Bound Installation Fingerprint: %s\n", record.BoundFingerprint) } else { fmt.Println("Device binding: first successful activation (unbound)") }
		fmt.Printf("License ID: %s\nPlan: %s\nFeatures: %s\nDevice limit: %d\n",
			record.LicenseID, record.Plan, strings.Join(record.Features, ","), record.MaxDevices)
		if record.ExpiresAt == nil {
			fmt.Println("Expiry: lifetime")
		} else {
			fmt.Printf("Expiry: %s\n", record.ExpiresAt.Format(time.RFC3339))
		}
		fmt.Println("Store this key securely. The plaintext key is not saved in the database.")
	}
}
