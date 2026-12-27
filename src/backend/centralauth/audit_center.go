package centralauth

import (
	"context"
	"database/sql"
	"encoding/csv"
	"fmt"
	"net/http"
	"strconv"
	"strings"
	"time"
)

const (
	auditPageDefault = 50
	auditPageMax = 100
	auditExportMax = 5000
)

type auditQuery struct {
	username string
	action string
	result *int
	since string
	until string
}

func parseAuditDate(raw string, end bool) (string, error) {
	raw = strings.TrimSpace(raw)
	if raw == "" { return "", nil }
	if t, err := time.Parse("2006-01-02", raw); err == nil {
		if end { return t.AddDate(0,0,1).UTC().Format(time.RFC3339Nano), nil }
		return t.UTC().Format(time.RFC3339Nano), nil
	}
	t, err := time.Parse(time.RFC3339, raw)
	if err != nil { return "", fmt.Errorf("date filters must be YYYY-MM-DD or RFC3339") }
	return t.UTC().Format(time.RFC3339Nano), nil
}

func parseAuditQuery(r *http.Request) (auditQuery, error) {
	q := r.URL.Query()
	out := auditQuery{
		username: strings.TrimSpace(q.Get("username")),
		action: strings.TrimSpace(q.Get("action")),
	}
	if len(out.username)>64 || len(out.action)>128 { return out, fmt.Errorf("audit filter is too long") }
	if raw:=strings.TrimSpace(q.Get("result")); raw!="" {
		v,err:=strconv.Atoi(raw); if err!=nil || v<100 || v>599 { return out,fmt.Errorf("invalid result filter") }; out.result=&v
	}
	var err error
	out.since,err=parseAuditDate(q.Get("since"),false); if err!=nil { return out,err }
	out.until,err=parseAuditDate(q.Get("until"),true); if err!=nil { return out,err }
	if out.since!="" && out.until!="" && out.since>=out.until { return out,fmt.Errorf("date range is invalid: until must be after since") }
	return out,nil
}

func (s *Store) queryAudit(ctx context.Context, filters auditQuery, limit, offset int) ([]map[string]any,int,error) {
	where := []string{"(?='' OR username LIKE ?)", "(?='' OR action LIKE ?)", "(? IS NULL OR result_code=?)", "(?='' OR occurred_at>=?)", "(?='' OR occurred_at<?)"}
	var resultArg any
	if filters.result!=nil { resultArg=*filters.result }
	args:=[]any{filters.username,"%"+filters.username+"%",filters.action,"%"+filters.action+"%",resultArg,resultArg,filters.since,filters.since,filters.until,filters.until}
	filter:=strings.Join(where," AND ")
	var total int
	if err:=s.db.QueryRowContext(ctx,"SELECT COUNT(*) FROM central_audit WHERE "+filter,args...).Scan(&total); err!=nil { return nil,0,err }
	rows,err:=s.db.QueryContext(ctx,"SELECT id,occurred_at,user_id,username,role,source_ip,action,resource,result_code FROM central_audit WHERE "+filter+" ORDER BY id DESC LIMIT ? OFFSET ?",append(args,limit,offset)...)
	if err!=nil { return nil,0,err }
	defer rows.Close()
	out:=make([]map[string]any,0)
	for rows.Next() {
		var id int64
		var occurred,username,role,ip,action,resource string
		var uid sql.NullInt64
		var code int
		if err:=rows.Scan(&id,&occurred,&uid,&username,&role,&ip,&action,&resource,&code); err!=nil { return nil,0,err }
		var safeUserID any
		if uid.Valid { safeUserID=uid.Int64 }
		out=append(out,map[string]any{"id":id,"occurred_at":occurred,"user_id":safeUserID,"username":username,"role":role,"source_ip":ip,"action":action,"resource":resource,"result_code":code})
	}
	return out,total,rows.Err()
}

func safeAuditCSVCell(value string) string {
	trimmed:=strings.TrimLeft(value," \t\r\n")
	if trimmed!="" && strings.ContainsRune("=+-@",rune(trimmed[0])) { return "'"+value }
	return value
}

func (h *Handler) serveAuditCenter(w http.ResponseWriter,r *http.Request,p Principal) {
	if r.Method!=http.MethodGet { http.Error(w,"method not allowed",http.StatusMethodNotAllowed); return }
	filters,err:=parseAuditQuery(r)
	if err!=nil { http.Error(w,err.Error(),http.StatusBadRequest); return }
	if r.URL.Query().Get("format")=="csv" {
		events,total,err:=h.Store.queryAudit(r.Context(),filters,auditExportMax,0)
		if err!=nil { http.Error(w,"audit export failed",http.StatusInternalServerError); return }
		if total>auditExportMax { http.Error(w,"filtered result exceeds export limit; narrow the filters",http.StatusRequestEntityTooLarge); return }
		resultFilter:="all"; if filters.result!=nil { resultFilter=fmt.Sprint(*filters.result) }
		resource:=fmt.Sprintf("audit_export rows=%d username=%q action=%q result=%s since=%q until=%q",total,filters.username,filters.action,resultFilter,filters.since,filters.until)
		if len(resource)>900 { resource=resource[:900] }
		h.Store.Audit(r.Context(),p,clientIP(r),"audit_export",resource,http.StatusOK)
		w.Header().Set("Content-Type","text/csv; charset=utf-8")
		w.Header().Set("Content-Disposition", "attachment; filename=dtit-audit-export.csv")
		w.Header().Set("Cache-Control","no-store")
		cw:=csv.NewWriter(w)
		_ = cw.Write([]string{"id","occurred_at_utc","user_id","username","role","source_ip","action","resource","result_code"})
		for _,e:=range events {
			uid:=""; if e["user_id"]!=nil { uid=fmt.Sprint(e["user_id"]) }
			_ = cw.Write([]string{fmt.Sprint(e["id"]),safeAuditCSVCell(fmt.Sprint(e["occurred_at"])),safeAuditCSVCell(uid),safeAuditCSVCell(fmt.Sprint(e["username"])),safeAuditCSVCell(fmt.Sprint(e["role"])),safeAuditCSVCell(fmt.Sprint(e["source_ip"])),safeAuditCSVCell(fmt.Sprint(e["action"])),safeAuditCSVCell(fmt.Sprint(e["resource"])),fmt.Sprint(e["result_code"])})
		}
		cw.Flush()
		return
	}
	limit:=auditPageDefault
	if raw:=r.URL.Query().Get("limit"); raw!="" { v,e:=strconv.Atoi(raw); if e!=nil || v<1 || v>auditPageMax { http.Error(w,"limit must be between 1 and 100",400); return }; limit=v }
	offset:=0
	if raw:=r.URL.Query().Get("offset"); raw!="" { v,e:=strconv.Atoi(raw); if e!=nil || v<0 || v>100000 { http.Error(w,"offset must be between 0 and 100000",400); return }; offset=v }
	events,total,err:=h.Store.queryAudit(r.Context(),filters,limit,offset)
	if err!=nil { http.Error(w,"audit query failed",http.StatusInternalServerError); return }
	writeJSON(w,http.StatusOK,map[string]any{"events":events,"total":total,"limit":limit,"offset":offset,"has_more":offset+len(events)<total})
}
