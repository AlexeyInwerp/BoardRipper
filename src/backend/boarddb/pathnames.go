package boarddb

import (
	"log"
	"path/filepath"
	"strings"
)

// Devices named in a path.
//
// Most laptop boardviews are named by a board number, and Resolve reads
// those. Some product lines are named by the product instead:
//
//	Surface/surface pro 4/Schematic and boardview/surface pro4 Vertex U.pcb
//	Surface/surface laptop 2代lacey/.../surface laptop2代lacey TS.pcb
//	Surface/Surface Pro5/Format.asc
//
// No number, so nothing resolved, and the library filed 225 of 229 Surface
// files under their top folder ("xzz") with no model.
//
// For such lines the reference database says how a path names each model, in
// model_aliases rows of two types:
//
//	path_name   a phrase that names the model wherever it stands:
//	            "surface pro 4", "redmi note 9", "xbox series x".
//	path_model  brand and model, "vivo x60", "oppo a52", for a model name
//	            too short or too common to stand alone. The model part
//	            ("x60") is what is looked for, and it counts only when the
//	            path names the brand somewhere ("Phones/Vivo/X Series/X60/…").
//	            Several brands may share a model name (OPPO A52, Galaxy A52);
//	            the brand in the path decides. The row is written with the
//	            brand because the table allows an alias text once per type.
//
// MatchPath finds the longest phrase in the folders, from the deepest up, and
// in the file name when no folder names a model. Words are compared with the
// breaks between them
// removed, so "surfacelaptop5" and "surface pro4" read as their phrases, but
// a match always starts and ends at a word break ("pro 1" is not in "pro
// 10"). A phrase of fewer than four characters must begin its file or folder
// name: "S1 ET2025AM.pcb" names the Vivo S1, "X21S 1.0.pdf" does not.
//
// Once the model is known, a word of the path that is one of that model's
// board numbers or board aliases picks the board ("vertex", "calgary") —
// compared inside the model only, which is what makes everyday words like
// "shield", "castle" or "hook" safe to use as board names.
//
// A database without such rows (every one before 2026-12-20) makes the rule
// inert; no schema change is involved.

const (
	pathNameAliasType  = "path_name"
	pathModelAliasType = "path_model"
)

// PathMatch is a device found by name in a path.
type PathMatch struct {
	Brand       string
	Family      string
	Model       string // display name, as Resolve returns it
	ModelNumber string
	// Board is set when the path also names one board of the model.
	Board *BoardMatch
}

type pathBoard struct {
	uuid string
	keys []string // squashed board number and aliases
}

type pathModel struct {
	uuid        string
	brand       string
	family      string
	model       string
	modelNumber string
	brandKey    string
	familyKey   string
	boards      []pathBoard
	boardKeyMax int
}

func hasDigit(s string) bool { return strings.ContainsAny(s, "0123456789") }

// variantWords turn a model into another one when they follow its name.
var variantWords = map[string]bool{
	"pro": true, "plus": true, "max": true, "ultra": true, "lite": true, "mini": true,
	"se": true, "fe": true, "neo": true, "turbo": true, "youth": true, "fold": true, "flip": true,
	// Motherboards: "P9X79 WS", "P8Z77-V LE", "P8Z77-V DELUXE" are boards of
	// their own.
	"ws": true, "deluxe": true, "premium": true, "le": true, "lx": true, "lk": true, "evo": true,
	"extreme": true, "formula": true, "gene": true, "hero": true, "impact": true, "ranger": true,
	"wifi": true, "elite": true, "master": true, "gaming": true, "carbon": true,
}

// docWords may follow a one-word model name without being part of it.
var docWords = map[string]bool{
	"pcb": true, "layer": true, "boardview": true, "schematic": true, "schematics": true, "sch": true,
	"image": true, "diagram": true, "repair": true, "mb": true, "sub": true, "main": true,
	"mainboard": true, "mainbord": true, "motherboard": true, "yidiantong": true, "bitmap": true,
	"location": true, "map": true, "component": true, "circuit": true, "case": true, "maintenance": true,
	"service": true, "manual": true, "block": true, "test": true, "physical": true, "position": true,
	"placement": true, "layout": true, "board": true, "brd": true, "top": true, "bottom": true,
	"full": true, "and": true, "does": true, "cannot": true, "unable": true, "no": true, "not": true,
	"wifi": true, "lte": true, "global": true, "china": true, "version": true, "charging": true,
	"connector": true, "shim": true, "tail": true, "battery": true, "display": true, "screen": true,
}

// commonFamilyWords are product-line names that say nothing about the brand.
var commonFamilyWords = map[string]bool{
	"play": true, "find": true, "edge": true, "note": true, "mini": true, "plus": true,
	"power": true, "smart": true, "enjoy": true, "spark": true, "zero": true, "pure": true,
	"magic": true, "laptop": true, "notebook": true, "desktop": true, "tablet": true,
	"phone": true, "series": true, "motherboard": true, "graphicscard": true, "server": true,
	"gaming": true, "other": true, "watch": true, "book": true, "active": true, "prime": true,
	"black": true, "switch": true, "surface": true, "nord": true, "home": true, "band": true,
}

type pathPhrase struct {
	model      *pathModel
	needsBrand bool
	// bare: the model's name is one plain word ("Reno", "Play"). Such a
	// name is only itself when the words after it are not more name.
	bare bool
}

type pathIndex struct {
	phrases  map[string][]pathPhrase // squashed phrase → the models it may name
	maxLen   int
	brands   map[string]bool // squashed brand names that path_model phrases need
	brandMax int
}

// pathTokens splits a path segment into lowercase words: runs of ASCII
// letters and runs of ASCII digits. Everything else separates, so "pro4" is
// "pro", "4" and "laptop3代Edan和Hook" is "laptop", "3", "edan", "hook". A "+"
// is the word "plus": "Pro 7+" must not read as "Pro 7".
//
// glued[i] says word i follows the one before it with nothing in between
// ("4" in "pro4", "plus" in "7+"). A phrase may be glued inside, but must
// not begin or end glued to a neighbour: "b85m d3" is not in "B85M-D3V", and
// "iqoo 11" is not in "iQOO11S".
func pathTokens(s string) (words []string, glued []bool) {
	w, g, _, _ := pathTokensFull(s)
	return w, g
}

// pathTokensFull is pathTokens plus two facts about the gap before word i:
// paren[i], the word opens a bracket — "(1964)" is an aside, not part of the
// name before it; spaced[i], nothing but spaces lies between it and the word
// before — it reads on as part of the same name ("Reno Ace"), where a hyphen
// or underscore ends the name ("Reno-2BD230").
func pathTokensFull(s string) (words []string, glued, paren, spaced []bool) {
	var cur []byte
	kind := 0 // 1 letters, 2 digits
	sep := true
	bracket := false
	onlySpace := true
	flush := func() {
		if len(cur) > 0 {
			words = append(words, string(cur))
			cur = cur[:0]
		}
		kind = 0
	}
	start := func(k int) {
		if kind != k {
			flush()
			glued = append(glued, !sep)
			paren = append(paren, sep && bracket)
			spaced = append(spaced, sep && onlySpace && len(words) > 0)
			kind = k
		}
		sep = false
		bracket = false
		onlySpace = true
	}
	for i := 0; i < len(s); i++ {
		c := s[i]
		switch {
		case c >= 'A' && c <= 'Z':
			c += 'a' - 'A'
			fallthrough
		case c >= 'a' && c <= 'z':
			start(1)
			cur = append(cur, c)
		case c >= '0' && c <= '9':
			start(2)
			cur = append(cur, c)
		case c == '+':
			flush()
			glued = append(glued, !sep)
			paren = append(paren, false)
			spaced = append(spaced, false)
			words = append(words, "plus")
			sep = false
			bracket = false
			onlySpace = true
		default:
			flush()
			sep = true
			if c != ' ' {
				onlySpace = false
			}
			if c == '(' || c == '[' {
				bracket = true
			} else if c != ' ' {
				bracket = false
			}
		}
	}
	flush()
	return words, glued, paren, spaced
}

// segment is one file or folder name, split into words.
type segment struct {
	words  []string
	glued  []bool
	paren  []bool
	spaced []bool
}

func newSegment(s string) segment {
	w, g, p, sp := pathTokensFull(s)
	return segment{words: w, glued: g, paren: p, spaced: sp}
}

// whole reports whether words i..j stand free: not glued to the word before
// i nor to the word after j.
func (sg segment) whole(i, j int) bool {
	if sg.glued[i] {
		return false
	}
	return j+1 >= len(sg.words) || !sg.glued[j+1]
}

func squash(s string) string {
	w, _ := pathTokens(s)
	return strings.Join(w, "")
}

// pathNames loads the phrase index once per handle. The handle is read-only
// and opened immutable, so the index never goes stale.
func (db *DB) pathNames() *pathIndex {
	db.pathOnce.Do(func() {
		idx := &pathIndex{phrases: map[string][]pathPhrase{}, brands: map[string]bool{}}
		db.pathIdx = idx
		if !db.Available() {
			return
		}
		rows, err := db.reader.Query(`
			SELECT ma.alias, ma.alias_type, m.uuid, m.model_number, COALESCE(m.display_name, ''), f.name, br.name
			FROM model_aliases ma
			JOIN models m   ON m.uuid = ma.model_uuid
			JOIN families f ON f.uuid = m.family_uuid
			JOIN brands br  ON br.uuid = f.brand_uuid
			WHERE ma.alias_type IN (?, ?)`, pathNameAliasType, pathModelAliasType)
		if err != nil {
			log.Printf("[boarddb] path names: %v", err)
			return
		}
		models := map[string]*pathModel{}
		for rows.Next() {
			var alias, kind, uuid, number, display, family, brand string
			if err := rows.Scan(&alias, &kind, &uuid, &number, &display, &family, &brand); err != nil {
				continue
			}
			key := squash(alias)
			needsBrand := kind == pathModelAliasType
			if needsBrand {
				bk := squash(brand)
				if bk == "" || !strings.HasPrefix(key, bk) {
					log.Printf("[boarddb] path_model %q does not begin with its brand %q, ignored", alias, brand)
					continue
				}
				key = key[len(bk):]
			}
			// A phrase that stands alone must be long enough to be one; a
			// brand-bound one may be as short as "x5".
			if (needsBrand && len(key) < 2) || (!needsBrand && len(key) < 5) {
				continue
			}
			pm := models[uuid]
			if pm == nil {
				if display == "" {
					display = number
				}
				pm = &pathModel{uuid: uuid, brand: brand, family: family, model: display, modelNumber: number}
				pm.brandKey = squash(brand)
				// A product line vouches for its models like the brand does
				// ("Redmi" for a Xiaomi, "Mate" for a Huawei) — by its first
				// word, unless that is a letter or an everyday word.
				if fw, _ := pathTokens(family); len(fw) > 0 && len(fw[0]) >= 4 && !commonFamilyWords[fw[0]] {
					pm.familyKey = fw[0]
				}
				models[uuid] = pm
			}
			dup := false
			for _, have := range idx.phrases[key] {
				if have.model == pm {
					dup = true
				}
			}
			if dup {
				continue
			}
			bare := false
			if needsBrand {
				// Words of the model alone: the alias less its brand.
				aw, _ := pathTokens(alias)
				bw, _ := pathTokens(brand)
				bare = len(aw)-len(bw) == 1 && !hasDigit(key)
			}
			idx.phrases[key] = append(idx.phrases[key], pathPhrase{model: pm, needsBrand: needsBrand, bare: bare})
			if len(key) > idx.maxLen {
				idx.maxLen = len(key)
			}
			if needsBrand {
				for _, ck := range []string{pm.brandKey, pm.familyKey} {
					if ck == "" {
						continue
					}
					idx.brands[ck] = true
					if len(ck) > idx.brandMax {
						idx.brandMax = len(ck)
					}
				}
				// Brand and model written together name the model anywhere.
				full := squash(alias)
				if len(full) >= 5 && full != key {
					idx.phrases[full] = append(idx.phrases[full], pathPhrase{model: pm, bare: bare})
					if len(full) > idx.maxLen {
						idx.maxLen = len(full)
					}
				}
			}
		}
		rows.Close()
		if len(models) == 0 {
			return
		}

		// The boards of those models, with their aliases.
		brows, err := db.reader.Query(`
			SELECT b.uuid, b.model_uuid, b.board_number, COALESCE(a.alias, '')
			FROM boards b
			LEFT JOIN board_aliases a ON a.board_uuid = b.uuid
			WHERE b.model_uuid IN (
				SELECT model_uuid FROM model_aliases WHERE alias_type IN (?, ?))
			ORDER BY b.board_number`, pathNameAliasType, pathModelAliasType)
		if err != nil {
			log.Printf("[boarddb] path names, boards: %v", err)
			return
		}
		defer brows.Close()
		byBoard := map[string]*pathBoard{}
		for brows.Next() {
			var uuid, modelUUID, number, alias string
			if err := brows.Scan(&uuid, &modelUUID, &number, &alias); err != nil {
				continue
			}
			pm := models[modelUUID]
			if pm == nil {
				continue
			}
			pb := byBoard[uuid]
			if pb == nil {
				pm.boards = append(pm.boards, pathBoard{uuid: uuid})
				pb = &pm.boards[len(pm.boards)-1]
				// pm.boards may reallocate; re-point every board of this model.
				for i := range pm.boards {
					byBoard[pm.boards[i].uuid] = &pm.boards[i]
				}
				pb = byBoard[uuid]
				pb.keys = appendKey(pb.keys, number, pm)
			}
			if alias != "" {
				pb.keys = appendKey(pb.keys, alias, pm)
			}
		}
	})
	return db.pathIdx
}

func appendKey(keys []string, name string, pm *pathModel) []string {
	k := squash(name)
	if len(k) < 3 {
		return keys
	}
	for _, have := range keys {
		if have == k {
			return keys
		}
	}
	if len(k) > pm.boardKeyMax {
		pm.boardKeyMax = len(k)
	}
	return append(keys, k)
}

// pathSegments returns the parts of relPath in the order they are trusted:
// the file name (without its extension), then the folders from the deepest up.
func pathSegments(relPath string) []string {
	parts := strings.FieldsFunc(relPath, func(r rune) bool { return r == '/' || r == '\\' })
	if len(parts) == 0 {
		return nil
	}
	file := parts[len(parts)-1]
	out := make([]string, 0, len(parts))
	out = append(out, strings.TrimSuffix(file, filepath.Ext(file)))
	for i := len(parts) - 2; i >= 0; i-- {
		out = append(out, parts[i])
	}
	return out
}

// brandsIn returns the brand and family names (squashed) that stand in the
// path as whole words.
func (idx *pathIndex) brandsIn(segs []segment) map[string]bool {
	if len(idx.brands) == 0 {
		return nil
	}
	var found map[string]bool
	for _, sg := range segs {
		for i := range sg.words {
			run := ""
			for j := i; j < len(sg.words); j++ {
				run += sg.words[j]
				if len(run) > idx.brandMax {
					break
				}
				if idx.brands[run] && sg.whole(i, j) {
					if found == nil {
						found = map[string]bool{}
					}
					found[run] = true
				}
			}
		}
	}
	return found
}

// phrasesIn returns every model sg names by a phrase valid for this path —
// a brand-bound phrase needs its brand or product line among brands, and a
// phrase two models could both mean here names neither — and the one named
// first in the segment (by its longest phrase there).
func (idx *pathIndex) phrasesIn(sg segment, brands map[string]bool) (best *pathModel, all []*pathModel) {
	bestLen, bestStart := 0, 0
	for i := range sg.words {
		run := ""
		for j := i; j < len(sg.words); j++ {
			run += sg.words[j]
			if len(run) > idx.maxLen {
				break
			}
			if !sg.whole(i, j) {
				continue
			}
			if len(run) < 4 && i != 0 {
				continue
			}
			// "X60 Pro" is not the X60: a phrase followed by a variant word
			// names another model, known to the database or not.
			if j+1 < len(sg.words) && variantWords[sg.words[j+1]] {
				continue
			}
			// One plain word ("Play", "Power", "Switch") counts only where
			// the name begins — not in "unable to power on".
			if i == j && i != 0 && !hasDigit(run) {
				continue
			}
			numberNext := j+1 < len(sg.words) && !sg.paren[j+1] && sg.words[j+1][0] >= '0' && sg.words[j+1][0] <= '9'
			var hit *pathModel
			many := false
			for _, ph := range idx.phrases[run] {
				if ph.needsBrand && !brands[ph.model.brandKey] && (ph.model.familyKey == "" || !brands[ph.model.familyKey]) {
					continue
				}
				// A model whose name is one plain word: "Reno Ace" and
				// "Reno Z" are not the Reno, and "Play 4X" is not the Play
				// (a number in brackets, "(1964)", is an aside).
				if ph.bare && (numberNext || (j+1 < len(sg.words) && sg.spaced[j+1] && !docWords[sg.words[j+1]])) {
					continue
				}
				if hit != nil && hit != ph.model {
					many = true
				}
				hit = ph.model
			}
			if hit == nil || many {
				continue
			}
			all = append(all, hit)
			// The first name in the segment, and its longest reading:
			// "Mate40 Pro" over "Mate40", but "X60" in "X60 X21S".
			if best == nil || (i == bestStart && len(run) > bestLen) {
				best, bestLen, bestStart = hit, len(run), i
			}
		}
	}
	return best, all
}

// boardIn returns the one board of pm that sg names, "" when it names none,
// and ambiguous=true when it names more than one.
func (pm *pathModel) boardIn(sg segment) (uuid string, ambiguous bool) {
	for i := range sg.words {
		run := ""
		for j := i; j < len(sg.words); j++ {
			run += sg.words[j]
			if len(run) > pm.boardKeyMax {
				break
			}
			if !sg.whole(i, j) {
				continue
			}
			for b := range pm.boards {
				for _, k := range pm.boards[b].keys {
					if k != run {
						continue
					}
					if uuid != "" && uuid != pm.boards[b].uuid {
						return "", true
					}
					uuid = pm.boards[b].uuid
				}
			}
		}
	}
	return uuid, false
}

// MatchPath finds a device the path names by product name. Returns nil when
// the path names none, or when the database lists no path names.
func (db *DB) MatchPath(relPath string) *PathMatch {
	if !db.Available() {
		return nil
	}
	idx := db.pathNames()
	if idx == nil || len(idx.phrases) == 0 {
		return nil
	}
	names := pathSegments(relPath)
	segs := make([]segment, len(names))
	for i, name := range names {
		segs[i] = newSegment(name)
	}
	brands := idx.brandsIn(segs)

	// The folder decides, the deepest one that names a model: that is where
	// the file was filed, while its own name may carry a factory project
	// name or a sister model ("Legion5-15IMH05/Y550_17_USB_DB.pdf",
	// "E495&E595/T495_USB_SVT.pdf"). The file name decides when no folder
	// names a model, and between the models of a folder that names several
	// ("E5-422 E5-422G/E5-422G schematic.pdf").
	fileModel, _ := idx.phrasesIn(segs[0], brands)
	var pm *pathModel
	for i := 1; i < len(segs) && pm == nil; i++ {
		best, all := idx.phrasesIn(segs[i], brands)
		if best == nil {
			continue
		}
		pm = best
		for _, m := range all {
			if m == fileModel {
				pm = fileModel
			}
		}
	}
	if pm == nil {
		pm = fileModel
	}
	if pm == nil {
		return nil
	}
	out := &PathMatch{Brand: pm.brand, Family: pm.family, Model: pm.model, ModelNumber: pm.modelNumber}

	// The first part of the path that names a board decides; a part that
	// names two ("surface laptop 3代Edan和Hook") names none.
	for i := range segs {
		uuid, ambiguous := pm.boardIn(segs[i])
		if ambiguous {
			break
		}
		if uuid != "" {
			db.mu.RLock()
			out.Board = db.queryBoard(boardQuery+" WHERE b.uuid = ?", uuid)
			db.mu.RUnlock()
			break
		}
	}
	return out
}
