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
	"strings"
	"time"

	"boardripper/licensing"
	"github.com/google/uuid"
)

func main() {
	dbPath := flag.String("db", "./data/dtit-licenses.db", "license database path")
	plan := flag.String("plan", "professional", "license plan name")
	days := flag.Int("days", 365, "validity in days; 0 means lifetime")
	devices := flag.Int("devices", 1, "maximum activated devices")
	count := flag.Int("count", 1, "number of keys to generate")
	flag.Parse()
	if *devices < 1 || *count < 1 || *count > 1000 || *days < 0 {
		log.Fatal("invalid values: devices >= 1, count 1..1000, days >= 0")
	}
	if err := os.MkdirAll(filepath.Dir(*dbPath), 0700); err != nil { log.Fatal(err) }
	store, err := licensing.OpenStore(*dbPath)
	if err != nil { log.Fatal(err) }
	defer store.Close()

	for i := 0; i < *count; i++ {
		random := make([]byte, 16)
		if _, err := rand.Read(random); err != nil { log.Fatal(err) }
		raw := strings.ToUpper(hex.EncodeToString(random))
		key := "DTIT-" + raw[0:8] + "-" + raw[8:16] + "-" + raw[16:24] + "-" + raw[24:32]
		hash := sha256.Sum256([]byte(key))
		record := licensing.LicenseRecord{LicenseID: uuid.NewString(), KeyHash: hex.EncodeToString(hash[:]), Plan: *plan, MaxDevices: *devices}
		if *days > 0 { expiry := time.Now().UTC().Add(time.Duration(*days) * 24 * time.Hour); record.ExpiresAt = &expiry }
		if err := store.CreateLicense(record, time.Now()); err != nil { log.Fatal(err) }
		fmt.Printf("LICENSE KEY (copy now; not stored in plaintext): %s\nLicense ID: %s\nPlan: %s\n", key, record.LicenseID, record.Plan)
		if record.ExpiresAt != nil { fmt.Printf("Expires: %s\n", record.ExpiresAt.Format(time.RFC3339)) } else { fmt.Println("Expires: never") }
	}
}
