package licensing

import (
	"bytes"
	"crypto/ed25519"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"
)

func TestTrialRegistrationIsUniqueAndSigned(t *testing.T) {
	store, err := OpenStore(filepath.Join(t.TempDir(), "licenses.db"))
	if err != nil { t.Fatal(err) }
	defer store.Close()
	pub, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil { t.Fatal(err) }
	deviceKey, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil { t.Fatal(err) }
	// Match the Windows CNG ECCPUBLICBLOB contract: ECS1 header, 32-byte
	// coordinate size, then fixed-width big-endian X and Y coordinates.
	device := make([]byte, 72)
	binary.LittleEndian.PutUint32(device[:4], 0x31534345)
	binary.LittleEndian.PutUint32(device[4:8], 32)
	deviceKey.X.FillBytes(device[8:40])
	deviceKey.Y.FillBytes(device[40:72])
	sum := sha256.Sum256(device)
	fingerprint := hex.EncodeToString(sum[:])
	handler := NewHandler(store, priv)
	request := func() *httptest.ResponseRecorder {
		body, _ := json.Marshal(map[string]string{"public_key":base64.StdEncoding.EncodeToString(device),"fingerprint":fingerprint})
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/v1/trial/register", bytes.NewReader(body)))
		return rec
	}
	first := request()
	if first.Code != http.StatusOK { t.Fatalf("first status %d: %s", first.Code, first.Body.String()) }
	var one trialResponse
	if err := json.Unmarshal(first.Body.Bytes(), &one); err != nil { t.Fatal(err) }
	if one.Existing { t.Fatal("first registration marked existing") }
	if _, ok := VerifySignedToken(one.Token, pub); !ok { t.Fatal("trial token signature invalid") }
	second := request()
	var two trialResponse
	if err := json.Unmarshal(second.Body.Bytes(), &two); err != nil { t.Fatal(err) }
	if !two.Existing || two.Payload.TrialID != one.Payload.TrialID { t.Fatal("same device received a fresh trial") }
	if two.Payload.ExpiresAt != one.Payload.ExpiresAt { t.Fatal("existing trial expiry changed") }
}

func TestTrialRegistrationRejectsFingerprintMismatch(t *testing.T) {
	store, err := OpenStore(filepath.Join(t.TempDir(), "licenses.db"))
	if err != nil { t.Fatal(err) }
	defer store.Close()
	_, priv, _ := ed25519.GenerateKey(rand.Reader)
	handler := NewHandler(store, priv)
	body, _ := json.Marshal(map[string]string{"public_key":base64.StdEncoding.EncodeToString([]byte("some-public-key-material-long-enough")),"fingerprint":"wrong"})
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/v1/trial/register", bytes.NewReader(body)))
	if rec.Code != http.StatusBadRequest { t.Fatalf("expected 400, got %d", rec.Code) }
}

func TestSignedTokenRejectsTampering(t *testing.T) {
	pub, priv, _ := ed25519.GenerateKey(rand.Reader)
	payload := []byte(`{"type":"trial"}`)
	token := base64.RawURLEncoding.EncodeToString(payload) + "." + base64.RawURLEncoding.EncodeToString(ed25519.Sign(priv, payload))
	if _, ok := VerifySignedToken(token, pub); !ok { t.Fatal("valid token rejected") }
	if _, ok := VerifySignedToken(token+"x", pub); ok { t.Fatal("tampered token accepted") }
}
