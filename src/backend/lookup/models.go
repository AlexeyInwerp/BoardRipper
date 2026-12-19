package lookup

import (
	"sort"
	"strings"

	"boardripper/boarddb"
)

// How a board was found. The values are part of the API.
const (
	MatchBoardNumber = "board_number" // the query names this board number
	MatchBoardAlias  = "board_alias"  // … or one of its aliases (project code, short form)
	MatchLibraryKey  = "library_key"  // a library folder or manufacturer bucket of that name
	// MatchLibraryModel: the library files boards under this model code
	// (GA503QS, X555QG) — boards that have no board number of their own.
	MatchLibraryModel = "library_model"
	MatchModelNumber  = "model_number" // the query names the model number (A2338, E6410)
	MatchModelAlias   = "model_alias"  // … or a model alias (MacBookPro17,1)
	MatchModelName    = "model_name"   // every word of a model's name is in the query
)

const (
	scoreBoardNumber = 100
	scoreBoardAlias  = 95
	scoreModelAlias  = 95
	scoreModelNumber = 90
	scoreLibModel    = 85
	scoreLibraryKey  = 80
	scoreModelName   = 60 // + 10 brand, + 10 family, + up to 10 for a longer name
)

// modelEntry is one model of the reference database, prepared for matching.
type modelEntry struct {
	brand, family, number, display string
	numSquash                      string
	aliases                        []string   // squashed
	alts                           [][]string // fine tokens of each "/"-separated alternative of the model number
	brandTokens, familyTokens      []string
	boards                         []*boarddb.HierarchyBoard
}

// boardRef is one board row of the reference database with its model.
type boardRef struct {
	board *boarddb.HierarchyBoard
	model *modelEntry
}

// modelIndex is the reference database held in memory: ~1,500 models and
// ~4,000 boards, built once (boards.db is opened immutable).
type modelIndex struct {
	models  []*modelEntry
	byBase  map[string][]boardRef // squash(baseNumber(board_number)) → rows
	byAlias map[string][]boardRef // squash(board alias) → rows
	brands  map[string][]string   // brand name → its fine tokens
}

// placeholderFamily reports a family name that is a curation note, not a
// name a person would type ("(researched — TODO: family)").
func placeholderFamily(name string) bool {
	return strings.Contains(name, "TODO") || strings.HasPrefix(name, "(")
}

func buildModelIndex(bdb *boarddb.DB) *modelIndex {
	ix := &modelIndex{
		byBase:  map[string][]boardRef{},
		byAlias: map[string][]boardRef{},
		brands:  map[string][]string{},
	}
	if !bdb.Available() {
		return ix
	}
	for _, brand := range bdb.Hierarchy() {
		if !strings.EqualFold(brand.Name, "Unsorted") {
			ix.brands[brand.Name] = fineTokens(brand.Name)
		}
		for _, fam := range brand.Families {
			for _, m := range fam.Models {
				e := &modelEntry{
					brand:       brand.Name,
					family:      fam.Name,
					number:      m.ModelNumber,
					display:     m.DisplayName,
					numSquash:   squash(m.ModelNumber),
					brandTokens: fineTokens(brand.Name),
					boards:      m.Boards,
				}
				if !placeholderFamily(fam.Name) {
					e.familyTokens = fineTokens(fam.Name)
				}
				for _, a := range m.Aliases {
					if s := squash(a.Alias); s != "" {
						e.aliases = append(e.aliases, s)
					}
				}
				for _, alt := range strings.Split(m.ModelNumber, "/") {
					if toks := fineTokens(alt); len(toks) > 0 {
						e.alts = append(e.alts, toks)
					}
				}
				ix.models = append(ix.models, e)
				for _, b := range m.Boards {
					ref := boardRef{board: b, model: e}
					base := squash(baseNumber(b.BoardNumber))
					ix.byBase[base] = append(ix.byBase[base], ref)
					for _, a := range b.Aliases {
						if s := squash(a.Alias); s != "" && s != base {
							ix.byAlias[s] = append(ix.byAlias[s], ref)
						}
					}
				}
			}
		}
	}
	return ix
}

// boardsByNumber finds reference rows for a board number or alias, whatever
// its spelling (case, hyphens, an Apple revision suffix).
func (ix *modelIndex) boardsByNumber(number string) (refs []boardRef, match string) {
	if refs := ix.byBase[squash(baseNumber(number))]; len(refs) > 0 {
		return refs, MatchBoardNumber
	}
	if refs := ix.byAlias[squash(number)]; len(refs) > 0 {
		return refs, MatchBoardAlias
	}
	return nil, ""
}

type modelHit struct {
	model *modelEntry
	match string
	score int
	alt   []string // the model-number words that matched (nil for an alias)
	// familyAgrees: the query names this model's family.
	familyAgrees bool
}

// namedBrands lists the reference brands the query names, by word or by hint.
func (ix *modelIndex) namedBrands(fine map[string]bool, hint string) map[string]bool {
	named := map[string]bool{}
	hintSquash := squash(hint)
	for name, toks := range ix.brands {
		if allIn(toks, fine) || (hintSquash != "" && squash(name) == hintSquash) {
			named[name] = true
		}
	}
	return named
}

// brandOf returns the reference brand a library manufacturer value names
// ("apple" → "Apple"), or "" when it is not a brand the database knows — a
// folder name, an ODM, nothing.
func (ix *modelIndex) brandOf(manufacturer string) string {
	m := squash(manufacturer)
	if m == "" {
		return ""
	}
	for name := range ix.brands {
		if squash(name) == m {
			return name
		}
	}
	return ""
}

// findModels matches free text against the reference models. Rules, strongest
// first: a model alias, the model number as one word, the model number as
// what is left once brand and family words are taken away, and finally every
// word of the model number present in the query. A model of another brand
// than the one the query names is never returned.
func (ix *modelIndex) findModels(q, brandHint string) []modelHit {
	fine := tokenSet(fineTokens(q))
	coarse := tokenSet(coarseTokens(q))
	whole := squash(q)
	if whole == "" {
		return nil
	}
	named := ix.namedBrands(fine, brandHint)

	var hits []modelHit
	for _, m := range ix.models {
		brandAgrees := named[m.brand]
		if len(named) > 0 && !brandAgrees {
			continue
		}
		familyAgrees := allIn(m.familyTokens, fine)
		best := modelHit{model: m}
		consider := func(match string, score int, alt []string) {
			if score > best.score {
				best.match, best.score, best.alt = match, score, alt
			}
		}

		for _, a := range m.aliases {
			if coarse[a] || a == whole {
				consider(MatchModelAlias, scoreModelAlias, nil)
			}
		}
		if m.numSquash != "" {
			switch {
			case m.numSquash == whole,
				strongIdentifier(m.numSquash) && coarse[m.numSquash],
				(brandAgrees || familyAgrees) && m.numSquash == restAfter(q, m.brandTokens, m.familyTokens):
				score := scoreModelNumber
				if brandAgrees {
					score += 5
				}
				consider(MatchModelNumber, score, fineTokens(m.number))
			}
		}
		for _, alt := range m.alts {
			if !allIn(alt, fine) {
				continue
			}
			weak := len(alt) == 1 && !strongIdentifier(alt[0])
			if weak && !brandAgrees && !familyAgrees {
				continue
			}
			score := scoreModelName
			if brandAgrees {
				score += 10
			}
			if familyAgrees {
				score += 10
			}
			if extra := 3 * (len(alt) - 1); extra > 10 {
				score += 10
			} else {
				score += extra
			}
			consider(MatchModelName, score, alt)
		}
		if best.score > 0 {
			best.familyAgrees = familyAgrees
			hits = append(hits, best)
		}
	}

	// "Inspiron 5490" is not the Latitude 5490: once the query names a family
	// of a brand, a model of that brand found by a number that cannot stand
	// alone has to be in that family. A code like E6410 stays, whatever
	// family the query puts it in — people misname families, not codes.
	familyNamed := map[string]bool{}
	for _, h := range hits {
		if h.familyAgrees {
			familyNamed[h.model.brand] = true
		}
	}
	inFamily := hits[:0]
	for _, h := range hits {
		if familyNamed[h.model.brand] && !h.familyAgrees && h.match != MatchModelAlias && !strongIdentifier(h.model.numSquash) {
			continue
		}
		inFamily = append(inFamily, h)
	}
	hits = inFamily

	// A model whose matched name is part of a longer matched name of the same
	// brand is the less specific reading: "T14" next to "T14 Gen 3".
	kept := hits[:0]
	for i, h := range hits {
		subsumed := false
		if h.match == MatchModelName {
			for j, o := range hits {
				if i == j || o.alt == nil || o.model.brand != h.model.brand {
					continue
				}
				if len(o.alt) > len(h.alt) && allIn(h.alt, tokenSet(o.alt)) {
					subsumed = true
					break
				}
			}
		}
		if !subsumed {
			kept = append(kept, h)
		}
	}
	hits = kept

	sort.SliceStable(hits, func(i, j int) bool {
		if hits[i].score != hits[j].score {
			return hits[i].score > hits[j].score
		}
		if hits[i].model.brand != hits[j].model.brand {
			return hits[i].model.brand < hits[j].model.brand
		}
		return hits[i].model.number < hits[j].model.number
	})
	return hits
}

// restAfter squashes what is left of q once the given word lists are removed:
// "Dell Vostro 3055" minus DELL and VOSTRO is "3055".
func restAfter(q string, drop ...[]string) string {
	skip := map[string]bool{}
	for _, list := range drop {
		for _, t := range list {
			skip[t] = true
		}
	}
	var b strings.Builder
	for _, t := range fineTokens(q) {
		if !skip[t] {
			b.WriteString(t)
		}
	}
	return b.String()
}
