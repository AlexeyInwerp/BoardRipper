package licensing

import (
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/sha256"
	"crypto/x509"
	"encoding/base64"
	"encoding/hex"
	"testing"

	"github.com/google/uuid"
)

func TestInstallationIDPublicKeyValidationAndProof(t *testing.T) {
	privateKey, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil { t.Fatal(err) }
	der, err := x509.MarshalPKIXPublicKey(&privateKey.PublicKey)
	if err != nil { t.Fatal(err) }
	installationID := uuid.NewString()
	sum := sha256.Sum256([]byte("DTIT_INSTALLATION_V1\n" + installationID + "\n" + base64.RawURLEncoding.EncodeToString(der)))
	fingerprint := hex.EncodeToString(sum[:])

	parsed, actual, err := validateBoundDevicePublicKey(installationID, base64.StdEncoding.EncodeToString(der), fingerprint)
	if err != nil { t.Fatalf("valid installation identity rejected: %v", err) }
	if actual != fingerprint { t.Fatalf("fingerprint mismatch: got %s want %s", actual, fingerprint) }

	challenge := []byte("32-byte-test-challenge-material!!")
	digest := sha256.Sum256(challenge)
	signature, err := ecdsa.SignASN1(rand.Reader, privateKey, digest[:])
	if err != nil { t.Fatal(err) }
	if !verifyDeviceSignature(installationID, parsed, challenge, signature) { t.Fatal("valid software-key proof rejected") }
	if verifyDeviceSignature(installationID, parsed, []byte("altered challenge"), signature) { t.Fatal("altered challenge accepted") }
}

func TestInstallationIDValidationRejectsMismatches(t *testing.T) {
	privateKey, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil { t.Fatal(err) }
	der, err := x509.MarshalPKIXPublicKey(&privateKey.PublicKey)
	if err != nil { t.Fatal(err) }
	installationID := uuid.NewString()
	sum := sha256.Sum256([]byte("DTIT_INSTALLATION_V1\n" + installationID + "\n" + base64.RawURLEncoding.EncodeToString(der)))
	fingerprint := hex.EncodeToString(sum[:])

	if _, _, err := validateBoundDevicePublicKey("not-a-uuid", base64.StdEncoding.EncodeToString(der), fingerprint); err == nil { t.Fatal("invalid installation UUID accepted") }
	if _, _, err := validateBoundDevicePublicKey(installationID, base64.StdEncoding.EncodeToString(der), "00"); err == nil { t.Fatal("fingerprint mismatch accepted") }
	if _, _, err := validateBoundDevicePublicKey(installationID, base64.StdEncoding.EncodeToString([]byte("not a key")), fingerprint); err == nil { t.Fatal("malformed public key accepted") }
}
