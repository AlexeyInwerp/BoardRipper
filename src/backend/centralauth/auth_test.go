package centralauth

import (
	"context"
	"crypto/sha256"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func testStore(t *testing.T) (*Store, []AccountInput) {
	t.Helper()
	s, err := Open(filepath.Join(t.TempDir(),"data"))
	if err != nil { t.Fatal(err) }
	t.Cleanup(func(){ _ = s.Close() })
	accounts:=[]AccountInput{
		{Username:"rootadmin",Password:"Admin-Password-2026!",Role:RoleSuperAdmin},
		{Username:"repair1",Password:"User-Password-2026-1!",Role:RoleUser},
		{Username:"repair2",Password:"User-Password-2026-2!",Role:RoleUser},
		{Username:"repair3",Password:"User-Password-2026-3!",Role:RoleUser},
		{Username:"repair4",Password:"User-Password-2026-4!",Role:RoleUser},
	}
	return s,accounts
}

func TestBootstrapExactFiveAndLogin(t *testing.T) {
	s,accounts:=testStore(t)
	ctx:=context.Background()
	if err:=s.Bootstrap(ctx,"setup-secret","setup-secret",accounts); err!=nil { t.Fatal(err) }
	if err:=s.Bootstrap(ctx,"setup-secret","setup-secret",accounts); err!=ErrAlreadySetup { t.Fatalf("expected already setup, got %v",err) }
	token,p,err:=s.Login(ctx,"rootadmin",accounts[0].Password)
	if err!=nil { t.Fatal(err) }
	if p.Role!=RoleSuperAdmin || token=="" { t.Fatalf("unexpected login result: %#v",p) }
	got,err:=s.Authenticate(ctx,token)
	if err!=nil || got.Username!="rootadmin" { t.Fatalf("authenticate: %#v %v",got,err) }
	if err:=s.Logout(ctx,token); err!=nil { t.Fatal(err) }
	if _,err:=s.Authenticate(ctx,token); err==nil { t.Fatal("revoked token authenticated") }
}

func TestBootstrapRejectsWrongTopologyAndSecret(t *testing.T) {
	s,accounts:=testStore(t)
	if err:=s.Bootstrap(context.Background(),"wrong","setup-secret",accounts); err!=ErrUnauthorized { t.Fatalf("wrong secret: %v",err) }
	if err:=s.Bootstrap(context.Background(),"setup-secret","setup-secret",accounts[:4]); err==nil { t.Fatal("accepted four accounts") }
}

func TestSessionExpiryIsServerEnforced(t *testing.T) {
	s,accounts:=testStore(t)
	ctx:=context.Background()
	if err:=s.Bootstrap(ctx,"setup-secret","setup-secret",accounts); err!=nil { t.Fatal(err) }
	token,_,err:=s.Login(ctx,"repair1",accounts[1].Password)
	if err!=nil { t.Fatal(err) }
	// Expiry is based on the server-side stored UTC timestamp, not a client clock.
	digest:=sha256Bytes(token)
	if _,err:=s.db.Exec("UPDATE central_sessions SET expires_at=? WHERE token_hash=?",time.Now().UTC().Add(-time.Minute).Format(time.RFC3339Nano),digest); err!=nil { t.Fatal(err) }
	if _,err:=s.Authenticate(ctx,token); err==nil { t.Fatal("expired session authenticated") }
}

func sha256Bytes(v string) []byte { h:=sha256.Sum256([]byte(v)); return h[:] }

func TestMiddlewareDefaultDenyAndUserReadOnly(t *testing.T) {
	s,accounts:=testStore(t)
	ctx:=context.Background()
	if err:=s.Bootstrap(ctx,"setup-secret","setup-secret",accounts); err!=nil { t.Fatal(err) }
	userToken,_,err:=s.Login(ctx,"repair1",accounts[1].Password)
	if err!=nil { t.Fatal(err) }
	adminToken,_,err:=s.Login(ctx,"rootadmin",accounts[0].Password)
	if err!=nil { t.Fatal(err) }
	next:=http.HandlerFunc(func(w http.ResponseWriter,r *http.Request){ w.WriteHeader(204) })
	h:=NewHandler(s,"setup-secret").Middleware(next)
	check:=func(method,path,token string) int {
		req:=httptest.NewRequest(method,path,nil)
		if token!="" { req.Header.Set("Authorization","Bearer "+token) }
		rec:=httptest.NewRecorder(); h.ServeHTTP(rec,req); return rec.Code
	}
	if code:=check("GET","/api/databank/tree",""); code!=401 { t.Fatalf("unauthenticated status %d",code) }
	if code:=check("GET","/api/databank/tree",userToken); code!=204 { t.Fatalf("user read status %d",code) }
	if code:=check("POST","/api/upload",userToken); code!=403 { t.Fatalf("user upload status %d",code) }
	if code:=check("DELETE","/api/files/a.brd",userToken); code!=403 { t.Fatalf("user delete status %d",code) }
	if code:=check("POST","/api/upload",adminToken); code!=204 { t.Fatalf("admin upload status %d",code) }
	if code:=check("GET","/api/files/probe",userToken); code!=403 { t.Fatalf("probe should be denied, got %d",code) }
	if code:=check("GET","/api/health",""); code!=204 { t.Fatalf("health should be public, got %d",code) }
}

func TestLoginRateLimit(t *testing.T) {
	s,accounts:=testStore(t)
	if err:=s.Bootstrap(context.Background(),"setup-secret","setup-secret",accounts); err!=nil { t.Fatal(err) }
	h:=NewHandler(s,"setup-secret")
	for i:=0;i<10;i++ {
		req:=httptest.NewRequest("POST","/api/central/login",strings.NewReader(`{"username":"bad","password":"wrong"}`))
		req.RemoteAddr="192.0.2.10:1234"
		rec:=httptest.NewRecorder(); h.ServeHTTP(rec,req)
		if rec.Code!=401 { t.Fatalf("attempt %d: got %d",i,rec.Code) }
	}
	req:=httptest.NewRequest("POST","/api/central/login",strings.NewReader(`{"username":"rootadmin","password":"Admin-Password-2026!"}`))
	req.RemoteAddr="192.0.2.10:1234"
	rec:=httptest.NewRecorder(); h.ServeHTTP(rec,req)
	if rec.Code!=429 { t.Fatalf("expected rate limit, got %d",rec.Code) }
}
