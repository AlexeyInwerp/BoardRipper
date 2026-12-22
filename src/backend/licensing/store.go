package licensing

import (
	"database/sql"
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

type LicenseRecord struct { LicenseID string; KeyHash string; Plan string; ExpiresAt *time.Time; MaxDevices int; Status string }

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
  expires_at INTEGER,
  max_devices INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL DEFAULT 'active',
  created_at INTEGER NOT NULL
);
`); err != nil { db.Close(); return nil, err }
	return &Store{db: db}, nil
}

func (s *Store) Close() error { return s.db.Close() }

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
	if record.LicenseID == "" || record.KeyHash == "" || record.Plan == "" || record.MaxDevices < 1 {
		return errors.New("invalid license record")
	}
	var expiry any
	if record.ExpiresAt != nil { expiry = record.ExpiresAt.UTC().Unix() }
	_, err := s.db.Exec("INSERT INTO license_keys(license_id,key_hash,plan,expires_at,max_devices,status,created_at) VALUES(?,?,?,?,?,?,?)",
		record.LicenseID, record.KeyHash, record.Plan, expiry, record.MaxDevices, "active", now.UTC().Unix())
	return err
}
