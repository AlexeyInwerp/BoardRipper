package licensing

import (
 "crypto/sha256"
 "encoding/hex"
 "path/filepath"
 "testing"
 "time"
)

func TestActivateLicenseBindsDeviceAndEnforcesDeviceLimit(t *testing.T) {
 store,err:=OpenStore(filepath.Join(t.TempDir(),"activation.db")); if err!=nil { t.Fatal(err) }; defer store.Close()
 key:="DTIT-12345678-12345678-12345678-12345678"
 sum:=sha256.Sum256([]byte(key))
 now:=time.Now().UTC()
 if err:=store.CreateLicense(LicenseRecord{LicenseID:"lic-test",KeyHash:hex.EncodeToString(sum[:]),Plan:"professional",MaxDevices:1},now); err!=nil { t.Fatal(err) }
 first,err:=store.ActivateLicense(hex.EncodeToString(sum[:]),"fingerprint-one",[]byte("public-key-one"),now)
 if err!=nil || first.LicenseID!="lic-test" { t.Fatalf("first activation failed: %+v %v",first,err) }
 if _,err=store.ActivateLicense(hex.EncodeToString(sum[:]),"fingerprint-one",[]byte("public-key-one"),now); err!=nil { t.Fatalf("same device should reactivate: %v",err) }
 if _,err=store.ActivateLicense(hex.EncodeToString(sum[:]),"fingerprint-two",[]byte("public-key-two"),now); err==nil || err.Error()!="device_limit_reached" { t.Fatalf("expected device limit error, got %v",err) }
}

func TestActivateLicenseRejectsExpiredAndUnknownKeys(t *testing.T) {
 store,err:=OpenStore(filepath.Join(t.TempDir(),"activation.db")); if err!=nil { t.Fatal(err) }; defer store.Close()
 now:=time.Now().UTC()
 expired:=now.Add(-time.Hour)
 hash:=sha256.Sum256([]byte("EXPIRED-KEY"))
 if err:=store.CreateLicense(LicenseRecord{LicenseID:"expired",KeyHash:hex.EncodeToString(hash[:]),Plan:"basic",MaxDevices:1,ExpiresAt:&expired},now.Add(-48*time.Hour)); err!=nil { t.Fatal(err) }
 if _,err:=store.ActivateLicense(hex.EncodeToString(hash[:]),"fp",[]byte("pub"),now); err==nil || err.Error()!="license_expired" { t.Fatalf("expected expiry rejection, got %v",err) }
 if _,err:=store.ActivateLicense("missing","fp",[]byte("pub"),now); err==nil || err.Error()!="license_key_not_found" { t.Fatalf("expected unknown key rejection, got %v",err) }
}

func TestPreBoundLicenseRejectsDifferentInstallation(t *testing.T) {
 store, err := OpenStore(filepath.Join(t.TempDir(), "prebound.db"))
 if err != nil { t.Fatal(err) }
 defer store.Close()
 key := "DTIT-PREBOUND-KEY"
 sum := sha256.Sum256([]byte(key))
 now := time.Now().UTC()
 record := LicenseRecord{LicenseID:"lic-prebound", KeyHash:hex.EncodeToString(sum[:]), Plan:"professional", MaxDevices:1, BoundFingerprint:"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"}
 if err := store.CreateLicense(record, now); err != nil { t.Fatal(err) }
 if _, err := store.ActivateLicense(hex.EncodeToString(sum[:]), "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb", []byte("pub"), now); err == nil || err.Error() != "installation_identity_mismatch" {
  t.Fatalf("expected pre-bound installation mismatch, got %v", err)
 }
 activated, err := store.ActivateLicense(hex.EncodeToString(sum[:]), record.BoundFingerprint, []byte("pub"), now)
 if err != nil || activated.Fingerprint != record.BoundFingerprint { t.Fatalf("bound installation activation failed: %+v %v", activated, err) }
}
