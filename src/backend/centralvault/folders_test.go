package centralvault

import (
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func call(h http.Handler,method,body string) *httptest.ResponseRecorder {
	req:=httptest.NewRequest(method,"/api/vault/folders",strings.NewReader(body))
	rec:=httptest.NewRecorder(); h.ServeHTTP(rec,req); return rec
}

func TestFolderCreateRenameAndEmptyDelete(t *testing.T) {
	root:=t.TempDir()
	h,err:=NewFolderHandler(root); if err!=nil { t.Fatal(err) }
	if rec:=call(h,"POST","{\"path\":\"Models/Apple\"}"); rec.Code!=201 { t.Fatalf("create: %d %s",rec.Code,rec.Body.String()) }
	if rec:=call(h,"PATCH","{\"path\":\"Models/Apple\",\"new_path\":\"Models/MacBook\"}"); rec.Code!=200 { t.Fatalf("rename: %d %s",rec.Code,rec.Body.String()) }
	if rec:=call(h,"DELETE","{\"path\":\"Models/MacBook\"}"); rec.Code!=200 { t.Fatalf("delete: %d %s",rec.Code,rec.Body.String()) }
}

func TestFolderRejectsTraversalAndNonEmptyDelete(t *testing.T) {
	root:=t.TempDir()
	h,err:=NewFolderHandler(root); if err!=nil { t.Fatal(err) }
	if rec:=call(h,"POST","{\"path\":\"../outside\"}"); rec.Code!=400 { t.Fatalf("traversal: %d",rec.Code) }
	if err:=os.Mkdir(filepath.Join(root,"Keep"),0750); err!=nil { t.Fatal(err) }
	if err:=os.WriteFile(filepath.Join(root,"Keep","board.brd"),[]byte("x"),0600); err!=nil { t.Fatal(err) }
	if rec:=call(h,"DELETE","{\"path\":\"Keep\"}"); rec.Code!=409 { t.Fatalf("non-empty delete: %d %s",rec.Code,rec.Body.String()) }
}
