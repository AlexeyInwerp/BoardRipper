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

// CheckVaultAccess applies inherited folder rules. Explicit Deny always wins;
// otherwise the closest matching Allow wins. A missing rule is denied.
func (s *Store) CheckVaultAccess(ctx context.Context,userID int64,resourcePath,permission string) (bool,error) {
	p,err:=normalizeACLPath(resourcePath); if err!=nil { return false,err }
	permission=strings.ToLower(strings.TrimSpace(permission)); if !aclPermissions[permission] { return false,fmt.Errorf("unknown Vault permission") }
	var role string
	if err:=s.db.QueryRowContext(ctx,"SELECT r.name FROM central_user_roles ur JOIN central_roles r ON r.id=ur.role_id WHERE ur.user_id=?",userID).Scan(&role); err!=nil { return false,err }
	rows,err:=s.db.QueryContext(ctx,`SELECT subject_type,subject_id,resource_path,effect,inherit FROM central_vault_acl WHERE permission=? AND ((subject_type='user' AND subject_id=?) OR (subject_type='role' AND subject_id=? COLLATE NOCASE))`,permission,fmt.Sprint(userID),role)
	if err!=nil { return false,err }; defer rows.Close()
	bestDepth:=-1; allowed:=false; denied:=false
	for rows.Next() {
		var typ,sid,rp,effect string; var inherit int
		if err:=rows.Scan(&typ,&sid,&rp,&effect,&inherit); err!=nil { return false,err }
		match:=rp=="*" || p==rp
		if !match && inherit==1 { match=strings.HasPrefix(p,rp+"/") }
		if !match { continue }
		depth:=strings.Count(rp,"/")
		if effect=="deny" { denied=true }
		if depth>bestDepth { bestDepth=depth; allowed=effect=="allow" }
	}
	if err:=rows.Err(); err!=nil { return false,err }
	if denied { return false,nil }
	return allowed,nil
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
