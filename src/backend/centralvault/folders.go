package centralvault

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"strings"
)

type FolderHandler struct { root string }

func writeJSON(w http.ResponseWriter,code int,value any) {
	w.Header().Set("Content-Type","application/json")
	w.WriteHeader(code)
	_ = json.NewEncoder(w).Encode(value)
}

func NewFolderHandler(root string) (*FolderHandler,error) {
	abs,err:=filepath.Abs(root); if err!=nil { return nil,err }
	if err:=os.MkdirAll(abs,0750); err!=nil { return nil,err }
	real,err:=filepath.EvalSymlinks(abs); if err!=nil { return nil,err }
	return &FolderHandler{root:real},nil
}

func (h *FolderHandler) relative(raw string) (string,error) {
	raw=strings.TrimSpace(strings.ReplaceAll(raw,"\\","/"))
	if raw=="" || strings.ContainsRune(raw,0) || strings.HasPrefix(raw,"/") { return "",fmt.Errorf("a non-empty relative folder path is required") }
	if filepath.IsAbs(raw) || filepath.VolumeName(raw)!="" { return "",fmt.Errorf("absolute paths are not allowed") }
	clean:=filepath.Clean(filepath.FromSlash(raw))
	if clean=="." || clean==".." || strings.HasPrefix(clean,".."+string(filepath.Separator)) { return "",fmt.Errorf("path escapes the Vault root") }
	target:=filepath.Join(h.root,clean)
	rel,err:=filepath.Rel(h.root,target)
	if err!=nil || rel==".." || strings.HasPrefix(rel,".."+string(filepath.Separator)) { return "",fmt.Errorf("path escapes the Vault root") }
	return rel,nil
}

func (h *FolderHandler) noSymlink(rel string) error {
	cur:=h.root
	for _,part:=range strings.Split(rel,string(filepath.Separator)) {
		cur=filepath.Join(cur,part)
		info,err:=os.Lstat(cur)
		if errors.Is(err,os.ErrNotExist) { continue }
		if err!=nil { return err }
		if info.Mode()&os.ModeSymlink!=0 { return fmt.Errorf("symbolic links are not permitted in the Vault path") }
	}
	return nil
}

func (h *FolderHandler) ServeHTTP(w http.ResponseWriter,r *http.Request) {
	switch r.Method {
	case http.MethodPost:
		var req map[string]string
		if err:=json.NewDecoder(http.MaxBytesReader(w,r.Body,4096)).Decode(&req); err!=nil { http.Error(w,"invalid request",400); return }
		rel,err:=h.relative(req["path"]); if err!=nil { http.Error(w,err.Error(),400); return }
		if err:=h.noSymlink(rel); err!=nil { http.Error(w,err.Error(),400); return }
		target:=filepath.Join(h.root,rel)
		if _,err:=os.Lstat(target); err==nil { http.Error(w,"folder already exists",409); return } else if !errors.Is(err,os.ErrNotExist) { http.Error(w,"folder lookup failed",500); return }
		if err:=os.MkdirAll(target,0750); err!=nil { http.Error(w,"folder creation failed",400); return }
		writeJSON(w,201,map[string]any{"created":true,"path":filepath.ToSlash(rel)})
	case http.MethodPatch:
		var req map[string]string
		if err:=json.NewDecoder(http.MaxBytesReader(w,r.Body,4096)).Decode(&req); err!=nil { http.Error(w,"invalid request",400); return }
		srcRel,err:=h.relative(req["path"]); if err!=nil { http.Error(w,err.Error(),400); return }
		dstRel,err:=h.relative(req["new_path"]); if err!=nil { http.Error(w,err.Error(),400); return }
		if err:=h.noSymlink(srcRel); err!=nil { http.Error(w,err.Error(),400); return }
		if err:=h.noSymlink(dstRel); err!=nil { http.Error(w,err.Error(),400); return }
		src,dst:=filepath.Join(h.root,srcRel),filepath.Join(h.root,dstRel)
		info,err:=os.Lstat(src); if err!=nil || !info.IsDir() || info.Mode()&os.ModeSymlink!=0 { http.Error(w,"source folder not found",404); return }
		parent:=filepath.Dir(dst)
		parentInfo,err:=os.Stat(parent); if err!=nil || !parentInfo.IsDir() { http.Error(w,"destination parent folder must already exist",400); return }
		inside,err:=filepath.Rel(src,dst)
		if err!=nil || inside=="." || (inside!=".." && !strings.HasPrefix(inside,".."+string(filepath.Separator))) { http.Error(w,"cannot move a folder into itself or its descendants",400); return }
		if _,err:=os.Lstat(dst); err==nil { http.Error(w,"destination already exists",409); return } else if !errors.Is(err,os.ErrNotExist) { http.Error(w,"destination lookup failed",500); return }
		if err:=os.Rename(src,dst); err!=nil { http.Error(w,"folder move or rename failed",400); return }
		writeJSON(w,200,map[string]any{"updated":true,"path":filepath.ToSlash(dstRel)})
	case http.MethodDelete:
		var req map[string]string
		if err:=json.NewDecoder(http.MaxBytesReader(w,r.Body,4096)).Decode(&req); err!=nil { http.Error(w,"invalid request",400); return }
		rel,err:=h.relative(req["path"]); if err!=nil { http.Error(w,err.Error(),400); return }
		if err:=h.noSymlink(rel); err!=nil { http.Error(w,err.Error(),400); return }
		target:=filepath.Join(h.root,rel)
		info,err:=os.Lstat(target); if err!=nil || !info.IsDir() || info.Mode()&os.ModeSymlink!=0 { http.Error(w,"folder not found",404); return }
		if err:=os.Remove(target); err!=nil { http.Error(w,"folder is not empty; move or remove its contents first",409); return }
		writeJSON(w,200,map[string]any{"deleted":true,"path":filepath.ToSlash(rel)})
	default:
		w.Header().Set("Allow","POST, PATCH, DELETE")
		http.Error(w,"method not allowed",405)
	}
}
