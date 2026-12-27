package centralauth

import (
	"context"
	"net/http"
	"time"
)

func (s *Store) ServerManagementSummary(ctx context.Context) (map[string]any,error) {
	configured,err:=s.Configured(ctx)
	if err!=nil { return nil,err }
	health,err:=s.HealthSummary(ctx,15*time.Minute)
	if err!=nil { return nil,err }
	entitlement:=map[string]any{
		"status":"unknown",
		"plan":"",
		"expires_at":nil,
		"features":[]string{},
		"verified_at":nil,
	}
	features,expires,plan,entErr:=s.EntitlementInfo(ctx)
	if entErr==nil {
		status:="active"
		if time.Now().UTC().Unix()>=expires { status="expired"; features=[]string{} }
		var verifiedAt string
		if err:=s.db.QueryRowContext(ctx,"SELECT verified_at FROM central_entitlement WHERE id=1").Scan(&verifiedAt); err!=nil { return nil,err }
		entitlement=map[string]any{"status":status,"plan":plan,"expires_at":expires,"features":features,"verified_at":verifiedAt}
	}
	return map[string]any{
		"observed_at_utc":time.Now().UTC().Format(time.RFC3339Nano),
		"central_service":map[string]any{"status":"available","configured":configured,"basis":"authenticated administration request completed"},
		"database":map[string]any{"status":"available","basis":"health and entitlement queries completed"},
		"license_entitlement":entitlement,
		"external_service_probes":map[string]any{
			"license_api":"unknown",
			"tls_identity":"unknown",
			"network_binding":"unknown",
		},
		"telemetry":health,
	},nil
}

func (h *Handler) serveServerManagement(w http.ResponseWriter,r *http.Request) {
	if r.Method!=http.MethodGet { http.Error(w,"method not allowed",http.StatusMethodNotAllowed); return }
	summary,err:=h.Store.ServerManagementSummary(r.Context())
	if err!=nil { http.Error(w,"server management summary unavailable",http.StatusInternalServerError); return }
	writeJSON(w,http.StatusOK,summary)
}
