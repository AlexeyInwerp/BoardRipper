package licensing

import (
	"crypto/ed25519"
	"crypto/rand"
	"crypto/x509"
	"encoding/base64"
	"encoding/json"
	"testing"
	"time"
)

func signedTestLicense(t *testing.T,expires int64) (string,string) {
	t.Helper()
	pub,priv,err:=ed25519.GenerateKey(rand.Reader); if err!=nil { t.Fatal(err) }
	der,err:=x509.MarshalPKIXPublicKey(pub); if err!=nil { t.Fatal(err) }
	claims:=map[string]any{
		"type":"license","product":"DTIT_REPAIR_AI","license_id":"LIC-TEST-001",
		"plan":"professional","features":[]string{FeatureBoardViewer,FeatureDatabank,FeaturePDFViewer},
		"device_fingerprint":"DTIT-TEST-FINGERPRINT","issued_at":time.Now().UTC().Unix()-60,
		"expires_at":expires,"offline_grace_until":expires+7*24*60*60,
	}
	raw,err:=json.Marshal(claims); if err!=nil { t.Fatal(err) }
	sig:=ed25519.Sign(priv,raw)
	token:=base64.RawURLEncoding.EncodeToString(raw)+"."+base64.RawURLEncoding.EncodeToString(sig)
	return token,base64.StdEncoding.EncodeToString(der)
}

func TestVerifyCentralLicenseToken(t *testing.T) {
	exp:=time.Now().UTC().Add(24*time.Hour).Unix()
	token,key:=signedTestLicense(t,exp)
	ent,err:=VerifyCentralLicenseToken(token,key,time.Now().UTC())
	if err!=nil { t.Fatal(err) }
	if ent.LicenseID!="LIC-TEST-001" || !HasFeature(ent.Features,FeatureDatabank) { t.Fatalf("unexpected entitlement: %#v",ent) }
}

func TestVerifyCentralLicenseTokenRejectsTamperAndExpiry(t *testing.T) {
	exp:=time.Now().UTC().Add(-time.Minute).Unix()
	token,key:=signedTestLicense(t,exp)
	if _,err:=VerifyCentralLicenseToken(token,key,time.Now().UTC()); err==nil { t.Fatal("expired license accepted") }
	token,key=signedTestLicense(t,time.Now().UTC().Add(time.Hour).Unix())
	if _,err:=VerifyCentralLicenseToken(token+"x",key,time.Now().UTC()); err==nil { t.Fatal("tampered license accepted") }
}
