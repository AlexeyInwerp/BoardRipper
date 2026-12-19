// Package lookup answers "which board is this, and which library files show
// it" for a board number, a library folder, or model data such as
// "MacBook Pro A2338" or "Lenovo Legion 5 Pro 16ITH6H".
//
// It is the library's own sorting turned around: the scanner files every
// board under Brand → Model → Board number with the reference database
// (package boarddb) and the names in its path (package databank); the lookup
// walks the same two sources from the other end. One implementation serves
// the deep link (/?board=…, /?q=…), the toolbar search and outside callers
// such as a ticket system (GET /api/lookup, see package apidocs).
package lookup

import (
	"context"
	"net/url"
	"sort"
	"strconv"
	"strings"
	"sync"

	"boardripper/boarddb"
	"boardripper/databank"
)

const (
	defaultLimit = 20
	maxLimit     = 100
	// libraryKeyCap bounds a folder / manufacturer match: "Apple" is thousands
	// of files and is a search, not a board.
	libraryKeyCap = 400
	nameScanCap   = 2000
	maxModelHits  = 12
	pdfCap        = 10
)

// Query is one lookup. Board is an exact key (board number, alias, library
// folder); Q is free text (model data, a file name, a board number among
// other words). Board wins when both are set.
type Query struct {
	Board string
	Q     string
	Brand string // optional hint: the device's brand
	Limit int    // files per board and loose files; 0 = default
}

// File is one library file in a result.
type File struct {
	ID           int64  `json:"id"`
	Filename     string `json:"filename"`
	Path         string `json:"path"`
	FileType     string `json:"file_type"`
	FormatID     string `json:"format_id,omitempty"`
	Size         int64  `json:"size"`
	BoardNumber  string `json:"board_number,omitempty"`
	Manufacturer string `json:"manufacturer,omitempty"`
	Model        string `json:"model,omitempty"`
	// Copies counts further byte-identical copies in the library; they are
	// not listed.
	Copies  int    `json:"copies,omitempty"`
	OpenURL string `json:"open_url"`
}

// ModelRef names a device model a board belongs to.
type ModelRef struct {
	Brand       string `json:"brand"`
	Family      string `json:"family,omitempty"`
	ModelNumber string `json:"model_number,omitempty"`
	Model       string `json:"model,omitempty"`
}

// Board is one board with the library files that show it.
type Board struct {
	BoardNumber string `json:"board_number"`
	// Numbers lists every number folded into this entry (revisions).
	Numbers     []string `json:"numbers,omitempty"`
	Brand       string   `json:"brand,omitempty"`
	Family      string   `json:"family,omitempty"`
	Model       string   `json:"model,omitempty"`
	ModelNumber string   `json:"model_number,omitempty"`
	ODM         string   `json:"odm,omitempty"`
	// OtherModels lists further models that carry the same board.
	OtherModels []ModelRef `json:"other_models,omitempty"`
	// InReferenceDB is false for a number only the library knows.
	InReferenceDB bool   `json:"in_reference_db"`
	Match         string `json:"match"`
	Score         int    `json:"score"`
	Files         []File `json:"files"`
	// FileCount is the number of distinct boardview files (identical copies
	// counted once); Files may be cut to the limit.
	FileCount int    `json:"file_count"`
	Pdfs      []File `json:"pdfs"`
	PdfCount  int    `json:"pdf_count"`
	OpenURL   string `json:"open_url"`
}

// Direct is the file a link with this query opens without asking.
type Direct struct {
	File        File   `json:"file"`
	BoardNumber string `json:"board_number,omitempty"`
	// Of is how many distinct boardview files there were to choose from.
	Of int `json:"of"`
}

// Result is the answer to one lookup.
type Result struct {
	Query struct {
		Board string `json:"board,omitempty"`
		Q     string `json:"q,omitempty"`
		Brand string `json:"brand,omitempty"`
	} `json:"query"`
	// Direct is null when a link with this query opens the search instead.
	Direct *Direct `json:"direct"`
	Boards []Board `json:"boards"`
	// Files are library files found by their names that belong to no entry
	// of Boards.
	Files     []File `json:"files"`
	FileCount int    `json:"file_count"`
}

// Service runs lookups against the reference database and the library.
type Service struct {
	BDB *boarddb.DB
	DB  *databank.DB

	once sync.Once
	ix   *modelIndex
}

func (s *Service) index() *modelIndex {
	s.once.Do(func() { s.ix = buildModelIndex(s.BDB) })
	return s.ix
}

// group collects one board while a lookup runs.
type group struct {
	base    string // baseNumber, upper-case, as shown
	key     string // squash(base)
	match   string
	score   int
	refs    []boardRef
	numbers map[string]bool
	files   []databank.FileRecord
	pdfs    []databank.FileRecord
}

type groups struct {
	byKey map[string]*group
	order []*group
}

func (g *groups) want(number, match string, score int, refs []boardRef) *group {
	base := baseNumber(number)
	key := squash(base)
	if key == "" {
		return nil
	}
	if g.byKey == nil {
		g.byKey = map[string]*group{}
	}
	cur := g.byKey[key]
	if cur == nil {
		cur = &group{base: base, key: key, numbers: map[string]bool{}}
		g.byKey[key] = cur
		g.order = append(g.order, cur)
	}
	if score > cur.score {
		cur.match, cur.score = match, score
	}
	for _, r := range refs {
		dup := false
		for _, have := range cur.refs {
			if have.board == r.board {
				dup = true
				break
			}
		}
		if !dup {
			cur.refs = append(cur.refs, r)
		}
		// The reference database's spelling is the one to show.
		if b := baseNumber(r.board.BoardNumber); squash(b) == key {
			cur.base = b
		}
	}
	return cur
}

// Lookup runs one query. It never fails for "nothing found" — that is an
// empty result.
func (s *Service) Lookup(ctx context.Context, q Query) (*Result, error) {
	res := &Result{Boards: []Board{}, Files: []File{}}
	res.Query.Board = strings.TrimSpace(q.Board)
	res.Query.Q = strings.TrimSpace(q.Q)
	res.Query.Brand = strings.TrimSpace(q.Brand)
	limit := q.Limit
	if limit <= 0 {
		limit = defaultLimit
	}
	if limit > maxLimit {
		limit = maxLimit
	}

	ix := s.index()
	gs := &groups{}
	byKeyMode := res.Query.Board != ""

	if byKeyMode {
		refs, match := ix.boardsByNumber(res.Query.Board)
		switch match {
		case MatchBoardNumber:
			gs.want(res.Query.Board, match, scoreBoardNumber, refs)
		case MatchBoardAlias:
			for _, r := range refs {
				gs.want(r.board.BoardNumber, match, scoreBoardAlias, []boardRef{r})
			}
		default:
			// Not in the reference database: the library may still file
			// boards under this number.
			gs.want(res.Query.Board, MatchBoardNumber, scoreBoardNumber, nil)
		}
	} else if res.Query.Q != "" {
		// Board numbers written in the text, by the scanner's own patterns.
		for _, e := range boarddb.ExtractBoardNumbers(res.Query.Q) {
			refs, match := ix.boardsByNumber(e.Number)
			switch match {
			case MatchBoardNumber:
				gs.want(e.Number, match, scoreBoardNumber, refs)
			case MatchBoardAlias:
				for _, r := range refs {
					gs.want(r.board.BoardNumber, match, scoreBoardAlias, []boardRef{r})
				}
			default:
				gs.want(e.Number, MatchBoardNumber, scoreBoardNumber, nil)
			}
		}
		// A word that is a board number or alias of the reference database
		// in a spelling the patterns do not cover ("NMD711", a project code).
		for _, tok := range strings.Fields(res.Query.Q) {
			if len(squash(tok)) < 4 {
				continue
			}
			refs, match := ix.boardsByNumber(tok)
			switch match {
			case MatchBoardNumber:
				gs.want(tok, match, scoreBoardNumber, refs)
			case MatchBoardAlias:
				for _, r := range refs {
					gs.want(r.board.BoardNumber, match, scoreBoardAlias, []boardRef{r})
				}
			}
		}
		// Model data.
		hits := ix.findModels(res.Query.Q, res.Query.Brand)
		if len(hits) > maxModelHits {
			hits = hits[:maxModelHits]
		}
		for _, h := range hits {
			for _, b := range h.model.boards {
				gs.want(b.BoardNumber, h.match, h.score, []boardRef{{board: b, model: h.model}})
			}
		}
	}

	if err := s.attachFiles(ctx, gs); err != nil {
		return nil, err
	}
	// A number neither the reference database nor the library knows is not
	// a board.
	kept := gs.order[:0]
	for _, g := range gs.order {
		if len(g.refs) > 0 || len(g.files) > 0 {
			kept = append(kept, g)
		} else {
			delete(gs.byKey, g.key)
		}
	}
	gs.order = kept

	var loose []databank.FileRecord
	if byKeyMode && len(gs.order) == 0 {
		var err error
		if loose, err = s.byLibraryKey(ctx, res.Query.Board, gs); err != nil {
			return nil, err
		}
	}
	if !byKeyMode && res.Query.Q != "" {
		var err error
		if loose, err = s.byNames(ctx, res.Query.Q, res.Query.Brand, gs); err != nil {
			return nil, err
		}
	}

	sort.SliceStable(gs.order, func(i, j int) bool {
		a, b := gs.order[i], gs.order[j]
		if a.score != b.score {
			return a.score > b.score
		}
		if (len(a.files) > 0) != (len(b.files) > 0) {
			return len(a.files) > 0
		}
		return a.base < b.base
	})
	for _, g := range gs.order {
		res.Boards = append(res.Boards, g.toBoard(limit, ix))
	}
	looseFiles := dedupe(loose)
	res.FileCount = len(looseFiles)
	if len(looseFiles) > limit {
		looseFiles = looseFiles[:limit]
	}
	res.Files = append(res.Files, looseFiles...)
	res.Direct = pickDirect(res, byKeyMode)
	return res, nil
}

// attachFiles loads the library files of every wanted board in one query.
func (s *Service) attachFiles(ctx context.Context, gs *groups) error {
	if s.DB == nil || len(gs.order) == 0 {
		return nil
	}
	var plain, withRev []string
	for _, g := range gs.order {
		if strings.HasPrefix(g.base, "820-") {
			withRev = append(withRev, g.base)
		} else {
			plain = append(plain, g.base)
		}
	}
	files, err := s.DB.FilesForBoardNumbers(ctx, plain, withRev)
	if err != nil {
		return err
	}
	for _, f := range files {
		g := gs.byKey[squash(baseNumber(f.BoardNumber))]
		if g == nil {
			continue
		}
		g.numbers[strings.ToUpper(f.BoardNumber)] = true
		if f.FileType == "pdf" {
			g.pdfs = append(g.pdfs, f)
		} else {
			g.files = append(g.files, f)
		}
	}
	return nil
}

// byLibraryKey treats the key as a name the library files boards under: a
// folder, a manufacturer bucket, or a model code. Files that carry a board
// number become boards; files whose model is the key, or whose name holds
// the key as a word, are one board of that name (ASUS boards go by their
// model code, and the scanner does not always read it into the model
// column); the rest are returned.
func (s *Service) byLibraryKey(ctx context.Context, key string, gs *groups) ([]databank.FileRecord, error) {
	if s.DB == nil {
		return nil, nil
	}
	files, err := s.DB.BoardFilesForLibraryKey(ctx, key, libraryKeyCap)
	if err != nil {
		return nil, err
	}
	keySquash := squash(key)
	if strongIdentifier(keySquash) {
		named, err := s.DB.BoardFilesMatching(ctx, fineTokens(key), libraryKeyCap)
		if err != nil {
			return nil, err
		}
		have := map[int64]bool{}
		for _, f := range files {
			have[f.ID] = true
		}
		for _, f := range named {
			if !have[f.ID] && codeInName(f, keySquash) {
				files = append(files, f)
			}
		}
	}
	var loose []databank.FileRecord
	ix := s.index()
	for _, f := range files {
		switch {
		case f.BoardNumber != "":
			refs, _ := ix.boardsByNumber(f.BoardNumber)
			g := gs.want(f.BoardNumber, MatchLibraryKey, scoreLibraryKey, refs)
			g.numbers[strings.ToUpper(f.BoardNumber)] = true
			g.files = append(g.files, f)
		case squash(f.Model) == keySquash || (strongIdentifier(keySquash) && codeInName(f, keySquash)):
			g := gs.want(key, MatchLibraryModel, scoreLibModel, nil)
			g.files = append(g.files, f)
		default:
			loose = append(loose, f)
		}
	}
	return loose, nil
}

// codeInName reports whether the file's name holds code as a whole word.
func codeInName(f databank.FileRecord, code string) bool {
	stem := strings.TrimSuffix(f.Filename, f.Extension)
	for _, w := range nameWords(stem) {
		if w == code {
			return true
		}
	}
	for _, w := range fineTokens(stem) {
		if w == code {
			return true
		}
	}
	return false
}

// noiseWords say nothing about which board is meant.
var noiseWords = map[string]bool{
	"LAPTOP": true, "NOTEBOOK": true, "INCH": true, "MAINBOARD": true, "MOTHERBOARD": true,
	"LOGIC": true, "BOARD": true, "BOARDVIEW": true, "SCHEMATIC": true, "THE": true,
}

// byNames finds board files by the words of the query in their path, model,
// board number or manufacturer. Brand names and noise words are not
// required; every other word is, and a number must match a whole number.
func (s *Service) byNames(ctx context.Context, q, brand string, gs *groups) ([]databank.FileRecord, error) {
	if s.DB == nil {
		return nil, nil
	}
	ix := s.index()
	brandWords := map[string]bool{}
	for _, toks := range ix.brands {
		for _, t := range toks {
			brandWords[t] = true
		}
	}
	var words []string
	seen := map[string]bool{}
	for _, t := range fineTokens(q) {
		if seen[t] || noiseWords[t] || brandWords[t] {
			continue
		}
		seen[t] = true
		words = append(words, t)
	}
	if len(words) == 0 {
		return nil, nil
	}
	// One short word finds half the library; ask for something to go on.
	total := 0
	for _, w := range words {
		total += len(w)
	}
	if total < 3 {
		return nil, nil
	}
	hits, err := s.nameHits(ctx, words, gs)
	if err != nil {
		return nil, err
	}
	if len(hits) == 0 {
		// "Vivobook X555QG", "ROG Zephyrus G14 GA401IC": file names carry
		// the model code and rarely the marketing name around it. Ask again
		// with the codes alone.
		var codes []string
		for _, w := range words {
			if strongIdentifier(w) {
				codes = append(codes, w)
			}
		}
		if len(codes) > 0 && len(codes) < len(words) {
			if hits, err = s.nameHits(ctx, codes, gs); err != nil {
				return nil, err
			}
		}
	}
	// A file the library files under another brand than the one asked for is
	// not an answer: "A2338" with brand Dell must not open an Apple board
	// because its name carries the number.
	if named := ix.namedBrands(tokenSet(fineTokens(q)), brand); len(named) > 0 {
		kept := hits[:0]
		for _, f := range hits {
			if other := ix.brandOf(f.Manufacturer); other != "" && !named[other] {
				continue
			}
			kept = append(kept, f)
		}
		hits = kept
	}
	// Files that go by a model code the query names as one word are one
	// board: "ASUS GA503QS" is the two GA503QS deliveries, not two unrelated
	// hits. The code is the library's model column or a word of the file
	// name. A model of several words ("iPhone 13 Pro") is a family of
	// different boards and stays a list.
	var codes []string
	for _, w := range coarseTokens(q) {
		if strongIdentifier(w) {
			codes = append(codes, w)
		}
	}
	loose := hits[:0]
	for _, f := range hits {
		grouped := false
		if f.BoardNumber == "" {
			for _, code := range codes {
				if squash(f.Model) == code || codeInName(f, code) {
					g := gs.want(code, MatchLibraryModel, scoreLibModel, nil)
					g.files = append(g.files, f)
					grouped = true
					break
				}
			}
		}
		if !grouped {
			loose = append(loose, f)
		}
	}
	return loose, nil
}

// nameHits returns the board files that hold every word, closest first.
func (s *Service) nameHits(ctx context.Context, words []string, gs *groups) ([]databank.FileRecord, error) {
	total := 0
	for _, w := range words {
		total += len(w)
	}
	files, err := s.DB.BoardFilesMatching(ctx, words, nameScanCap)
	if err != nil {
		return nil, err
	}
	type scored struct {
		f     databank.FileRecord
		score float64
	}
	var hits []scored
	for _, f := range files {
		if f.BoardNumber != "" {
			if g := gs.byKey[squash(baseNumber(f.BoardNumber))]; g != nil {
				continue // already listed under its board
			}
		}
		name := strings.ToUpper(f.Filename)
		own := name + " " + strings.ToUpper(f.Model+" "+f.BoardNumber)
		hay := strings.ToUpper(f.Path+" "+f.Manufacturer) + " " + own
		ok, inOwn := true, true
		for _, w := range words {
			if !containsBounded(hay, w) {
				ok = false
				break
			}
			if !containsBounded(own, w) {
				inOwn = false
			}
		}
		if !ok {
			continue
		}
		// Closer = the words make up more of the file's own name …
		stem := squash(strings.TrimSuffix(f.Filename, f.Extension))
		score := float64(total) / float64(len(stem)+1)
		if score > 1 {
			score = 1
		}
		// … they are in the name, model or number, not only in a folder …
		if inOwn {
			score += 1
		}
		// … and the name holds them in the order they were asked for
		// ("iPhone 13 Pro Max" is iPhone13ProMax, not iPhone18Pro-…-13).
		if inOrder(name, words) {
			score += 1
		}
		hits = append(hits, scored{f, score})
	}
	sort.SliceStable(hits, func(i, j int) bool {
		if hits[i].score != hits[j].score {
			return hits[i].score > hits[j].score
		}
		return strings.ToLower(hits[i].f.Filename) < strings.ToLower(hits[j].f.Filename)
	})
	out := make([]databank.FileRecord, len(hits))
	for i, h := range hits {
		out[i] = h.f
	}
	return out, nil
}

// inOrder reports whether hay holds the words one after another.
func inOrder(hay string, words []string) bool {
	at := 0
	for _, w := range words {
		i := strings.Index(hay[at:], w)
		if i < 0 {
			return false
		}
		at += i + len(w)
	}
	return true
}

// orderFiles puts the file a link opens first: a file named exactly after
// the board, then a file named after one of its revisions, then by name.
func (g *group) orderFiles() {
	rank := func(f databank.FileRecord) int {
		stem := squash(strings.TrimSuffix(f.Filename, f.Extension))
		switch {
		case stem == g.key:
			return 0
		case squash(baseNumber(strings.TrimSuffix(f.Filename, f.Extension))) == g.key:
			return 1
		default:
			return 2
		}
	}
	sort.SliceStable(g.files, func(i, j int) bool {
		a, b := g.files[i], g.files[j]
		if ra, rb := rank(a), rank(b); ra != rb {
			return ra < rb
		}
		if la, lb := strings.ToLower(a.Filename), strings.ToLower(b.Filename); la != lb {
			return la < lb
		}
		return a.ID < b.ID
	})
}

func (g *group) toBoard(limit int, ix *modelIndex) Board {
	g.orderFiles()
	b := Board{
		BoardNumber:   g.base,
		Match:         g.match,
		Score:         g.score,
		InReferenceDB: len(g.refs) > 0,
		OpenURL:       "/?board=" + url.QueryEscape(g.base),
	}
	for n := range g.numbers {
		if n != g.base {
			b.Numbers = append(b.Numbers, n)
		}
	}
	for _, r := range g.refs {
		if n := strings.ToUpper(r.board.BoardNumber); n != g.base && !g.numbers[n] {
			b.Numbers = append(b.Numbers, n)
			g.numbers[n] = true
		}
	}
	sort.Strings(b.Numbers)

	seenModel := map[*modelEntry]bool{}
	for _, r := range g.refs {
		if seenModel[r.model] {
			continue
		}
		seenModel[r.model] = true
		ref := ModelRef{Brand: r.model.brand, ModelNumber: r.model.number, Model: r.model.display}
		if !placeholderFamily(r.model.family) {
			ref.Family = r.model.family
		}
		if len(seenModel) == 1 {
			b.Brand, b.Family, b.ModelNumber, b.Model = ref.Brand, ref.Family, ref.ModelNumber, ref.Model
			b.ODM = r.board.ODM
		} else {
			b.OtherModels = append(b.OtherModels, ref)
		}
	}
	if len(g.refs) == 0 && len(g.files) > 0 {
		// Only the library knows this board: its own columns name it. The
		// manufacturer column is a brand only when the reference database
		// has it — otherwise it is the folder the file sits in.
		f := g.files[0]
		b.Brand, b.Model, b.ODM = ix.brandOf(f.Manufacturer), f.Model, f.BoardManufacturer
	}

	files := dedupe(g.files)
	b.FileCount = len(files)
	if len(files) > limit {
		files = files[:limit]
	}
	b.Files = files
	pdfs := dedupe(g.pdfs)
	b.PdfCount = len(pdfs)
	if len(pdfs) > pdfCap {
		pdfs = pdfs[:pdfCap]
	}
	b.Pdfs = pdfs
	return b
}

// dedupe drops byte-identical copies (same content hash), keeping the first
// and counting the rest on it.
func dedupe(files []databank.FileRecord) []File {
	out := make([]File, 0, len(files))
	at := map[string]int{}
	for _, f := range files {
		if f.ContentHash != "" {
			if i, ok := at[f.ContentHash]; ok {
				out[i].Copies++
				continue
			}
			at[f.ContentHash] = len(out)
		}
		out = append(out, File{
			ID: f.ID, Filename: f.Filename, Path: f.Path, FileType: f.FileType, FormatID: f.FormatID,
			Size: f.Size, BoardNumber: f.BoardNumber, Manufacturer: f.Manufacturer, Model: f.Model,
			OpenURL: "/?file=" + strconv.FormatInt(f.ID, 10),
		})
	}
	return out
}

// pickDirect decides whether a link with this query opens a file without
// asking. An exact board (number, alias, model number, model alias) opens
// its first file; so does a single model-name match and a single file found
// by name. Two boards for one model, or a folder holding several boards,
// open nothing: which one is meant is the user's call.
func pickDirect(res *Result, byKeyMode bool) *Direct {
	from := func(b Board) *Direct {
		if len(b.Files) == 0 {
			return nil
		}
		return &Direct{File: b.Files[0], BoardNumber: b.BoardNumber, Of: b.FileCount}
	}
	if byKeyMode {
		if len(res.Boards) == 1 && res.FileCount == 0 {
			return from(res.Boards[0])
		}
		if len(res.Boards) == 0 && res.FileCount == 1 {
			return &Direct{File: res.Files[0], Of: 1}
		}
		return nil
	}
	var strong, named []Board
	for _, b := range res.Boards {
		switch b.Match {
		case MatchModelName:
			named = append(named, b)
		default:
			strong = append(strong, b)
		}
	}
	switch {
	case len(strong) == 1:
		return from(strong[0])
	case len(strong) > 1:
		return nil
	case len(named) == 1:
		return from(named[0])
	case len(named) > 1:
		return nil
	case res.FileCount == 1:
		return &Direct{File: res.Files[0], Of: 1}
	}
	return nil
}
