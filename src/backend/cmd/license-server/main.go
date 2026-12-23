package main

import (
	"crypto/ed25519"
	"crypto/tls"
	"encoding/base64"
	"log"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"

	"boardripper/licensing"
)

func main() {
	addr := strings.TrimSpace(os.Getenv("DTIT_LICENSE_ADDR"))
	if addr == "" {
		addr = "127.0.0.1:8788"
	}

	host, _, err := net.SplitHostPort(addr)
	if err != nil {
		log.Fatalf("invalid DTIT_LICENSE_ADDR %q: %v", addr, err)
	}
	loopback := host == "localhost"
	if ip := net.ParseIP(host); ip != nil && ip.IsLoopback() {
		loopback = true
	}

	keyBytes, err := loadSigningKey()
	if err != nil {
		log.Fatal(err)
	}

	dbPath := strings.TrimSpace(os.Getenv("DTIT_LICENSE_DB"))
	if dbPath == "" {
		dbPath = filepath.Join(".", "data", "dtit-licenses.db")
	}
	if err := os.MkdirAll(filepath.Dir(dbPath), 0700); err != nil {
		log.Fatalf("create license data directory: %v", err)
	}
	store, err := licensing.OpenStore(dbPath)
	if err != nil {
		log.Fatalf("open license database: %v", err)
	}
	defer store.Close()

	server := &http.Server{
		Addr:              addr,
		Handler:           licensing.NewHandler(store, ed25519.PrivateKey(keyBytes)),
		ReadHeaderTimeout: 5 * time.Second,
		ReadTimeout:       10 * time.Second,
		WriteTimeout:      10 * time.Second,
		IdleTimeout:       60 * time.Second,
	}

	certFile := strings.TrimSpace(os.Getenv("DTIT_LICENSE_TLS_CERT"))
	keyFile := strings.TrimSpace(os.Getenv("DTIT_LICENSE_TLS_KEY"))
	if certFile != "" || keyFile != "" {
		if certFile == "" || keyFile == "" {
			log.Fatal("DTIT_LICENSE_TLS_CERT and DTIT_LICENSE_TLS_KEY must both be configured")
		}
		cert, err := tls.LoadX509KeyPair(certFile, keyFile)
		if err != nil {
			log.Fatalf("load License Server TLS certificate: %v", err)
		}
		server.TLSConfig = &tls.Config{
			MinVersion:   tls.VersionTLS12,
			Certificates: []tls.Certificate{cert},
		}
		log.Printf("DTIT Repair AI License Server listening with HTTPS on %s", addr)
		log.Fatal(server.ListenAndServeTLS("", ""))
	}

	allowLoopbackHTTP := strings.EqualFold(strings.TrimSpace(os.Getenv("DTIT_LICENSE_ALLOW_HTTP_LOOPBACK")), "true")
	if !loopback || !allowLoopbackHTTP {
		log.Fatal("HTTPS is required. Configure DTIT_LICENSE_TLS_CERT and DTIT_LICENSE_TLS_KEY. HTTP is permitted only on loopback when DTIT_LICENSE_ALLOW_HTTP_LOOPBACK=true.")
	}

	log.Printf("WARNING: License Server is using loopback-only HTTP development mode on %s", addr)
	log.Fatal(server.ListenAndServe())
}

func loadSigningKey() ([]byte, error) {
	keyPath := strings.TrimSpace(os.Getenv("DTIT_LICENSE_SIGNING_KEY_FILE"))
	if keyPath != "" {
		raw, err := os.ReadFile(keyPath)
		if err != nil {
			return nil, err
		}
		encoded := strings.TrimSpace(string(raw))
		keyBytes, err := base64.StdEncoding.DecodeString(encoded)
		if err != nil || len(keyBytes) != ed25519.PrivateKeySize {
			return nil, os.ErrInvalid
		}
		return keyBytes, nil
	}

	// Environment-variable secrets are retained only for loopback development.
	addr := strings.TrimSpace(os.Getenv("DTIT_LICENSE_ADDR"))
	host, _, _ := net.SplitHostPort(addr)
	if addr == "" {
		host = "127.0.0.1"
	}
	if ip := net.ParseIP(host); ip == nil || !ip.IsLoopback() {
		return nil, os.ErrPermission
	}
	keyText := strings.TrimSpace(os.Getenv("DTIT_LICENSE_SIGNING_KEY"))
	keyBytes, err := base64.StdEncoding.DecodeString(keyText)
	if err != nil || len(keyBytes) != ed25519.PrivateKeySize {
		return nil, os.ErrInvalid
	}
	return keyBytes, nil
}
