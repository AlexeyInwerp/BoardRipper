package centralauth

import (
	"context"
	"crypto/rand"
	"database/sql"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"
)

// ResetSuperAdminPasswordOffline changes only the existing enabled Super Admin
// credential, revokes that account's sessions, and appends an audit event.
// It deliberately opens SQLite directly instead of Store.Open: Store.Open runs
// startup schema/role initialization, which is not appropriate for recovery.
func ResetSuperAdminPasswordOffline(ctx context.Context, databasePath, newPassword string) (int64, error) {
	if !validPassword(newPassword) {
		return 0, fmt.Errorf("password must contain 12 to 256 characters")
	}
	absolute, err := filepath.Abs(databasePath)
	if err != nil { return 0, fmt.Errorf("resolve database path: %w", err) }
	info, err := os.Lstat(absolute)
	if err != nil { return 0, fmt.Errorf("inspect Central database: %w", err) }
	if !info.Mode().IsRegular() || info.Mode()&os.ModeSymlink != 0 || !strings.EqualFold(filepath.Base(absolute), "central-auth.db") {
		return 0, fmt.Errorf("refusing unexpected Central database file")
	}

	db, err := sql.Open("sqlite", absolute)
	if err != nil { return 0, fmt.Errorf("open Central database: %w", err) }
	defer db.Close()
	db.SetMaxOpenConns(1)
	if _, err := db.ExecContext(ctx, "PRAGMA busy_timeout=5000"); err != nil { return 0, err }

	tx, err := db.BeginTx(ctx, nil)
	if err != nil { return 0, fmt.Errorf("begin recovery transaction: %w", err) }
	defer tx.Rollback()

	var adminCount int
	if err := tx.QueryRowContext(ctx, "SELECT COUNT(*) FROM central_users WHERE role='super_admin'").Scan(&adminCount); err != nil {
		return 0, fmt.Errorf("read Super Admin inventory: %w", err)
	}
	if adminCount != 1 { return 0, fmt.Errorf("recovery requires exactly one existing Super Admin; found %d", adminCount) }

	var userID int64
	var username string
	var enabled int
	if err := tx.QueryRowContext(ctx, "SELECT id,username,enabled FROM central_users WHERE role='super_admin'").Scan(&userID,&username,&enabled); err != nil {
		return 0, fmt.Errorf("locate existing Super Admin: %w", err)
	}
	if enabled != 1 { return 0, fmt.Errorf("the existing Super Admin account is disabled; recovery will not enable or alter account state") }

	var roleAssignments int
	if err := tx.QueryRowContext(ctx, `SELECT COUNT(*) FROM central_user_roles ur
		JOIN central_roles r ON r.id=ur.role_id
		WHERE ur.user_id=? AND r.name='super_admin'`, userID).Scan(&roleAssignments); err != nil {
		return 0, fmt.Errorf("verify protected Super Admin role: %w", err)
	}
	if roleAssignments != 1 { return 0, fmt.Errorf("Super Admin role assignment is missing or ambiguous; refusing recovery") }

	salt := make([]byte, 16)
	if _, err := rand.Read(salt); err != nil { return 0, fmt.Errorf("generate password salt: %w", err) }
	hash := append(salt, passwordHash(newPassword, salt)...)
	result, err := tx.ExecContext(ctx, "UPDATE central_users SET password_hash=? WHERE id=? AND role='super_admin' AND enabled=1", hash, userID)
	if err != nil { return 0, fmt.Errorf("update Super Admin credential: %w", err) }
	changed, err := result.RowsAffected()
	if err != nil || changed != 1 { return 0, fmt.Errorf("credential update did not affect exactly one account") }

	sessions, err := tx.ExecContext(ctx, "UPDATE central_sessions SET revoked=1 WHERE user_id=? AND revoked=0", userID)
	if err != nil { return 0, fmt.Errorf("revoke Super Admin sessions: %w", err) }
	revoked, err := sessions.RowsAffected()
	if err != nil { return 0, fmt.Errorf("count revoked sessions: %w", err) }

	now := time.Now().UTC().Format(time.RFC3339Nano)
	_, err = tx.ExecContext(ctx, `INSERT INTO central_audit
		(occurred_at,user_id,username,role,source_ip,action,resource,result_code)
		VALUES(?,?,?,'super_admin','local-console','offline_super_admin_password_reset','local-offline-recovery',200)`,
		now,userID,username)
	if err != nil { return 0, fmt.Errorf("write recovery audit event: %w", err) }
	if err := tx.Commit(); err != nil { return 0, fmt.Errorf("commit recovery transaction: %w", err) }

	// The server must be stopped by the invoking local recovery wrapper. A
	// checkpoint consolidates the committed WAL transaction into the primary DB file.
	if _, err := db.ExecContext(ctx, "PRAGMA wal_checkpoint(TRUNCATE)"); err != nil {
		return revoked, fmt.Errorf("password was committed but SQLite WAL checkpoint was deferred; the WAL remains available for SQLite recovery: %w", err)
	}
	return revoked, nil
}
