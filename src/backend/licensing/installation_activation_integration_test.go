package licensing

import (
	"bytes"
	"crypto/ecdsa"
	"crypto/ed25519"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/sha256"
	"crypto/x509"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"
	"time"

	"github.com/google/uuid"
)

func TestInstallationIdentityActivationEndToEnd(t *testing.T) {
	store, err := OpenStore(filepath.Join(t.TempDir(), "installation-activation.db"))
	if err != nil { t.Fatal(err) }
	defer store.Close()
	tokenPublic, tokenPrivate, err := ed25519.GenerateKey(rand.Reader)
	if err != nil { t.Fatal(err) }
	activationKey := "DTIT-TEST-KEY-2026"
	keyHash := sha256.Sum256([]byte(activationKey))
	if err := store.CreateLicense(LicenseRecord{
		LicenseID: "license-installation-test",
		KeyHash: hex.EncodeToString(keyHash[:]),
		Plan: "professional",
		Features: []string{"board_viewer"},
		MaxDevices: 1,
		Status: "active",
	}, time.Now().UTC()); err != nil { t.Fatal(err) }

	deviceKey, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil { t.Fatal(err) }
	publicDER, err := x509.MarshalPKIXPublicKey(&deviceKey.PublicKey)
	if err != nil { t.Fatal(err) }
	installationID := uuid.NewString()
	fingerprintSum := sha256.Sum256([]byte("DTIT_INSTALLATION_V1\n" + installationID + "\n" + base64.RawURLEncoding.EncodeToString(publicDER)))
	fingerprint := hex.EncodeToString(fingerprintSum[:])
	publicKey := base64.StdEncoding.EncodeToString(publicDER)
	handler := NewHandler(store, tokenPrivate)

	challengeBody, _ := json.Marshal(map[string]string{
		"installation_id": installationID,
		"public_key": publicKey,
		"fingerprint": fingerprint,
	})
	challengeResponse := httptest.NewRecorder()
	handler.ServeHTTP(challengeResponse, httptest.NewRequest(http.MethodPost, "/v1/license/challenge", bytes.NewReader(challengeBody)))
	if challengeResponse.Code != http.StatusOK { t.Fatalf("challenge failed: %d %s", challengeResponse.Code, challengeResponse.Body.String()) }
	var challenge activationChallengeResponse
	if err := json.Unmarshal(challengeResponse.Body.Bytes(), &challenge); err != nil { t.Fatal(err) }
	nonce, err := base64.StdEncoding.DecodeString(challenge.Challenge)
	if err != nil { t.Fatal(err) }
	digest := sha256.Sum256(nonce)
	signature, err := ecdsa.SignASN1(rand.Reader, deviceKey, digest[:])
	if err != nil { t.Fatal(err) }

	activationBody, _ := json.Marshal(map[string]string{
		"activation_key": activationKey,
		"installation_id": installationID,
		"public_key": publicKey,
		"fingerprint": fingerprint,
		"challenge_id": challenge.ChallengeID,
		"challenge": challenge.Challenge,
		"signature": base64.StdEncoding.EncodeToString(signature),
	})
	activationResponse := httptest.NewRecorder()
	handler.ServeHTTP(activationResponse, httptest.NewRequest(http.MethodPost, "/v1/license/activate", bytes.NewReader(activationBody)))
	if activationResponse.Code != http.StatusOK { t.Fatalf("activation failed: %d %s", activationResponse.Code, activationResponse.Body.String()) }
	var response struct { Token string `json:"token"` }
	if err := json.Unmarshal(activationResponse.Body.Bytes(), &response); err != nil { t.Fatal(err) }
	if response.Token == "" { t.Fatal("activation response omitted signed token") }
	if _, ok := VerifySignedToken(response.Token, tokenPublic); !ok { t.Fatal("license token signature invalid") }

	replay := httptest.NewRecorder()
	handler.ServeHTTP(replay, httptest.NewRequest(http.MethodPost, "/v1/license/activate", bytes.NewReader(activationBody)))
	if replay.Code != http.StatusForbidden { t.Fatalf("challenge replay should be forbidden, got %d", replay.Code) }
}
