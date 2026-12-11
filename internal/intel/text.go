package intel

import (
	"strings"
	"unicode"
	"unicode/utf8"

	"golang.org/x/text/runes"
	"golang.org/x/text/transform"
	"golang.org/x/text/unicode/norm"
)

// FoldLower strips diacritics, normalizes typographic apostrophes/dashes,
// and lowercases s for accent-insensitive comparison.
func FoldLower(s string) string {
	s = strings.NewReplacer("’", "'", "‘", "'", "–", "-", "—", "-").Replace(s)
	t := transform.Chain(norm.NFD, runes.Remove(runes.In(unicode.Mn)), norm.NFC)
	res, _, err := transform.String(t, s)
	if err != nil {
		return strings.ToLower(s)
	}
	return strings.ToLower(res)
}

func isWordRune(r rune) bool {
	return unicode.IsLetter(r) || unicode.IsDigit(r)
}

func isShortUppercaseAcronym(term string) bool {
	letters := 0
	for _, r := range term {
		if unicode.IsLetter(r) {
			if !unicode.IsUpper(r) {
				return false
			}
			letters++
		} else if !unicode.IsDigit(r) {
			return false
		}
	}
	return letters > 0 && letters <= 2
}

// isLeftBoundary checks whether byte index idx in s is a valid start boundary
// for a word/phrase, including French elisions such as l'Hydro-Québec or d'Ottawa.
func isLeftBoundary(s string, idx int) bool {
	if idx <= 0 {
		return true
	}
	r, _ := utf8.DecodeLastRuneInString(s[:idx])
	if !isWordRune(r) {
		return true
	}
	return false
}

// isRightBoundary checks whether byte index idx in s is a valid end boundary.
func isRightBoundary(s string, idx int) bool {
	if idx >= len(s) {
		return true
	}
	r, _ := utf8.DecodeRuneInString(s[idx:])
	return !isWordRune(r)
}

// FindTermSpan finds the first word-bounded occurrence of term in text and
// returns its approximate byte span in text (exact for ASCII/NFC spans).
// Short all-caps acronyms (<= 2 letters, e.g. "PQ", "HQ", "SQ") require exact
// uppercase matching on word boundaries to avoid false positives.
func FindTermSpan(text, term string) (int, int, bool) {
	term = strings.TrimSpace(term)
	if term == "" || strings.TrimSpace(text) == "" {
		return 0, 0, false
	}

	if isShortUppercaseAcronym(term) {
		normText := strings.NewReplacer("’", "'", "‘", "'").Replace(text)
		offset := 0
		for offset <= len(normText)-len(term) {
			idx := strings.Index(normText[offset:], term)
			if idx < 0 {
				return 0, 0, false
			}
			start := offset + idx
			end := start + len(term)
			if isLeftBoundary(normText, start) && isRightBoundary(normText, end) {
				return start, end, true
			}
			offset = start + 1
		}
		return 0, 0, false
	}

	foldedTerm := FoldLower(term)
	if foldedTerm == "" {
		return 0, 0, false
	}

	// Build a folded string with a rune-to-byte map back to original text.
	foldedText, byteStarts, byteEnds := foldWithByteMap(text)
	offset := 0
	for offset <= len(foldedText)-len(foldedTerm) {
		idx := strings.Index(foldedText[offset:], foldedTerm)
		if idx < 0 {
			return 0, 0, false
		}
		fStart := offset + idx
		fEnd := fStart + len(foldedTerm)
		if isLeftBoundary(foldedText, fStart) && isRightBoundary(foldedText, fEnd) {
			origStart := mapFoldedPos(fStart, byteStarts, len(text))
			origEnd := mapFoldedEnd(fEnd, byteEnds, len(text))
			return origStart, origEnd, true
		}
		offset = fStart + 1
	}
	return 0, 0, false
}

// ContainsTerm reports whether term appears in text on valid word boundaries.
func ContainsTerm(text, term string) bool {
	_, _, ok := FindTermSpan(text, term)
	return ok
}

// foldWithByteMap folds text rune-by-rune while recording the original byte start/end
// for every byte position of the folded string.
func foldWithByteMap(text string) (string, []int, []int) {
	var b strings.Builder
	b.Grow(len(text))
	starts := make([]int, 0, len(text))
	ends := make([]int, 0, len(text))

	for i, r := range text {
		rLen := utf8.RuneLen(r)
		folded := FoldLower(string(r))
		if folded == "" {
			continue
		}
		for k := 0; k < len(folded); k++ {
			b.WriteByte(folded[k])
			starts = append(starts, i)
			ends = append(ends, i+rLen)
		}
	}
	return b.String(), starts, ends
}

func mapFoldedPos(fIdx int, starts []int, fallback int) int {
	if fIdx >= 0 && fIdx < len(starts) {
		return starts[fIdx]
	}
	return fallback
}

func mapFoldedEnd(fEnd int, ends []int, fallback int) int {
	if fEnd > 0 && fEnd-1 < len(ends) {
		return ends[fEnd-1]
	}
	return fallback
}
