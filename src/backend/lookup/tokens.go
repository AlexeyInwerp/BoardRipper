package lookup

import (
	"regexp"
	"strings"
)

// squash upper-cases s and keeps only letters and digits, so "NM-D711",
// "nmd711" and "NM D711" compare equal.
func squash(s string) string {
	var b strings.Builder
	b.Grow(len(s))
	for _, r := range strings.ToUpper(s) {
		if (r >= 'A' && r <= 'Z') || (r >= '0' && r <= '9') {
			b.WriteRune(r)
		}
	}
	return b.String()
}

// fineTokens splits s on everything that is not a letter or digit:
// "Legion 5 Pro-16ITH6H" → LEGION, 5, PRO, 16ITH6H.
func fineTokens(s string) []string {
	return strings.FieldsFunc(strings.ToUpper(s), func(r rune) bool {
		return !((r >= 'A' && r <= 'Z') || (r >= '0' && r <= '9'))
	})
}

// coarseTokens splits s on whitespace only and squashes each piece, so an
// identifier written with its own punctuation stays one token:
// "Apple MacBookPro17,1" → APPLE, MACBOOKPRO171.
func coarseTokens(s string) []string {
	fields := strings.Fields(s)
	out := make([]string, 0, len(fields))
	for _, f := range fields {
		if t := squash(f); t != "" {
			out = append(out, t)
		}
	}
	return out
}

// nameWords splits a file name into the words a person sees in it — on
// spaces, underscores, dots, commas and brackets — and squashes each, so a
// hyphenated code stays one word: "MS-7B79 rev1.0" → MS7B79, REV1, 0.
func nameWords(s string) []string {
	fields := strings.FieldsFunc(s, func(r rune) bool {
		switch r {
		case ' ', '\t', '_', '.', ',', '(', ')', '[', ']', '+', '&':
			return true
		}
		return false
	})
	out := make([]string, 0, len(fields))
	for _, f := range fields {
		if t := squash(f); t != "" {
			out = append(out, t)
		}
	}
	return out
}

func tokenSet(tokens []string) map[string]bool {
	set := make(map[string]bool, len(tokens))
	for _, t := range tokens {
		set[t] = true
	}
	return set
}

func allIn(tokens []string, set map[string]bool) bool {
	if len(tokens) == 0 {
		return false
	}
	for _, t := range tokens {
		if !set[t] {
			return false
		}
	}
	return true
}

func isDigit(c byte) bool  { return c >= '0' && c <= '9' }
func isLetter(c byte) bool { return c >= 'A' && c <= 'Z' }

func hasLetter(s string) bool {
	for i := 0; i < len(s); i++ {
		if isLetter(s[i]) {
			return true
		}
	}
	return false
}

func hasDigit(s string) bool {
	for i := 0; i < len(s); i++ {
		if isDigit(s[i]) {
			return true
		}
	}
	return false
}

// strongIdentifier reports whether a squashed token can stand for a model on
// its own: letters and digits together and at least four characters (A2338,
// T430S, E6410, FA506IH). "5490", "G42" or "15" need the brand or family
// beside them.
func strongIdentifier(s string) bool {
	return len(s) >= 4 && hasLetter(s) && hasDigit(s)
}

// appleRevisionRe matches an Apple board number with a revision suffix:
// 820-02016-A, 820-02020-08, 820-3302-A.
var appleRevisionRe = regexp.MustCompile(`^(820-\d{4,5})-[A-Z0-9]+$`)

// baseNumber strips an Apple revision suffix; every other number is its own
// base. Revisions of one board are one entry in a lookup result.
func baseNumber(number string) string {
	up := strings.ToUpper(strings.TrimSpace(number))
	if m := appleRevisionRe.FindStringSubmatch(up); m != nil {
		return m[1]
	}
	return up
}

// containsBounded reports whether the upper-cased haystack holds tok such
// that a number is a whole number ("13" is not found in "820-01300") and a
// one-character token stands alone ("X" is not found in "XS").
func containsBounded(hay, tok string) bool {
	if tok == "" {
		return false
	}
	single := len(tok) == 1
	for from := 0; from <= len(hay)-len(tok); {
		i := strings.Index(hay[from:], tok)
		if i < 0 {
			return false
		}
		i += from
		end := i + len(tok)
		ok := true
		if i > 0 {
			p := hay[i-1]
			if isDigit(tok[0]) && isDigit(p) {
				ok = false
			}
			if single && (isDigit(p) || isLetter(p)) {
				ok = false
			}
		}
		if ok && end < len(hay) {
			n := hay[end]
			if isDigit(tok[len(tok)-1]) && isDigit(n) {
				ok = false
			}
			if single && (isDigit(n) || isLetter(n)) {
				ok = false
			}
		}
		if ok {
			return true
		}
		from = i + 1
	}
	return false
}
