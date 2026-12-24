package centralauth

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/json"
	"fmt"
	"net/http"
	"strconv"
	"strings"
	"time"

	"boardripper/licensing"
)

func (s *Store) BootstrapLicensed(ctx context.Context, supplied, expected string, accounts []AccountInput, licenseToken, publicKey string) error {
	entitlement, err := licensing.VerifyCentralLicenseToken(licenseToken, publicKey, time.Now().UTC())
	if err != nil { return fmt.Errorf("product license validation failed: %w", err) }
	return s.bootstrap(ctx, supplied, expected, accounts, licenseToken, publicKey, &entitlement)
}

func (s *Store) EntitlementInfo(ctx context.Context) ([]string, int64, string, error) {
	var raw, plan string
	var expires int64
	if err := s.db.QueryRowContext(ctx, "SELECT features,expires_at,plan FROM central_entitlement WHERE id=1").Scan(&raw,&expires,&plan); err != nil { return nil,0,"",err }
	var features []string
	if err := json.Unmarshal([]byte(raw), &features); err != nil { return nil,0,"",err }
	normalized, err := licensing.NormalizeFeatures(features)
	if err != nil { return nil,0,"",err }
	return normalized,expires,plan,nil
}
func (s *Store) Entitlement(ctx context.Context) ([]string,int64,error) {
	features,expires,_,err:=s.EntitlementInfo(ctx); return features,expires,err
}

func (s *Store) CreateUser(ctx context.Context, username, password string) (int64,error) {
	if !validUsername(username) { return 0,fmt.Errorf("username must be 3-64 letters, numbers, dot, underscore or hyphen") }
	if len(password)<12 || len(password)>256 { return 0,fmt.Errorf("password must contain 12 to 256 characters") }
	salt:=make([]byte,16)
	if _,err:=rand.Read(salt); err!=nil { return 0,err }
	hash:=append(salt,passwordHash(password,salt)...)
	res,err:=s.db.ExecContext(ctx,"INSERT INTO central_users(username,role,password_hash,enabled,created_at) VALUES(?,?,?,?,?)",username,RoleUser,hash,1,time.Now().UTC().Format(time.RFC3339Nano))
	if err!=nil {
		if strings.Contains(strings.ToLower(err.Error()),"unique") { return 0,fmt.Errorf("username already exists") }
		return 0,err
	}
	return res.LastInsertId()
}

func (s *Store) ListUsers(ctx context.Context) ([]map[string]any,error) {
	rows,err:=s.db.QueryContext(ctx,"SELECT id,username,role,enabled,created_at FROM central_users ORDER BY role DESC,username COLLATE NOCASE")
	if err!=nil { return nil,err }; defer rows.Close()
	out:=[]map[string]any{}
	for rows.Next() {
		var id int64; var username,role,created string; var enabled int
		if err:=rows.Scan(&id,&username,&role,&enabled,&created); err!=nil { return nil,err }
		out=append(out,map[string]any{"id":id,"username":username,"role":role,"enabled":enabled==1,"created_at":created})
	}
	return out,rows.Err()
}

func (s *Store) UpdateUser(ctx context.Context,id int64,password string,enabled *bool) error {
	if id<=0 || (password=="" && enabled==nil) { return fmt.Errorf("invalid user update") }
	var role string
	if err:=s.db.QueryRowContext(ctx,"SELECT role FROM central_users WHERE id=?",id).Scan(&role); err!=nil { return err }
	if role==string(RoleSuperAdmin) && enabled!=nil && !*enabled { return fmt.Errorf("the Super Admin account cannot be disabled") }
	tx,err:=s.db.BeginTx(ctx,nil); if err!=nil { return err }; defer tx.Rollback()
	if password!="" {
		salt:=make([]byte,16); if _,err:=rand.Read(salt); err!=nil { return err }
		hash:=append(salt,passwordHash(password,salt)...)
		if _,err:=tx.ExecContext(ctx,"UPDATE central_users SET password_hash=? WHERE id=?",hash,id); err!=nil { return err }
	}
	if enabled!=nil { v:=0; if *enabled { v=1 }; if _,err:=tx.ExecContext(ctx,"UPDATE central_users SET enabled=? WHERE id=?",v,id); err!=nil { return err } }
	if _,err:=tx.ExecContext(ctx,"UPDATE central_sessions SET revoked=1 WHERE user_id=?",id); err!=nil { return err }
	return tx.Commit()
}

func (s *Store) ListAudit(ctx context.Context,limit int) ([]map[string]any,error) {
	if limit<1 || limit>500 { limit=200 }
	rows,err:=s.db.QueryContext(ctx,"SELECT id,occurred_at,user_id,username,role,source_ip,action,resource,result_code FROM central_audit ORDER BY id DESC LIMIT ?",limit)
	if err!=nil { return nil,err }; defer rows.Close()
	out:=[]map[string]any{}
	for rows.Next() {
		var id int64; var occurred,username,role,ip,action,resource string; var uid sql.NullInt64; var code int
		if err:=rows.Scan(&id,&occurred,&uid,&username,&role,&ip,&action,&resource,&code); err!=nil { return nil,err }
		var userID any; if uid.Valid { userID=uid.Int64 }
		out=append(out,map[string]any{"id":id,"occurred_at":occurred,"user_id":userID,"username":username,"role":role,"source_ip":ip,"action":action,"resource":resource,"result_code":code})
	}
	return out,rows.Err()
}
func (s *Store) AuditSystem(ctx context.Context,username,ip,action,resource string,code int) {
	if len(username)>64 { username=username[:64] }
	_,_ = s.db.ExecContext(ctx,"INSERT INTO central_audit(occurred_at,user_id,username,role,source_ip,action,resource,result_code) VALUES(?,NULL,?,'unknown',?,?,?,?)",time.Now().UTC().Format(time.RFC3339Nano),username,ip,action,resource,code)
}

func (h *Handler) serveAdmin(w http.ResponseWriter,r *http.Request) {
	p,ok:=FromContext(r.Context())
	if !ok || p.Role!=RoleSuperAdmin { http.Error(w,"forbidden",403); return }
	switch {
	case r.URL.Path=="/api/central/users" && r.Method==http.MethodGet:
		users,err:=h.Store.ListUsers(r.Context()); if err!=nil { http.Error(w,"user list failed",500); return }
		writeJSON(w,200,map[string]any{"users":users})
	case r.URL.Path=="/api/central/users" && r.Method==http.MethodPost:
		var req struct { Username string `json:"username"`; Password string `json:"password"` }
		if err:=json.NewDecoder(http.MaxBytesReader(w,r.Body,4096)).Decode(&req); err!=nil { http.Error(w,"invalid request",400); return }
		id,err:=h.Store.CreateUser(r.Context(),strings.TrimSpace(req.Username),req.Password)
		if err!=nil { http.Error(w,err.Error(),400); return }
		h.Store.Audit(r.Context(),p,clientIP(r),"user_created",fmt.Sprintf("user:%d",id),201)
		writeJSON(w,201,map[string]any{"created":true,"id":id})
	case r.URL.Path=="/api/central/audit" && r.Method==http.MethodGet:
		limit,_:=strconv.Atoi(r.URL.Query().Get("limit"))
		events,err:=h.Store.ListAudit(r.Context(),limit); if err!=nil { http.Error(w,"audit query failed",500); return }
		writeJSON(w,200,map[string]any{"events":events})
	case strings.HasPrefix(r.URL.Path,"/api/central/users/") && r.Method==http.MethodPatch:
		id,err:=strconv.ParseInt(strings.TrimPrefix(r.URL.Path,"/api/central/users/"),10,64)
		if err!=nil || id<=0 { http.Error(w,"invalid user id",400); return }
		var body map[string]json.RawMessage
		if err:=json.NewDecoder(http.MaxBytesReader(w,r.Body,4096)).Decode(&body); err!=nil { http.Error(w,"invalid request",400); return }
		var password string
		if raw,ok:=body["password"]; ok { if err:=json.Unmarshal(raw,&password); err!=nil { http.Error(w,"invalid password",400); return } }
		var enabled *bool
		if raw,ok:=body["enabled"]; ok { var v bool; if err:=json.Unmarshal(raw,&v); err!=nil { http.Error(w,"invalid enabled flag",400); return }; enabled=&v }
		if password!="" && (len(password)<12 || len(password)>256) { http.Error(w,"password must contain 12 to 256 characters",400); return }
		if err:=h.Store.UpdateUser(r.Context(),id,password,enabled); err!=nil { http.Error(w,err.Error(),400); return }
		h.Store.Audit(r.Context(),p,clientIP(r),"user_updated",fmt.Sprintf("user:%d",id),200)
		writeJSON(w,200,map[string]any{"updated":true,"sessions_revoked":true})
	default: http.NotFound(w,r)
	}
}
