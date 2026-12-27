// Package centralauth provides the server-authoritative account and session
// layer for DTIT Central LAN deployments. It is deliberately independent of
// product licensing and trial activation.
package centralauth

import (
	"bufio"
	"bytes"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"database/sql"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"os"
	"path/filepath"
	"io"
	"net/http"
	"strings"
	"sync"
	"time"

	"golang.org/x/crypto/argon2"
	_ "modernc.org/sqlite"
	"boardripper/licensing"
)

const SessionLifetime = 12 * time.Hour

var (
	ErrNotConfigured = errors.New("central accounts are not configured")
	ErrAlreadySetup  = errors.New("central accounts are already configured")
	ErrUnauthorized  = errors.New("invalid or expired session")
	ErrForbidden     = errors.New("permission denied")
)

type Role string

const (
	RoleSuperAdmin Role = "super_admin"
	RoleUser       Role = "user"
)

type AccountInput struct {
	Username string `json:"username"`
	Password string `json:"password"`
	Role     Role   `json:"role"`
}

type Principal struct {
	ID         int64  `json:"id"`
	Username   string `json:"username"`
	Role       Role   `json:"role"`
	CustomRole string `json:"custom_role"`
	Session    string `json:"-"`
}

type Store struct {
	db *sql.DB
}

func Open(dataDir string) (*Store, error) {
	if err := os.MkdirAll(dataDir, 0700); err != nil { return nil, err }
	dbPath := filepath.Join(dataDir, "central-auth.db")
	db, err := sql.Open("sqlite", dbPath)
	if err != nil { return nil, err }
	db.SetMaxOpenConns(1)
	for _, pragma := range []string{"PRAGMA journal_mode=WAL", "PRAGMA foreign_keys=ON", "PRAGMA busy_timeout=5000"} {
		if _, err := db.Exec(pragma); err != nil { db.Close(); return nil, err }
	}
	s := &Store{db: db}
	for _, q := range []string{
		`CREATE TABLE IF NOT EXISTS central_users (
			id INTEGER PRIMARY KEY AUTOINCREMENT,
			username TEXT NOT NULL COLLATE NOCASE UNIQUE,
			role TEXT NOT NULL CHECK(role IN ('super_admin','user')),
			password_hash BLOB NOT NULL,
			enabled INTEGER NOT NULL DEFAULT 1,
			created_at TEXT NOT NULL
		)`,
		`CREATE TABLE IF NOT EXISTS central_sessions (
			token_hash BLOB PRIMARY KEY,
			user_id INTEGER NOT NULL REFERENCES central_users(id),
			created_at TEXT NOT NULL,
			expires_at TEXT NOT NULL,
			revoked INTEGER NOT NULL DEFAULT 0
		)`,
		`CREATE INDEX IF NOT EXISTS central_sessions_user_idx ON central_sessions(user_id)`,
		`CREATE TABLE IF NOT EXISTS central_entitlement (
			id INTEGER PRIMARY KEY CHECK(id=1),
			license_id TEXT NOT NULL,
			plan TEXT NOT NULL,
			device_fingerprint TEXT NOT NULL,
			features TEXT NOT NULL,
			expires_at INTEGER NOT NULL,
			verified_at TEXT NOT NULL
		)`,
		`CREATE TABLE IF NOT EXISTS central_roles (
			id INTEGER PRIMARY KEY AUTOINCREMENT,
			name TEXT NOT NULL COLLATE NOCASE UNIQUE,
			description TEXT NOT NULL DEFAULT '',
			is_system INTEGER NOT NULL DEFAULT 0,
			created_at TEXT NOT NULL
		)`,
		`CREATE TABLE IF NOT EXISTS central_permissions (
			permission_key TEXT PRIMARY KEY,
			description TEXT NOT NULL
		)`,
		`CREATE TABLE IF NOT EXISTS central_role_permissions (
			role_id INTEGER NOT NULL REFERENCES central_roles(id) ON DELETE CASCADE,
			permission_key TEXT NOT NULL REFERENCES central_permissions(permission_key) ON DELETE CASCADE,
			PRIMARY KEY(role_id,permission_key)
		)`,
		`CREATE TABLE IF NOT EXISTS central_user_roles (
			user_id INTEGER PRIMARY KEY REFERENCES central_users(id) ON DELETE CASCADE,
			role_id INTEGER NOT NULL REFERENCES central_roles(id)
		)`,
		`CREATE TABLE IF NOT EXISTS central_audit (
			id INTEGER PRIMARY KEY AUTOINCREMENT,
			occurred_at TEXT NOT NULL,
			user_id INTEGER,
			username TEXT NOT NULL,
			role TEXT NOT NULL,
			source_ip TEXT NOT NULL,
			action TEXT NOT NULL,
			resource TEXT NOT NULL,
			result_code INTEGER NOT NULL
		)`,
		`CREATE TABLE IF NOT EXISTS central_vault_acl (
			id INTEGER PRIMARY KEY AUTOINCREMENT,
			subject_type TEXT NOT NULL CHECK(subject_type IN ('user','role')),
			subject_id TEXT NOT NULL,
			resource_path TEXT NOT NULL,
			permission TEXT NOT NULL CHECK(permission IN ('read','upload','download','modify','delete','manage')),
			effect TEXT NOT NULL CHECK(effect IN ('allow','deny')),
			inherit INTEGER NOT NULL DEFAULT 1 CHECK(inherit IN (0,1)),
			created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
			UNIQUE(subject_type,subject_id,resource_path,permission,effect)
		)`,
		`CREATE INDEX IF NOT EXISTS central_vault_acl_lookup_idx ON central_vault_acl(permission,subject_type,subject_id)`,
	} {
		if _, err := db.Exec(q); err != nil { db.Close(); return nil, err }
	}
	if err := s.ensureRolePermissionSchema(); err != nil { db.Close(); return nil, err }
	return s, nil
}

func (s *Store) Close() error { return s.db.Close() }


// HealthSummary returns redacted operational aggregates for the Super Admin
// dashboard. It never returns session identifiers, token hashes, or source IPs.
func (s *Store) HealthSummary(ctx context.Context, window time.Duration) (map[string]any, error) {
	if window <= 0 || window > time.Hour { window = 15 * time.Minute }
	cutoff := time.Now().UTC().Add(-window).Format(time.RFC3339Nano)
	var active, recent, failures int64
	if err := s.db.QueryRowContext(ctx, `SELECT COUNT(*) FROM central_sessions
		JOIN central_users ON central_users.id=central_sessions.user_id
		WHERE central_sessions.revoked=0 AND central_users.enabled=1 AND central_sessions.expires_at>?`,
		time.Now().UTC().Format(time.RFC3339Nano)).Scan(&active); err != nil { return nil, err }
	if err := s.db.QueryRowContext(ctx, `SELECT COUNT(*) FROM central_audit
		WHERE occurred_at>=? AND result_code>=200 AND result_code<400 AND action<>'network_health_view' AND resource<>'GET /api/admin/network/health'`, cutoff).Scan(&recent); err != nil { return nil, err }
	if err := s.db.QueryRowContext(ctx, `SELECT COUNT(*) FROM central_audit
		WHERE occurred_at>=? AND (result_code=401 OR action='login_failed')`, cutoff).Scan(&failures); err != nil { return nil, err }
	rows, err := s.db.QueryContext(ctx, `SELECT occurred_at, action, result_code FROM central_audit
		WHERE occurred_at>=? AND resource<>'GET /api/admin/network/health' ORDER BY id DESC LIMIT 10`, cutoff)
	if err != nil { return nil, err }
	defer rows.Close()
	events := make([]map[string]any, 0, 10)
	for rows.Next() {
		var at, action string
		var code int
		if err := rows.Scan(&at, &action, &code); err != nil { return nil, err }
		events = append(events, map[string]any{"occurred_at": at, "action": action, "result_code": code})
	}
	if err := rows.Err(); err != nil { return nil, err }
	return map[string]any{
		"active_sessions": active,
		"recent_authenticated_activity": recent,
		"recent_auth_failures": failures,
		"window_minutes": int(window.Minutes()),
		"recent_events": events,
	}, nil
}


func (s *Store) Configured(ctx context.Context) (bool, error) {
	// First-run setup is complete once the protected Super Admin exists.
	// Regular users are created later from the Server Manager; there is no
	// fixed account-count requirement.
	var n int
	err := s.db.QueryRowContext(ctx, "SELECT COUNT(*) FROM central_users WHERE role = ?", RoleSuperAdmin).Scan(&n)
	return n >= 1, err
}

func validUsername(v string) bool {
	if len(v) < 3 || len(v) > 64 { return false }
	for _, r := range v {
		if !(r >= 'a' && r <= 'z' || r >= 'A' && r <= 'Z' || r >= '0' && r <= '9' || r == '.' || r == '_' || r == '-') { return false }
	}
	return true
}

func validPassword(password string) bool { return len(password) >= 12 && len(password) <= 256 }

func passwordHash(password string, salt []byte) []byte {
	return argon2.IDKey([]byte(password), salt, 3, 64*1024, 2, 32)
}

// Bootstrap atomically creates the only supported initial topology: one
// Super Admin and four Users. The caller supplies a one-time server-local
// bootstrap secret; this is not a product activation key.
func (s *Store) bootstrap(ctx context.Context, supplied, expected string, accounts []AccountInput, entitlement *licensing.CentralEntitlement) error {
	if expected == "" || len(supplied) != len(expected) || subtle.ConstantTimeCompare([]byte(supplied), []byte(expected)) != 1 {
		return ErrUnauthorized
	}
	if len(accounts) < 1 { return fmt.Errorf("create the Super Admin account to initialize the server") }
	admins := 0
	seen := map[string]bool{}
	for i := range accounts {
		a := &accounts[i]
		key := strings.ToLower(a.Username)
		if !validUsername(a.Username) || seen[key] { return fmt.Errorf("invalid or duplicate username") }
		seen[key] = true
		if !validPassword(a.Password) { return fmt.Errorf("each password must contain 12 to 256 characters") }
		switch a.Role {
		case RoleSuperAdmin: admins++
		case RoleUser:
		default: return fmt.Errorf("invalid account role") 
		}
	}
	if admins != 1 { return fmt.Errorf("initial setup must create exactly one super_admin; add regular users later in Server Manager") }

	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil { return err }
	defer tx.Rollback()
	var count int
	if err := tx.QueryRowContext(ctx, "SELECT COUNT(*) FROM central_users").Scan(&count); err != nil { return err }
	if count != 0 { return ErrAlreadySetup }
	now := time.Now().UTC().Format(time.RFC3339Nano)
	for _, a := range accounts {
		salt := make([]byte, 16)
		if _, err := rand.Read(salt); err != nil { return err }
		hash := append(salt, passwordHash(a.Password, salt)...)
		res, err := tx.ExecContext(ctx, "INSERT INTO central_users(username,role,password_hash,created_at) VALUES(?,?,?,?)", a.Username, a.Role, hash, now)
		if err != nil { return err }
		userID, err := res.LastInsertId(); if err != nil { return err }
		roleName := "user"; if a.Role == RoleSuperAdmin { roleName = "super_admin" }
		var roleID int64
		if err := tx.QueryRowContext(ctx, "SELECT id FROM central_roles WHERE name=?", roleName).Scan(&roleID); err != nil { return err }
		if _, err := tx.ExecContext(ctx, "INSERT INTO central_user_roles(user_id,role_id) VALUES(?,?)", userID, roleID); err != nil { return err }
	}
	if entitlement != nil {
		features,err:=json.Marshal(entitlement.Features); if err!=nil { return err }
		_,err=tx.ExecContext(ctx,"INSERT INTO central_entitlement(id,license_id,plan,device_fingerprint,features,expires_at,verified_at) VALUES(1,?,?,?,?,?,?)",
			entitlement.LicenseID,entitlement.Plan,entitlement.DeviceFingerprint,string(features),entitlement.ExpiresAt,now)
		if err!=nil { return err }
	}
	return tx.Commit()
}


func (s *Store) Login(ctx context.Context, username, password string) (string, Principal, error) {
	var p Principal
	var stored []byte
	var enabled int
	err := s.db.QueryRowContext(ctx, "SELECT id,username,role,password_hash,enabled FROM central_users WHERE username=? COLLATE NOCASE", username).
		Scan(&p.ID, &p.Username, &p.Role, &stored, &enabled)
	if err != nil || enabled != 1 || len(stored) != 48 {
		return "", Principal{}, ErrUnauthorized
	}
	got := passwordHash(password, stored[:16])
	if subtle.ConstantTimeCompare(got, stored[16:]) != 1 { return "", Principal{}, ErrUnauthorized }
	raw := make([]byte, 32)
	if _, err := rand.Read(raw); err != nil { return "", Principal{}, err }
	token := base64.RawURLEncoding.EncodeToString(raw)
	digest := sha256.Sum256([]byte(token))
	now := time.Now().UTC()
	_, err = s.db.ExecContext(ctx, "INSERT INTO central_sessions(token_hash,user_id,created_at,expires_at) VALUES(?,?,?,?)",
		digest[:], p.ID, now.Format(time.RFC3339Nano), now.Add(SessionLifetime).Format(time.RFC3339Nano))
	if err != nil { return "", Principal{}, err }
	p.CustomRole, _ = s.userRoleName(ctx, p.ID)
	return token, p, nil
}

func (s *Store) Authenticate(ctx context.Context, token string) (Principal, error) {
	if token == "" || len(token) > 256 { return Principal{}, ErrUnauthorized }
	digest := sha256.Sum256([]byte(token))
	var p Principal
	var expires string
	var revoked, enabled int
	err := s.db.QueryRowContext(ctx, `SELECT u.id,u.username,u.role,s.expires_at,s.revoked,u.enabled
		FROM central_sessions s JOIN central_users u ON u.id=s.user_id WHERE s.token_hash=?`, digest[:]).
		Scan(&p.ID, &p.Username, &p.Role, &expires, &revoked, &enabled)
	if err != nil || revoked != 0 || enabled != 1 { return Principal{}, ErrUnauthorized }
	exp, err := time.Parse(time.RFC3339Nano, expires)
	if err != nil || !time.Now().UTC().Before(exp) {
		_, _ = s.db.ExecContext(ctx, "UPDATE central_sessions SET revoked=1 WHERE token_hash=?", digest[:])
		return Principal{}, ErrUnauthorized
	}
	p.CustomRole, _ = s.userRoleName(ctx, p.ID)
	p.Session = token
	return p, nil
}

func (s *Store) Logout(ctx context.Context, token string) error {
	digest := sha256.Sum256([]byte(token))
	_, err := s.db.ExecContext(ctx, "UPDATE central_sessions SET revoked=1 WHERE token_hash=?", digest[:])
	return err
}

func (s *Store) Audit(ctx context.Context, p Principal, ip, action, resource string, code int) {
	_, _ = s.db.ExecContext(ctx, `INSERT INTO central_audit(occurred_at,user_id,username,role,source_ip,action,resource,result_code)
		VALUES(?,?,?,?,?,?,?,?)`, time.Now().UTC().Format(time.RFC3339Nano), p.ID, p.Username, p.Role, ip, action, resource, code)
}

type contextKey struct{}
func FromContext(ctx context.Context) (Principal, bool) { p, ok := ctx.Value(contextKey{}).(Principal); return p, ok }

type Handler struct {
	Store *Store
	BootstrapSecret string
	LicensePublicKey string
	mu sync.Mutex
	failures map[string][]time.Time
}

func NewHandler(s *Store, bootstrapSecret string, publicKey ...string) *Handler {
	key:=""
	if len(publicKey)>0 { key=publicKey[0] }
	return &Handler{Store:s, BootstrapSecret:bootstrapSecret, LicensePublicKey:key, failures:map[string][]time.Time{}}
}

func writeJSON(w http.ResponseWriter, code int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(code)
	_ = json.NewEncoder(w).Encode(v)
}

func clientIP(r *http.Request) string {
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err == nil { return host }
	return r.RemoteAddr
}

func (h *Handler) limited(ip string) bool {
	h.mu.Lock(); defer h.mu.Unlock()
	now := time.Now()
	recent := h.failures[ip][:0]
	for _, t := range h.failures[ip] { if now.Sub(t) < 15*time.Minute { recent = append(recent,t) } }
	h.failures[ip] = recent
	return len(recent) >= 10
}

func (h *Handler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	switch r.URL.Path {
	case "/api/central/setup/status":
		configured, err := h.Store.Configured(r.Context())
		if err != nil { http.Error(w,"internal error",500); return }
		writeJSON(w,200,map[string]any{"configured":configured,"session_hours":12})
	case "/api/central/setup":
		if r.Method != http.MethodPost { http.Error(w,"method not allowed",405); return }
		var req struct { BootstrapToken string `json:"bootstrap_token"`; LicenseToken string `json:"license_token"`; Accounts []AccountInput `json:"accounts"` }
		if err := json.NewDecoder(http.MaxBytesReader(w,r.Body,32*1024)).Decode(&req); err != nil { http.Error(w,"invalid request",400); return }
		if err := h.Store.BootstrapLicensed(r.Context(),req.BootstrapToken,h.BootstrapSecret,req.Accounts,req.LicenseToken,h.LicensePublicKey); err != nil {
			if errors.Is(err,ErrAlreadySetup) { http.Error(w,"already configured",409) } else if errors.Is(err,ErrUnauthorized) { http.Error(w,"invalid bootstrap token",401) } else { http.Error(w,err.Error(),400) }
			return
		}
		h.Store.AuditSystem(r.Context(),"system",clientIP(r),"initial_setup","/api/central/setup",201)
		writeJSON(w,201,map[string]any{"configured":true})
	case "/api/central/login":
		if r.Method != http.MethodPost { http.Error(w,"method not allowed",405); return }
		ip:=clientIP(r)
		if h.limited(ip) { http.Error(w,"too many attempts; try again later",429); return }
		var req struct { Username string `json:"username"`; Password string `json:"password"` }
		if err:=json.NewDecoder(http.MaxBytesReader(w,r.Body,4096)).Decode(&req); err!=nil { http.Error(w,"invalid request",400); return }
		token,p,err:=h.Store.Login(r.Context(),req.Username,req.Password)
		if err!=nil {
			h.mu.Lock(); h.failures[ip]=append(h.failures[ip],time.Now()); h.mu.Unlock()
			h.Store.AuditSystem(r.Context(),req.Username,ip,"login_failed","/api/central/login",401)
			http.Error(w,"invalid username or password",401); return
		}
		h.mu.Lock(); delete(h.failures,ip); h.mu.Unlock()
		h.Store.Audit(r.Context(),p,ip,"login_success","/api/central/login",200)
		writeJSON(w,200,map[string]any{"token":token,"token_type":"Bearer","expires_in":int(SessionLifetime.Seconds()),"user":p})
	case "/api/central/password":
		if r.Method != http.MethodPost { http.Error(w,"method not allowed",405); return }
		p,ok:=FromContext(r.Context()); if !ok { http.Error(w,"unauthorized",401); return }
		var req struct { CurrentPassword string `json:"current_password"`; NewPassword string `json:"new_password"` }
		if err:=json.NewDecoder(http.MaxBytesReader(w,r.Body,4096)).Decode(&req); err!=nil { http.Error(w,"invalid request",400); return }
		if err:=h.Store.ChangePassword(r.Context(),p.ID,req.CurrentPassword,req.NewPassword); err!=nil { http.Error(w,err.Error(),400); return }
		h.Store.Audit(r.Context(),p,clientIP(r),"password_changed","/api/central/password",200)
		writeJSON(w,200,map[string]any{"changed":true,"sessions_revoked":true})
	case "/api/central/logout":
		if r.Method != http.MethodPost { http.Error(w,"method not allowed",405); return }
		p,ok:=FromContext(r.Context()); if !ok { http.Error(w,"unauthorized",401); return }
		if err:=h.Store.Logout(r.Context(),p.Session); err!=nil { http.Error(w,"logout failed",500); return }
		writeJSON(w,200,map[string]any{"logged_out":true})
	case "/api/central/me":
		if r.Method != http.MethodGet { http.Error(w,"method not allowed",405); return }
		p,ok:=FromContext(r.Context()); if !ok { http.Error(w,"unauthorized",401); return }
		features,expires,plan,entErr:=h.Store.EntitlementInfo(r.Context())
		status:="license_active"
		if entErr!=nil { status="license_unavailable"; features=[]string{} }
		if entErr==nil && time.Now().UTC().Unix()>=expires { status="license_expired"; features=[]string{} }
		writeJSON(w,200,map[string]any{"user":p,"session_hours":12,"features":features,"plan":plan,"license_expires_at":expires,"license_status":status})
	default:
		if r.URL.Path=="/api/central/audit" || r.URL.Path=="/api/central/security" || r.URL.Path=="/api/central/server/summary" || strings.HasPrefix(r.URL.Path,"/api/central/sessions") || strings.HasSuffix(r.URL.Path,"/sessions/revoke-all") || strings.HasPrefix(r.URL.Path,"/api/central/users") || strings.HasPrefix(r.URL.Path,"/api/central/roles") || strings.HasPrefix(r.URL.Path,"/api/central/vault-acl") { h.serveAdmin(w,r); return }
		http.NotFound(w,r)
	}
}

func bearerToken(r *http.Request) string {
	h := r.Header.Get("Authorization")
	if len(h)>7 && strings.EqualFold(h[:7],"Bearer ") { return strings.TrimSpace(h[7:]) }
	return ""
}

func permissionForRequest(method, path string) string {
	if path == "/api/central/logout" && method == http.MethodPost { return "session.logout" }

	switch {
	case path == "/api/central/me":
		if method == http.MethodGet { return "session.view" }
	case path == "/api/files/probe":
		return ""
	case path == "/api/files" || strings.HasPrefix(path, "/api/files/"):
		switch method {
		case http.MethodGet, http.MethodHead: return "vault.read"
		case http.MethodDelete: return "vault.delete"
		}
	case path == "/api/upload":
		if method == http.MethodPost { return "vault.upload" }
	case path == "/api/vault/folders":
		switch method {
		case http.MethodGet, http.MethodHead: return "vault.read"
		case http.MethodPost, http.MethodPatch: return "vault.manage"
		case http.MethodDelete: return "vault.delete"
		}
	case strings.HasPrefix(path, "/api/databank/"):
		switch method {
		case http.MethodGet, http.MethodHead: return "databank.view"
		case http.MethodPost:
			switch path {
			case "/api/databank/scan", "/api/databank/scan/stop",
				"/api/databank/autobind/preview", "/api/databank/autobind/run",
				"/api/databank/dedup/run", "/api/databank/dedup/stop":
				return "databank.use"
			case "/api/databank/optimize", "/api/databank/reset":
				return "databank.manage"
			default:
				return "databank.edit"
			}
		case http.MethodPut, http.MethodPatch:
			return "databank.edit"
		case http.MethodDelete:
			if path == "/api/databank/reset" || path == "/api/databank/autobind" { return "databank.manage" }
			return "databank.edit"
		}
	case strings.HasPrefix(path, "/api/boards/"):
		switch method {
		case http.MethodGet, http.MethodHead: return "boardview.view"
		case http.MethodPost, http.MethodPut, http.MethodPatch: return "boardview.edit"
		case http.MethodDelete: return "boardview.edit"
		}
	case strings.HasPrefix(path, "/api/pdfindex/"):
		switch method {
		case http.MethodGet, http.MethodHead: return "pdfindex.view"
		case http.MethodPost:
			if path == "/api/pdfindex/run" { return "pdfindex.use" }
			return "pdfindex.manage"
		case http.MethodPut, http.MethodPatch, http.MethodDelete:
			return "pdfindex.manage"
		}
	case path == "/api/worklists" || strings.HasPrefix(path, "/api/worklists/"):
		switch method {
		case http.MethodGet, http.MethodHead: return "worklists.view"
		case http.MethodPost, http.MethodPut, http.MethodPatch, http.MethodDelete: return "worklists.edit"
		}
	case path == "/api/config":
		switch method {
		case http.MethodGet, http.MethodHead: return "settings.view"
		case http.MethodPut, http.MethodPatch: return "settings.manage"
		}
	}
	return ""
}

// Middleware is fail-closed for every API route in Central Server mode.
// Static frontend assets remain public so the login/setup screen can load.
type vaultACLTarget struct {
	resource string
	permission string
}

// vaultACLRequests maps file and folder API operations to path-scoped ACL
// checks. Folder rename checks both the source and destination paths.
func vaultACLRequests(r *http.Request) ([]vaultACLTarget, bool) {
	switch {
	case r.URL.Path == "/api/files":
		return []vaultACLTarget{{"*", "read"}}, true
	case strings.HasPrefix(r.URL.Path, "/api/files/path/"):
		resource := strings.TrimPrefix(r.URL.Path, "/api/files/path/")
		permission := "read"
		if r.URL.Query().Get("download") == "1" { permission = "download" }
		return []vaultACLTarget{{resource, permission}}, true
	case strings.HasPrefix(r.URL.Path, "/api/files/"):
		resource := strings.TrimPrefix(r.URL.Path, "/api/files/")
		permission := "read"
		if r.URL.Query().Get("download") == "1" { permission = "download" }
		return []vaultACLTarget{{resource, permission}}, true
	case r.URL.Path == "/api/upload" && r.Method == http.MethodPost:
		return []vaultACLTarget{{"incoming", "upload"}}, true
	case r.URL.Path == "/api/vault/folders" && (r.Method == http.MethodPost || r.Method == http.MethodPatch):
		body, err := io.ReadAll(io.LimitReader(r.Body, 4097))
		if err != nil || len(body) > 4096 { return nil, true }
		r.Body = io.NopCloser(bytes.NewReader(body))
		var req struct { Path string `json:"path"`; NewPath string `json:"new_path"` }
		if json.Unmarshal(body, &req) != nil || strings.TrimSpace(req.Path) == "" { return nil, true }
		targets := []vaultACLTarget{{req.Path, "manage"}}
		if r.Method == http.MethodPatch {
			if strings.TrimSpace(req.NewPath) == "" { return nil, true }
			targets = append(targets, vaultACLTarget{req.NewPath, "manage"})
		}
		return targets, true
	case r.URL.Path == "/api/vault/folders" && r.Method == http.MethodDelete:
		return nil, true // Middleware separately reserves all Vault deletion to Super Admin.
	}
	return nil, false
}

func (h *Handler) Middleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter,r *http.Request) {
		if !strings.HasPrefix(r.URL.Path,"/api/") || r.URL.Path=="/api/health" ||
			r.URL.Path=="/api/central/login" || r.URL.Path=="/api/central/setup" ||
			r.URL.Path=="/api/central/setup/status" { next.ServeHTTP(w,r); return }
		token:=bearerToken(r)
		p,err:=h.Store.Authenticate(r.Context(),token)
		if err!=nil { http.Error(w,"authentication required",401); return }
		permission := permissionForRequest(r.Method,r.URL.Path)
		// File and folder deletion is reserved to the server-verified Super Admin.
		// A custom role grant must never turn a regular account into a deleter.
		if r.Method == http.MethodDelete &&
			(strings.HasPrefix(r.URL.Path, "/api/files/") || r.URL.Path == "/api/files" ||
				strings.HasPrefix(r.URL.Path, "/api/vault/folders")) &&
			p.Role != RoleSuperAdmin {
			h.Store.Audit(r.Context(),p,clientIP(r),"access_denied",r.Method+" "+r.URL.Path,403)
			http.Error(w,"Super Admin permission required",403)
			return
		}
		// A metadata/read request is not equivalent to a file download. Require
		// the explicit vault.download role permission for download=1 streams.
		if permission=="vault.read" && r.URL.Query().Get("download")=="1" {
			permission="vault.download"
		}
		if targets, isVault := vaultACLRequests(r); isVault && p.Role != RoleSuperAdmin {
			if targets == nil {
				h.Store.Audit(r.Context(),p,clientIP(r),"vault_acl_invalid_request",r.Method+" "+r.URL.Path,400)
				http.Error(w,"invalid Vault path request",400)
				return
			}
			for _, target := range targets {
				allowed, aclErr := h.Store.CheckVaultAccess(r.Context(), p.ID, target.resource, target.permission)
				if aclErr != nil || !allowed {
					h.Store.Audit(r.Context(),p,clientIP(r),"vault_acl_denied",r.Method+" "+r.URL.Path+" "+target.resource,403)
					http.Error(w,"Vault access denied by path ACL",403)
					return
				}
			}
		}
		if p.Role!=RoleSuperAdmin && (permission=="" || !h.Store.HasPermission(r.Context(),p.ID,permission)) {
			h.Store.Audit(r.Context(),p,clientIP(r),"access_denied",r.Method+" "+r.URL.Path,403)
			http.Error(w,"permission denied",403); return
		}
		if feature:=licensing.FeatureForPath(r.URL.Path); feature!="" {
			features,expires,entErr:=h.Store.Entitlement(r.Context())
			if entErr!=nil || time.Now().UTC().Unix()>=expires || !licensing.HasFeature(features,feature) {
				h.Store.Audit(r.Context(),p,clientIP(r),"license_denied",r.Method+" "+r.URL.Path,403)
				http.Error(w,"product license does not grant this feature or has expired",403); return
			}
		}
		w.Header().Set("Cache-Control","no-store, private")
		w.Header().Set("Pragma","no-cache")
		w.Header().Set("X-Content-Type-Options","nosniff")
		ctx:=context.WithValue(r.Context(),contextKey{},p)
		rec:=&statusWriter{ResponseWriter:w,code:200}
		next.ServeHTTP(rec,r.WithContext(ctx))
		h.Store.Audit(r.Context(),p,clientIP(r),"api_request",r.Method+" "+r.URL.Path,rec.code)
	})
}

type statusWriter struct { http.ResponseWriter; code int }
func (w *statusWriter) WriteHeader(code int) { w.code=code; w.ResponseWriter.WriteHeader(code) }
func (w *statusWriter) Write(b []byte)(int,error) { return w.ResponseWriter.Write(b) }
func (w *statusWriter) Flush() {
	if f, ok := w.ResponseWriter.(http.Flusher); ok { f.Flush() }
}
func (w *statusWriter) Hijack() (net.Conn, *bufio.ReadWriter, error) {
	h, ok := w.ResponseWriter.(http.Hijacker)
	if !ok { return nil, nil, http.ErrNotSupported }
	return h.Hijack()
}
func (w *statusWriter) Push(target string, opts *http.PushOptions) error {
	if p, ok := w.ResponseWriter.(http.Pusher); ok { return p.Push(target, opts) }
	return http.ErrNotSupported
}
func (w *statusWriter) ReadFrom(r io.Reader) (int64, error) {
	if rf, ok := w.ResponseWriter.(io.ReaderFrom); ok { return rf.ReadFrom(r) }
	return io.Copy(struct{ io.Writer }{w.ResponseWriter}, r)
}
func (w *statusWriter) Unwrap() http.ResponseWriter { return w.ResponseWriter }
