package store

import (
	"crypto/rand"
	"encoding/hex"
	"errors"
	"html"
	"math"
	"strconv"
	"strings"
	"time"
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

// NormalizeTags trims, deduplicates (case/accent-insensitively), and caps clip tags.
func NormalizeTags(tags []string) []string {
	seen := make(map[string]struct{}, len(tags))
	out := make([]string, 0, len(tags))
	for _, raw := range tags {
		t := strings.TrimSpace(raw)
		if t == "" {
			continue
		}
		key := foldAccentsLower(t)
		if _, dup := seen[key]; dup {
			continue
		}
		seen[key] = struct{}{}
		out = append(out, t)
		if len(out) >= 24 {
			break
		}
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

func collectSearchVariants(primary string, expanded []string) []string {
	seen := make(map[string]struct{}, 1+len(expanded))
	var out []string
	add := func(raw string) {
		trimmed := strings.TrimSpace(raw)
		if trimmed == "" {
			return
		}
		key := foldAccentsLower(trimmed)
		if _, ok := seen[key]; ok {
			return
		}
		seen[key] = struct{}{}
		out = append(out, trimmed)
	}
	add(primary)
	for _, v := range expanded {
		add(v)
	}
	return out
}

func collectHighlightTokens(variants []string) []string {
	seen := make(map[string]struct{})
	var tokens []string
	for _, v := range variants {
		for _, tok := range strings.Fields(foldAccentsLower(v)) {
			if tok == "" {
				continue
			}
			if len(variants) > 1 && len([]rune(tok)) < 2 {
				continue
			}
			if _, ok := seen[tok]; ok {
				continue
			}
			seen[tok] = struct{}{}
			tokens = append(tokens, tok)
		}
	}
	return tokens
}

// NormalizeSearchAliases trims, validates, and deduplicates search alias rules.
func NormalizeSearchAliases(in []SearchAlias) []SearchAlias {
	seenCanonical := make(map[string]struct{}, len(in))
	var out []SearchAlias
	for _, item := range in {
		canonical := strings.TrimSpace(item.Canonical)
		if canonical == "" {
			continue
		}
		ckey := foldAccentsLower(canonical)
		if _, dup := seenCanonical[ckey]; dup {
			continue
		}
		seenCanonical[ckey] = struct{}{}

		et := strings.ToUpper(strings.TrimSpace(item.EntityType))
		if et != "PERSON" && et != "ORG" {
			et = ""
		}

		seenAlias := map[string]struct{}{ckey: {}}
		var aliases []string
		for _, raw := range item.Aliases {
			a := strings.TrimSpace(raw)
			if a == "" {
				continue
			}
			akey := foldAccentsLower(a)
			if _, dup := seenAlias[akey]; dup {
				continue
			}
			seenAlias[akey] = struct{}{}
			aliases = append(aliases, a)
		}
		out = append(out, SearchAlias{
			Canonical:  canonical,
			EntityType: et,
			Aliases:    aliases,
		})
	}
	return out
}

// NormalizeWatchlistRules trims, defaults, and deduplicates watchlist rules.
func NormalizeWatchlistRules(in []WatchlistRule) []WatchlistRule {
	seenIDs := make(map[string]struct{}, len(in))
	var out []WatchlistRule
	for i, r := range in {
		name := strings.TrimSpace(r.Name)
		terms := normalizeGlossary(r.Terms)
		if name == "" && len(terms) > 0 {
			name = terms[0]
		}
		if name == "" || len(terms) == 0 {
			continue
		}
		id := slugifyRuleID(r.ID)
		if id == "" {
			id = slugifyRuleID(name)
		}
		if id == "" {
			id = "rule"
		}
		baseID := id
		for suffix := 2; ; suffix++ {
			if _, dup := seenIDs[id]; !dup {
				break
			}
			id = baseID + "-" + string(rune('0'+(i%10)))
			if _, dup := seenIDs[id]; dup {
				id = baseID + "-" + itoaSimple(suffix)
			}
		}
		seenIDs[id] = struct{}{}

		cooldown := r.CooldownMinutes
		if cooldown <= 0 {
			cooldown = 30
		}
		if cooldown > 1440 {
			cooldown = 1440
		}
		out = append(out, WatchlistRule{
			ID:              id,
			Name:            name,
			Terms:           terms,
			StationIDs:      normalizeGlossary(r.StationIDs),
			Enabled:         r.Enabled,
			EmailEnabled:    r.EmailEnabled,
			CooldownMinutes: cooldown,
		})
	}
	return out
}

func slugifyRuleID(raw string) string {
	s := foldAccentsLower(strings.TrimSpace(raw))
	var b strings.Builder
	lastDash := false
	for _, r := range s {
		if (r >= 'a' && r <= 'z') || (r >= '0' && r <= '9') {
			b.WriteRune(r)
			lastDash = false
		} else if !lastDash && b.Len() > 0 {
			b.WriteByte('-')
			lastDash = true
		}
	}
	return strings.Trim(b.String(), "-")
}

func itoaSimple(n int) string {
	if n == 0 {
		return "0"
	}
	var buf [20]byte
	i := len(buf)
	for n > 0 {
		i--
		buf[i] = byte('0' + n%10)
		n /= 10
	}
	return string(buf[i:])
}

func formatInt64(n int64) string {
	return strconv.FormatInt(n, 10)
}

func newSpeakerID() string {
	var buf [8]byte
	_, _ = rand.Read(buf[:])
	return "spk_" + hex.EncodeToString(buf[:])
}

func normalizeEmbedding(v []float32) []float32 {
	if len(v) == 0 {
		return nil
	}
	var sum float64
	for _, x := range v {
		sum += float64(x) * float64(x)
	}
	norm := math.Sqrt(sum)
	if norm == 0 || math.IsNaN(norm) || math.IsInf(norm, 0) {
		return nil
	}
	out := make([]float32, len(v))
	for i, x := range v {
		out[i] = float32(float64(x) / norm)
	}
	return out
}

func parseVectorText(raw string) []float32 {
	s := strings.TrimSpace(raw)
	s = strings.TrimPrefix(s, "[")
	s = strings.TrimSuffix(s, "]")
	if s == "" {
		return nil
	}
	parts := strings.Split(s, ",")
	out := make([]float32, 0, len(parts))
	for _, p := range parts {
		f, err := strconv.ParseFloat(strings.TrimSpace(p), 32)
		if err != nil {
			return nil
		}
		out = append(out, float32(f))
	}
	return out
}

func weightedAverageEmbeddings(vecs [][]float32, weights []float64) []float32 {
	if len(vecs) == 0 {
		return nil
	}
	dim := len(vecs[0])
	if dim == 0 {
		return nil
	}
	acc := make([]float64, dim)
	var totalW float64
	for i, v := range vecs {
		if len(v) != dim {
			continue
		}
		w := 1.0
		if i < len(weights) && weights[i] > 0 {
			w = weights[i]
		}
		totalW += w
		for j, x := range v {
			acc[j] += float64(x) * w
		}
	}
	if totalW == 0 {
		return nil
	}
	out := make([]float32, dim)
	for j, x := range acc {
		out[j] = float32(x / totalW)
	}
	return normalizeEmbedding(out)
}

const episodeGapThreshold = 20 * time.Minute

func truncatePreviewText(parts []string, maxChars int) string {
	if maxChars <= 0 {
		maxChars = 220
	}
	var b strings.Builder
	for _, raw := range parts {
		t := strings.Join(strings.Fields(raw), " ")
		if t == "" {
			continue
		}
		if b.Len() > 0 {
			b.WriteByte(' ')
		}
		b.WriteString(t)
		if len([]rune(b.String())) >= maxChars {
			break
		}
	}
	runes := []rune(b.String())
	if len(runes) <= maxChars {
		return string(runes)
	}
	cut := runes[:maxChars]
	// Trim back to last space so we don't slice mid-word.
	for i := len(cut) - 1; i > maxChars/2; i-- {
		if unicode.IsSpace(cut[i]) {
			cut = cut[:i]
			break
		}
	}
	return strings.TrimRight(string(cut), " ,;:-") + "…"
}
