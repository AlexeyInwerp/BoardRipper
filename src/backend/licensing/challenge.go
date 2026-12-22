package licensing

import (
	"crypto/subtle"
	"database/sql"
	"errors"
	"time"

	_ "modernc.org/sqlite"
)

// CreateActivationChallenge stores a one-time, device-bound TPM challenge.
func (s *Store) CreateActivationChallenge(id, fingerprint string, publicKey, challenge []byte, expiresAt time.Time) error {
	_, err := s.db.Exec(`CREATE TABLE IF NOT EXISTS license_challenges (
		challenge_id TEXT PRIMARY KEY,
		fingerprint TEXT NOT NULL,
		public_key BLOB NOT NULL,
		challenge BLOB NOT NULL,
		expires_at INTEGER NOT NULL
	)`)
	if err != nil { return err }
	_, err = s.db.Exec("INSERT INTO license_challenges(challenge_id,fingerprint,public_key,challenge,expires_at) VALUES(?,?,?,?,?)",
		id, fingerprint, publicKey, challenge, expiresAt.UTC().Unix())
	return err
}

// ConsumeActivationChallenge atomically deletes a matching, unexpired challenge.
// A successful call can happen only once, preventing replay.
func (s *Store) ConsumeActivationChallenge(id, fingerprint string, publicKey, challenge []byte, now time.Time) error {
	tx, err := s.db.Begin()
	if err != nil { return err }
	defer tx.Rollback()
	var storedFingerprint string
	var storedPublic, storedChallenge []byte
	var expiry int64
	err = tx.QueryRow("SELECT fingerprint,public_key,challenge,expires_at FROM license_challenges WHERE challenge_id=?", id).
		Scan(&storedFingerprint, &storedPublic, &storedChallenge, &expiry)
	if errors.Is(err, sql.ErrNoRows) { return errors.New("challenge_invalid_or_replayed") }
	if err != nil { return err }
	if storedFingerprint != fingerprint || !equalBytes(storedPublic, publicKey) ||
		!equalBytes(storedChallenge, challenge) || now.UTC().Unix() >= expiry {
		return errors.New("challenge_invalid_or_expired")
	}
	if _, err = tx.Exec("DELETE FROM license_challenges WHERE challenge_id=?", id); err != nil { return err }
	return tx.Commit()
}

func equalBytes(a, b []byte) bool {
	if len(a) != len(b) { return false }
	return subtle.ConstantTimeCompare(a, b) == 1
}
