package licensing

import (
	"crypto/ecdsa"
	"crypto/ed25519"
	"crypto/elliptic"
	"crypto/x509"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/binary"
	"math/big"
	"encoding/json"
	"errors"
		"net/http"
	"strings"
	"time"

	"github.com/google/uuid"
)

type activationChallengeRequest struct { InstallationID string `json:"installation_id"`; PublicKey string `json:"public_key"`; Fingerprint string `json:"fingerprint"` }
type activationChallengeResponse struct { ChallengeID string `json:"challenge_id"`; Challenge string `json:"challenge"`; ExpiresAt int64 `json:"expires_at"` }
type activationRequest struct {
	ActivationKey string `json:"activation_key"`
	InstallationID string `json:"installation_id"`
	PublicKey string `json:"public_key"`
	Fingerprint string `json:"fingerprint"`
	ChallengeID string `json:"challenge_id"`
	Challenge string `json:"challenge"`
	Signature string `json:"signature"`
}

type licensePayload struct { Type string `json:"type"`; Product string `json:"product"`; LicenseID string `json:"license_id"`; Plan string `json:"plan"`; Features []string `json:"features"`; DeviceFingerprint string `json:"device_fingerprint"`; IssuedAt int64 `json:"issued_at"`; ExpiresAt int64 `json:"expires_at"`; OfflineGraceUntil int64 `json:"offline_grace_until"` }
type trialRequest struct { InstallationID string `json:"installation_id"`; PublicKey string `json:"public_key"`; Fingerprint string `json:"fingerprint"` }
type trialPayload struct { Type string `json:"type"`; Product string `json:"product"`; TrialID string `json:"trial_id"`; DeviceFingerprint string `json:"device_fingerprint"`; StartedAt int64 `json:"started_at"`; ExpiresAt int64 `json:"expires_at"`; IssuedAt int64 `json:"issued_at"` }
type trialResponse struct { Payload trialPayload `json:"payload"`; Token string `json:"token"`; Existing bool `json:"existing"` }

const activationChallengeTTL = 2 * time.Minute

func NewHandler(store *Store, privateKey ed25519.PrivateKey) http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /health", func(w http.ResponseWriter, _ *http.Request) {
		writeJSON(w, http.StatusOK, map[string]string{"status":"ok","service":"dtit-license-server"})
	})
	mux.HandleFunc("POST /v1/trial/register", func(w http.ResponseWriter, r *http.Request) {
		r.Body = http.MaxBytesReader(w, r.Body, 16*1024)
		var req trialRequest
		dec := json.NewDecoder(r.Body); dec.DisallowUnknownFields()
		if err := dec.Decode(&req); err != nil { writeJSON(w, http.StatusBadRequest, map[string]string{"error":"invalid_request"}); return }
		pub, fingerprint, err := validateBoundDevicePublicKey(req.InstallationID, req.PublicKey, req.Fingerprint)
		if err != nil { writeJSON(w, http.StatusBadRequest, map[string]string{"error":err.Error()}); return }
		now := time.Now().UTC()
		reg, created, err := store.RegisterTrial(fingerprint, pub, uuid.NewString(), now)
		if err != nil { writeJSON(w, http.StatusInternalServerError, map[string]string{"error":"trial_registration_failed"}); return }
		payload := trialPayload{Type:"trial", Product:"DTIT_REPAIR_AI", TrialID:reg.TrialID, DeviceFingerprint:reg.Fingerprint, StartedAt:reg.StartedAt.Unix(), ExpiresAt:reg.ExpiresAt.Unix(), IssuedAt:now.Unix()}
		raw, err := json.Marshal(payload); if err != nil { writeJSON(w, http.StatusInternalServerError, map[string]string{"error":"signing_failed"}); return }
		sig := ed25519.Sign(privateKey, raw)
		token := base64.RawURLEncoding.EncodeToString(raw) + "." + base64.RawURLEncoding.EncodeToString(sig)
		writeJSON(w, http.StatusOK, trialResponse{Payload:payload, Token:token, Existing:!created})
	})

	mux.HandleFunc("POST /v1/license/challenge", func(w http.ResponseWriter, r *http.Request) {
		r.Body = http.MaxBytesReader(w, r.Body, 8*1024)
		var req activationChallengeRequest
		dec := json.NewDecoder(r.Body); dec.DisallowUnknownFields()
		if err := dec.Decode(&req); err != nil { writeJSON(w, http.StatusBadRequest, map[string]string{"error":"invalid_request"}); return }
		pub, fingerprint, err := validateBoundDevicePublicKey(req.InstallationID, req.PublicKey, req.Fingerprint)
		if err != nil { writeJSON(w, http.StatusBadRequest, map[string]string{"error":err.Error()}); return }
		nonce := make([]byte, 32)
		if _, err := rand.Read(nonce); err != nil { writeJSON(w, http.StatusInternalServerError, map[string]string{"error":"challenge_generation_failed"}); return }
		now := time.Now().UTC(); id := uuid.NewString(); expires := now.Add(activationChallengeTTL)
		if err := store.CreateActivationChallenge(id, fingerprint, pub, nonce, expires); err != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]string{"error":"challenge_storage_failed"}); return
		}
		writeJSON(w, http.StatusOK, activationChallengeResponse{ChallengeID:id, Challenge:base64.StdEncoding.EncodeToString(nonce), ExpiresAt:expires.Unix()})
	})

	mux.HandleFunc("POST /v1/license/activate", func(w http.ResponseWriter, r *http.Request) {
		r.Body = http.MaxBytesReader(w, r.Body, 16*1024)
		var req activationRequest
		dec := json.NewDecoder(r.Body); dec.DisallowUnknownFields()
		if err := dec.Decode(&req); err != nil { writeJSON(w, http.StatusBadRequest, map[string]string{"error":"invalid_request"}); return }
		key := strings.ToUpper(strings.TrimSpace(req.ActivationKey))
		if len(key) < 12 || len(key) > 80 { writeJSON(w, http.StatusBadRequest, map[string]string{"error":"invalid_activation_key"}); return }
		pub, fingerprint, err := validateBoundDevicePublicKey(req.InstallationID, req.PublicKey, req.Fingerprint)
		if err != nil { writeJSON(w, http.StatusBadRequest, map[string]string{"error":err.Error()}); return }
		nonce, err := base64.StdEncoding.DecodeString(req.Challenge)
		if err != nil || len(nonce) != 32 { writeJSON(w, http.StatusBadRequest, map[string]string{"error":"invalid_challenge"}); return }
		signature, err := base64.StdEncoding.DecodeString(req.Signature)
		if err != nil || !verifyDeviceSignature(req.InstallationID, pub, nonce, signature) {
			writeJSON(w, http.StatusForbidden, map[string]string{"error":"device_proof_invalid"}); return
		}
		now := time.Now().UTC()
		if err := store.ConsumeActivationChallenge(req.ChallengeID, fingerprint, pub, nonce, now); err != nil {
			writeJSON(w, http.StatusForbidden, map[string]string{"error":err.Error()}); return
		}
		keySum := sha256.Sum256([]byte(key))
		activated, err := store.ActivateLicense(hex.EncodeToString(keySum[:]), fingerprint, pub, now)
		if err != nil {
			status := http.StatusForbidden
			if strings.Contains(err.Error(), "not_found") { status = http.StatusNotFound }
			if strings.Contains(err.Error(), "database") { status = http.StatusInternalServerError }
			writeJSON(w, status, map[string]string{"error":err.Error()}); return
		}
		expires := int64(4102444800); if activated.ExpiresAt != nil { expires = activated.ExpiresAt.Unix() }
		payload := licensePayload{Type:"license", Product:"DTIT_REPAIR_AI", LicenseID:activated.LicenseID, Plan:activated.Plan, Features:activated.Features, DeviceFingerprint:fingerprint, IssuedAt:now.Unix(), ExpiresAt:expires, OfflineGraceUntil:now.Add(7*24*time.Hour).Unix()}
		raw, err := json.Marshal(payload); if err != nil { writeJSON(w, http.StatusInternalServerError, map[string]string{"error":"signing_failed"}); return }
		sig := ed25519.Sign(privateKey, raw)
		token := base64.RawURLEncoding.EncodeToString(raw) + "." + base64.RawURLEncoding.EncodeToString(sig)
		writeJSON(w, http.StatusOK, map[string]any{"status":"activated", "payload":payload, "token":token})
	})
	return mux
}

// validateBoundDevicePublicKey supports software Installation ID keys and legacy TPM CNG blobs.
func validateBoundDevicePublicKey(installationID, encoded, suppliedFingerprint string) ([]byte, string, error) {
	if installationID == "" { return validateLegacyTPMKey(encoded, suppliedFingerprint) }
	parsedID, err := uuid.Parse(installationID)
	if err != nil || parsedID.Version() != 4 { return nil, "", errors.New("invalid_installation_id") }
	pub, err := base64.StdEncoding.DecodeString(encoded)
	if err != nil || len(pub) < 64 || len(pub) > 512 { return nil, "", errors.New("invalid_public_key") }
	parsed, err := x509.ParsePKIXPublicKey(pub)
	if err != nil { return nil, "", errors.New("invalid_public_key") }
	key, ok := parsed.(*ecdsa.PublicKey)
	if !ok || key.Curve != elliptic.P256() || !key.Curve.IsOnCurve(key.X, key.Y) { return nil, "", errors.New("unsupported_public_key") }
	sum := sha256.Sum256([]byte("DTIT_INSTALLATION_V1\n" + strings.ToLower(installationID) + "\n" + base64.RawURLEncoding.EncodeToString(pub)))
	fingerprint := hex.EncodeToString(sum[:])
	if !strings.EqualFold(suppliedFingerprint, fingerprint) { return nil, "", errors.New("fingerprint_mismatch") }
	return pub, fingerprint, nil
}

func validateLegacyTPMKey(encoded, suppliedFingerprint string) ([]byte, string, error) {
	pub, err := base64.StdEncoding.DecodeString(encoded)
	if err != nil || len(pub) != 72 || binary.LittleEndian.Uint32(pub[:4]) != 0x31534345 || binary.LittleEndian.Uint32(pub[4:8]) != 32 { return nil, "", errors.New("invalid_public_key") }
	x, y := elliptic.Unmarshal(elliptic.P256(), append([]byte{4}, pub[8:]...))
	if x == nil || y == nil { return nil, "", errors.New("invalid_public_key") }
	sum := sha256.Sum256(pub); fingerprint := hex.EncodeToString(sum[:])
	if !strings.EqualFold(suppliedFingerprint, fingerprint) { return nil, "", errors.New("fingerprint_mismatch") }
	return pub, fingerprint, nil
}

func verifyDeviceSignature(installationID string, publicKey, message, signature []byte) bool {
	if installationID == "" { return verifyLegacyTPMSignature(publicKey, message, signature) }
	parsed, err := x509.ParsePKIXPublicKey(publicKey)
	if err != nil { return false }
	key, ok := parsed.(*ecdsa.PublicKey)
	if !ok || key.Curve != elliptic.P256() { return false }
	digest := sha256.Sum256(message)
	return ecdsa.VerifyASN1(key, digest[:], signature)
}

func verifyTPMSignature(publicBlob, message, signature []byte) bool {
	return verifyLegacyTPMSignature(publicBlob, message, signature)
}

func verifyLegacyTPMSignature(publicBlob, message, signature []byte) bool {
	if len(publicBlob) != 72 || len(signature) != 64 { return false }
	x, y := elliptic.Unmarshal(elliptic.P256(), append([]byte{4}, publicBlob[8:]...))
	if x == nil || y == nil { return false }
	pub := ecdsa.PublicKey{Curve:elliptic.P256(), X:x, Y:y}
	r := new(big.Int).SetBytes(signature[:32]); ss := new(big.Int).SetBytes(signature[32:])
	digest := sha256.Sum256(message)
	return ecdsa.Verify(&pub, digest[:], r, ss)
}
func VerifySignedToken(token string, publicKey ed25519.PublicKey) (json.RawMessage, bool) {
	parts := strings.Split(token, "."); if len(parts) != 2 { return nil, false }
	payload, err1 := base64.RawURLEncoding.DecodeString(parts[0]); sig, err2 := base64.RawURLEncoding.DecodeString(parts[1])
	if err1 != nil || err2 != nil || !ed25519.Verify(publicKey, payload, sig) { return nil, false }
	return json.RawMessage(payload), true
}
func writeJSON(w http.ResponseWriter, status int, value any) {
	w.Header().Set("Content-Type", "application/json"); w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status); _ = json.NewEncoder(w).Encode(value)
}
