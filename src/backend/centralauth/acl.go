package centralauth

import (
	"context"
	"database/sql"
	"fmt"
	"path"
	"strings"
)

type ACLRule struct {
	ID int64 `json:"id"`
	SubjectType string `json:"subject_type"`
	SubjectID string `json:"subject_id"`
	ResourcePath string `json:"resource_path"`
	Permission string `json:"permission"`
	Effect string `json:"effect"`
	Inherit bool `json:"inherit"`
}

var aclPermissions = map[string]bool{
	"read":true,"upload":true,"download":true,"modify":true,"delete":true,"manage":true,
}

func normalizeACLPath(raw string) (string,error) {
	raw=strings.TrimSpace(strings.ReplaceAll(raw,"\\","/"))
	if raw=="" || strings.HasPrefix(raw,"/") || strings.Contains(raw,":") || strings.ContainsRune(raw,0) { return "",fmt.Errorf("invalid Vault-relative path") }
	clean:=path.Clean(raw)
	if clean=="." || clean==".." || strings.HasPrefix(clean,"../") { return "",fmt.Errorf("Vault path escapes root") }
	return clean,nil
}

func (s *Store) SetACLRule(ctx context.Context, rule ACLRule) (int64,error) {
	p,err:=normalizeACLPath(rule.ResourcePath); if err!=nil { return 0,err }
	rule.ResourcePath=p
	rule.SubjectType=strings.ToLower(strings.TrimSpace(rule.SubjectType))
	rule.SubjectID=strings.TrimSpace(rule.SubjectID)
	rule.Permission=strings.ToLower(strings.TrimSpace(rule.Permission))
	rule.Effect=strings.ToLower(strings.TrimSpace(rule.Effect))
	if (rule.SubjectType!="user" && rule.SubjectType!="role") || rule.SubjectID=="" || len(rule.SubjectID)>128 { return 0,fmt.Errorf("invalid ACL subject") }
	if !aclPermissions[rule.Permission] || (rule.Effect!="allow" && rule.Effect!="deny") { return 0,fmt.Errorf("invalid ACL permission or effect") }
	if rule.SubjectType=="user" { var n int; if err:=s.db.QueryRowContext(ctx,"SELECT COUNT(*) FROM central_users WHERE id=?",rule.SubjectID).Scan(&n); err!=nil { return 0,err }; if n!=1 { return 0,fmt.Errorf("ACL user does not exist") } }
	if rule.SubjectType=="role" { var n int; if err:=s.db.QueryRowContext(ctx,"SELECT COUNT(*) FROM central_roles WHERE name=? COLLATE NOCASE",rule.SubjectID).Scan(&n); err!=nil { return 0,err }; if n!=1 { return 0,fmt.Errorf("ACL role does not exist") } }
	res,err:=s.db.ExecContext(ctx,`INSERT INTO central_vault_acl(subject_type,subject_id,resource_path,permission,effect,inherit) VALUES(?,?,?,?,?,?)`,rule.SubjectType,rule.SubjectID,p,rule.Permission,rule.Effect,boolInt(rule.Inherit))
	if err!=nil { return 0,err }; return res.LastInsertId()
}

func boolInt(v bool) int { if v { return 1 }; return 0 }

func (s *Store) DeleteACLRule(ctx context.Context,id int64) error {
	if id<=0 { return fmt.Errorf("invalid ACL rule id") }
	res,err:=s.db.ExecContext(ctx,"DELETE FROM central_vault_acl WHERE id=?",id); if err!=nil { return err }
	n,err:=res.RowsAffected(); if err!=nil { return err }; if n==0 { return sql.ErrNoRows }; return nil
}

// ACLMatch is a redacted explanation of a rule considered by the server-side evaluator.
type ACLMatch struct {
	ID int64 `json:"id"`
	SubjectType string `json:"subject_type"`
	SubjectID string `json:"subject_id"`
	ResourcePath string `json:"resource_path"`
	Effect string `json:"effect"`
	Inherit bool `json:"inherit"`
}

// ACLDecision describes the authoritative ACL result and the rules that matched.
// It deliberately exposes no account credentials, session data, or internal DB fields.
type ACLDecision struct {
	Allowed bool `json:"allowed"`
	Permission string `json:"permission"`
	ResourcePath string `json:"resource_path"`
	MatchedRules []ACLMatch `json:"matched_rules"`
	Reason string `json:"reason"`
}

// EvaluateVaultAccess applies the same rules used by file operations. Explicit
// Deny always wins; otherwise the closest matching Allow wins. A missing rule
// is denied. This is a read-only explanation and does not grant access.
func (s *Store) EvaluateVaultAccess(ctx context.Context,userID int64,resourcePath,permission string) (ACLDecision,error) {
	decision:=ACLDecision{Allowed:false,MatchedRules:[]ACLMatch{}}
	if userID<=0 { return decision,fmt.Errorf("invalid user ID") }
	p,err:=normalizeACLPath(resourcePath); if err!=nil { return decision,err }
	permission=strings.ToLower(strings.TrimSpace(permission)); if !aclPermissions[permission] { return decision,fmt.Errorf("unknown Vault permission") }
	decision.Permission=permission
	decision.ResourcePath=p
	var role string
	if err:=s.db.QueryRowContext(ctx,"SELECT r.name FROM central_user_roles ur JOIN central_roles r ON r.id=ur.role_id WHERE ur.user_id=?",userID).Scan(&role); err!=nil { return decision,err }
	rows,err:=s.db.QueryContext(ctx,`SELECT id,subject_type,subject_id,resource_path,effect,inherit FROM central_vault_acl WHERE permission=? AND ((subject_type='user' AND subject_id=?) OR (subject_type='role' AND subject_id=? COLLATE NOCASE))`,permission,fmt.Sprint(userID),role)
	if err!=nil { return decision,err }; defer rows.Close()
	bestDepth:=-1; allowed:=false; denied:=false
	for rows.Next() {
		var rule ACLMatch; var inherit int
		if err:=rows.Scan(&rule.ID,&rule.SubjectType,&rule.SubjectID,&rule.ResourcePath,&rule.Effect,&inherit); err!=nil { return decision,err }
		rule.Inherit=inherit==1
		match:=rule.ResourcePath=="*" || p==rule.ResourcePath
		if !match && rule.Inherit { match=strings.HasPrefix(p,rule.ResourcePath+"/") }
		if !match { continue }
		decision.MatchedRules=append(decision.MatchedRules,rule)
		depth:=strings.Count(rule.ResourcePath,"/")
		if rule.Effect=="deny" { denied=true }
		if depth>bestDepth { bestDepth=depth; allowed=rule.Effect=="allow" }
	}
	if err:=rows.Err(); err!=nil { return decision,err }
	if denied { decision.Reason="explicit_deny"; return decision,nil }
	if allowed { decision.Allowed=true; decision.Reason="matching_allow"; return decision,nil }
	decision.Reason="no_matching_allow"
	return decision,nil
}

// CheckVaultAccess remains the authorization entry point used by file handlers.
func (s *Store) CheckVaultAccess(ctx context.Context,userID int64,resourcePath,permission string) (bool,error) {
	decision,err:=s.EvaluateVaultAccess(ctx,userID,resourcePath,permission)
	if err!=nil { return false,err }
	return decision.Allowed,nil
}

func (s *Store) ListACLRules(ctx context.Context) ([]ACLRule,error) {
	rows,err:=s.db.QueryContext(ctx,"SELECT id,subject_type,subject_id,resource_path,permission,effect,inherit FROM central_vault_acl ORDER BY resource_path,subject_type,subject_id,permission")
	if err!=nil { return nil,err }; defer rows.Close()
	out:=[]ACLRule{}
	for rows.Next() {
		var r ACLRule; var inherit int
		if err:=rows.Scan(&r.ID,&r.SubjectType,&r.SubjectID,&r.ResourcePath,&r.Permission,&r.Effect,&inherit); err!=nil { return nil,err }
		r.Inherit=inherit==1; out=append(out,r)
	}
	return out,rows.Err()
}
