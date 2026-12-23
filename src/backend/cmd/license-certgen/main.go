package main

import (
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/pem"
	"flag"
	"fmt"
	"math/big"
	"net"
	"os"
	"path/filepath"
	"time"
)

func main() {
	ipText := flag.String("ip", "", "stable server LAN IPv4 address to include in certificate SAN")
	dnsName := flag.String("dns", "localhost", "optional server DNS name")
	certPath := flag.String("cert", "", "output PEM certificate path")
	keyPath := flag.String("key", "", "output PEM private key path (server only)")
	flag.Parse()
	ip := net.ParseIP(*ipText)
	if ip == nil || ip.To4() == nil || ip.IsLoopback() || ip.IsLinkLocalUnicast() {
		fatal("provide a stable private LAN IPv4 address with -ip")
	}
	if *certPath == "" || *keyPath == "" || filepath.Clean(*certPath) == filepath.Clean(*keyPath) {
		fatal("usage: license-certgen -ip 192.168.x.x -cert <public-cert.pem> -key <private-key.pem>")
	}
	if exists(*certPath) || exists(*keyPath) { fatal("refusing to overwrite existing TLS material") }
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader); if err != nil { fatal(err.Error()) }
	serialLimit := new(big.Int).Lsh(big.NewInt(1), 128)
	serial, err := rand.Int(rand.Reader, serialLimit); if err != nil { fatal(err.Error()) }
	now := time.Now().UTC()
	template := x509.Certificate{
		SerialNumber: serial,
		Subject: pkix.Name{CommonName: ip.String(), Organization: []string{"DigitalTest IT"}},
		NotBefore: now.Add(-5*time.Minute), NotAfter: now.AddDate(3,0,0),
		KeyUsage: x509.KeyUsageDigitalSignature,
		ExtKeyUsage: []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth},
		BasicConstraintsValid: true,
		IPAddresses: []net.IP{ip, net.ParseIP("127.0.0.1")},
		DNSNames: []string{"localhost"},
	}
	if *dnsName != "" && *dnsName != "localhost" { template.DNSNames = append(template.DNSNames, *dnsName) }
	der, err := x509.CreateCertificate(rand.Reader, &template, &template, &key.PublicKey, key); if err != nil { fatal(err.Error()) }
	keyDER, err := x509.MarshalPKCS8PrivateKey(key); if err != nil { fatal(err.Error()) }
	if err := os.MkdirAll(filepath.Dir(*certPath), 0700); err != nil { fatal(err.Error()) }
	if err := os.MkdirAll(filepath.Dir(*keyPath), 0700); err != nil { fatal(err.Error()) }
	if err := os.WriteFile(*certPath, pem.EncodeToMemory(&pem.Block{Type:"CERTIFICATE", Bytes:der}), 0644); err != nil { fatal(err.Error()) }
	if err := os.WriteFile(*keyPath, pem.EncodeToMemory(&pem.Block{Type:"PRIVATE KEY", Bytes:keyDER}), 0600); err != nil {
		_ = os.Remove(*certPath); fatal(err.Error())
	}
	fmt.Printf("TLS certificate created for IP SAN %s.\n", ip)
	fmt.Printf("Public certificate: %s\nPrivate TLS key: %s\n", *certPath, *keyPath)
	fmt.Println("Install the public certificate into Trusted Root on every approved client PC after verifying its SHA-256 fingerprint.")
}
func exists(path string) bool { _, err := os.Stat(path); return err == nil }
func fatal(message string) { fmt.Fprintln(os.Stderr, message); os.Exit(1) }
