package main

import (
	"crypto/ed25519"
	"crypto/rand"
	"crypto/x509"
	"encoding/base64"
	"flag"
	"fmt"
	"os"
	"path/filepath"
)

func main() {
	privatePath := flag.String("private", "", "path for base64 private signing key (server only)")
	publicPath := flag.String("public", "", "path for base64 DER/SPKI public verification key")
	flag.Parse()
	if *privatePath == "" || *publicPath == "" || filepath.Clean(*privatePath) == filepath.Clean(*publicPath) {
		fmt.Fprintln(os.Stderr, "usage: license-keygen -private <protected-server-file> -public <client-public-file>")
		os.Exit(2)
	}
	if exists(*privatePath) || exists(*publicPath) {
		fmt.Fprintln(os.Stderr, "refusing to overwrite existing key material")
		os.Exit(1)
	}
	pub, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil { fatal(err) }
	pubDER, err := x509.MarshalPKIXPublicKey(pub)
	if err != nil { fatal(err) }
	if err := os.MkdirAll(filepath.Dir(*privatePath), 0700); err != nil { fatal(err) }
	if err := os.MkdirAll(filepath.Dir(*publicPath), 0755); err != nil { fatal(err) }
	if err := os.WriteFile(*privatePath, []byte(base64.StdEncoding.EncodeToString(priv)+"\n"), 0600); err != nil { fatal(err) }
	if err := os.WriteFile(*publicPath, []byte(base64.StdEncoding.EncodeToString(pubDER)+"\n"), 0644); err != nil {
		_ = os.Remove(*privatePath)
		fatal(err)
	}
	fmt.Println("Ed25519 key pair generated.")
	fmt.Println("Private key: server-only; apply Windows ACL before starting the service.")
	fmt.Printf("Public key: %s\n", *publicPath)
}
func exists(path string) bool { _, err := os.Stat(path); return err == nil }
func fatal(err error) { fmt.Fprintln(os.Stderr, err); os.Exit(1) }
