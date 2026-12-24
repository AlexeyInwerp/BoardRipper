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
	"regexp"
	"strings"
	"time"
)

func main() {
	ipText := flag.String("ip", "", "optional current server LAN IPv4 address to include in certificate SAN")
	dnsName := flag.String("dns", "", "stable Windows computer name or DNS name clients will use")
	certPath := flag.String("cert", "", "output PEM certificate path")
	keyPath := flag.String("key", "", "output PEM private key path (server only)")
	flag.Parse()

	name := strings.TrimSpace(*dnsName)
	if !regexp.MustCompile(`^[A-Za-z0-9](?:[A-Za-z0-9.-]{0,251}[A-Za-z0-9])?$`).MatchString(name) || strings.Contains(name, "..") {
		fatal("provide a valid stable server hostname with -dns (for example DTIT-SERVER)")
	}
	var ip net.IP
	if strings.TrimSpace(*ipText) != "" {
		ip = net.ParseIP(*ipText)
		if ip == nil || ip.To4() == nil || ip.IsLoopback() || ip.IsLinkLocalUnicast() {
			fatal("optional -ip must be a valid non-loopback LAN IPv4 address")
		}
	}
	if *certPath == "" || *keyPath == "" || filepath.Clean(*certPath) == filepath.Clean(*keyPath) {
		fatal("usage: license-certgen -dns DTIT-SERVER [-ip 192.168.x.x] -cert <public-cert.pem> -key <private-key.pem>")
	}
	if exists(*certPath) || exists(*keyPath) {
		fatal("refusing to overwrite existing TLS material")
	}
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil { fatal(err.Error()) }
	serialLimit := new(big.Int).Lsh(big.NewInt(1), 128)
	serial, err := rand.Int(rand.Reader, serialLimit)
	if err != nil { fatal(err.Error()) }
	now := time.Now().UTC()
	template := x509.Certificate{
		SerialNumber: serial,
		Subject: pkix.Name{CommonName: name, Organization: []string{"DigitalTest IT"}},
		NotBefore: now.Add(-5*time.Minute), NotAfter: now.AddDate(3,0,0),
		KeyUsage: x509.KeyUsageDigitalSignature,
		ExtKeyUsage: []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth},
		BasicConstraintsValid: true,
		IPAddresses: []net.IP{net.ParseIP("127.0.0.1")},
		DNSNames: []string{name, "localhost"},
	}
	if ip != nil { template.IPAddresses = append(template.IPAddresses, ip) }
	der, err := x509.CreateCertificate(rand.Reader, &template, &template, &key.PublicKey, key)
	if err != nil { fatal(err.Error()) }
	keyDER, err := x509.MarshalPKCS8PrivateKey(key)
	if err != nil { fatal(err.Error()) }
	if err := os.MkdirAll(filepath.Dir(*certPath), 0700); err != nil { fatal(err.Error()) }
	if err := os.MkdirAll(filepath.Dir(*keyPath), 0700); err != nil { fatal(err.Error()) }
	if err := os.WriteFile(*certPath, pem.EncodeToMemory(&pem.Block{Type:"CERTIFICATE", Bytes:der}), 0644); err != nil { fatal(err.Error()) }
	if err := os.WriteFile(*keyPath, pem.EncodeToMemory(&pem.Block{Type:"PRIVATE KEY", Bytes:keyDER}), 0600); err != nil {
		_ = os.Remove(*certPath)
		fatal(err.Error())
	}
	fmt.Printf("TLS certificate created for stable DNS name %s", name)
	if ip != nil { fmt.Printf(" and current IP %s", ip) }
	fmt.Println(".")
	fmt.Printf("Client endpoint: https://%s:8788\n", name)
	fmt.Printf("Public certificate: %s\nPrivate TLS key: %s\n", *certPath, *keyPath)
	fmt.Println("Install the public certificate on each approved client after verifying its SHA-256 fingerprint.")
}
func exists(path string) bool { _, err := os.Stat(path); return err == nil }
func fatal(message string) { fmt.Fprintln(os.Stderr, message); os.Exit(1) }
