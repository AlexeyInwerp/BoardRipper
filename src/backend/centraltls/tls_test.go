package centraltls

import (
	"crypto/tls"
	"crypto/x509"
	"encoding/pem"
	"os"
	"path/filepath"
	"testing"
)

func TestEnsureCreatesReusableServerIdentity(t *testing.T) {
	dir:=t.TempDir()
	files,err:=Ensure(dir,"repair-server.local")
	if err!=nil { t.Fatal(err) }
	if _,err:=os.Stat(files.Certificate); err!=nil { t.Fatal(err) }
	if _,err:=os.Stat(files.PrivateKey); err!=nil { t.Fatal(err) }
	if _,err:=tls.LoadX509KeyPair(files.Certificate,files.PrivateKey); err!=nil { t.Fatal(err) }
	raw,err:=os.ReadFile(files.Certificate); if err!=nil { t.Fatal(err) }
	block,_:=pem.Decode(raw); if block==nil { t.Fatal("certificate PEM missing") }
	cert,err:=x509.ParseCertificate(block.Bytes); if err!=nil { t.Fatal(err) }
	if !cert.IsCA || len(cert.IPAddresses)==0 || len(cert.DNSNames)==0 { t.Fatalf("missing trust/SAN fields: %#v",cert) }
	again,err:=Ensure(dir,"repair-server.local")
	if err!=nil { t.Fatal(err) }
	if again!=files { t.Fatalf("identity paths changed: %#v",again) }
}

func TestEnsureRefusesPartialIdentity(t *testing.T) {
	dir:=t.TempDir()
	if err:=os.WriteFile(filepath.Join(dir,"central-server.crt"),[]byte("partial"),0600); err!=nil { t.Fatal(err) }
	if _,err:=Ensure(dir,""); err==nil { t.Fatal("partial identity should not be silently replaced") }
}
