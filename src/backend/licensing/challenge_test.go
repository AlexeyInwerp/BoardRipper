package licensing

import (
	"bytes"
	"crypto/ecdsa"
	"crypto/ed25519"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"math/big"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"
	"time"
)

func cngPublicBlob(t *testing.T, key *ecdsa.PrivateKey) []byte {
	t.Helper()
	point := elliptic.Marshal(elliptic.P256(), key.X, key.Y)
	blob := make([]byte, 72)
	binary.LittleEndian.PutUint32(blob[:4], 0x31534345)
	binary.LittleEndian.PutUint32(blob[4:8], 32)
	copy(blob[8:], point[1:])
	return blob
}

func signP1363(t *testing.T, key *ecdsa.PrivateKey, message []byte) []byte {
	t.Helper()
	digest := sha256.Sum256(message)
	r, s, err := ecdsa.Sign(rand.Reader, key, digest[:])
	if err != nil { t.Fatal(err) }
	out := make([]byte, 64)
	r.FillBytes(out[:32]); s.FillBytes(out[32:])
	return out
}

func TestTPMChallengeActivationAndReplayProtection(t *testing.T) {
	store, err := OpenStore(filepath.Join(t.TempDir(), "challenge.db"))
	if err != nil { t.Fatal(err) }
	defer store.Close()
	_, signingKey, err := ed25519.GenerateKey(rand.Reader)
	if err != nil { t.Fatal(err) }
	deviceKey, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil { t.Fatal(err) }
	publicBlob := cngPublicBlob(t, deviceKey)
	fingerprintBytes := sha256.Sum256(publicBlob)
	fingerprint := hex.EncodeToString(fingerprintBytes[:])
	activationKey := "DTIT-12345678-12345678-12345678-12345678"
	keyHash := sha256.Sum256([]byte(activationKey))
	if err := store.CreateLicense(LicenseRecord{LicenseID:"license-proof", KeyHash:hex.EncodeToString(keyHash[:]), Plan:"professional", MaxDevices:1}, time.Now()); err != nil { t.Fatal(err) }
	handler := NewHandler(store, signingKey)

	challengeBody, _ := json.Marshal(map[string]string{"public_key":base64.StdEncoding.EncodeToString(publicBlob), "fingerprint":fingerprint})
	challengeRec := httptest.NewRecorder()
	handler.ServeHTTP(challengeRec, httptest.NewRequest(http.MethodPost, "/v1/license/challenge", bytes.NewReader(challengeBody)))
	if challengeRec.Code != http.StatusOK { t.Fatalf("challenge failed: %d %s", challengeRec.Code, challengeRec.Body.String()) }
	var challenge activationChallengeResponse
	if err := json.Unmarshal(challengeRec.Body.Bytes(), &challenge); err != nil { t.Fatal(err) }
	nonce, err := base64.StdEncoding.DecodeString(challenge.Challenge)
	if err != nil { t.Fatal(err) }
	signature := signP1363(t, deviceKey, nonce)
	requestBody, _ := json.Marshal(map[string]string{
		"activation_key":activationKey, "public_key":base64.StdEncoding.EncodeToString(publicBlob),
		"fingerprint":fingerprint, "challenge_id":challenge.ChallengeID,
		"challenge":challenge.Challenge, "signature":base64.StdEncoding.EncodeToString(signature),
	})
	activate := func() *httptest.ResponseRecorder {
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/v1/license/activate", bytes.NewReader(requestBody)))
		return rec
	}
	first := activate()
	if first.Code != http.StatusOK { t.Fatalf("valid TPM proof rejected: %d %s", first.Code, first.Body.String()) }
	var response map[string]any
	if err := json.Unmarshal(first.Body.Bytes(), &response); err != nil { t.Fatal(err) }
	if response["status"] != "activated" { t.Fatalf("unexpected activation response: %#v", response) }
	replay := activate()
	if replay.Code != http.StatusForbidden { t.Fatalf("replayed challenge accepted: %d %s", replay.Code, replay.Body.String()) }
}

func TestTPMChallengeRejectsInvalidSignature(t *testing.T) {
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil { t.Fatal(err) }
	blob := cngPublicBlob(t, key)
	nonce := make([]byte, 32)
	if verifyTPMSignature(blob, nonce, make([]byte, 64)) { t.Fatal("invalid TPM signature accepted") }
	if verifyTPMSignature(blob, nonce, signP1363(t, key, []byte("different nonce"))) { t.Fatal("signature for another challenge accepted") }
}

var _ = big.NewInt
