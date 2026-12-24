// Package centraltls creates the private, self-signed TLS identity for a
// single-site DTIT Central LAN server. The public certificate is distributed
// to clients for explicit Windows trust installation; the private key stays
// in the server data directory.
package centraltls

import (
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/pem"
	"fmt"
	"math/big"
	"net"
	"os"
	"path/filepath"
	"time"
)

type Files struct { Certificate string; PrivateKey string }

func Ensure(dataDir, extraDNS string) (Files, error) {
	if err := os.MkdirAll(dataDir, 0700); err != nil { return Files{}, err }
	files := Files{Certificate:filepath.Join(dataDir,"central-server.crt"),PrivateKey:filepath.Join(dataDir,"central-server.key")}
	_, certErr := os.Stat(files.Certificate)
	_, keyErr := os.Stat(files.PrivateKey)
	if certErr == nil && keyErr == nil {
		if _, err := tls.LoadX509KeyPair(files.Certificate,files.PrivateKey); err != nil { return Files{}, fmt.Errorf("existing central TLS pair is invalid: %w",err) }
		return files,nil
	}
	if !os.IsNotExist(certErr) && certErr != nil { return Files{}, certErr }
	if !os.IsNotExist(keyErr) && keyErr != nil { return Files{}, keyErr }
	if certErr == nil || keyErr == nil { return Files{}, fmt.Errorf("only one central TLS file exists; restore both or remove both to regenerate") }

	key,err:=ecdsa.GenerateKey(elliptic.P256(),rand.Reader)
	if err!=nil { return Files{},err }
	serial,err:=rand.Int(rand.Reader,new(big.Int).Lsh(big.NewInt(1),128))
	if err!=nil { return Files{},err }
	host,err:=os.Hostname()
	if err!=nil || host=="" { host="dtit-central" }
	dns:=[]string{host,"localhost"}
	if extraDNS!="" && extraDNS!=host { dns=append(dns,extraDNS) }
	ips:=[]net.IP{net.ParseIP("127.0.0.1"),net.ParseIP("::1")}
	if addrs,err:=net.InterfaceAddrs(); err==nil {
		for _,a:=range addrs {
			ip,_,e:=net.ParseCIDR(a.String())
			if e==nil && ip!=nil && !ip.IsLoopback() { ips=append(ips,ip) }
		}
	}
	template:=x509.Certificate{
		SerialNumber:serial,
		Subject:pkix.Name{CommonName:"DTIT Central LAN Server"},
		NotBefore:time.Now().Add(-5*time.Minute),
		NotAfter:time.Now().AddDate(5,0,0),
		KeyUsage:x509.KeyUsageDigitalSignature|x509.KeyUsageKeyEncipherment|x509.KeyUsageCertSign,
		ExtKeyUsage:[]x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth},
		BasicConstraintsValid:true,
		IsCA:true,
		DNSNames:dns,
		IPAddresses:ips,
	}
	der,err:=x509.CreateCertificate(rand.Reader,&template,&template,&key.PublicKey,key)
	if err!=nil { return Files{},err }
	keyDER,err:=x509.MarshalPKCS8PrivateKey(key)
	if err!=nil { return Files{},err }
	certPEM:=pem.EncodeToMemory(&pem.Block{Type:"CERTIFICATE",Bytes:der})
	keyPEM:=pem.EncodeToMemory(&pem.Block{Type:"PRIVATE KEY",Bytes:keyDER})
	if err:=writeExclusive(files.PrivateKey,keyPEM,0600); err!=nil { return Files{},err }
	if err:=writeExclusive(files.Certificate,certPEM,0644); err!=nil {
		_ = os.Remove(files.PrivateKey)
		return Files{},err
	}
	if _,err:=tls.LoadX509KeyPair(files.Certificate,files.PrivateKey); err!=nil { return Files{},err }
	return files,nil
}

func writeExclusive(path string, data []byte, mode os.FileMode) error {
	f,err:=os.OpenFile(path,os.O_WRONLY|os.O_CREATE|os.O_EXCL,mode)
	if err!=nil { return err }
	if _,err=f.Write(data); err!=nil { f.Close(); return err }
	if err=f.Sync(); err!=nil { f.Close(); return err }
	return f.Close()
}
