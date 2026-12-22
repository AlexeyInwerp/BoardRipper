package main

import (
	"crypto/ed25519"
	"encoding/base64"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"time"

	"boardripper/licensing"
)

func main() {
	keyText := os.Getenv("DTIT_LICENSE_SIGNING_KEY")
	keyBytes, err := base64.StdEncoding.DecodeString(keyText)
	if err != nil || len(keyBytes) != ed25519.PrivateKeySize {
		log.Fatal("DTIT_LICENSE_SIGNING_KEY must be a base64-encoded Ed25519 private key (64 bytes); never embed it in the desktop application.")
	}
	dbPath := os.Getenv("DTIT_LICENSE_DB")
	if dbPath == "" { dbPath = "./data/dtit-licenses.db" }
	if err := os.MkdirAll(filepath.Dir(dbPath), 0700); err != nil { log.Fatalf("create license data directory: %v", err) }
	store, err := licensing.OpenStore(dbPath)
	if err != nil { log.Fatalf("open license database: %v", err) }
	defer store.Close()

	addr := os.Getenv("DTIT_LICENSE_ADDR")
	if addr == "" { addr = "127.0.0.1:8788" }
	server := &http.Server{
		Addr: addr,
		Handler: licensing.NewHandler(store, ed25519.PrivateKey(keyBytes)),
		ReadHeaderTimeout: 5 * time.Second,
		ReadTimeout: 10 * time.Second,
		WriteTimeout: 10 * time.Second,
		IdleTimeout: 60 * time.Second,
	}
	log.Printf("DTIT Repair AI License Server listening on %s", addr)
	log.Fatal(server.ListenAndServe())
}
