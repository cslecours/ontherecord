package store

import (
	"errors"
	"html"
	"strings"
	"unicode"

	"golang.org/x/text/runes"
	"golang.org/x/text/transform"
	"golang.org/x/text/unicode/norm"
)

// ErrNotFound is returned when a requested record does not exist.
var ErrNotFound = errors.New("not found")

func normalizeGlossary(terms []string) []string {
	seen := make(map[string]struct{}, len(terms))
	var out []string
	for _, raw := range terms {
		t := strings.TrimSpace(raw)
		if t == "" {
			continue
		}
		if _, ok := seen[t]; ok {
			continue
		}
		seen[t] = struct{}{}
		out = append(out, t)
	}
	return out
}

func foldAccentsLower(s string) string {
	t := transform.Chain(norm.NFD, runes.Remove(runes.In(unicode.Mn)), norm.NFC)
	res, _, err := transform.String(t, s)
	if err != nil {
		return strings.ToLower(s)
	}
	return strings.ToLower(res)
}

func highlightMatch(text string, foldedTokens []string) string {
	words := strings.Fields(text)
	for i, w := range words {
		fw := foldAccentsLower(w)
		matched := false
		for _, tok := range foldedTokens {
			if tok != "" && strings.Contains(fw, tok) {
				matched = true
				break
			}
		}
		if matched {
			words[i] = "<mark>" + html.EscapeString(w) + "</mark>"
		} else {
			words[i] = html.EscapeString(w)
		}
	}
	return strings.Join(words, " ")
}
