package centralauth

import (
	"context"
	"fmt"
	"crypto/sha256"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/x509"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"sync"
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


func testLicense(t *testing.T) (string,string) {
	t.Helper()
	pub,priv,err:=ed25519.GenerateKey(rand.Reader); if err!=nil { t.Fatal(err) }
	der,err:=x509.MarshalPKIXPublicKey(pub); if err!=nil { t.Fatal(err) }
	now:=time.Now().UTC().Unix()
	claims:=map[string]any{
		"type":"license","product":"DTIT_REPAIR_AI","license_id":"TEST-CENTRAL-LICENSE",
		"plan":"professional","features":[]string{"board_viewer","pdf_viewer","databank","worklists","schematic_ai"},
		"device_fingerprint":"TEST-DEVICE-FINGERPRINT","issued_at":now-60,
		"expires_at":now+86400,"offline_grace_until":now+86400*8,
	}
	raw,err:=json.Marshal(claims); if err!=nil { t.Fatal(err) }
	token:=base64.RawURLEncoding.EncodeToString(raw)+"."+base64.RawURLEncoding.EncodeToString(ed25519.Sign(priv,raw))
	return token,base64.StdEncoding.EncodeToString(der)
}

func testBootstrap(t *testing.T,s *Store,accounts []AccountInput) {
	t.Helper()
	token,key:=testLicense(t)
	if err:=s.BootstrapLicensed(context.Background(),"setup-secret","setup-secret",accounts,token,key); err!=nil { t.Fatal(err) }
}

func TestBootstrapExactFiveAndLogin(t *testing.T) {
	s,accounts:=testStore(t)
	ctx:=context.Background()
	licenseToken,publicKey:=testLicense(t)
	if err:=s.BootstrapLicensed(ctx,"setup-secret","setup-secret",accounts,licenseToken,publicKey); err!=nil { t.Fatal(err) }
	if err:=s.BootstrapLicensed(ctx,"setup-secret","setup-secret",accounts,licenseToken,publicKey); err!=ErrAlreadySetup { t.Fatalf("expected already setup, got %v",err) }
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
	licenseToken,publicKey:=testLicense(t)
	if err:=s.BootstrapLicensed(context.Background(),"wrong","setup-secret",accounts,licenseToken,publicKey); err!=ErrUnauthorized { t.Fatalf("wrong secret: %v",err) }
	if err:=s.BootstrapLicensed(context.Background(),"setup-secret","setup-secret",accounts[1:],licenseToken,publicKey); err==nil { t.Fatal("accepted bootstrap without a Super Admin") }
}

func TestSessionExpiryIsServerEnforced(t *testing.T) {
	s,accounts:=testStore(t)
	ctx:=context.Background()
	testBootstrap(t,s,accounts)
	token,_,err:=s.Login(ctx,"repair1",accounts[1].Password)
	if err!=nil { t.Fatal(err) }
	// Expiry is based on the server-side stored UTC timestamp, not a client clock.
	digest:=sha256Bytes(token)
	if _,err:=s.db.Exec("UPDATE central_sessions SET expires_at=? WHERE token_hash=?",time.Now().UTC().Add(-time.Minute).Format(time.RFC3339Nano),digest); err!=nil { t.Fatal(err) }
	if _,err:=s.Authenticate(ctx,token); err==nil { t.Fatal("expired session authenticated") }
}

func sha256Bytes(v string) []byte { h:=sha256.Sum256([]byte(v)); return h[:] }

func TestConcurrentUserSessionsAreIndependent(t *testing.T) {
	s,accounts:=testStore(t); ctx:=context.Background(); testBootstrap(t,s,accounts)
	if _,err:=s.CreateUser(ctx,"paralleluser","Parallel-User-Password-2026!"); err!=nil { t.Fatal(err) }
	const workers=12
	tokens:=make(chan string,workers); errs:=make(chan error,workers)
	var wg sync.WaitGroup
	for i:=0;i<workers;i++ { wg.Add(1); go func(){ defer wg.Done(); token,_,err:=s.Login(ctx,"paralleluser","Parallel-User-Password-2026!"); if err!=nil { errs<-err; return }; tokens<-token }() }
	wg.Wait(); close(tokens); close(errs)
	for err:=range errs { t.Errorf("concurrent login failed: %v",err) }
	seen:=map[string]bool{}
	for token:=range tokens { if seen[token] { t.Fatal("duplicate session token generated") }; seen[token]=true; if _,err:=s.Authenticate(ctx,token); err!=nil { t.Errorf("concurrent session did not authenticate: %v",err) } }
	if len(seen)!=workers { t.Fatalf("expected %d independent sessions, got %d",workers,len(seen)) }
}

func TestUserDisableRevokesAllActiveSessions(t *testing.T) {
	s,accounts:=testStore(t); ctx:=context.Background(); testBootstrap(t,s,accounts)
	tokens:=make([]string,0,3)
	for i:=0;i<3;i++ { token,_,err:=s.Login(ctx,"repair1",accounts[1].Password); if err!=nil { t.Fatal(err) }; tokens=append(tokens,token) }
	userID,err:=s.dbUserID(ctx,"repair1"); if err!=nil { t.Fatal(err) }
	disabled:=false
	if err:=s.UpdateUser(ctx,userID,"",&disabled); err!=nil { t.Fatal(err) }
	for _,token:=range tokens { if _,err:=s.Authenticate(ctx,token); err==nil { t.Fatal("disabled account retained an active session") } }
	if _,_,err:=s.Login(ctx,"repair1",accounts[1].Password); err==nil { t.Fatal("disabled account was allowed to login") }
}

func TestPasswordResetRevokesAllActiveSessions(t *testing.T) {
	s,accounts:=testStore(t); ctx:=context.Background(); testBootstrap(t,s,accounts)
	tokens:=make([]string,0,2)
	for i:=0;i<2;i++ { token,_,err:=s.Login(ctx,"repair1",accounts[1].Password); if err!=nil { t.Fatal(err) }; tokens=append(tokens,token) }
	userID,err:=s.dbUserID(ctx,"repair1"); if err!=nil { t.Fatal(err) }
	if err:=s.UpdateUser(ctx,userID,"Replacement-Repair-Password-2026!",nil); err!=nil { t.Fatal(err) }
	for _,token:=range tokens { if _,err:=s.Authenticate(ctx,token); err==nil { t.Fatal("password reset did not revoke every active session") } }
	if _,_,err:=s.Login(ctx,"repair1","Replacement-Repair-Password-2026!"); err!=nil { t.Fatal("new password did not work after reset:",err) }
	if _,_,err:=s.Login(ctx,"repair1",accounts[1].Password); err==nil { t.Fatal("old password still works after reset") }
}

func TestMiddlewareDefaultDenyAndUserReadOnly(t *testing.T) {
	s,accounts:=testStore(t)
	ctx:=context.Background()
	testBootstrap(t,s,accounts)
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
	if code:=check("GET","/api/files/test.brd?download=1",userToken); code!=403 { t.Fatalf("user download without explicit permission status %d",code) }
	if code:=check("POST","/api/upload",userToken); code!=403 { t.Fatalf("user upload status %d",code) }
	if code:=check("DELETE","/api/files/a.brd",userToken); code!=403 { t.Fatalf("user delete status %d",code) }
	if code:=check("POST","/api/upload",adminToken); code!=204 { t.Fatalf("admin upload status %d",code) }
	if code:=check("GET","/api/files/probe",userToken); code!=403 { t.Fatalf("probe should be denied, got %d",code) }
	if code:=check("GET","/api/health",""); code!=204 { t.Fatalf("health should be public, got %d",code) }
}

func TestLoginRateLimit(t *testing.T) {
	s,accounts:=testStore(t)
	testBootstrap(t,s,accounts)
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


func TestDynamicUserCreationBeyondFive(t *testing.T) {
	s, accounts := testStore(t)
	ctx := context.Background()
	testBootstrap(t, s, accounts)
	for i := 0; i < 12; i++ {
		username := fmt.Sprintf("extrauser%d", i)
		if _, err := s.CreateUser(ctx, username, "Extra-User-Password-2026!"); err != nil {
			t.Fatalf("create %s: %v", username, err)
		}
	}
	users, err := s.ListUsers(ctx)
	if err != nil { t.Fatal(err) }
	if len(users) != 17 { t.Fatalf("expected 17 accounts, got %d", len(users)) }
	configured, err := s.Configured(ctx)
	if err != nil || !configured { t.Fatalf("setup should remain configured after adding users: %v %v", configured, err) }
	if _, err := s.CreateUser(ctx, "extrauser0", "Extra-User-Password-2026!"); err == nil {
		t.Fatal("duplicate username accepted")
	}
	if _, err := s.CreateUser(ctx, "bad name", "Extra-User-Password-2026!"); err == nil {
		t.Fatal("invalid username accepted")
	}
	if _, err := s.CreateUser(ctx, "shortpass", "short"); err == nil {
		t.Fatal("short password accepted")
	}
}

func TestDynamicUserCreationEndpointRequiresSuperAdmin(t *testing.T) {
	s, accounts := testStore(t)
	ctx := context.Background()
	testBootstrap(t, s, accounts)
	adminToken, _, err := s.Login(ctx, "rootadmin", accounts[0].Password)
	if err != nil { t.Fatal(err) }
	userToken, _, err := s.Login(ctx, "repair1", accounts[1].Password)
	if err != nil { t.Fatal(err) }
	h := NewHandler(s, "setup-secret")
	handler := h.Middleware(h)
	call := func(token string) int {
		req := httptest.NewRequest(http.MethodPost, "/api/central/users", strings.NewReader(`{"username":"newrepair","password":"New-Repair-Password-2026!"}`))
		req.Header.Set("Authorization", "Bearer "+token)
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, req)
		return rec.Code
	}
	if code := call(userToken); code != http.StatusForbidden { t.Fatalf("regular user creation status: %d", code) }
	if code := call(adminToken); code != http.StatusCreated { t.Fatalf("admin creation status: %d", code) }
}


func TestCustomRolePermissionAssignmentAndRevocation(t *testing.T) {
	s, accounts := testStore(t)
	ctx := context.Background()
	testBootstrap(t, s, accounts)

	userID, err := s.dbUserID(ctx, "repair1")
	if err != nil { t.Fatal(err) }
	roleID, err := s.CreateRole(ctx, "boardviewer", "BoardView read-only access")
	if err != nil { t.Fatal(err) }
	if err := s.SetRolePermissions(ctx, roleID, []string{"session.view", "session.logout", "boardview.view"}); err != nil { t.Fatal(err) }
	if err := s.AssignUserRole(ctx, userID, roleID); err != nil { t.Fatal(err) }
	if !s.HasPermission(ctx, userID, "boardview.view") { t.Fatal("assigned permission not granted") }
	if s.HasPermission(ctx, userID, "vault.delete") { t.Fatal("unassigned permission was granted") }

	token, _, err := s.Login(ctx, "repair1", accounts[1].Password)
	if err != nil { t.Fatal(err) }
	if err := s.AssignUserRole(ctx, userID, roleID); err != nil { t.Fatal(err) }
	if _, err := s.Authenticate(ctx, token); err == nil { t.Fatal("role change did not revoke active session") }

	if err := s.SetRolePermissions(ctx, roleID, []string{"unknown.permission"}); err == nil {
		t.Fatal("unknown permission was accepted")
	}
	if _, err := s.CreateRole(ctx, "super_admin", "attempted reserved role"); err == nil {
		t.Fatal("reserved role name was accepted")
	}
}

func (s *Store) dbUserID(ctx context.Context, username string) (int64, error) {
	var id int64
	err := s.db.QueryRowContext(ctx, "SELECT id FROM central_users WHERE username=?", username).Scan(&id)
	return id, err
}


func TestFeaturePermissionRouteMatrix(t *testing.T) {
	cases := []struct{ method,path,want string }{
		{http.MethodGet,"/api/files","vault.read"},
		{http.MethodGet,"/api/files/path/Apple/MacBook/board.brd","vault.read"},
		{http.MethodHead,"/api/files/path/Apple/MacBook/board.brd","vault.read"},
		{http.MethodPost,"/api/upload","vault.upload"},
		{http.MethodDelete,"/api/files/test.brd","vault.delete"},
		{http.MethodGet,"/api/databank/tree","databank.view"},
		{http.MethodPost,"/api/databank/scan","databank.use"},
		{http.MethodPatch,"/api/databank/files/12","databank.edit"},
		{http.MethodPost,"/api/databank/reset","databank.manage"},
		{http.MethodGet,"/api/boards/resolve","boardview.view"},
		{http.MethodGet,"/api/worklists","worklists.view"},
		{http.MethodPut,"/api/worklists/12","worklists.edit"},
		{http.MethodGet,"/api/pdfindex/stats","pdfindex.view"},
		{http.MethodPost,"/api/pdfindex/run","pdfindex.use"},
		{http.MethodPut,"/api/pdfindex/files/12/pages","pdfindex.manage"},
		{http.MethodGet,"/api/config","settings.view"},
		{http.MethodPut,"/api/config","settings.manage"},
		{http.MethodPost,"/api/unknown/operation",""},
	}
	for _,tc:=range cases {
		if got:=permissionForRequest(tc.method,tc.path); got!=tc.want {
			t.Errorf("%s %s: expected %q, got %q",tc.method,tc.path,tc.want,got)
		}
	}
}

func TestCustomFeaturePermissionsAreEnforcedByMiddleware(t *testing.T) {
	s,accounts:=testStore(t)
	ctx:=context.Background()
	testBootstrap(t,s,accounts)
	var userID int64; if err:=s.db.QueryRowContext(ctx,"SELECT id FROM central_users WHERE username=?", "repair1").Scan(&userID); err!=nil { t.Fatal(err) }
	roleID,err:=s.CreateRole(ctx,"scan_operator","Can view and run scans only"); if err!=nil { t.Fatal(err) }
	if err:=s.SetRolePermissions(ctx,roleID,[]string{"session.view","session.logout","databank.view","databank.use"}); err!=nil { t.Fatal(err) }
	if err:=s.AssignUserRole(ctx,userID,roleID); err!=nil { t.Fatal(err) }
	token,_,err:=s.Login(ctx,"repair1",accounts[1].Password); if err!=nil { t.Fatal(err) }
	h:=NewHandler(s,"setup-secret").Middleware(http.HandlerFunc(func(w http.ResponseWriter,r *http.Request){w.WriteHeader(204)}))
	check:=func(method,path string)int{
		req:=httptest.NewRequest(method,path,nil); req.Header.Set("Authorization","Bearer "+token)
		rec:=httptest.NewRecorder(); h.ServeHTTP(rec,req); return rec.Code
	}
	if code:=check(http.MethodGet,"/api/databank/tree"); code!=204 { t.Fatalf("view permission denied: %d",code) }
	if code:=check(http.MethodPost,"/api/databank/scan"); code!=204 { t.Fatalf("use permission denied: %d",code) }
	if code:=check(http.MethodPatch,"/api/databank/files/12"); code!=403 { t.Fatalf("edit should be denied, got %d",code) }
	if code:=check(http.MethodPost,"/api/upload"); code!=403 { t.Fatalf("unassigned upload should be denied, got %d",code) }
}


func TestVaultACLInheritanceAndDenyPrecedence(t *testing.T) {
	s,accounts:=testStore(t)
	ctx:=context.Background()
	testBootstrap(t,s,accounts)
	userID,err:=s.dbUserID(ctx,"repair1"); if err!=nil { t.Fatal(err) }
	restrictedRole,err:=s.CreateRole(ctx,"acl_restricted","ACL test role without default Vault grants"); if err!=nil { t.Fatal(err) }
	if err:=s.AssignUserRole(ctx,userID,restrictedRole); err!=nil { t.Fatal(err) }

	if _,err:=s.SetACLRule(ctx,ACLRule{SubjectType:"user",SubjectID:fmt.Sprint(userID),ResourcePath:"Apple",Permission:"read",Effect:"allow",Inherit:true}); err!=nil { t.Fatal(err) }
	if ok,err:=s.CheckVaultAccess(ctx,userID,"Apple/MacBook/820-0001.brd","read"); err!=nil || !ok { t.Fatalf("inherited allow: allowed=%v err=%v",ok,err) }
	if ok,err:=s.CheckVaultAccess(ctx,userID,"Dell/Latitude/board.brd","read"); err!=nil || ok { t.Fatalf("unmatched path must default deny: allowed=%v err=%v",ok,err) }

	if _,err:=s.SetACLRule(ctx,ACLRule{SubjectType:"user",SubjectID:fmt.Sprint(userID),ResourcePath:"Apple/MacBook",Permission:"read",Effect:"deny",Inherit:true}); err!=nil { t.Fatal(err) }
	if ok,err:=s.CheckVaultAccess(ctx,userID,"Apple/MacBook/820-0001.brd","read"); err!=nil || ok { t.Fatalf("explicit child deny must override parent allow: allowed=%v err=%v",ok,err) }
	if ok,err:=s.CheckVaultAccess(ctx,userID,"Apple/iMac/board.brd","read"); err!=nil || !ok { t.Fatalf("parent allow should remain on sibling: allowed=%v err=%v",ok,err) }
}

func TestVaultACLRoleAssignmentAndValidation(t *testing.T) {
	s,accounts:=testStore(t)
	ctx:=context.Background()
	testBootstrap(t,s,accounts)
	var userID int64; if err:=s.db.QueryRowContext(ctx,"SELECT id FROM central_users WHERE username=?", "repair2").Scan(&userID); err!=nil { t.Fatal(err) }
	roleID,err:=s.CreateRole(ctx,"apple_team","Apple repair team"); if err!=nil { t.Fatal(err) }
	if err:=s.AssignUserRole(ctx,userID,roleID); err!=nil { t.Fatal(err) }
	if _,err:=s.SetACLRule(ctx,ACLRule{SubjectType:"role",SubjectID:"apple_team",ResourcePath:"Apple",Permission:"download",Effect:"allow",Inherit:true}); err!=nil { t.Fatal(err) }
	if ok,err:=s.CheckVaultAccess(ctx,userID,"Apple/MacBook/board.brd","download"); err!=nil || !ok { t.Fatalf("role ACL: allowed=%v err=%v",ok,err) }
	if _,err:=s.SetACLRule(ctx,ACLRule{SubjectType:"role",SubjectID:"apple_team",ResourcePath:"../outside",Permission:"read",Effect:"allow",Inherit:true}); err==nil { t.Fatal("path traversal ACL accepted") }
	if _,err:=s.SetACLRule(ctx,ACLRule{SubjectType:"role",SubjectID:"apple_team",ResourcePath:"Apple",Permission:"execute",Effect:"allow",Inherit:true}); err==nil { t.Fatal("unknown permission accepted") }
}


func TestDefaultUserVaultACLCompatibility(t *testing.T) {
	s,accounts:=testStore(t)
	testBootstrap(t,s,accounts)
	ctx:=context.Background()
	var userID int64
	if err:=s.db.QueryRowContext(ctx,"SELECT id FROM central_users WHERE username='repair1'").Scan(&userID); err!=nil { t.Fatal(err) }
	if ok,err:=s.CheckVaultAccess(ctx,userID,"incoming/Apple/board.brd","read"); err!=nil || !ok { t.Fatalf("existing default user read access should remain: allowed=%v err=%v",ok,err) }
	if ok,err:=s.CheckVaultAccess(ctx,userID,"incoming/Apple/board.brd","download"); err!=nil || !ok { t.Fatalf("existing default user download access should remain: allowed=%v err=%v",ok,err) }
	if ok,err:=s.CheckVaultAccess(ctx,userID,"incoming/Apple/board.brd","delete"); err!=nil || ok { t.Fatalf("delete must remain denied by default: allowed=%v err=%v",ok,err) }
}


// A new Central LAN installation starts with one Super Admin. Regular users
// are added later from Server Manager; setup must not require a fixed user count.
func TestBootstrapSingleSuperAdminAndOptionalUsers(t *testing.T) {
	s, accounts := testStore(t)
	ctx := context.Background()
	token, publicKey := testLicense(t)
	if err := s.BootstrapLicensed(ctx, "setup-secret", "setup-secret", accounts[:1], token, publicKey); err != nil {
		t.Fatalf("single-admin bootstrap failed: %v", err)
	}
	configured, err := s.Configured(ctx)
	if err != nil || !configured {
		t.Fatalf("single-admin setup should be configured: configured=%v err=%v", configured, err)
	}
	users, err := s.ListUsers(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if len(users) != 1 || users[0]["role"] != "super_admin" {
		t.Fatalf("expected exactly the initial Super Admin, got %#v", users)
	}
	if _, err := s.CreateUser(ctx, "aftersetup1", "After-Setup-Password-2026!"); err != nil {
		t.Fatalf("admin should be able to add users after setup: %v", err)
	}
	users, err = s.ListUsers(ctx)
	if err != nil || len(users) != 2 {
		t.Fatalf("expected two accounts after adding a user: count=%d err=%v", len(users), err)
	}
}


// The default User role is configurable, but the protected Super Admin role
// cannot be modified through the role-permission API.
func TestDefaultUserRoleCanBeCustomizedButSuperAdminRoleIsProtected(t *testing.T) {
	s, accounts := testStore(t)
	testBootstrap(t, s, accounts)
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	roles, err := s.ListRoles(ctx)
	if err != nil { t.Fatal(err) }
	var userRoleID, adminRoleID int64
	for _, role := range roles {
		switch role["name"] {
		case "user": userRoleID = role["id"].(int64)
		case "super_admin": adminRoleID = role["id"].(int64)
		}
	}
	if userRoleID == 0 || adminRoleID == 0 { t.Fatalf("built-in roles missing: %#v", roles) }
	if err := s.SetRolePermissions(ctx, userRoleID, []string{"session.view","session.logout","boardview.view"}); err != nil {
		t.Fatalf("default User role should be configurable: %v", err)
	}
	if err := s.SetRolePermissions(ctx, adminRoleID, []string{"session.view"}); err == nil {
		t.Fatal("Super Admin role must remain protected")
	}
}


func TestAuthenticatedPasswordChangeRevokesSessions(t *testing.T) {
 s,accounts:=testStore(t); ctx:=context.Background(); testBootstrap(t,s,accounts)
 tokens:=make([]string,0,2)
 for i:=0;i<2;i++ { token,_,err:=s.Login(ctx,"repair1",accounts[1].Password); if err!=nil { t.Fatal(err) }; tokens=append(tokens,token) }
 userID,err:=s.dbUserID(ctx,"repair1"); if err!=nil { t.Fatal(err) }
 if err:=s.ChangePassword(ctx,userID,"incorrect-current-password","New-Repair-Password-2026!"); err==nil { t.Fatal("incorrect current password accepted") }
 if err:=s.ChangePassword(ctx,userID,accounts[1].Password,"New-Repair-Password-2026!"); err!=nil { t.Fatal(err) }
 for _,token:=range tokens { if _,err:=s.Authenticate(ctx,token); err==nil { t.Fatal("password change did not revoke active session") } }
 if _,_,err:=s.Login(ctx,"repair1","New-Repair-Password-2026!"); err!=nil { t.Fatal("new password failed:",err) }
 if _,_,err:=s.Login(ctx,"repair1",accounts[1].Password); err==nil { t.Fatal("old password still accepted") }
}


func TestVaultACLEffectiveDecisionExplanation(t *testing.T) {
	s, accounts := testStore(t)
	ctx := context.Background()
	testBootstrap(t, s, accounts)
	userID, err := s.dbUserID(ctx, "repair1")
	if err != nil { t.Fatal(err) }

	roleID, err := s.CreateRole(ctx, "acl_explain", "ACL explanation test role")
	if err != nil { t.Fatal(err) }
	if err := s.AssignUserRole(ctx, userID, roleID); err != nil { t.Fatal(err) }
	if _, err := s.SetACLRule(ctx, ACLRule{SubjectType:"role", SubjectID:"acl_explain", ResourcePath:"Apple", Permission:"read", Effect:"allow", Inherit:true}); err != nil { t.Fatal(err) }

	decision, err := s.EvaluateVaultAccess(ctx, userID, "Apple/MacBook/board.brd", "read")
	if err != nil { t.Fatal(err) }
	if !decision.Allowed || decision.Reason != "matching_allow" || len(decision.MatchedRules) != 1 {
		t.Fatalf("unexpected inherited allow explanation: %#v", decision)
	}
	if decision.MatchedRules[0].SubjectID != "acl_explain" || decision.MatchedRules[0].Effect != "allow" {
		t.Fatalf("unexpected matched rule details: %#v", decision.MatchedRules[0])
	}

	if _, err := s.SetACLRule(ctx, ACLRule{SubjectType:"user", SubjectID:fmt.Sprint(userID), ResourcePath:"Apple/MacBook", Permission:"read", Effect:"deny", Inherit:true}); err != nil { t.Fatal(err) }
	decision, err = s.EvaluateVaultAccess(ctx, userID, "Apple/MacBook/board.brd", "read")
	if err != nil { t.Fatal(err) }
	if decision.Allowed || decision.Reason != "explicit_deny" || len(decision.MatchedRules) != 2 {
		t.Fatalf("explicit deny explanation incorrect: %#v", decision)
	}
	allowed, err := s.CheckVaultAccess(ctx, userID, "Apple/MacBook/board.brd", "read")
	if err != nil || allowed { t.Fatalf("authorization wrapper diverged from explanation: allowed=%v err=%v", allowed, err) }
}

func TestVaultACLEffectiveDecisionDefaultsToDenyAndValidates(t *testing.T) {
	s, accounts := testStore(t)
	ctx := context.Background()
	testBootstrap(t, s, accounts)
	userID, err := s.dbUserID(ctx, "repair2")
	if err != nil { t.Fatal(err) }

	decision, err := s.EvaluateVaultAccess(ctx, userID, "Dell/Latitude/board.brd", "delete")
	if err != nil { t.Fatal(err) }
	if decision.Allowed || decision.Reason != "no_matching_allow" || len(decision.MatchedRules) != 0 {
		t.Fatalf("unmatched path must explain default deny: %#v", decision)
	}
	if _, err := s.EvaluateVaultAccess(ctx, userID, "../outside", "read"); err == nil {
		t.Fatal("path traversal accepted by ACL explanation")
	}
	if _, err := s.EvaluateVaultAccess(ctx, userID, "Apple/board.brd", "execute"); err == nil {
		t.Fatal("unknown permission accepted by ACL explanation")
	}
	if _, err := s.EvaluateVaultAccess(ctx, 0, "Apple/board.brd", "read"); err == nil {
		t.Fatal("invalid user ID accepted by ACL explanation")
	}
}


func TestVaultACLEffectivePreviewEndpointRequiresSuperAdmin(t *testing.T) {
	s, accounts := testStore(t)
	ctx := context.Background()
	testBootstrap(t, s, accounts)
	adminToken, _, err := s.Login(ctx, "rootadmin", accounts[0].Password)
	if err != nil { t.Fatal(err) }
	userToken, _, err := s.Login(ctx, "repair1", accounts[1].Password)
	if err != nil { t.Fatal(err) }
	userID, err := s.dbUserID(ctx, "repair1")
	if err != nil { t.Fatal(err) }
	if _, err := s.SetACLRule(ctx, ACLRule{SubjectType:"user", SubjectID:fmt.Sprint(userID), ResourcePath:"Apple", Permission:"delete", Effect:"allow", Inherit:true}); err != nil { t.Fatal(err) }

	h := NewHandler(s, "setup-secret")
	router := h.Middleware(h)
	call := func(token string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(http.MethodGet, "/api/central/vault-acl/effective?user_id="+fmt.Sprint(userID)+"&path=Apple%2FMacBook%2Fboard.brd&permission=delete", nil)
		req.Header.Set("Authorization", "Bearer "+token)
		rec := httptest.NewRecorder()
		router.ServeHTTP(rec, req)
		return rec
	}
	if rec := call(userToken); rec.Code != http.StatusForbidden { t.Fatalf("regular user preview status: %d", rec.Code) }
	if rec := call(adminToken); rec.Code != http.StatusOK { t.Fatalf("Super Admin preview status: %d body=%s", rec.Code, rec.Body.String()) } else {
		var decision ACLDecision
		if err := json.Unmarshal(rec.Body.Bytes(), &decision); err != nil { t.Fatal(err) }
		if !decision.Allowed || decision.Reason != "matching_allow" || len(decision.MatchedRules) != 1 {
			t.Fatalf("unexpected endpoint decision: %#v", decision)
		}
	}
	bad := httptest.NewRequest(http.MethodGet, "/api/central/vault-acl/effective?user_id=0&path=Apple&permission=read", nil)
	bad.Header.Set("Authorization", "Bearer "+adminToken)
	badRec := httptest.NewRecorder()
	router.ServeHTTP(badRec, bad)
	if badRec.Code != http.StatusBadRequest { t.Fatalf("invalid preview request status: %d", badRec.Code) }
}

func TestBootstrapPreservesLegacyDefaultUserWildcardReadDownloadGrants(t *testing.T) {
	s, accounts := testStore(t)
	ctx := context.Background()
	testBootstrap(t, s, accounts)

	var count int
	if err := s.db.QueryRowContext(ctx, "SELECT COUNT(*) FROM central_vault_acl WHERE subject_type='role' AND subject_id='user' AND resource_path='*' AND effect='allow' AND permission IN ('read','download')").Scan(&count); err != nil {
		t.Fatal(err)
	}
	if count != 2 {
		t.Fatalf("legacy default-user read/download ACL grants must remain; found %d", count)
	}
	var extra int
	if err := s.db.QueryRowContext(ctx, "SELECT COUNT(*) FROM central_vault_acl WHERE resource_path='*' AND effect='allow' AND permission NOT IN ('read','download')").Scan(&extra); err != nil {
		t.Fatal(err)
	}
	if extra != 0 {
		t.Fatalf("bootstrap synthesized an additional wildcard Vault grant; found %d", extra)
	}
}
