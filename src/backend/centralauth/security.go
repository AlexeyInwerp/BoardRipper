package centralauth

import (
	"context"
	"net/http"
	"time"
)

func (s *Store) SecuritySummary(ctx context.Context) (map[string]any,error) {
	cutoff:=time.Now().UTC().Add(-24*time.Hour).Format(time.RFC3339Nano)
	var loginFailures,accessDenials,privilegedChanges int64
	if err:=s.db.QueryRowContext(ctx,`SELECT COUNT(*) FROM central_audit WHERE occurred_at>=? AND action='login_failed'`,cutoff).Scan(&loginFailures); err!=nil { return nil,err }
	if err:=s.db.QueryRowContext(ctx,`SELECT COUNT(*) FROM central_audit WHERE occurred_at>=? AND action IN ('access_denied','license_denied')`,cutoff).Scan(&accessDenials); err!=nil { return nil,err }
	if err:=s.db.QueryRowContext(ctx,`SELECT COUNT(*) FROM central_audit WHERE occurred_at>=? AND action IN (
		'initial_setup','user_created','password_changed','role_created','role_permissions_updated',
		'user_role_assigned','user_updated','vault_acl_created','vault_acl_deleted','session_revoked',
		'user_sessions_revoked','audit_export'
	)`,cutoff).Scan(&privilegedChanges); err!=nil { return nil,err }
	rows,err:=s.db.QueryContext(ctx,`SELECT occurred_at,username,action,resource,result_code FROM central_audit
		WHERE occurred_at>=? AND (action IN ('login_failed','access_denied','license_denied','vault_acl_effective_preview',
		'initial_setup','user_created','password_changed','role_created','role_permissions_updated',
		'user_role_assigned','user_updated','vault_acl_created','vault_acl_deleted','session_revoked',
		'user_sessions_revoked','audit_export'))
		ORDER BY id DESC LIMIT 20`,cutoff)
	if err!=nil { return nil,err }
	defer rows.Close()
	events:=make([]map[string]any,0,20)
	for rows.Next() {
		var at,username,action,resource string
		var result int
		if err:=rows.Scan(&at,&username,&action,&resource,&result); err!=nil { return nil,err }
		events=append(events,map[string]any{"occurred_at":at,"username":username,"action":action,"resource":resource,"result_code":result})
	}
	if err:=rows.Err(); err!=nil { return nil,err }
	return map[string]any{
		"window_hours":24,
		"metrics":map[string]any{
			"login_failures":loginFailures,
			"access_denials":accessDenials,
			"privileged_actions":privilegedChanges,
		},
		"policies":map[string]any{
			"password_min_length":12,
			"password_max_length":256,
			"session_lifetime_hours":12,
			"login_throttle_threshold":10,
			"login_throttle_window_minutes":15,
			"login_throttle_storage":"in_memory_only",
			"mfa_status":"not_implemented",
			"mfa_enforced":false,
		},
		"recent_events":events,
	},nil
}

func (h *Handler) serveSecurityCenter(w http.ResponseWriter,r *http.Request) {
	if r.Method!=http.MethodGet { http.Error(w,"method not allowed",http.StatusMethodNotAllowed); return }
	summary,err:=h.Store.SecuritySummary(r.Context())
	if err!=nil { http.Error(w,"security summary unavailable",http.StatusInternalServerError); return }
	writeJSON(w,http.StatusOK,summary)
}
