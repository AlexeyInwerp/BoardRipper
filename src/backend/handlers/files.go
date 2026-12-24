package handlers

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"os"
	"path"
	"path/filepath"
	"strings"
	"time"

	"boardripper/archive"
	"boardripper/databank"
	"boardripper/centralauth"
)

// ScanRootFunc returns the current scan root directory.
type ScanRootFunc func() string

// IndexFileFunc indexes a single file (given as a scan-root-relative,
// forward-slash path) into the databank so it appears in the library
// without a full rescan, and returns the resulting file record (so the
// upload response can hand the caller a real databank id). May be nil
// (indexing is then skipped).
//
// contentHash is the ingest-time dedup key from DedupFunc (nil for a
// unique-size file) and is stored on the new row.
type IndexFileFunc func(relPath string, contentHash []byte) (*databank.FileRecord, error)

// DedupFunc answers "does the library already hold these exact bytes?" for
// a file that has been received into absPath but not yet placed. It returns
// the matching stored record (nil when none), plus the content key to store
// on the new row when the size collided with something (nil when the size
// is unique and the file was never hashed). May be nil (no dedup).
type DedupFunc func(absPath string, size int64) (*databank.FileRecord, []byte, error)

// ExtractMetadataFunc runs the resolver / pattern-matcher used by the
// scanner so the upload handler can pre-route the file into a brand /
// model subfolder under incoming/. Same forward-slash relPath shape as
// IndexFileFunc. May be nil (then everything lands in incoming/ flat).
type ExtractMetadataFunc func(relPath string) databank.Metadata

// incomingSubdir is the parent folder under the scan root where dropped
// files are saved. New drops are organised into brand/model subfolders
// underneath (e.g. incoming/Apple/MacBook Pro 16"/820-XXXXX.brd); files
// whose brand the resolver can't identify land in incoming/uncategorized/.
// Files dropped before this routing was added remain wherever they were —
// the scanner reconciles them on the next pass.
const incomingSubdir = "incoming"

// uncategorizedSubdir is the bucket for dropped files the resolver couldn't
// assign a brand to. Matches the user-facing word the LibraryPanel uses for
// the same fallback (LibraryPanel's "Unknown" / "[ODM] X" buckets).
const uncategorizedSubdir = "uncategorized"

// maxUploadBytes caps a single drop-to-incoming upload. Matches the eager
// serve cap (serve.go) so anything we accept we can also serve back.
const maxUploadBytes = 512 << 20 // 512 MiB

type FileHandler struct {
	extensionRegistry func() []databank.FileExtension
	dataDir    string
	scanRootFn ScanRootFunc        // returns the active scan root (may differ from dataDir if library_dir is set)
	extractFn  ExtractMetadataFunc // resolves brand/model so we can pick a subfolder (may be nil → flat incoming/)
	indexFn    IndexFileFunc       // indexes an uploaded file into the databank (may be nil)
	dedupFn    DedupFunc           // finds an existing byte-identical library file (may be nil)
	pdfSubmit  func(fileID int64)  // hands a freshly ingested PDF to the text indexer (may be nil)
	aclCheck func(context.Context, int64, string, string) bool
	audit func(*http.Request, string, string, int)
}

type FileInfo struct {
	Name     string    `json:"name"`
	Size     int64     `json:"size"`
	Modified time.Time `json:"modified"`
}

func NewFileHandler(dataDir string, scanRootFn ScanRootFunc, extractFn ExtractMetadataFunc, indexFn IndexFileFunc) *FileHandler {
	return &FileHandler{dataDir: dataDir, scanRootFn: scanRootFn, extractFn: extractFn, indexFn: indexFn}
}

// SetExtensionRegistry supplies the active server-approved extension policy.
func (h *FileHandler) SetExtensionRegistry(fn func() []databank.FileExtension) { h.extensionRegistry = fn }

func (h *FileHandler) extensionType(name string) string {
	if h.extensionRegistry != nil { return databank.FileTypeFromRegistry(name, h.extensionRegistry()) }
	return databank.FileTypeFromExt(name)
}

func (h *FileHandler) extensionReadOnly(name string) bool {
	if h.extensionRegistry == nil { return strings.EqualFold(filepath.Ext(name), ".pdf") }
	typ := h.extensionType(name)
	for _, item := range h.extensionRegistry() {
		if strings.EqualFold(item.Extension, filepath.Ext(name)) && item.Enabled { return item.ReadOnly || typ == "bios" || typ == "image" || typ == "pdf" }
	}
	return false
}

// SetDedupFunc installs the ingest-time duplicate check. Without it every
// upload is written, even when the library already holds the same bytes.
func (h *FileHandler) SetDedupFunc(fn DedupFunc) { h.dedupFn = fn }

// SetACLChecker installs the server-side Vault ACL decision function.
func (h *FileHandler) SetACLChecker(fn func(context.Context, int64, string, string) bool) { h.aclCheck = fn }

// SetAuditRecorder records file-operation decisions without logging file contents.
func (h *FileHandler) SetAuditRecorder(fn func(*http.Request, string, string, int)) { h.audit = fn }

func (h *FileHandler) recordOperation(r *http.Request, action, resource string, code int) {
	if h.audit != nil {
		h.audit(r, action, filepath.ToSlash(resource), code)
	}
}

type auditStatusWriter struct { http.ResponseWriter; status int }
func (w *auditStatusWriter) WriteHeader(code int) { if w.status==0 { w.status=code }; w.ResponseWriter.WriteHeader(code) }
func (w *auditStatusWriter) Write(p []byte) (int,error) { if w.status==0 { w.WriteHeader(http.StatusOK) }; return w.ResponseWriter.Write(p) }
func (w *auditStatusWriter) Flush() { if f,ok:=w.ResponseWriter.(http.Flusher); ok { if w.status==0 { w.WriteHeader(http.StatusOK) }; f.Flush() } }
func (h *FileHandler) serveAudited(w http.ResponseWriter,r *http.Request,filePath,contentType,action,resource string) {
	sw:=&auditStatusWriter{ResponseWriter:w}
	serveFileEager(sw,r,filePath,contentType)
	code:=sw.status; if code==0 { code=http.StatusOK }
	event:=action+"_completed"; if code<200 || code>=300 { event=action+"_failed" }
	h.recordOperation(r,event,resource,code)
}

func (h *FileHandler) allowed(r *http.Request, relPath, permission string) bool {
	// Non-central/local mode has no central ACL provider and retains its existing
	// local authorization behavior. Central mode installs the checker at startup.
	if h.aclCheck == nil { return true }
	p,ok:=centralauth.FromContext(r.Context())
	allowed:=ok
	if allowed && p.Role!=centralauth.RoleSuperAdmin {
		allowed=h.aclCheck(r.Context(),p.ID,filepath.ToSlash(relPath),permission)
	}
	if h.audit!=nil && ok {
		action:="file_"+permission
		code:=http.StatusOK
		if !allowed { action+="_denied"; code=http.StatusForbidden }
		h.audit(r,action,filepath.ToSlash(relPath),code)
	}
	return allowed
}

// SetPdfSubmitHook installs the callback that pushes an ingested PDF's id to
// the text indexer so it becomes searchable without waiting for a scan.
func (h *FileHandler) SetPdfSubmitHook(fn func(fileID int64)) { h.pdfSubmit = fn }

// freeDestName returns destPath if nothing is there, else the first free
// "stem (n).ext" sibling. Guards against silently overwriting a library file
// that happens to share a name with the drop but not its bytes.
func freeDestName(destPath string) (string, error) {
	if _, err := os.Lstat(destPath); os.IsNotExist(err) {
		return destPath, nil
	}
	ext := filepath.Ext(destPath)
	stem := strings.TrimSuffix(destPath, ext)
	for n := 2; n < 1000; n++ {
		cand := fmt.Sprintf("%s (%d)%s", stem, n, ext)
		if _, err := os.Lstat(cand); os.IsNotExist(err) {
			return cand, nil
		}
	}
	return "", fmt.Errorf("no free name for %s", filepath.Base(destPath))
}

// sameBytesOnDisk reports whether the file at other has exactly the bytes of
// the upload at tmpPath (already known to be `size` bytes). key is the
// upload's content key if already computed, else it is computed here.
func sameBytesOnDisk(tmpPath, other string, size int64, key []byte) (bool, []byte) {
	st, err := os.Stat(other)
	if err != nil || st.IsDir() || st.Size() != size {
		return false, key
	}
	if key == nil {
		if key, err = databank.ContentKey(tmpPath, size); err != nil {
			return false, nil
		}
	}
	oh, err := databank.ContentKey(other, size)
	if err != nil {
		return false, key
	}
	return bytes.Equal(oh, key), key
}

// sanitizePathPart strips characters that would break the on-disk layout
// out of a single path component. Path separators and ':' (Windows /
// macOS-reserved) collapse to '_', control bytes are dropped, and a
// resulting empty / "." / ".." string becomes "_" so we always produce
// a real directory name.
func sanitizePathPart(s string) string {
	var b strings.Builder
	for _, r := range s {
		switch {
		case r == '/' || r == '\\' || r == ':':
			b.WriteRune('_')
		case r < 0x20 || r == 0x7F:
			// drop control bytes
		default:
			b.WriteRune(r)
		}
	}
	out := strings.TrimSpace(b.String())
	out = strings.Trim(out, ".")
	if out == "" || out == "." || out == ".." {
		return "_"
	}
	return out
}

// decideIncomingSubdir picks the subfolder under incoming/ for a freshly-
// dropped file based on what the resolver could tell us. Brand resolved →
// incoming/{brand}/{model}/ (model only when present); brand empty →
// incoming/uncategorized/. Returned path uses forward slashes so it can be
// concatenated to either the disk path (after FromSlash) or the URL/db
// path verbatim.
func decideIncomingSubdir(meta databank.Metadata) string {
	if meta.Manufacturer == "" {
		return uncategorizedSubdir
	}
	brand := sanitizePathPart(meta.Manufacturer)
	model := strings.TrimSpace(meta.Model)
	if model == "" || strings.EqualFold(model, "Unknown model") {
		return brand
	}
	return brand + "/" + sanitizePathPart(model)
}

// resolveWithinRoot rejects paths whose symlink-resolved target escapes
// `root`. `..` traversal is also blocked. os.Stat / os.Open follow
// symlinks transparently, so a symlink inside the library mount that
// points at /etc/passwd would otherwise be served verbatim. Returns the
// fully-resolved absolute path on success.
func resolveWithinRoot(root, relPath string) (string, error) {
	abs := filepath.Join(root, relPath)
	resolved, err := filepath.EvalSymlinks(abs)
	if err != nil {
		return "", err
	}
	rootResolved, err := filepath.EvalSymlinks(root)
	if err != nil {
		return "", err
	}
	rel, err := filepath.Rel(rootResolved, resolved)
	if err != nil || rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) {
		return "", fmt.Errorf("path escapes root")
	}
	return resolved, nil
}

// Upload saves a dropped board or PDF into <scanRoot>/incoming/ and indexes
// it into the library. The scan root (library_dir if configured, else
// dataDir) is used — not dataDir directly — so the saved file is reachable
// by the same scanner that populates the Library panel. Written atomically
// (temp + rename) so the indexer / a concurrent scan never sees a partial
// file. Best-effort indexing: a write that succeeds but fails to index
// still returns 200, since the next full scan reconciles it.
func (h *FileHandler) isSupportedFile(name string) bool { return h.extensionType(name) != "" }

// BIOS images may be indexed and viewed/downloaded, but never ingested through upload APIs.
func (h *FileHandler) isUploadableFile(name string) bool {
	t := h.extensionType(name)
	return t == "board" || t == "pdf" || t == "image"
}

func safeImageContentType(ext string) string {
	switch strings.ToLower(ext) {
	case ".png": return "image/png"
	case ".jpg", ".jpeg": return "image/jpeg"
	case ".webp": return "image/webp"
	case ".bmp": return "image/bmp"
	case ".gif": return "image/gif"
	default: return "application/octet-stream"
	}
}

func (h *FileHandler) Upload(w http.ResponseWriter, r *http.Request) {
	r.Body = http.MaxBytesReader(w, r.Body, maxUploadBytes)
	if !h.allowed(r, incomingSubdir, "upload") { http.Error(w, "Upload permission denied", http.StatusForbidden); return }

	file, header, err := r.FormFile("file")
	if err != nil {
		http.Error(w, "Failed to read file: "+err.Error(), http.StatusBadRequest)
		return
	}
	// r.MultipartForm is non-nil once FormFile succeeds. RemoveAll unlinks
	// the on-disk temp files the multipart reader spilled for uploads over
	// the 32 MiB in-memory threshold (mirrors update.go ApplyBundle).
	// Registered before file.Close() so Close runs first (defers are LIFO).
	defer r.MultipartForm.RemoveAll()
	defer file.Close()

	// A ZIP / 7z / RAR is unpacked into its own folder under incoming/.
	if archive.Kind(header.Filename) != "" {
		h.uploadArchive(w, r, file, filepath.Base(header.Filename))
		return
	}

	// Accept any supported board or PDF format.
	if !h.isUploadableFile(header.Filename) {
		http.Error(w, "Unsupported file type (boards: "+databank.BoardExtensionList()+", .pdf, or a .zip / .7z / .rar of them)", http.StatusBadRequest)
		return
	}

	safeName := filepath.Base(header.Filename)

	// Pre-extract metadata using just the bare incoming/<filename> path so we
	// can route the file into a brand/model subfolder before writing it. This
	// gives the same answer the scanner's resolver would on the next pass —
	// see scanner.ExtractMetadata. When the resolver doesn't know the brand,
	// fall back to incoming/uncategorized/. When extractFn itself is nil
	// (legacy / test wiring) skip subfolder routing entirely and keep the
	// historical flat incoming/ layout.
	subDir := ""
	if h.extractFn != nil {
		preExtractRel := filepath.ToSlash(filepath.Join(incomingSubdir, safeName))
		subDir = decideIncomingSubdir(h.extractFn(preExtractRel))
	}

	incomingDir := filepath.Join(h.scanRootFn(), incomingSubdir, filepath.FromSlash(subDir))
	if err := os.MkdirAll(incomingDir, 0o755); err != nil {
		http.Error(w, "Failed to create incoming folder (library mount read-only?): "+err.Error(), http.StatusInternalServerError)
		return
	}

	// Receive into a private temp file first. The upload is compared against
	// the library BEFORE it gets a final name, so a duplicate never touches
	// the tree, and a same-name collision is resolved without overwriting.
	// A unique temp name (not "<dest>.part") keeps two concurrent drops of
	// the same filename from clobbering each other's partial bytes.
	dst, err := os.CreateTemp(incomingDir, "."+safeName+".*.part")
	if err != nil {
		http.Error(w, "Failed to save file: "+err.Error(), http.StatusInternalServerError)
		return
	}
	tmpPath := dst.Name()
	size, err := io.Copy(dst, file)
	if err != nil {
		dst.Close()
		os.Remove(tmpPath)
		http.Error(w, "Failed to write file: "+err.Error(), http.StatusInternalServerError)
		return
	}
	if err := dst.Sync(); err != nil {
		dst.Close()
		os.Remove(tmpPath)
		http.Error(w, "Failed to flush file: "+err.Error(), http.StatusInternalServerError)
		return
	}
	dst.Close()
	if err := os.Chmod(tmpPath, 0o644); err != nil {
		log.Printf("Upload: chmod %s: %v", tmpPath, err)
	}

	res, err := h.ingestTemp(tmpPath, size, incomingDir, subDir, safeName)
	if err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}
	h.writeUploadResponse(w, res.status, res.rec, res.relPath)
	h.recordOperation(r, "file_upload_completed", res.relPath, http.StatusOK)
}

// ingestResult is what became of one received file.
type ingestResult struct {
	status  string // ok | renamed | exists
	rec     *databank.FileRecord
	relPath string
}

// ingestTemp finishes a received file: tmpPath (inside dir) is compared
// against the library, then renamed to name — or a free "(n)" sibling — and
// indexed. relDir is dir relative to incoming/. Shared by single-file drops
// and every file unpacked from a dropped archive.
func (h *FileHandler) ingestTemp(tmpPath string, size int64, dir, relDir, name string) (ingestResult, error) {
	// Content dedup against the databank: byte-identical to a stored file
	// (any name, any folder) → keep the original, drop the upload, answer
	// with the original's record so the client tags its open tab with it.
	var key []byte
	if h.dedupFn != nil {
		match, k, err := h.dedupFn(tmpPath, size)
		if err != nil {
			log.Printf("Upload: dedup probe for %s failed: %v (saving anyway)", name, err)
		}
		key = k
		if match != nil {
			os.Remove(tmpPath)
			log.Printf("Upload: %s is byte-identical to %s (id=%d) — not saved", name, match.Path, match.ID)
			if match.FileType == "pdf" && h.pdfSubmit != nil {
				h.pdfSubmit(match.ID) // no-op if already indexed
			}
			return ingestResult{"exists", match, match.Path}, nil
		}
	}

	// Name collision at the destination. The bytes on disk may still equal
	// the upload when the library has a copy the databank has not scanned
	// yet — treat that as "exists" too. Otherwise pick a free sibling name;
	// silently replacing a library file is never what a drop means.
	destPath := filepath.Join(dir, name)
	status := "ok"
	if same, k := sameBytesOnDisk(tmpPath, destPath, size, key); same {
		key = k
		os.Remove(tmpPath)
		relPath := filepath.ToSlash(filepath.Join(incomingSubdir, relDir, name))
		var rec *databank.FileRecord
		if h.indexFn != nil {
			var err error
			if rec, err = h.indexFn(relPath, key); err != nil {
				log.Printf("Upload: %s already on disk but indexing failed: %v", relPath, err)
			}
		}
		return ingestResult{"exists", rec, relPath}, nil
	} else {
		key = k
	}
	if free, err := freeDestName(destPath); err != nil {
		os.Remove(tmpPath)
		return ingestResult{}, fmt.Errorf("Failed to pick a name: %w", err)
	} else if free != destPath {
		destPath = free
		status = "renamed"
	}
	if err := os.Rename(tmpPath, destPath); err != nil {
		os.Remove(tmpPath)
		return ingestResult{}, fmt.Errorf("Failed to finalize file: %w", err)
	}

	relPath := filepath.ToSlash(filepath.Join(incomingSubdir, relDir, filepath.Base(destPath)))
	var rec *databank.FileRecord
	if h.indexFn != nil {
		// Return the ingested databank record so the client can tag the open
		// board/PDF with a real file id immediately (no name+size fallback).
		var err error
		if rec, err = h.indexFn(relPath, key); err != nil {
			// File is saved; indexing failure is non-fatal (next scan picks it up).
			log.Printf("Upload: saved %s but indexing failed: %v", relPath, err)
		} else if rec != nil && rec.FileType == "pdf" && h.pdfSubmit != nil {
			h.pdfSubmit(rec.ID)
		}
	}
	return ingestResult{status, rec, relPath}, nil
}

// archiveFileResult is one board or PDF unpacked from a dropped archive.
type archiveFileResult struct {
	Name     string `json:"name"`
	Path     string `json:"path"`
	Status   string `json:"status"` // ok | renamed | exists
	ID       int64  `json:"id,omitempty"`
	FileType string `json:"file_type,omitempty"`
}

// uploadArchive receives a .zip / .7z / .rar and unpacks the boards and PDFs
// in it into incoming/<archive name>/ (a free "(n)" sibling when that folder
// exists). Each unpacked file then takes the single-drop path — library
// dedup, never overwrite, index — so the response lists them with the same
// ok / renamed / exists statuses. Other entries are left in the archive and
// counted; the archive itself is not kept.
func (h *FileHandler) uploadArchive(w http.ResponseWriter, r *http.Request, file io.Reader, name string) {
	incomingRoot := filepath.Join(h.scanRootFn(), incomingSubdir)
	if err := os.MkdirAll(incomingRoot, 0o755); err != nil {
		http.Error(w, "Failed to create incoming folder (library mount read-only?): "+err.Error(), http.StatusInternalServerError)
		return
	}
	// The archive is read from disk (ZIP and 7z need random access).
	tmp, err := os.CreateTemp(incomingRoot, "."+name+".*.part")
	if err != nil {
		http.Error(w, "Failed to save archive: "+err.Error(), http.StatusInternalServerError)
		return
	}
	archivePath := tmp.Name() + filepath.Ext(name) // Kind() reads the extension
	_, err = io.Copy(tmp, file)
	tmp.Close()
	if err == nil {
		err = os.Rename(tmp.Name(), archivePath)
	}
	if err != nil {
		os.Remove(tmp.Name())
		http.Error(w, "Failed to write archive: "+err.Error(), http.StatusInternalServerError)
		return
	}
	defer os.Remove(archivePath)

	stem := strings.TrimSpace(strings.TrimSuffix(name, filepath.Ext(name)))
	if stem == "" || strings.HasPrefix(stem, ".") {
		stem = "archive"
	}
	folder, err := freeDirName(filepath.Join(incomingRoot, stem))
	if err != nil {
		http.Error(w, "Failed to pick a folder name: "+err.Error(), http.StatusInternalServerError)
		return
	}
	// Unpack into a hidden staging folder first, so the library scanner never
	// sees half an archive; each file is then ingested into the real folder.
	stage, err := os.MkdirTemp(incomingRoot, ".unpack-*")
	if err != nil {
		http.Error(w, "Failed to unpack: "+err.Error(), http.StatusInternalServerError)
		return
	}
	defer os.RemoveAll(stage)

	entries, skipped, xerr := archive.Extract(archivePath, stage, h.isUploadableFile, archive.DefaultLimits)
	if xerr != nil && len(entries) == 0 {
		code := http.StatusBadRequest
		msg := name + ": " + xerr.Error()
		if !errors.Is(xerr, archive.ErrEncrypted) && !errors.Is(xerr, archive.ErrTooLarge) {
			msg = name + ": could not read the archive (" + xerr.Error() + ")"
		}
		http.Error(w, msg, code)
		return
	}

	folderRel := filepath.Base(folder)
	results := make([]archiveFileResult, 0, len(entries))
	for _, e := range entries {
		relDir := filepath.ToSlash(filepath.Join(folderRel, filepath.Dir(filepath.FromSlash(e.Rel))))
		dir := filepath.Join(incomingRoot, filepath.FromSlash(relDir))
		if err := os.MkdirAll(dir, 0o755); err != nil {
			http.Error(w, "Failed to create folder: "+err.Error(), http.StatusInternalServerError)
			return
		}
		// Move the staged file next to its destination so ingestTemp's
		// rename stays on one directory and can never cross a mount.
		tmpPath := filepath.Join(dir, "."+filepath.Base(e.Path)+".unpacked.part")
		if err := os.Rename(e.Path, tmpPath); err != nil {
			http.Error(w, "Failed to place "+e.Rel+": "+err.Error(), http.StatusInternalServerError)
			return
		}
		res, err := h.ingestTemp(tmpPath, e.Size, dir, relDir, filepath.Base(e.Path))
		if err != nil {
			http.Error(w, err.Error(), http.StatusInternalServerError)
			return
		}
		r := archiveFileResult{Name: path.Base(res.relPath), Path: res.relPath, Status: res.status}
		if res.rec != nil {
			r.ID, r.FileType = res.rec.ID, res.rec.FileType
		}
		results = append(results, r)
	}
	removeEmptyDirs(folder)

	resp := map[string]any{
		"status":  "unpacked",
		"archive": name,
		"folder":  filepath.ToSlash(filepath.Join(incomingSubdir, folderRel)),
		"files":   results,
		"skipped": len(skipped),
	}
	if len(skipped) > 0 {
		resp["left_out"] = skipped[:min(len(skipped), 10)] // a sample, for the message
	}
	if xerr != nil {
		resp["warning"] = xerr.Error() // a limit stopped it part-way
	}
	log.Printf("Upload: unpacked %s → %s (%d files, %d other entries left out: %s)", name, folderRel, len(results), len(skipped), strings.Join(skipped[:min(len(skipped), 5)], ", "))
	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(resp)
	h.recordOperation(r, "file_archive_upload_completed", filepath.ToSlash(filepath.Join(incomingSubdir, folderRel)), http.StatusOK)
}

// freeDirName is freeDestName for a folder: "name (n)", with no extension
// split — `LA-L663P Rev 1.0 (2)`, not `LA-L663P Rev 1 (2).0`.
func freeDirName(dir string) (string, error) {
	if _, err := os.Lstat(dir); os.IsNotExist(err) {
		return dir, nil
	}
	for n := 2; n < 1000; n++ {
		cand := fmt.Sprintf("%s (%d)", dir, n)
		if _, err := os.Lstat(cand); os.IsNotExist(err) {
			return cand, nil
		}
	}
	return "", fmt.Errorf("no free folder name for %s", filepath.Base(dir))
}

// removeEmptyDirs deletes dir and any empty folders under it, bottom-up —
// an archive whose files were all duplicates leaves nothing behind.
func removeEmptyDirs(dir string) {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return
	}
	for _, e := range entries {
		if e.IsDir() {
			removeEmptyDirs(filepath.Join(dir, e.Name()))
		}
	}
	os.Remove(dir) // fails, harmlessly, when not empty
}

// writeUploadResponse emits the upload result. status is "ok" (saved under
// its own name), "renamed" (saved under a "(n)" sibling name because a
// different file already had that name), or "exists" (nothing written — the
// library already holds these bytes; path/id point at that file). id and
// file_type are present whenever the databank produced a record.
func (h *FileHandler) writeUploadResponse(w http.ResponseWriter, status string, rec *databank.FileRecord, relPath string) {
	resp := map[string]any{
		"name":   path.Base(relPath),
		"path":   relPath,
		"status": status,
	}
	if rec != nil {
		resp["id"] = rec.ID
		resp["file_type"] = rec.FileType
	}
	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(resp)
}

func (h *FileHandler) List(w http.ResponseWriter, r *http.Request) {
	entries, err := os.ReadDir(h.dataDir)
	if err != nil {
		http.Error(w, "Failed to list files: "+err.Error(), http.StatusInternalServerError)
		return
	}

	files := make([]FileInfo, 0)
	for _, entry := range entries {
		if entry.IsDir() {
			continue
		}
		if !h.allowed(r, entry.Name(), "read") { continue }
		if !h.isSupportedFile(entry.Name()) {
			continue
		}
		info, err := entry.Info()
		if err != nil {
			continue
		}
		files = append(files, FileInfo{
			Name:     entry.Name(),
			Size:     info.Size(),
			Modified: info.ModTime(),
		})
	}

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(files)
}

func (h *FileHandler) Get(w http.ResponseWriter, r *http.Request) {
	name := r.PathValue("name")
	if name == "" {
		http.Error(w, "Missing file name", http.StatusBadRequest)
		return
	}

	// Prevent directory traversal
	safeName := filepath.Base(name)
	// Confine this endpoint to user board/PDF files: reject dotfiles
	// (.update-secret, .mcp-secret, .update-counter) and anything that isn't
	// a supported board/PDF (e.g. *.db). Mirrors the allowlist List()/Upload()
	// already apply, keeping the data-dir's private state files unreachable.
	if strings.HasPrefix(safeName, ".") || !h.isSupportedFile(safeName) {
		http.Error(w, "File not found", http.StatusNotFound)
		return
	}
	accessPermission := "read"
	if r.URL.Query().Get("download") == "1" { accessPermission = "download" }
	if !h.allowed(r, safeName, accessPermission) { http.Error(w, "File not found", http.StatusNotFound); return }
	filePath := filepath.Join(h.dataDir, safeName)

	if _, err := os.Stat(filePath); os.IsNotExist(err) {
		http.Error(w, "File not found", http.StatusNotFound)
		return
	}

	disposition := "inline"
	if r.URL.Query().Get("download") == "1" {
		disposition = "attachment"
	}
	contentType := "application/octet-stream"
	switch h.extensionType(safeName) {
	case "board": contentType = "text/plain; charset=utf-8"
	case "pdf": contentType = "application/pdf"
	case "image": contentType = safeImageContentType(strings.ToLower(filepath.Ext(safeName)))
	case "bios": contentType = "application/octet-stream"
	}
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Content-Disposition", fmt.Sprintf("%s; filename=%q", disposition, safeName))
	if accessPermission == "download" { h.serveAudited(w,r,filePath,contentType,"file_download",safeName) } else { serveFileEager(w,r,filePath,contentType) }
}

// GetByPath serves files from subdirectories within dataDir.
// The path is taken from the full URL after /api/files/path/.
func (h *FileHandler) GetByPath(w http.ResponseWriter, r *http.Request) {
	// Extract the path portion after /api/files/path/
	relPath := r.PathValue("path")
	if relPath == "" {
		http.Error(w, "Missing file path", http.StatusBadRequest)
		return
	}

	// Prevent directory traversal: clean the path and reject anything with ..
	relPath = filepath.Clean(relPath)
	if strings.Contains(relPath, "..") {
		http.Error(w, "Invalid path", http.StatusBadRequest)
		return
	}

	// Check scan root first (may be library_dir), then fall back to dataDir.
	// resolveWithinRoot also blocks symlink-out-of-root escapes — necessary
	// because os.Stat / os.Open follow symlinks transparently.
	accessPermission := "read"
	if r.URL.Query().Get("download") == "1" { accessPermission = "download" }
	if !h.allowed(r, relPath, accessPermission) { http.Error(w, "File not found", http.StatusNotFound); return }
	filePath, err := resolveWithinRoot(h.scanRootFn(), relPath)
	if err != nil {
		filePath, err = resolveWithinRoot(h.dataDir, relPath)
	}
	if err != nil {
		http.Error(w, "File not found", http.StatusNotFound)
		return
	}
	info, err := os.Stat(filePath)
	if err != nil || info.IsDir() {
		http.Error(w, "File not found", http.StatusNotFound)
		return
	}

	safeName := filepath.Base(relPath)
	ext := strings.ToLower(filepath.Ext(safeName))
	if strings.HasPrefix(safeName, ".") || !h.isSupportedFile(safeName) {
		http.Error(w, "File not found", http.StatusNotFound)
		return
	}

	// Determine content type
	contentType := "application/octet-stream"
	if ext == ".pdf" {
		contentType = "application/pdf"
	} else if h.extensionType(safeName) == "board" {
		contentType = "text/plain; charset=utf-8"
	} else if h.extensionType(safeName) == "image" {
		contentType = safeImageContentType(ext)
	} else if h.extensionType(safeName) == "bios" {
		contentType = "application/octet-stream"
	} else if databank.IsBoardFile(safeName) {
		contentType = "text/plain; charset=utf-8"
	}

	disposition := "inline"
	if r.URL.Query().Get("download") == "1" {
		disposition = "attachment"
	}
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Content-Disposition", fmt.Sprintf("%s; filename=%q", disposition, safeName))
	if accessPermission == "download" { h.serveAudited(w,r,filePath,contentType,"file_download",relPath) } else { serveFileEager(w,r,filePath,contentType) }
}

// probeReadBytes is how many bytes the diagnostic Probe handler reads
// before declaring success. Small enough that even a slow cloud-sync
// driver shouldn't take more than a few seconds.
const probeReadBytes = 64 * 1024

// probeReadDeadline is the per-request budget for Probe. Shorter than
// the main serve deadline so the diagnostic endpoint can't itself hang.
const probeReadDeadline = 5 * time.Second

// ProbeResult is the shape returned by GET /api/files/probe. All fields
// are diagnostic — operators paste this output when reporting cloud-sync
// failures so we know whether they're hitting a placeholder, a slow
// network, or a real read error.
type ProbeResult struct {
	Path         string `json:"path"`
	ResolvedPath string `json:"resolved_path"`
	Size         int64  `json:"size"`
	Blocks       int64  `json:"blocks"`
	BlocksKnown  bool   `json:"blocks_known"`
	ModTime      string `json:"mod_time"`
	// PlaceholderSignal is true when size>0 && blocks==0 — the
	// cross-platform cloud-placeholder signature. Diagnostic only; the
	// serve path does NOT gate on this (see serve_blocks_unix.go).
	PlaceholderSignal bool `json:"placeholder_signal"`
	Probe             struct {
		Ok        bool   `json:"ok"`
		BytesRead int    `json:"bytes_read"`
		Errno     string `json:"errno,omitempty"`
		Error     string `json:"error,omitempty"`
		ElapsedMs int64  `json:"elapsed_ms"`
		// TimedOut is true if the probe hit probeReadDeadline before
		// reaching probeReadBytes. Distinct from Error so callers can
		// tell "kernel hung" from "kernel returned an error".
		TimedOut bool `json:"timed_out"`
	} `json:"probe"`
}

// Probe is a diagnostic endpoint that stat()s the requested path and
// attempts a small read with a short deadline. Used to triage cloud-sync
// failures — a placeholder typically reports size>0/blocks=0 and the
// probe read either deadlocks (Docker-on-Mac with macOS File Provider)
// or returns errno=ENXIO/EIO. Path-resolution and traversal-protection
// mirror GetByPath.
func (h *FileHandler) Probe(w http.ResponseWriter, r *http.Request) {
	relPath := r.URL.Query().Get("path")
	if relPath == "" {
		http.Error(w, "Missing path query param", http.StatusBadRequest)
		return
	}
	relPath = filepath.Clean(relPath)
	if strings.Contains(relPath, "..") {
		http.Error(w, "Invalid path", http.StatusBadRequest)
		return
	}
	// Probe exposes filesystem metadata and reads bytes, so apply the same
	// allowlist and Vault read ACL as the normal file-serving endpoint.
	safeName := filepath.Base(relPath)
	if strings.HasPrefix(safeName, ".") || !h.isSupportedFile(safeName) {
		http.Error(w, "File not found", http.StatusNotFound)
		return
	}
	if !h.allowed(r, relPath, "read") {
		http.Error(w, "File not found", http.StatusNotFound)
		return
	}

	resolved, err := resolveWithinRoot(h.scanRootFn(), relPath)
	if err != nil {
		resolved, err = resolveWithinRoot(h.dataDir, relPath)
	}
	if err != nil {
		http.Error(w, "File not found", http.StatusNotFound)
		return
	}
	info, err := os.Stat(resolved)
	if err != nil {
		http.Error(w, "Stat error: "+err.Error(), http.StatusInternalServerError)
		return
	}

	res := ProbeResult{
		Path:         relPath,
		ResolvedPath: resolved,
		Size:         info.Size(),
		ModTime:      info.ModTime().UTC().Format(time.RFC3339),
	}
	if b, ok := statBlocks(info); ok {
		res.Blocks = b
		res.BlocksKnown = true
		res.PlaceholderSignal = res.Size > 0 && b == 0
	}

	if !info.IsDir() {
		probeStart := time.Now()
		ctx, cancel := context.WithTimeout(r.Context(), probeReadDeadline)
		defer cancel()
		type probeResult struct {
			n   int
			err error
		}
		ch := make(chan probeResult, 1)
		go func() {
			f, openErr := os.Open(resolved)
			if openErr != nil {
				ch <- probeResult{0, openErr}
				return
			}
			defer f.Close()
			buf := make([]byte, probeReadBytes)
			n, readErr := io.ReadFull(f, buf)
			// io.ReadFull returns io.ErrUnexpectedEOF on short EOF and
			// io.EOF on zero-byte read. Either is a successful probe of a
			// real (small) file — promote both to nil so we don't surface
			// them as errors.
			if readErr == io.EOF || readErr == io.ErrUnexpectedEOF {
				readErr = nil
			}
			ch <- probeResult{n, readErr}
		}()

		select {
		case <-ctx.Done():
			res.Probe.TimedOut = true
			res.Probe.ElapsedMs = time.Since(probeStart).Milliseconds()
			res.Probe.Error = "probe deadline exceeded — kernel-side read is hung (placeholder unreachable through this mount?)"
		case pr := <-ch:
			res.Probe.BytesRead = pr.n
			res.Probe.ElapsedMs = time.Since(probeStart).Milliseconds()
			if pr.err == nil {
				res.Probe.Ok = true
			} else {
				res.Probe.Errno = errnoName(pr.err)
				res.Probe.Error = pr.err.Error()
			}
		}
	}

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(res)
}

func (h *FileHandler) Delete(w http.ResponseWriter, r *http.Request) {
	name := r.PathValue("name")
	if name == "" {
		http.Error(w, "Missing file name", http.StatusBadRequest)
		return
	}

	safeName := filepath.Base(name)
	// Same allowlist as Get(): only user board/PDF files are removable via
	// this endpoint. Reject dotfiles (.update-secret, .mcp-secret,
	// .update-counter) and non-supported files (e.g. *.db) so the data-dir's
	// private state files can't be deleted through it.
	if strings.HasPrefix(safeName, ".") || !h.isSupportedFile(safeName) {
		http.Error(w, "File not found", http.StatusNotFound)
		return
	}
	if h.extensionReadOnly(safeName) { http.Error(w, "File is read-only", http.StatusForbidden); return }; if !h.allowed(r, safeName, "delete") { http.Error(w, "File not found", http.StatusNotFound); return }
	filePath := filepath.Join(h.dataDir, safeName)

	if err := os.Remove(filePath); err != nil {
		if os.IsNotExist(err) {
			http.Error(w, "File not found", http.StatusNotFound)
		} else {
			http.Error(w, "Failed to delete: "+err.Error(), http.StatusInternalServerError)
		}
		return
	}

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(map[string]string{"status": "deleted"})
	h.recordOperation(r, "file_delete_completed", safeName, http.StatusOK)
}
