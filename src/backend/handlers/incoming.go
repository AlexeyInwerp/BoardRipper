package handlers

import (
	"context"
	"encoding/json"
	"io"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"

	"boardripper/databank"
)

// FileByIDFunc returns the databank row of a file.
type FileByIDFunc func(ctx context.Context, id int64) (*databank.FileRecord, error)

// SetFileLookup lets an edited copy be saved over its earlier version.
func (h *FileHandler) SetFileLookup(fn FileByIDFunc) { h.fileByID = fn }

// sniffUpload reads the edited-copy marks of an upload and rewinds it.
func sniffUpload(file io.ReadSeeker, name string) (copyStamp, from string) {
	if !strings.HasSuffix(strings.ToLower(name), ".kicad_pcb") {
		return "", ""
	}
	head, err := io.ReadAll(io.LimitReader(file, databank.EditedHeadBytes))
	if _, serr := file.Seek(0, io.SeekStart); err != nil || serr != nil {
		return "", ""
	}
	return databank.SniffEditedHead(head)
}

// replaceEdited writes a new version of an edited copy over the last one. The
// only library files this can ever touch are the editor's own: the row must
// lie under incoming/ and carry the same copy id as the upload, and the file
// must still be the version the client saved or opened (replace_size and
// replace_mod_time). Anything else answers 409 and the client saves a new
// file instead.
func (h *FileHandler) replaceEdited(w http.ResponseWriter, r *http.Request, file io.Reader, idStr, copyStamp string) {
	conflict := func(why string) {
		log.Printf("Upload: edited copy %s not replaced: %s", idStr, why)
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusConflict)
		json.NewEncoder(w).Encode(map[string]any{"status": "conflict", "reason": why})
	}
	id, err := strconv.ParseInt(idStr, 10, 64)
	if err != nil || h.fileByID == nil || h.indexFn == nil {
		conflict("not a library file")
		return
	}
	rec, err := h.fileByID(r.Context(), id)
	if err != nil || rec == nil {
		conflict("the file is no longer in the library")
		return
	}
	if !strings.HasPrefix(rec.Path, incomingSubdir+"/") || databank.EditedCopyID(rec.EditedCopy) != databank.EditedCopyID(copyStamp) {
		conflict("not this edited copy")
		return
	}
	abs, err := resolveWithinRoot(h.scanRootFn(), rec.Path)
	if err != nil {
		conflict("the file is no longer there")
		return
	}
	st, err := os.Stat(abs)
	if err != nil {
		conflict("the file is no longer there")
		return
	}
	size, _ := strconv.ParseInt(r.FormValue("replace_size"), 10, 64)
	mod, _ := strconv.ParseInt(r.FormValue("replace_mod_time"), 10, 64)
	if st.Size() != size || st.ModTime().Unix() != mod {
		conflict("the file was changed since")
		return
	}
	tmpPath, _, err := receiveTemp(filepath.Dir(abs), filepath.Base(abs), file)
	if err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}
	if err := os.Rename(tmpPath, abs); err != nil {
		os.Remove(tmpPath)
		http.Error(w, "Failed to finalize file: "+err.Error(), http.StatusInternalServerError)
		return
	}
	now, err := h.indexFn(rec.Path, nil)
	if err != nil {
		log.Printf("Upload: replaced %s but indexing failed: %v", rec.Path, err)
	}
	h.writeUploadResponse(w, "replaced", now, rec.Path)
}

const (
	incomingOK        = "ok"
	incomingTemporary = "temporary"
	incomingReadOnly  = "readonly"
)

// incomingState says whether incoming/ is a place files stay in:
//
//	ok         writable, and on a mounted folder (or not in a container at all)
//	temporary  writable, but part of the container's own file system: the next
//	           update replaces the container and everything saved is gone
//	readonly   nothing can be written there
//
// "docker run -v /boards:/library:ro" without an incoming mount is readonly,
// no library mount at all is temporary; both used to answer "saved".
func (h *FileHandler) incomingState() string {
	dir := h.incomingDir()
	at := dir
	for {
		if st, err := os.Stat(at); err == nil {
			if !st.IsDir() || !isWritableDir(at) {
				return incomingReadOnly
			}
			break
		}
		up := filepath.Dir(at)
		if up == at {
			return incomingReadOnly
		}
		at = up
	}
	if inContainer() {
		if mounts, err := os.ReadFile("/proc/self/mountinfo"); err == nil && onContainerLayer(string(mounts), at) {
			return incomingTemporary
		}
	}
	return incomingOK
}

func (h *FileHandler) incomingDir() string {
	return filepath.Join(h.scanRootFn(), incomingSubdir)
}

func inContainer() bool {
	for _, p := range []string{"/.dockerenv", "/run/.containerenv"} {
		if _, err := os.Stat(p); err == nil {
			return true
		}
	}
	return false
}

// onContainerLayer reports whether dir lies on the container's root file
// system (or a tmpfs) rather than on a mounted folder. mountinfo is
// /proc/self/mountinfo: field 5 is the mount point, the file system type
// follows the " - " separator.
func onContainerLayer(mountinfo, dir string) bool {
	best, fstype := "", ""
	for _, line := range strings.Split(mountinfo, "\n") {
		left, right, ok := strings.Cut(line, " - ")
		f := strings.Fields(left)
		if !ok || len(f) < 5 {
			continue
		}
		mp := unescapeMount(f[4])
		if mp != "/" && dir != mp && !strings.HasPrefix(dir, mp+"/") {
			continue
		}
		if len(mp) >= len(best) { // a later mount on the same point covers the earlier
			best = mp
			if t := strings.Fields(right); len(t) > 0 {
				fstype = t[0]
			}
		}
	}
	return best == "/" || fstype == "tmpfs"
}

// unescapeMount undoes the kernel's octal escapes (\040 for a space).
func unescapeMount(s string) string {
	if !strings.Contains(s, `\`) {
		return s
	}
	var b strings.Builder
	for i := 0; i < len(s); i++ {
		if s[i] == '\\' && i+3 < len(s) {
			if v, err := strconv.ParseUint(s[i+1:i+4], 8, 8); err == nil {
				b.WriteByte(byte(v))
				i += 3
				continue
			}
		}
		b.WriteByte(s[i])
	}
	return b.String()
}

// Incoming serves GET /api/incoming: can this server keep files, and where.
func (h *FileHandler) Incoming(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	json.NewEncoder(w).Encode(map[string]any{
		"state":     h.incomingState(),
		"path":      h.incomingDir(),
		"container": inContainer(),
	})
}
