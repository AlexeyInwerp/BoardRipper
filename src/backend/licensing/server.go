package licensing

import (
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"strings"
	"time"

	"github.com/google/uuid"
)

type activationRequest struct { ActivationKey string `json:"activation_key"`; PublicKey string `json:"public_key"`; Fingerprint string `json:"fingerprint"` }

type licensePayload struct { Type string `json:"type"`; Product string `json:"product"`; LicenseID string `json:"license_id"`; Plan string `json:"plan"`; DeviceFingerprint string `json:"device_fingerprint"`; IssuedAt int64 `json:"issued_at"`; ExpiresAt int64 `json:"expires_at"`; OfflineGraceUntil int64 `json:"offline_grace_until"` }

type trialRequest struct {
	PublicKey string `json:"public_key"`
	Fingerprint string `json:"fingerprint"`
}

type trialPayload struct {
	Type string `json:"type"`
	Product string `json:"product"`
	TrialID string `json:"trial_id"`
	DeviceFingerprint string `json:"device_fingerprint"`
	StartedAt int64 `json:"started_at"`
	ExpiresAt int64 `json:"expires_at"`
	IssuedAt int64 `json:"issued_at"`
}

type trialResponse struct {
	Payload trialPayload `json:"payload"`
	Token string `json:"token"`
	Existing bool `json:"existing"`
}

func NewHandler(store *Store, privateKey ed25519.PrivateKey) http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /health", func(w http.ResponseWriter, _ *http.Request) {
		writeJSON(w, http.StatusOK, map[string]string{"status":"ok","service":"dtit-license-server"})
	})
	mux.HandleFunc("POST /v1/trial/register", func(w http.ResponseWriter, r *http.Request) {
		r.Body = http.MaxBytesReader(w, r.Body, 16*1024)
		var req trialRequest
		dec := json.NewDecoder(r.Body)
		dec.DisallowUnknownFields()
		if err := dec.Decode(&req); err != nil { writeJSON(w, http.StatusBadRequest, map[string]string{"error":"invalid_request"}); return }
		pub, err := base64.StdEncoding.DecodeString(req.PublicKey)
		if err != nil || len(pub) < 64 || len(pub) > 256 { writeJSON(w, http.StatusBadRequest, map[string]string{"error":"invalid_public_key"}); return }
		sum := sha256.Sum256(pub)
		fingerprint := hex.EncodeToString(sum[:])
		if !strings.EqualFold(req.Fingerprint, fingerprint) { writeJSON(w, http.StatusBadRequest, map[string]string{"error":"fingerprint_mismatch"}); return }
		now := time.Now().UTC()
		reg, created, err := store.RegisterTrial(fingerprint, pub, uuid.NewString(), now)
		if err != nil { writeJSON(w, http.StatusInternalServerError, map[string]string{"error":"trial_registration_failed"}); return }
		payload := trialPayload{Type:"trial", Product:"DTIT_REPAIR_AI", TrialID:reg.TrialID, DeviceFingerprint:reg.Fingerprint, StartedAt:reg.StartedAt.Unix(), ExpiresAt:reg.ExpiresAt.Unix(), IssuedAt:now.Unix()}
		raw, err := json.Marshal(payload)
		if err != nil { writeJSON(w, http.StatusInternalServerError, map[string]string{"error":"signing_failed"}); return }
		sig := ed25519.Sign(privateKey, raw)
		token := base64.RawURLEncoding.EncodeToString(raw) + "." + base64.RawURLEncoding.EncodeToString(sig)
		writeJSON(w, http.StatusOK, trialResponse{Payload:payload, Token:token, Existing:!created})
	})

	mux.HandleFunc("POST /v1/license/activate", func(w http.ResponseWriter, r *http.Request) {
		r.Body = http.MaxBytesReader(w, r.Body, 16*1024)
		var req activationRequest
		dec := json.NewDecoder(r.Body)
		dec.DisallowUnknownFields()
		if err := dec.Decode(&req); err != nil { writeJSON(w, http.StatusBadRequest, map[string]string{"error":"invalid_request"}); return }
		key := strings.ToUpper(strings.TrimSpace(req.ActivationKey))
		if len(key) < 12 || len(key) > 80 { writeJSON(w, http.StatusBadRequest, map[string]string{"error":"invalid_activation_key"}); return }
		pub, err := base64.StdEncoding.DecodeString(req.PublicKey)
		if err != nil || len(pub) < 32 || len(pub) > 512 { writeJSON(w, http.StatusBadRequest, map[string]string{"error":"invalid_public_key"}); return }
		sum := sha256.Sum256(pub)
		fingerprint := hex.EncodeToString(sum[:])
		if !strings.EqualFold(req.Fingerprint, fingerprint) { writeJSON(w, http.StatusBadRequest, map[string]string{"error":"fingerprint_mismatch"}); return }
		keySum := sha256.Sum256([]byte(key))
		now := time.Now().UTC()
		activated, err := store.ActivateLicense(hex.EncodeToString(keySum[:]), fingerprint, pub, now)
		if err != nil {
			status := http.StatusForbidden
			if strings.Contains(err.Error(), "not_found") { status = http.StatusNotFound }
			if strings.Contains(err.Error(), "database") { status = http.StatusInternalServerError }
			writeJSON(w, status, map[string]string{"error":err.Error()})
			return
		}
		expires := int64(4102444800)
		if activated.ExpiresAt != nil { expires = activated.ExpiresAt.Unix() }
		payload := licensePayload{Type:"license", Product:"DTIT_REPAIR_AI", LicenseID:activated.LicenseID, Plan:activated.Plan, DeviceFingerprint:fingerprint, IssuedAt:now.Unix(), ExpiresAt:expires, OfflineGraceUntil:now.Add(7*24*time.Hour).Unix()}
		raw, err := json.Marshal(payload)
		if err != nil { writeJSON(w, http.StatusInternalServerError, map[string]string{"error":"signing_failed"}); return }
		sig := ed25519.Sign(privateKey, raw)
		token := base64.RawURLEncoding.EncodeToString(raw) + "." + base64.RawURLEncoding.EncodeToString(sig)
		writeJSON(w, http.StatusOK, map[string]any{"status":"activated", "payload":payload, "token":token})
	})
	return mux
}

func VerifySignedToken(token string, publicKey ed25519.PublicKey) (json.RawMessage, bool) {
	parts := strings.Split(token, ".")
	if len(parts) != 2 { return nil, false }
	payload, err1 := base64.RawURLEncoding.DecodeString(parts[0])
	sig, err2 := base64.RawURLEncoding.DecodeString(parts[1])
	if err1 != nil || err2 != nil || !ed25519.Verify(publicKey, payload, sig) { return nil, false }
	return json.RawMessage(payload), true
}

func writeJSON(w http.ResponseWriter, status int, value any) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(value)
}

