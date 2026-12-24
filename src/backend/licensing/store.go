package licensing

import (
	"database/sql"
	"encoding/json"
	"errors"
	"time"

	_ "modernc.org/sqlite"
)

type TrialRegistration struct {
	TrialID     string
	Fingerprint string
	PublicKey   []byte
	StartedAt   time.Time
	ExpiresAt   time.Time
}

type Store struct { db *sql.DB }

type LicenseRecord struct { LicenseID string; KeyHash string; Plan string; Features []string; ExpiresAt *time.Time; MaxDevices int; Status string; BoundFingerprint string }

func OpenStore(path string) (*Store, error) {
	db, err := sql.Open("sqlite", path)
	if err != nil { return nil, err }
	db.SetMaxOpenConns(1)
	if _, err = db.Exec(`
CREATE TABLE IF NOT EXISTS trial_registrations (
  fingerprint TEXT PRIMARY KEY,
  trial_id TEXT NOT NULL UNIQUE,
  public_key BLOB NOT NULL,
  started_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_trial_expiry ON trial_registrations(expires_at);
CREATE TABLE IF NOT EXISTS license_keys (
  license_id TEXT PRIMARY KEY,
  key_hash TEXT NOT NULL UNIQUE,
  plan TEXT NOT NULL,
  features TEXT NOT NULL DEFAULT '[]',
  expires_at INTEGER,
  max_devices INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL DEFAULT 'active',
  created_at INTEGER NOT NULL,
  bound_fingerprint TEXT
);
CREATE TABLE IF NOT EXISTS license_device_bindings (
  license_id TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  public_key BLOB NOT NULL,
  bound_at INTEGER NOT NULL,
  PRIMARY KEY(license_id, fingerprint),
  FOREIGN KEY(license_id) REFERENCES license_keys(license_id)
);
CREATE TABLE IF NOT EXISTS license_challenges (
  challenge_id TEXT PRIMARY KEY,
  fingerprint TEXT NOT NULL,
  public_key BLOB NOT NULL,
  challenge BLOB NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_license_challenge_expiry ON license_challenges(expires_at);
`); err != nil { db.Close(); return nil, err }
	// Upgrade existing license databases without discarding issued keys.
	var hasFeatures, hasBoundFingerprint bool
	rows, err := db.Query("PRAGMA table_info(license_keys)")
	if err != nil { db.Close(); return nil, err }
	for rows.Next() {
		var cid, notnull, pk int
		var name, typ string
		var defaultValue any
		if err := rows.Scan(&cid, &name, &typ, &notnull, &defaultValue, &pk); err != nil { rows.Close(); db.Close(); return nil, err }
		if name == "features" { hasFeatures = true }; if name == "bound_fingerprint" { hasBoundFingerprint = true }
	}
	if err := rows.Close(); err != nil { db.Close(); return nil, err }
	if !hasFeatures {
		if _, err := db.Exec("ALTER TABLE license_keys ADD COLUMN features TEXT NOT NULL DEFAULT '[]'"); err != nil { db.Close(); return nil, err }
	}
	if !hasBoundFingerprint {
		if _, err := db.Exec("ALTER TABLE license_keys ADD COLUMN bound_fingerprint TEXT"); err != nil { db.Close(); return nil, err }
	}
	// Backfill legacy rows using the explicit plan policy. Unknown plans stay
	// empty and therefore receive no feature access until an admin reissues
	// them with an explicit feature list.
	for plan, grants := range planFeatures {
		encoded, err := json.Marshal(grants)
		if err != nil { db.Close(); return nil, err }
		if _, err := db.Exec("UPDATE license_keys SET features=? WHERE lower(plan)=? AND (features IS NULL OR features='' OR features='[]')", string(encoded), plan); err != nil {
			db.Close(); return nil, err
		}
	}
	return &Store{db: db}, nil
}

func (s *Store) Close() error { return s.db.Close() }

func nullableFingerprint(value string) any { if value == "" { return nil }; return value }

func (s *Store) RegisterTrial(fingerprint string, publicKey []byte, trialID string, now time.Time) (TrialRegistration, bool, error) {
	tx, err := s.db.Begin()
	if err != nil { return TrialRegistration{}, false, err }
	defer tx.Rollback()
	var existing TrialRegistration
	var started, expires int64
	err = tx.QueryRow("SELECT trial_id, fingerprint, public_key, started_at, expires_at FROM trial_registrations WHERE fingerprint = ?", fingerprint).
		Scan(&existing.TrialID, &existing.Fingerprint, &existing.PublicKey, &started, &expires)
	if err == nil {
		existing.StartedAt, existing.ExpiresAt = time.Unix(started, 0).UTC(), time.Unix(expires, 0).UTC()
		return existing, false, nil
	}
	if !errors.Is(err, sql.ErrNoRows) { return TrialRegistration{}, false, err }
	reg := TrialRegistration{TrialID: trialID, Fingerprint: fingerprint, PublicKey: publicKey, StartedAt: now.UTC(), ExpiresAt: now.UTC().Add(15 * 24 * time.Hour)}
	_, err = tx.Exec("INSERT INTO trial_registrations(fingerprint, trial_id, public_key, started_at, expires_at) VALUES(?,?,?,?,?)",
		reg.Fingerprint, reg.TrialID, reg.PublicKey, reg.StartedAt.Unix(), reg.ExpiresAt.Unix())
	if err != nil { return TrialRegistration{}, false, err }
	if err = tx.Commit(); err != nil { return TrialRegistration{}, false, err }
	return reg, true, nil
}

func (s *Store) CreateLicense(record LicenseRecord, now time.Time) error {
	features, err := NormalizeFeatures(record.Features)
	if err != nil { return err }
	if record.LicenseID == "" || record.KeyHash == "" || record.Plan == "" || record.MaxDevices < 1 {
		return errors.New("invalid license record")
	}
	var expiry any
	if record.ExpiresAt != nil { expiry = record.ExpiresAt.UTC().Unix() }
	featuresJSON, err := json.Marshal(features)
	if err != nil { return err }
	_, err = s.db.Exec("INSERT INTO license_keys(license_id,key_hash,plan,features,expires_at,max_devices,status,created_at,bound_fingerprint) VALUES(?,?,?,?,?,?,?,?,?)",
		record.LicenseID, record.KeyHash, record.Plan, string(featuresJSON), expiry, record.MaxDevices, "active", now.UTC().Unix(), nullableFingerprint(record.BoundFingerprint))
	return err
}


type ActivatedLicense struct {
	LicenseID string
	Plan string
	Features []string
	ExpiresAt *time.Time
	Fingerprint string
}

func (s *Store) ActivateLicense(keyHash, fingerprint string, publicKey []byte, now time.Time) (ActivatedLicense, error) {
	tx, err := s.db.Begin()
	if err != nil { return ActivatedLicense{}, err }
	defer tx.Rollback()
	var rec LicenseRecord
	var expiry sql.NullInt64
	var featuresJSON string
	err = tx.QueryRow("SELECT license_id,key_hash,plan,features,expires_at,max_devices,status,COALESCE(bound_fingerprint,'') FROM license_keys WHERE key_hash=?", keyHash).
		Scan(&rec.LicenseID,&rec.KeyHash,&rec.Plan,&featuresJSON,&expiry,&rec.MaxDevices,&rec.Status,&rec.BoundFingerprint)
	if errors.Is(err, sql.ErrNoRows) { return ActivatedLicense{}, errors.New("license_key_not_found") }
	if err != nil { return ActivatedLicense{}, err }
	if rec.Status != "active" { return ActivatedLicense{}, errors.New("license_not_active") }
	if rec.BoundFingerprint != "" && rec.BoundFingerprint != fingerprint { return ActivatedLicense{}, errors.New("installation_identity_mismatch") }
	if err := json.Unmarshal([]byte(featuresJSON), &rec.Features); err != nil { return ActivatedLicense{}, errors.New("license_features_invalid") }
	rec.Features, err = NormalizeFeatures(rec.Features)
	if err != nil { return ActivatedLicense{}, errors.New("license_features_invalid") }
	if expiry.Valid {
		t := time.Unix(expiry.Int64,0).UTC()
		rec.ExpiresAt = &t
		if !now.Before(t) { return ActivatedLicense{}, errors.New("license_expired") }
	}
	var count int
	if err=tx.QueryRow("SELECT COUNT(*) FROM license_device_bindings WHERE license_id=?",rec.LicenseID).Scan(&count); err != nil { return ActivatedLicense{},err }
	var existing int
	err=tx.QueryRow("SELECT 1 FROM license_device_bindings WHERE license_id=? AND fingerprint=?",rec.LicenseID,fingerprint).Scan(&existing)
	if err != nil && !errors.Is(err,sql.ErrNoRows) { return ActivatedLicense{},err }
	if errors.Is(err,sql.ErrNoRows) {
		if count >= rec.MaxDevices { return ActivatedLicense{}, errors.New("device_limit_reached") }
		if _,err=tx.Exec("INSERT INTO license_device_bindings(license_id,fingerprint,public_key,bound_at) VALUES(?,?,?,?)",rec.LicenseID,fingerprint,publicKey,now.UTC().Unix()); err != nil { return ActivatedLicense{},err }
	}
	if err=tx.Commit(); err != nil { return ActivatedLicense{},err }
	return ActivatedLicense{LicenseID:rec.LicenseID,Plan:rec.Plan,Features:rec.Features,ExpiresAt:rec.ExpiresAt,Fingerprint:fingerprint},nil
}
