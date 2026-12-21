package databank

import (
	"boardripper/boarddb"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
)

// Board extensions recognized by the databank scanner. Must stay in sync
// with FormatDescriptor.extensions across src/frontend/src/parsers/*. Any
// extension here without a frontend parser is dead — the scanner indexes
// files no viewer can open.
var boardExtensions = map[string]bool{
	".bvr":       true, // BVR1, BVR3
	".bv":        true, // BVR1, BVR3
	".brd":       true, // BRD (Apple/Mac), BDV, Allegro
	".bdv":       true, // BDV, BDV ASC
	".fz":        true, // FZ (ASUS)
	".cae":       true, // CAE (ASRock PCBRepair Pro) — same container as FZ
	".asc":       true, // BDV ASC, plain (unencoded) section files
	".cad":       true, // GenCAD 1.4, Mentor Boardstation Neutral
	".pcb":       true, // XZZ
	".tvw":       true, // Teboview
	".pcbdoc":    true, // Altium Designer / SolidWorks PCB Connector
	".cmpcbdoc":  true, // Circuit Maker
	".cspcbdoc":  true, // Circuit Studio
	".kicad_pcb": true, // KiCad pcbnew board file
}

// PDF extension.
var pdfExtensions = map[string]bool{
	".pdf": true,
}

// ExtensionsFingerprint returns a stable string of all supported extensions.
// Used to detect when supported formats change across code updates.
func ExtensionsFingerprint() string {
	exts := make([]string, 0, len(boardExtensions)+len(pdfExtensions))
	for e := range boardExtensions {
		exts = append(exts, e)
	}
	for e := range pdfExtensions {
		exts = append(exts, e)
	}
	sort.Strings(exts)
	return strings.Join(exts, ",")
}

// IsSupportedFile returns true if the extension is a board or PDF file.
func IsSupportedFile(name string) bool {
	ext := strings.ToLower(filepath.Ext(name))
	return boardExtensions[ext] || pdfExtensions[ext]
}

// IsBoardFile returns true if the extension is a recognized board format.
// PDFs do not count.
func IsBoardFile(name string) bool {
	ext := strings.ToLower(filepath.Ext(name))
	return boardExtensions[ext]
}

// BoardExtensionList returns a sorted, comma-separated list of board
// extensions for human-readable error messages.
func BoardExtensionList() string {
	exts := make([]string, 0, len(boardExtensions))
	for e := range boardExtensions {
		exts = append(exts, e)
	}
	sort.Strings(exts)
	return strings.Join(exts, ", ")
}

// FileTypeFromExt returns "board", "pdf", or "" for unsupported.
func FileTypeFromExt(name string) string {
	ext := strings.ToLower(filepath.Ext(name))
	if boardExtensions[ext] {
		return "board"
	}
	if pdfExtensions[ext] {
		return "pdf"
	}
	return ""
}

// Metadata holds extracted metadata from a filename.
type Metadata struct {
	BoardNumber       string
	Manufacturer      string
	Model             string
	BoardManufacturer string // ODM: "Compal", "Quanta", etc.
	ResolutionStatus  string // "resolved", "pattern_matched", "unresolved"
	BoardUUID         string // From boarddb.BoardMatch.UUID (resolver-derived)
	BoardColor        string // From boarddb.BoardMatch.Color (canonical lowercase name)
	BoardColorHex     string // From boarddb.BoardMatch.ColorHex (substrate tint, e.g. #1a4a2a)
}

var (
	// Apple board number pattern: 820-XXXXX (5 digits) with optional suffix like -05
	appleBoardRe = regexp.MustCompile(`(820-\d{5})(?:-\d+)?`)

	// Common manufacturer keywords in filenames and folders, in order of
	// precedence. A short keyword must stand as a word of its own (or with
	// digits glued on, "HP15"): as a substring "hp" named HP for every
	// "GA-H97M-D3HP" and "HN1NOAHPSLFB", "acer" for every "racer".
	// The names after "clevo" were added 2026-12-20 at the end, so they only
	// decide where nothing decided before — those files used to take the
	// library's top folder as their manufacturer.
	manufacturerKeywords = []struct {
		keyword string
		name    string
		word    bool
	}{
		{"apple", "Apple", false},
		{"asus", "Asus", false},
		{"quanta", "Quanta", false},
		{"compal", "Compal", false},
		{"wistron", "Wistron", false},
		{"inventec", "Inventec", false},
		{"pegatron", "Pegatron", false},
		{"foxconn", "Foxconn", false},
		{"lenovo", "Lenovo", false},
		{"dell", "Dell", true},
		{"hp", "HP", true},
		{"acer", "Acer", true},
		{"msi", "MSI", true},
		{"gigabyte", "Gigabyte", false},
		{"toshiba", "Toshiba", false},
		{"samsung", "Samsung", false},
		{"clevo", "Clevo", false},
		{"asrock", "ASRock", false},
		{"microsoft", "Microsoft", false},
		{"thinkpad", "Lenovo", false},
		{"huawei", "Huawei", false},
		{"honor", "Honor", true},
		{"xiaomi", "Xiaomi", false},
		{"redmi", "Xiaomi", true},
		{"oppo", "OPPO", true},
		{"vivo", "Vivo", true},
		{"realme", "Realme", false},
		{"oneplus", "OnePlus", false},
		{"nubia", "Nubia", true},
		{"meizu", "Meizu", false},
		{"motorola", "Motorola", false},
		{"infinix", "Infinix", false},
		{"nintendo", "Nintendo", false},
		{"playstation", "Sony", false},
		{"sony", "Sony", true},
		{"xbox", "Microsoft", true},
		{"dji", "DJI", true},
		{"biostar", "Biostar", false},
		{"sapphire", "Sapphire", false},
		{"zotac", "Zotac", false},
		{"razer", "Razer", true},
		{"fujitsu", "Fujitsu", false},
		{"mechrevo", "Mechrevo", false},
	}

	// Asus notebook model pattern: letters, digits, letters — "G532LWS",
	// "FA507RM", "X555LD". The older, looser pattern (any capital word with a
	// digit in it) named part-number tails ("SB0A04S" out of
	// "59SB01A0-SB0A04S") and plain words ("STRIX", "GAMING") as models.
	asusModelRe = regexp.MustCompile(`\b([A-Z]{1,3}\d{2,4}[A-Z]{1,5})\b`)

	// Revision suffix: R10, R20, Rev1, Rev01, etc. at end of token
	revisionSuffixRe = regexp.MustCompile(`(?i)R(?:ev)?\d{1,2}$`)
)

// ExtractMetadata extracts board number, manufacturer, and model from a filename and its directory path.
func ExtractMetadata(relPath string) Metadata {
	m := Metadata{}

	filename := filepath.Base(relPath)
	dir := filepath.Dir(relPath)
	lowerFile := strings.ToLower(filename)
	lowerDir := strings.ToLower(dir)
	combined := lowerDir + "/" + lowerFile

	// Extract Apple board number (820-XXXXX)
	if match := appleBoardRe.FindStringSubmatch(filename); match != nil {
		m.BoardNumber = match[1]
		m.Manufacturer = "Apple"
	}

	// Detect manufacturer from filename or directory
	if m.Manufacturer == "" {
		words := keywordWords(combined)
		for _, mk := range manufacturerKeywords {
			if mk.word {
				if !words[mk.keyword] {
					continue
				}
			} else if !strings.Contains(combined, mk.keyword) {
				continue
			}
			m.Manufacturer = mk.name
			break
		}
	}

	// Apple phones and tablets are named by model, never by 820-number:
	// "iPhone16_16Plus AP+BB Boardview.pcb". See apple_devices.go.
	if model, ok := appleDeviceModel(relPath); ok {
		m.Manufacturer = "Apple"
		m.Model = model
	}

	// If still no manufacturer, use parent directory name as hint
	if m.Manufacturer == "" && dir != "." && dir != "" {
		// Use the top-level directory as manufacturer hint — unless it is
		// the drop-to-library staging folder: "incoming" is ours, not a
		// brand, and taking it as one routed every unrecognised drop into
		// incoming/incoming/ under a brand bucket literally named "incoming".
		parts := strings.SplitN(dir, string(filepath.Separator), 2)
		if parts[0] != "" && !strings.EqualFold(parts[0], "incoming") {
			m.Manufacturer = parts[0]
		}
	}

	// Extract model hints
	if m.Manufacturer == "Asus" {
		// Try to find Asus model pattern. A match that goes on after a
		// hyphen is the start of a longer name ("A88XM-A"), not a model.
		for _, loc := range asusModelRe.FindAllStringIndex(filename, -1) {
			if loc[1]-loc[0] < 5 || (loc[1] < len(filename) && filename[loc[1]] == '-') {
				continue
			}
			m.Model = filename[loc[0]:loc[1]]
			break
		}
	}

	// For Quanta boards, the board code is often the filename prefix (e.g., "NJM")
	if m.Manufacturer == "Quanta" {
		if idx := strings.Index(lowerFile, "quanta"); idx >= 0 {
			// Extract code after "Quanta "
			rest := filename[idx+6:]
			rest = strings.TrimSpace(rest)
			if spaceIdx := strings.IndexAny(rest, " _-."); spaceIdx > 0 {
				m.Model = rest[:spaceIdx]
			} else if len(rest) > 0 {
				m.Model = rest
			}
		}
	}

	return m
}

// keywordWords returns the words of a lowercased path: runs of letters and
// digits. A word that is letters followed only by digits also counts under
// its letters, so "hp15" is the word "hp" — but "d3hp" is not.
func keywordWords(lower string) map[string]bool {
	words := map[string]bool{}
	start := -1
	add := func(end int) {
		if start < 0 {
			return
		}
		w := lower[start:end]
		words[w] = true
		i := 0
		for i < len(w) && w[i] >= 'a' && w[i] <= 'z' {
			i++
		}
		if i > 0 && i < len(w) {
			digits := true
			for j := i; j < len(w); j++ {
				if w[j] < '0' || w[j] > '9' {
					digits = false
					break
				}
			}
			if digits {
				words[w[:i]] = true
			}
		}
		start = -1
	}
	for i := 0; i < len(lower); i++ {
		c := lower[i]
		if (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') {
			if start < 0 {
				start = i
			}
			continue
		}
		add(i)
	}
	add(len(lower))
	return words
}

// placeholderName reports a boards.db name that is a curation note.
func placeholderName(name string) bool {
	return strings.Contains(name, "TODO") || strings.HasPrefix(name, "(") ||
		strings.Contains(strings.ToLower(name), "unsorted")
}

// applyPathMatch files m under the device the path names by product.
func applyPathMatch(m *Metadata, pm *boarddb.PathMatch) {
	m.Manufacturer = pm.Brand
	m.Model = pm.Model
	m.ResolutionStatus = "resolved"
	if b := pm.Board; b != nil && m.BoardNumber == "" {
		m.BoardNumber = b.BoardNumber
		m.BoardUUID = b.UUID
		m.BoardColor = b.Color
		m.BoardColorHex = b.ColorHex
		if b.ODM != "" {
			m.BoardManufacturer = b.ODM
		}
	}
}

// ExtractMetadataWithBoardDB uses the board reference database for ODM-aware metadata extraction.
// Falls back to ExtractMetadata if boarddb is nil or no patterns match.
func ExtractMetadataWithBoardDB(relPath string, bdb *boarddb.DB) Metadata {
	filename := filepath.Base(relPath)

	if bdb != nil && bdb.Available() {
		extracted := boarddb.ExtractBoardNumbers(filename)
		if len(extracted) == 0 {
			// MSI's own archives leave the "MS-" off: "MSI/PCB/7C95_0C.pcb".
			if code := boarddb.MSIBareCode(filename); code != "" && keywordWords(strings.ToLower(relPath))["msi"] {
				extracted = []boarddb.ExtractedNumber{{Number: code, ODM: "MSI", Type: "msi_ms"}}
			}
		}
		if len(extracted) == 0 {
			// Try directory components too
			extracted = boarddb.ExtractBoardNumbers(relPath)
		}
		if len(extracted) > 0 {
			best := extracted[0]
			m := Metadata{
				BoardNumber:       best.Number,
				BoardManufacturer: best.ODM,
				ResolutionStatus:  "pattern_matched",
			}

			match := bdb.Resolve(best.Number)
			if match != nil {
				m.BoardNumber = match.BoardNumber // canonical from DB
				m.Manufacturer = match.Brand
				m.Model = match.Model
				m.BoardManufacturer = match.ODM
				m.ResolutionStatus = "resolved"
				m.BoardUUID = match.UUID
				m.BoardColor = match.Color
				m.BoardColorHex = match.ColorHex
				// boards.db files uncurated numbers under a placeholder model
				// ("(unsorted-apple — TODO: curate)", "MSI MS-XXXX residue
				// (TODO: curate per code)"). That is a note to the curator,
				// never a device name: a model read off the path is better,
				// and none at all is better than the note.
				if placeholderName(match.Model) {
					m.Model = ""
					if name, ok := appleDeviceModel(relPath); ok {
						m.Model = name
					} else if pm := bdb.MatchPath(relPath); pm != nil {
						m.Model = pm.Model
					}
				}
				if placeholderName(match.Brand) {
					m.Manufacturer = ExtractMetadata(relPath).Manufacturer
				}
				return m
			}

			// boards.db doesn't have this number, but the filename / dir path
			// can still carry a real brand keyword ("ASUS FA507R - …" → ASUS,
			// not Quanta). Run the keyword resolver and merge its findings in
			// — without this fall-through every OBD-matched-but-unresolved
			// file inherited only its ODM and ended up in "Unknown" / "[ODM] X"
			// despite the brand being right there in the filename. We
			// intentionally do NOT overwrite a board_manufacturer the OBD
			// scrape already populated — that's the most authoritative ODM
			// signal we have.
			kw := ExtractMetadata(relPath)
			if kw.Manufacturer != "" {
				m.Manufacturer = kw.Manufacturer
			}
			if kw.Model != "" {
				m.Model = kw.Model
			}
			// A model read off the name is a resolution the library can
			// group by, even though boards.db has no row for the number
			// (iPhone 820-numbers are not in it).
			if m.Manufacturer == "Apple" && m.Model != "" {
				m.ResolutionStatus = "resolved"
			}
			// The number is unknown, but the path may name the device by
			// product ("surface book 1/…/X948669-005_PV.pdf").
			if pm := bdb.MatchPath(relPath); pm != nil {
				applyPathMatch(&m, pm)
			}
			// Or by the number of the board it belongs to: a daughter
			// board's file lies in its mainboard's folder
			// ("NMC261 R10 view/NSC263 R10.tvw"). The file keeps its own
			// number and takes that board's device.
			if m.Model == "" {
				for _, e := range boarddb.ExtractBoardNumbers(filepath.Dir(relPath)) {
					if parent := bdb.Resolve(e.Number); parent != nil && !placeholderName(parent.Model) {
						m.Manufacturer = parent.Brand
						m.Model = parent.Model
						m.ResolutionStatus = "resolved"
						break
					}
				}
			}
			return m
		}

		// No board number at all: a device the path names by product
		// ("Surface/surface pro 4/surface pro4 Vertex U.pcb") — see
		// boarddb/pathnames.go. Ahead of the single-word alias fallback: a
		// path that spells out the product says more than one loose word.
		if pm := bdb.MatchPath(relPath); pm != nil {
			m := Metadata{}
			applyPathMatch(&m, pm)
			return m
		}
	}

	// Fallback: tokenize filename and try alias lookups (catches codenames, model names)
	if bdb != nil && bdb.Available() {
		base := strings.TrimSuffix(filename, filepath.Ext(filename))
		// Split on common separators: space, underscore, dash, dot, comma, parens
		tokens := strings.FieldsFunc(base, func(r rune) bool {
			return r == ' ' || r == '_' || r == '-' || r == '.' || r == ',' || r == '(' || r == ')' || r == '[' || r == ']'
		})
		for _, tok := range tokens {
			if len(tok) < 3 {
				continue
			}
			// Try the token as-is
			if match := bdb.ResolveByAlias(tok); match != nil {
				return Metadata{
					BoardNumber: match.BoardNumber, Manufacturer: match.Brand,
					Model: match.Model, BoardManufacturer: match.ODM, ResolutionStatus: "resolved",
					BoardUUID: match.UUID, BoardColor: match.Color, BoardColorHex: match.ColorHex,
				}
			}
			// Strip trailing revision (R10, R20, Rev1, etc.) and retry
			stripped := revisionSuffixRe.ReplaceAllString(tok, "")
			if stripped != tok && len(stripped) >= 3 {
				if match := bdb.ResolveByAlias(stripped); match != nil {
					return Metadata{
						BoardNumber: match.BoardNumber, Manufacturer: match.Brand,
						Model: match.Model, BoardManufacturer: match.ODM, ResolutionStatus: "resolved",
						BoardUUID: match.UUID, BoardColor: match.Color, BoardColorHex: match.ColorHex,
					}
				}
				// Also try resolving as a board number (for NME471 → NM-E471)
				if match := bdb.Resolve(stripped); match != nil {
					return Metadata{
						BoardNumber: match.BoardNumber, Manufacturer: match.Brand,
						Model: match.Model, BoardManufacturer: match.ODM, ResolutionStatus: "resolved",
						BoardUUID: match.UUID, BoardColor: match.Color, BoardColorHex: match.ColorHex,
					}
				}
			}
		}
		// Last resort: try regex extraction on the entire base name without any separators
		// This catches compound tokens like "JY575NME471R10" where board numbers are glued together
		lastTry := boarddb.ExtractBoardNumbers(base)
		for _, e := range lastTry {
			if match := bdb.Resolve(e.Number); match != nil {
				return Metadata{
					BoardNumber: match.BoardNumber, Manufacturer: match.Brand,
					Model: match.Model, BoardManufacturer: match.ODM, ResolutionStatus: "resolved",
					BoardUUID: match.UUID, BoardColor: match.Color, BoardColorHex: match.ColorHex,
				}
			}
		}
	}

	// Final fallback: keyword-based extraction
	m := ExtractMetadata(relPath)
	switch {
	case m.Manufacturer == "Apple" && m.Model != "":
		m.ResolutionStatus = "resolved"
	case m.BoardNumber == "" && m.Manufacturer == "":
		m.ResolutionStatus = "unresolved"
	default:
		m.ResolutionStatus = "pattern_matched"
	}
	return m
}

// BoardNumberTokens extracts the significant tokens from a board filename
// for auto-matching with PDFs. E.g. "820-02020.bvr" -> ["820-02020"].
func BoardNumberTokens(filename string) []string {
	var tokens []string

	// Apple board numbers
	if matches := appleBoardRe.FindAllString(filename, -1); matches != nil {
		tokens = append(tokens, matches...)
	}

	// Also extract the base name without extension as a fallback token
	base := strings.TrimSuffix(filename, filepath.Ext(filename))
	// Normalize separators
	base = strings.ReplaceAll(base, "_", " ")
	base = strings.ReplaceAll(base, "-", " ")
	if base != "" {
		tokens = append(tokens, base)
	}

	return tokens
}

// alnumCount returns the number of ASCII alphanumeric characters in s.
// Used as a "meaningfulness" gate for filename substring matching — a base
// like "1" or "01" has too few alphanumerics to convey identity and shouldn't
// be allowed to substring-match arbitrary board names.
func alnumCount(s string) int {
	n := 0
	for _, r := range s {
		if (r >= '0' && r <= '9') || (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') {
			n++
		}
	}
	return n
}

// MatchScore returns a simple score for how well a PDF filename matches a board filename.
// Higher score = better match. Returns 0 for no match.
func MatchScore(boardFilename, pdfFilename string) int {
	boardBase := strings.ToLower(strings.TrimSuffix(boardFilename, filepath.Ext(boardFilename)))
	pdfBase := strings.ToLower(strings.TrimSuffix(pdfFilename, filepath.Ext(pdfFilename)))

	// Exact base match (ignoring extension)
	if boardBase == pdfBase {
		return 100
	}

	// Check if board number appears in PDF name
	if match := appleBoardRe.FindString(boardFilename); match != "" {
		if strings.Contains(pdfBase, strings.ToLower(match)) {
			return 80
		}
	}

	// Check if PDF base contains board base or vice versa.
	// Require the shorter of the two basenames to carry ≥ 4 alphanumeric
	// characters before declaring a substring match — otherwise a PDF named
	// "1.pdf" matches every board whose name contains a digit "1", which
	// happens to be most of them.
	minAlnum := alnumCount(boardBase)
	if a := alnumCount(pdfBase); a < minAlnum {
		minAlnum = a
	}
	if minAlnum >= 4 && (strings.Contains(pdfBase, boardBase) || strings.Contains(boardBase, pdfBase)) {
		return 50
	}

	// Token overlap
	boardTokens := strings.Fields(strings.ReplaceAll(strings.ReplaceAll(boardBase, "-", " "), "_", " "))
	pdfTokens := strings.Fields(strings.ReplaceAll(strings.ReplaceAll(pdfBase, "-", " "), "_", " "))

	overlap := 0
	for _, bt := range boardTokens {
		for _, pt := range pdfTokens {
			if bt == pt && len(bt) >= 3 {
				overlap++
			}
		}
	}

	if overlap > 0 {
		return overlap * 20
	}

	return 0
}

// IsLikelyJunkPdfName returns true for PDF basenames too generic to use as
// auto-bind targets — page-fragment names like "1.pdf", "4.pdf", "01.pdf",
// pure-digit filenames ("1234.pdf", "20240101.pdf"). The manual binding UI
// in LibraryPanel is unaffected; this only guards the bulk auto-match phase.
func IsLikelyJunkPdfName(filename string) bool {
	base := strings.TrimSpace(strings.TrimSuffix(filename, filepath.Ext(filename)))
	if base == "" {
		return true
	}
	if alnumCount(base) < 3 {
		return true
	}
	for _, r := range base {
		if r < '0' || r > '9' {
			return false
		}
	}
	// Pure-digit basename at any length — typically scanned-page numbers,
	// indices, or date prefixes, not the schematic the user wants bound.
	return true
}
