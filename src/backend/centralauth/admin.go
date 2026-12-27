package centralauth

import (
	"context"
	"crypto/rand"
	"crypto/subtle"
	"database/sql"
	"encoding/json"
	"fmt"
	"net/http"
	"strconv"
	"strings"
	"time"

	"boardripper/licensing"
)


var builtInPermissions = map[string]string{
	"session.view":"View own session and profile",
	"session.logout":"End own session",
	"vault.read":"Read permitted Vault files and folders",
	"vault.upload":"Upload files to permitted Vault folders",
	"vault.modify":"Modify permitted Vault files and folders",
	"vault.delete":"Delete permitted Vault files and folders",
	"vault.download":"Download permitted Vault files",
	"databank.view":"View repair databank",
	"boardview.view":"View BoardView documents",
	"pdfindex.view":"View indexed PDF information",
	"reports.view":"View reports",
	"audit.view":"View activity audit",
	"vault.manage":"Manage Vault settings and folders",
	"databank.use":"Run databank scans and search workflows",
	"databank.edit":"Modify databank records and bindings",
	"databank.manage":"Reset, optimize, and administer databank",
	"boardview.use":"Use BoardView tools",
	"boardview.edit":"Modify BoardView data",
	"boardview.export":"Export BoardView data",
	"pdfindex.use":"Run PDF indexing",
	"pdfindex.manage":"Manage PDF index jobs and settings",
	"worklists.view":"View worklists",
	"worklists.edit":"Create, modify, and delete worklists",
	"settings.view":"View application configuration",
	"settings.manage":"Modify application configuration",
}

func (s *Store) ensureRolePermissionSchema() error {
	ctx:=context.Background()
	now:=time.Now().UTC().Format(time.RFC3339Nano)
	for key,description:=range builtInPermissions {
		if _,err:=s.db.ExecContext(ctx,"INSERT OR IGNORE INTO central_permissions(permission_key,description) VALUES(?,?)",key,description); err!=nil { return err }
	}
	for _,name:=range []string{"super_admin","user"} {
		if _,err:=s.db.ExecContext(ctx,"INSERT OR IGNORE INTO central_roles(name,description,is_system,created_at) VALUES(?,?,1,?)",name,"Built-in system role",now); err!=nil { return err }
	}
	var userRoleID,adminRoleID int64
	if err:=s.db.QueryRowContext(ctx,"SELECT id FROM central_roles WHERE name='user'").Scan(&userRoleID); err!=nil { return err }
	if err:=s.db.QueryRowContext(ctx,"SELECT id FROM central_roles WHERE name='super_admin'").Scan(&adminRoleID); err!=nil { return err }
	for _,key:=range []string{"session.view","session.logout","vault.read","vault.upload","vault.manage","databank.view","boardview.view","pdfindex.view"} {
		if _,err:=s.db.ExecContext(ctx,"INSERT OR IGNORE INTO central_role_permissions(role_id,permission_key) VALUES(?,?)",userRoleID,key); err!=nil { return err }
	}
	// Preserve the established default regular-user read/download access
	// for fresh databases. These are the two legacy default ACL rules; custom
	// roles receive no implicit grants, and existing ACL rows are never rewritten.
	if _,err:=s.db.ExecContext(ctx,`INSERT OR IGNORE INTO central_vault_acl(subject_type,subject_id,resource_path,permission,effect,inherit) VALUES('role','user','*','read','allow',1)`); err!=nil { return err }
	if _,err:=s.db.ExecContext(ctx,`INSERT OR IGNORE INTO central_vault_acl(subject_type,subject_id,resource_path,permission,effect,inherit) VALUES('role','user','*','download','allow',1)`); err!=nil { return err }
	if _,err:=s.db.ExecContext(ctx,`INSERT OR IGNORE INTO central_vault_acl(subject_type,subject_id,resource_path,permission,effect,inherit) VALUES('role','user','incoming','upload','allow',1)`); err!=nil { return err }
	if _,err:=s.db.ExecContext(ctx,`INSERT OR IGNORE INTO central_vault_acl(subject_type,subject_id,resource_path,permission,effect,inherit) VALUES('role','user','*','manage','allow',1)`); err!=nil { return err }
	rows,err:=s.db.QueryContext(ctx,"SELECT id,role FROM central_users"); if err!=nil { return err }
	type pair struct{id int64; role string}; var users []pair
	for rows.Next(){ var p pair; if err:=rows.Scan(&p.id,&p.role); err!=nil { rows.Close(); return err }; users=append(users,p) }
	if err:=rows.Err(); err!=nil { rows.Close(); return err }; rows.Close()
	for _,u:=range users {
		roleID:=userRoleID; if u.role==string(RoleSuperAdmin) { roleID=adminRoleID }
		if _,err:=s.db.ExecContext(ctx,"INSERT OR IGNORE INTO central_user_roles(user_id,role_id) VALUES(?,?)",u.id,roleID); err!=nil { return err }
	}
	return nil
}

func (s *Store) userRoleName(ctx context.Context,userID int64) (string,error) {
	var name string
	err:=s.db.QueryRowContext(ctx,"SELECT r.name FROM central_user_roles ur JOIN central_roles r ON r.id=ur.role_id WHERE ur.user_id=?",userID).Scan(&name)
	return name,err
}

func (s *Store) HasPermission(ctx context.Context,userID int64,key string) bool {
	var count int
	err:=s.db.QueryRowContext(ctx,`SELECT COUNT(*) FROM central_user_roles ur JOIN central_role_permissions rp ON rp.role_id=ur.role_id WHERE ur.user_id=? AND rp.permission_key=?`,userID,key).Scan(&count)
	return err==nil && count>0
}

func validRoleName(name string) bool {
	if len(name)<2 || len(name)>48 { return false }
	for _,r:=range name { if !(r>='a'&&r<='z'||r>='0'&&r<='9'||r=='_'||r=='-') { return false } }
	return true
}

func (s *Store) CreateRole(ctx context.Context,name,description string) (int64,error) {
	name=strings.ToLower(strings.TrimSpace(name)); description=strings.TrimSpace(description)
	if !validRoleName(name) || name=="super_admin" || name=="user" { return 0,fmt.Errorf("invalid or reserved role name") }
	if len(description)>240 { return 0,fmt.Errorf("role description is too long") }
	res,err:=s.db.ExecContext(ctx,"INSERT INTO central_roles(name,description,is_system,created_at) VALUES(?,?,0,?)",name,description,time.Now().UTC().Format(time.RFC3339Nano))
	if err!=nil { return 0,fmt.Errorf("role already exists or could not be created") }
	return res.LastInsertId()
}

func (s *Store) SetRolePermissions(ctx context.Context,roleID int64,keys []string) error {
	if roleID<=0 || len(keys)>len(builtInPermissions) { return fmt.Errorf("invalid role or permission list") }
	tx,err:=s.db.BeginTx(ctx,nil); if err!=nil { return err }; defer tx.Rollback()
	var system int
	var roleName string
	if err:=tx.QueryRowContext(ctx,"SELECT is_system,name FROM central_roles WHERE id=?",roleID).Scan(&system,&roleName); err!=nil { return err }
	// The default regular-user role is configurable by Super Admin. The
	// Super Admin role itself remains immutable to prevent privilege loss.
	if system==1 && roleName=="super_admin" { return fmt.Errorf("the Super Admin role is protected") }
	if _,err:=tx.ExecContext(ctx,"DELETE FROM central_role_permissions WHERE role_id=?",roleID); err!=nil { return err }
	seen:=map[string]bool{}
	for _,key:=range keys {
		if _,ok:=builtInPermissions[key]; !ok || seen[key] { return fmt.Errorf("unknown or duplicate permission: %s",key) }
		seen[key]=true
		if _,err:=tx.ExecContext(ctx,"INSERT INTO central_role_permissions(role_id,permission_key) VALUES(?,?)",roleID,key); err!=nil { return err }
	}
	return tx.Commit()
}

func (s *Store) AssignUserRole(ctx context.Context,userID,roleID int64) error {
	if userID<=0 || roleID<=0 { return fmt.Errorf("invalid user or role") }
	var baseRole string
	if err:=s.db.QueryRowContext(ctx,"SELECT role FROM central_users WHERE id=?",userID).Scan(&baseRole); err!=nil { return err }
	if baseRole==string(RoleSuperAdmin) { return fmt.Errorf("Super Admin role assignment is protected") }
	var roleName string
	if err:=s.db.QueryRowContext(ctx,"SELECT name FROM central_roles WHERE id=?",roleID).Scan(&roleName); err!=nil { return err }
	if roleName=="super_admin" { return fmt.Errorf("Super Admin cannot be assigned to a regular account") }
	tx,err:=s.db.BeginTx(ctx,nil); if err!=nil { return err }; defer tx.Rollback()
	if _,err:=tx.ExecContext(ctx,"INSERT INTO central_user_roles(user_id,role_id) VALUES(?,?) ON CONFLICT(user_id) DO UPDATE SET role_id=excluded.role_id",userID,roleID); err!=nil { return err }
	if _,err:=tx.ExecContext(ctx,"UPDATE central_sessions SET revoked=1 WHERE user_id=?",userID); err!=nil { return err }
	return tx.Commit()
}

func (s *Store) ListRoles(ctx context.Context) ([]map[string]any,error) {
	// Use one joined query. The Store intentionally limits SQLite to one
	// connection; issuing a nested query while role rows remain open deadlocks
	// the pool and hangs the Super Admin Administration panel.
	rows,err:=s.db.QueryContext(ctx,`
		SELECT r.id,r.name,r.description,r.is_system,rp.permission_key
		FROM central_roles r
		LEFT JOIN central_role_permissions rp ON rp.role_id=r.id
		ORDER BY r.is_system DESC,r.name,rp.permission_key
	`)
	if err!=nil { return nil,err }
	defer rows.Close()
	out:=[]map[string]any{}
	byID:=map[int64]map[string]any{}
	for rows.Next() {
		var id int64
		var name,description string
		var system int
		var permission sql.NullString
		if err:=rows.Scan(&id,&name,&description,&system,&permission); err!=nil { return nil,err }
		role,ok:=byID[id]
		if !ok {
			role=map[string]any{"id":id,"name":name,"description":description,"system":system==1,"permissions":[]string{}}
			byID[id]=role
			out=append(out,role)
		}
		if permission.Valid {
			perms:=role["permissions"].([]string)
			role["permissions"]=append(perms,permission.String)
		}
	}
	return out,rows.Err()
}

func (s *Store) BootstrapLicensed(ctx context.Context, supplied, expected string, accounts []AccountInput, licenseToken, publicKey string) error {
	entitlement, err := licensing.VerifyCentralLicenseToken(licenseToken, publicKey, time.Now().UTC())
	if err != nil { return fmt.Errorf("product license validation failed: %w", err) }
	return s.bootstrap(ctx, supplied, expected, accounts, &entitlement)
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
	if !validPassword(password) { return 0,fmt.Errorf("password must contain 12 to 256 characters") }
	salt:=make([]byte,16)
	if _,err:=rand.Read(salt); err!=nil { return 0,err }
	hash:=append(salt,passwordHash(password,salt)...)
	tx,err:=s.db.BeginTx(ctx,nil); if err!=nil { return 0,err }; defer tx.Rollback()
	res,err:=tx.ExecContext(ctx,"INSERT INTO central_users(username,role,password_hash,enabled,created_at) VALUES(?,?,?,?,?)",username,RoleUser,hash,1,time.Now().UTC().Format(time.RFC3339Nano))
	if err!=nil {
		if strings.Contains(strings.ToLower(err.Error()),"unique") { return 0,fmt.Errorf("username already exists") }
		return 0,err
	}
	id,err:=res.LastInsertId(); if err!=nil { return 0,err }
	var roleID int64
	if err:=tx.QueryRowContext(ctx,"SELECT id FROM central_roles WHERE name='user'").Scan(&roleID); err!=nil { return 0,err }
	if _,err:=tx.ExecContext(ctx,"INSERT INTO central_user_roles(user_id,role_id) VALUES(?,?)",id,roleID); err!=nil { return 0,err }
	if err:=tx.Commit(); err!=nil { return 0,err }
	return id,nil
}

func (s *Store) ListUsers(ctx context.Context) ([]map[string]any,error) {
	rows,err:=s.db.QueryContext(ctx,"SELECT u.id,u.username,r.name,u.enabled,u.created_at,ur.role_id FROM central_users u JOIN central_user_roles ur ON ur.user_id=u.id JOIN central_roles r ON r.id=ur.role_id ORDER BY r.name,u.username COLLATE NOCASE")
	if err!=nil { return nil,err }; defer rows.Close()
	out:=[]map[string]any{}
	for rows.Next() {
		var id,roleID int64; var username,role,created string; var enabled int
		if err:=rows.Scan(&id,&username,&role,&enabled,&created,&roleID); err!=nil { return nil,err }
		out=append(out,map[string]any{"id":id,"username":username,"role":role,"role_id":roleID,"enabled":enabled==1,"created_at":created})
	}
	return out,rows.Err()
}

func (s *Store) ChangePassword(ctx context.Context,id int64,currentPassword,newPassword string) error {
	if id<=0 || !validPassword(newPassword) { return fmt.Errorf("password must contain 12 to 256 characters") }
	var stored []byte
	var enabled int
	if err:=s.db.QueryRowContext(ctx,"SELECT password_hash,enabled FROM central_users WHERE id=?",id).Scan(&stored,&enabled); err!=nil { return err }
	if enabled!=1 || len(stored)!=48 || subtle.ConstantTimeCompare(passwordHash(currentPassword,stored[:16]),stored[16:])!=1 { return ErrUnauthorized }
	salt:=make([]byte,16); if _,err:=rand.Read(salt); err!=nil { return err }
	hash:=append(salt,passwordHash(newPassword,salt)...)
	tx,err:=s.db.BeginTx(ctx,nil); if err!=nil { return err }; defer tx.Rollback()
	if _,err:=tx.ExecContext(ctx,"UPDATE central_users SET password_hash=? WHERE id=?",hash,id); err!=nil { return err }
	if _,err:=tx.ExecContext(ctx,"UPDATE central_sessions SET revoked=1 WHERE user_id=?",id); err!=nil { return err }
	return tx.Commit()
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
func (s *Store) ListAuditFiltered(ctx context.Context, limit int, username, action string, resultCode *int) ([]map[string]any,error) {
	if limit<1 || limit>500 { limit=200 }
	username=strings.TrimSpace(username); action=strings.TrimSpace(action)
	query:=`SELECT id,occurred_at,user_id,username,role,source_ip,action,resource,result_code
		FROM central_audit
		WHERE (?='' OR username LIKE ?) AND (?='' OR action LIKE ?) AND (? IS NULL OR result_code=?)
		ORDER BY id DESC LIMIT ?`
	var codeArg any
	if resultCode!=nil { codeArg=*resultCode }
	rows,err:=s.db.QueryContext(ctx,query,username,"%"+username+"%",action,"%"+action+"%",codeArg,codeArg,limit)
	if err!=nil { return nil,err }; defer rows.Close()
	out:=[]map[string]any{}
	for rows.Next() {
		var id int64; var occurred,uname,role,ip,act,resource string; var uid sql.NullInt64; var code int
		if err:=rows.Scan(&id,&occurred,&uid,&uname,&role,&ip,&act,&resource,&code); err!=nil { return nil,err }
		var userID any; if uid.Valid { userID=uid.Int64 }
		out=append(out,map[string]any{"id":id,"occurred_at":occurred,"user_id":userID,"username":uname,"role":role,"source_ip":ip,"action":act,"resource":resource,"result_code":code})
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
	if r.URL.Path=="/api/central/audit" { h.serveAuditCenter(w,r,p); return }
	if r.URL.Path=="/api/central/security" { h.serveSecurityCenter(w,r); return }
	if r.URL.Path=="/api/central/server/summary" { h.serveServerManagement(w,r); return }
	if r.URL.Path=="/api/central/sessions" || strings.HasPrefix(r.URL.Path,"/api/central/sessions/") || strings.HasSuffix(r.URL.Path,"/sessions/revoke-all") {
		h.serveActiveSessions(w,r,p)
		return
	}
	switch {
	case r.URL.Path=="/api/central/vault-acl/effective" && r.Method==http.MethodGet:
		userID,err:=strconv.ParseInt(r.URL.Query().Get("user_id"),10,64)
		if err!=nil || userID<=0 { http.Error(w,"invalid user ID",400); return }
		resourcePath:=r.URL.Query().Get("path")
		permission:=r.URL.Query().Get("permission")
		decision,err:=h.Store.EvaluateVaultAccess(r.Context(),userID,resourcePath,permission)
		if err!=nil { http.Error(w,"invalid access preview request",400); return }
		h.Store.Audit(r.Context(),p,clientIP(r),"vault_acl_effective_preview",fmt.Sprintf("user:%d %s %s",userID,decision.ResourcePath,decision.Permission),200)
		writeJSON(w,200,decision)
	case r.URL.Path=="/api/central/vault-acl" && r.Method==http.MethodGet:
		rules,err:=h.Store.ListACLRules(r.Context()); if err!=nil { http.Error(w,"ACL list failed",500); return }
		writeJSON(w,200,map[string]any{"rules":rules})
	case r.URL.Path=="/api/central/vault-acl" && r.Method==http.MethodPost:
		var req ACLRule
		if err:=json.NewDecoder(http.MaxBytesReader(w,r.Body,8192)).Decode(&req); err!=nil { http.Error(w,"invalid request",400); return }
		id,err:=h.Store.SetACLRule(r.Context(),req); if err!=nil { http.Error(w,err.Error(),400); return }
		h.Store.Audit(r.Context(),p,clientIP(r),"vault_acl_created",fmt.Sprintf("acl:%d %s:%s %s %s %s",id,req.SubjectType,req.SubjectID,req.ResourcePath,req.Permission,req.Effect),201)
		writeJSON(w,201,map[string]any{"created":true,"id":id})
	case strings.HasPrefix(r.URL.Path,"/api/central/vault-acl/") && r.Method==http.MethodDelete:
		id,err:=strconv.ParseInt(strings.TrimPrefix(r.URL.Path,"/api/central/vault-acl/"),10,64)
		if err!=nil || id<=0 { http.Error(w,"invalid ACL id",400); return }
		if err:=h.Store.DeleteACLRule(r.Context(),id); err!=nil { http.Error(w,"ACL rule not found",404); return }
		h.Store.Audit(r.Context(),p,clientIP(r),"vault_acl_deleted",fmt.Sprintf("acl:%d",id),200)
		writeJSON(w,200,map[string]any{"deleted":true})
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
	case r.URL.Path=="/api/central/roles" && r.Method==http.MethodGet:
		roles,err:=h.Store.ListRoles(r.Context()); if err!=nil { http.Error(w,"role list failed",500); return }
		writeJSON(w,200,map[string]any{"roles":roles,"available_permissions":builtInPermissions})
	case r.URL.Path=="/api/central/roles" && r.Method==http.MethodPost:
		var req struct { Name string `json:"name"`; Description string `json:"description"`; Permissions []string `json:"permissions"` }
		if err:=json.NewDecoder(http.MaxBytesReader(w,r.Body,8192)).Decode(&req); err!=nil { http.Error(w,"invalid request",400); return }
		id,err:=h.Store.CreateRole(r.Context(),req.Name,req.Description); if err!=nil { http.Error(w,err.Error(),400); return }
		if err:=h.Store.SetRolePermissions(r.Context(),id,req.Permissions); err!=nil { http.Error(w,err.Error(),400); return }
		h.Store.Audit(r.Context(),p,clientIP(r),"role_created",fmt.Sprintf("role:%d",id),201)
		writeJSON(w,201,map[string]any{"created":true,"id":id})
	case strings.HasPrefix(r.URL.Path,"/api/central/roles/") && strings.HasSuffix(r.URL.Path,"/permissions") && r.Method==http.MethodPut:
		part:=strings.TrimSuffix(strings.TrimPrefix(r.URL.Path,"/api/central/roles/"),"/permissions")
		id,err:=strconv.ParseInt(part,10,64); if err!=nil || id<=0 { http.Error(w,"invalid role id",400); return }
		var req struct { Permissions []string `json:"permissions"` }
		if err:=json.NewDecoder(http.MaxBytesReader(w,r.Body,8192)).Decode(&req); err!=nil { http.Error(w,"invalid request",400); return }
		if err:=h.Store.SetRolePermissions(r.Context(),id,req.Permissions); err!=nil { http.Error(w,err.Error(),400); return }
		h.Store.Audit(r.Context(),p,clientIP(r),"role_permissions_updated",fmt.Sprintf("role:%d",id),200)
		writeJSON(w,200,map[string]any{"updated":true})
	case strings.HasPrefix(r.URL.Path,"/api/central/users/") && strings.HasSuffix(r.URL.Path,"/role") && r.Method==http.MethodPut:
		part:=strings.TrimSuffix(strings.TrimPrefix(r.URL.Path,"/api/central/users/"),"/role")
		id,err:=strconv.ParseInt(part,10,64); if err!=nil || id<=0 { http.Error(w,"invalid user id",400); return }
		var req struct { RoleID int64 `json:"role_id"` }
		if err:=json.NewDecoder(http.MaxBytesReader(w,r.Body,4096)).Decode(&req); err!=nil { http.Error(w,"invalid request",400); return }
		if err:=h.Store.AssignUserRole(r.Context(),id,req.RoleID); err!=nil { http.Error(w,err.Error(),400); return }
		h.Store.Audit(r.Context(),p,clientIP(r),"user_role_assigned",fmt.Sprintf("user:%d role:%d",id,req.RoleID),200)
		writeJSON(w,200,map[string]any{"assigned":true,"sessions_revoked":true})
	case r.URL.Path=="/api/central/audit" && r.Method==http.MethodGet:
		limit,_:=strconv.Atoi(r.URL.Query().Get("limit"))
		var resultCode *int
		if raw:=r.URL.Query().Get("result"); raw!="" { v,err:=strconv.Atoi(raw); if err!=nil { http.Error(w,"invalid result filter",400); return }; resultCode=&v }
		events,err:=h.Store.ListAuditFiltered(r.Context(),limit,r.URL.Query().Get("username"),r.URL.Query().Get("action"),resultCode); if err!=nil { http.Error(w,"audit query failed",500); return }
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
		if password!="" && !validPassword(password) { http.Error(w,"password must contain 12 to 256 characters",400); return }
		if err:=h.Store.UpdateUser(r.Context(),id,password,enabled); err!=nil { http.Error(w,err.Error(),400); return }
		h.Store.Audit(r.Context(),p,clientIP(r),"user_updated",fmt.Sprintf("user:%d",id),200)
		writeJSON(w,200,map[string]any{"updated":true,"sessions_revoked":true})
	default: http.NotFound(w,r)
	}
}
