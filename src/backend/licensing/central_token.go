package licensing

import (
	"crypto/ed25519"
	"crypto/x509"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"
)

type CentralEntitlement struct {
	LicenseID string
	Plan string
	DeviceFingerprint string
	Features []string
	ExpiresAt int64
}

// VerifyCentralLicenseToken verifies the existing DTIT Ed25519 license token
// before the central server stores its entitlement snapshot. The token remains
// the issuer-signed source of truth; client-supplied feature lists are ignored.
func VerifyCentralLicenseToken(token,publicKey string,now time.Time) (CentralEntitlement,error) {
	if token=="" || len(token)>16384 { return CentralEntitlement{},errors.New("license token missing or oversized") }
	if strings.TrimSpace(publicKey)=="" { return CentralEntitlement{},errors.New("DTIT license public key is not configured in the server installer") }
	parts:=strings.Split(token,".")
	if len(parts)!=2 { return CentralEntitlement{},errors.New("invalid license token format") }
	payload,err:=base64.RawURLEncoding.DecodeString(parts[0]); if err!=nil { return CentralEntitlement{},errors.New("invalid license payload encoding") }
	signature,err:=base64.RawURLEncoding.DecodeString(parts[1]); if err!=nil { return CentralEntitlement{},errors.New("invalid license signature encoding") }
	der,err:=base64.StdEncoding.DecodeString(strings.TrimSpace(publicKey)); if err!=nil { return CentralEntitlement{},errors.New("invalid configured public key encoding") }
	parsed,err:=x509.ParsePKIXPublicKey(der); if err!=nil { return CentralEntitlement{},errors.New("invalid configured public key") }
	pub,ok:=parsed.(ed25519.PublicKey); if !ok { return CentralEntitlement{},errors.New("DTIT license key must be Ed25519") }
	if !ed25519.Verify(pub,payload,signature) { return CentralEntitlement{},errors.New("license signature verification failed") }
	var claims map[string]json.RawMessage
	if err:=json.Unmarshal(payload,&claims); err!=nil { return CentralEntitlement{},errors.New("invalid license claims") }
	readString:=func(key string) string { var v string; _=json.Unmarshal(claims[key],&v); return v }
	readInt:=func(key string) int64 { var v int64; _=json.Unmarshal(claims[key],&v); return v }
	ent:=CentralEntitlement{
		LicenseID:readString("license_id"),
		Plan:readString("plan"),
		DeviceFingerprint:readString("device_fingerprint"),
		ExpiresAt:readInt("expires_at"),
	}
	if readString("type")!="license" || readString("product")!="DTIT_REPAIR_AI" ||
		ent.LicenseID=="" || ent.Plan=="" || ent.DeviceFingerprint=="" ||
		readInt("issued_at")<=0 || ent.ExpiresAt<=readInt("issued_at") ||
		readInt("offline_grace_until")<readInt("issued_at") {
		return CentralEntitlement{},errors.New("license claims are incomplete or for another product")
	}
	if readInt("issued_at")>now.UTC().Unix()+300 { return CentralEntitlement{},errors.New("license is not yet valid") }
	if ent.ExpiresAt<=now.UTC().Unix() { return CentralEntitlement{},errors.New("license has expired") }
	if err:=json.Unmarshal(claims["features"],&ent.Features); err!=nil { return CentralEntitlement{},errors.New("license feature claims are invalid") }
	normalized,err:=NormalizeFeatures(ent.Features); if err!=nil { return CentralEntitlement{},fmt.Errorf("license features: %w",err) }
	if len(normalized)!=len(ent.Features) { return CentralEntitlement{},errors.New("license contains duplicate feature claims") }
	ent.Features=normalized
	return ent,nil
}
