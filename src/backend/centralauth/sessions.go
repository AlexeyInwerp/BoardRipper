package centralauth

import (
	"context"
	"crypto/sha256"
	"crypto/subtle"
	"database/sql"
	"fmt"
	"net/http"
	"strconv"
	"strings"
	"time"
)

const (
	sessionPageDefault = 100
	sessionPageMax = 500
)

type activeSession struct {
	ID int64 `json:"id"`
	UserID int64 `json:"user_id"`
	Username string `json:"username"`
	Role string `json:"role"`
	CreatedAt string `json:"created_at"`
	ExpiresAt string `json:"expires_at"`
	Current bool `json:"current"`
}

func (s *Store) ListActiveSessions(ctx context.Context, currentToken string, limit, offset int) ([]activeSession, int, error) {
	if limit < 1 || limit > sessionPageMax || offset < 0 || offset > 100000 {
		return nil, 0, fmt.Errorf("invalid session pagination")
	}
	now := time.Now().UTC().Format(time.RFC3339Nano)
	var total int
	if err := s.db.QueryRowContext(ctx, `SELECT COUNT(*) FROM central_sessions s
		JOIN central_users u ON u.id=s.user_id
		WHERE s.revoked=0 AND s.expires_at>? AND u.enabled=1`, now).Scan(&total); err != nil {
		return nil, 0, err
	}
	rows, err := s.db.QueryContext(ctx, `SELECT s.rowid,s.user_id,u.username,u.role,s.created_at,s.expires_at,s.token_hash
		FROM central_sessions s JOIN central_users u ON u.id=s.user_id
		WHERE s.revoked=0 AND s.expires_at>? AND u.enabled=1
		ORDER BY s.created_at DESC,s.rowid DESC LIMIT ? OFFSET ?`, now, limit, offset)
	if err != nil { return nil, 0, err }
	defer rows.Close()
	var currentHash []byte
	if currentToken != "" {
		digest := sha256.Sum256([]byte(currentToken))
		currentHash = digest[:]
	}
	out := make([]activeSession, 0)
	for rows.Next() {
		var item activeSession
		var tokenHash []byte
		if err := rows.Scan(&item.ID,&item.UserID,&item.Username,&item.Role,&item.CreatedAt,&item.ExpiresAt,&tokenHash); err != nil {
			return nil, 0, err
		}
		item.Current = len(currentHash)>0 && subtle.ConstantTimeCompare(tokenHash,currentHash)==1
		out = append(out,item)
	}
	if err := rows.Err(); err != nil { return nil, 0, err }
	return out,total,nil
}

func (s *Store) RevokeSession(ctx context.Context, sessionID int64) error {
	if sessionID <= 0 { return fmt.Errorf("invalid session ID") }
	res,err:=s.db.ExecContext(ctx,"UPDATE central_sessions SET revoked=1 WHERE rowid=? AND revoked=0",sessionID)
	if err!=nil { return err }
	n,err:=res.RowsAffected(); if err!=nil { return err }
	if n==0 { return sql.ErrNoRows }
	return nil
}

func (s *Store) RevokeUserSessions(ctx context.Context, userID int64) (int64,error) {
	if userID<=0 { return 0,fmt.Errorf("invalid user ID") }
	res,err:=s.db.ExecContext(ctx,"UPDATE central_sessions SET revoked=1 WHERE user_id=? AND revoked=0",userID)
	if err!=nil { return 0,err }
	return res.RowsAffected()
}

func (h *Handler) serveActiveSessions(w http.ResponseWriter,r *http.Request,p Principal) {
	switch {
	case r.URL.Path=="/api/central/sessions" && r.Method==http.MethodGet:
		limit:=sessionPageDefault
		if raw:=r.URL.Query().Get("limit"); raw!="" {
			v,err:=strconv.Atoi(raw); if err!=nil || v<1 || v>sessionPageMax { http.Error(w,"limit must be between 1 and 500",400); return }; limit=v
		}
		offset:=0
		if raw:=r.URL.Query().Get("offset"); raw!="" {
			v,err:=strconv.Atoi(raw); if err!=nil || v<0 || v>100000 { http.Error(w,"invalid session offset",400); return }; offset=v
		}
		sessions,total,err:=h.Store.ListActiveSessions(r.Context(),p.Session,limit,offset)
		if err!=nil { http.Error(w,"session inventory failed",500); return }
		writeJSON(w,200,map[string]any{"sessions":sessions,"total":total,"limit":limit,"offset":offset,"has_more":offset+len(sessions)<total})
	case strings.HasPrefix(r.URL.Path,"/api/central/sessions/") && r.Method==http.MethodDelete:
		raw:=strings.TrimPrefix(r.URL.Path,"/api/central/sessions/")
		if strings.Contains(raw,"/") { http.Error(w,"invalid session ID",400); return }
		id,err:=strconv.ParseInt(raw,10,64); if err!=nil || id<=0 { http.Error(w,"invalid session ID",400); return }
		if err:=h.Store.RevokeSession(r.Context(),id); err!=nil {
			if err==sql.ErrNoRows { http.Error(w,"active session not found",404) } else { http.Error(w,"session revocation failed",500) }
			return
		}
		h.Store.Audit(r.Context(),p,clientIP(r),"session_revoked",fmt.Sprintf("session:%d",id),200)
		writeJSON(w,200,map[string]any{"revoked":true})
	case strings.HasPrefix(r.URL.Path,"/api/central/users/") && strings.HasSuffix(r.URL.Path,"/sessions/revoke-all") && r.Method==http.MethodPost:
		raw:=strings.TrimSuffix(strings.TrimPrefix(r.URL.Path,"/api/central/users/"),"/sessions/revoke-all")
		id,err:=strconv.ParseInt(raw,10,64); if err!=nil || id<=0 { http.Error(w,"invalid user ID",400); return }
		var username string
		if err:=h.Store.db.QueryRowContext(r.Context(),"SELECT username FROM central_users WHERE id=?",id).Scan(&username); err!=nil {
			if err==sql.ErrNoRows { http.Error(w,"user not found",404) } else { http.Error(w,"user lookup failed",500) }
			return
		}
		count,err:=h.Store.RevokeUserSessions(r.Context(),id)
		if err!=nil { http.Error(w,"session revocation failed",500); return }
		h.Store.Audit(r.Context(),p,clientIP(r),"user_sessions_revoked",fmt.Sprintf("user:%d username:%q count:%d",id,username,count),200)
		writeJSON(w,200,map[string]any{"revoked":true,"count":count})
	default:
		http.Error(w,"method not allowed",http.StatusMethodNotAllowed)
	}
}
