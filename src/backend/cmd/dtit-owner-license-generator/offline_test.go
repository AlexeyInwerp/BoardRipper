package main

import (
	"crypto/ed25519"
	"encoding/base64"
	"encoding/json"
	"os"
	"strings"
	"path/filepath"
	"testing"
	"time"
)

func TestOfflineIssueProducesBoundSignedLicense(t *testing.T) {
	dir := t.TempDir()
	privatePath, publicPath := filepath.Join(dir,"owner.key"), filepath.Join(dir,"owner.pub")
	if err := runOfflineKeygen(privatePath, publicPath); err != nil { t.Fatal(err) }
	privateRaw, err := os.ReadFile(privatePath); if err != nil { t.Fatal(err) }
	privateBytes, err := base64.StdEncoding.DecodeString(stringTrim(string(privateRaw))); if err != nil { t.Fatal(err) }
	if len(privateBytes) != ed25519.PrivateKeySize { t.Fatalf("private key size = %d", len(privateBytes)) }
	publicRaw, err := os.ReadFile(publicPath); if err != nil { t.Fatal(err) }
	der, err := base64.StdEncoding.DecodeString(stringTrim(string(publicRaw))); if err != nil { t.Fatal(err) }
	if len(der) != 44 { t.Fatalf("SPKI DER length = %d, want 44", len(der)) }
	fingerprint := "aabbccdd" + "00112233" + "44556677" + "8899aabb" + "ccddeeff" + "00112233" + "44556677" + "8899aabb"
	out := filepath.Join(dir,"customer.dtitlic")
	if err := runOfflineIssue(privatePath,out,fingerprint,"professional",30,""); err != nil { t.Fatal(err) }
	data, err := os.ReadFile(out); if err != nil { t.Fatal(err) }
	var envelope offlineLicenseEnvelope
	if err := json.Unmarshal(data,&envelope); err != nil { t.Fatal(err) }
	if envelope.Format != "DTIT-OFFLINE-LICENSE" || envelope.Version != 1 { t.Fatal("invalid offline envelope") }
	parts := splitToken(envelope.Token)
	if len(parts) != 2 { t.Fatal("malformed signed token") }
	payloadBytes, err := base64.RawURLEncoding.DecodeString(parts[0]); if err != nil { t.Fatal(err) }
	sig, err := base64.RawURLEncoding.DecodeString(parts[1]); if err != nil { t.Fatal(err) }
	pub := ed25519.PublicKey(der[12:])
	if !ed25519.Verify(pub,payloadBytes,sig) { t.Fatal("signature did not verify") }
	var claims offlineLicensePayload
	if err := json.Unmarshal(payloadBytes,&claims); err != nil { t.Fatal(err) }
	if claims.DeviceFingerprint != fingerprint || claims.ActivationMode != "offline" || claims.Product != "DTIT_REPAIR_AI" { t.Fatal("license claims mismatch") }
	if claims.ExpiresAt <= time.Now().Unix() { t.Fatal("license expiry is not in the future") }
}

func stringTrim(s string) string { return strings.TrimSpace(s) }
func splitToken(s string) []string { return strings.Split(s, ".") }
