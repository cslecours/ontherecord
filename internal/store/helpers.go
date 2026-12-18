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
		speakerIDs := cleanSpeakerIDs(r.SpeakerIDs)
		semQuery := strings.TrimSpace(r.SemanticQuery)

		if name == "" {
			switch {
			case len(terms) > 0:
				name = terms[0]
			case semQuery != "":
				name = truncatePreviewText([]string{semQuery}, 48)
			case len(speakerIDs) > 0:
				name = "Speaker Watch"
			}
		}
		if name == "" || (len(terms) == 0 && len(speakerIDs) == 0 && semQuery == "") {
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

		semThreshold := r.SemanticThreshold
		if semQuery != "" {
			if semThreshold <= 0 {
				semThreshold = 0.62
			}
			if semThreshold < 0.30 {
				semThreshold = 0.30
			}
			if semThreshold > 0.95 {
				semThreshold = 0.95
			}
			semThreshold = math.Round(semThreshold*100) / 100
		} else {
			semThreshold = 0
		}

		var semModel string
		var semEmb []float32
		if semQuery != "" {
			semModel = strings.TrimSpace(r.SemanticModel)
			if len(r.SemanticEmbedding) > 0 {
				semEmb = append([]float32(nil), r.SemanticEmbedding...)
			}
		}

		out = append(out, WatchlistRule{
			ID:                id,
			Name:              name,
			Terms:             terms,
			SpeakerIDs:        speakerIDs,
			SemanticQuery:     semQuery,
			SemanticThreshold: semThreshold,
			SemanticModel:     semModel,
			SemanticEmbedding: semEmb,
			StationIDs:        normalizeGlossary(r.StationIDs),
			Enabled:           r.Enabled,
			EmailEnabled:      r.EmailEnabled,
			CooldownMinutes:   cooldown,
		})
	}
	return out
}

func normalizeMatchKind(raw string) string {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "speaker":
		return "speaker"
	case "semantic":
		return "semantic"
	default:
		return "term"
	}
}

func rewriteSpeakerIDsOnMerge(ids []string, sourceID, targetID string) ([]string, bool) {
	if len(ids) == 0 {
		return []string{}, false
	}
	changed := false
	replaced := make([]string, 0, len(ids))
	for _, id := range ids {
		trimmed := strings.TrimSpace(id)
		if trimmed == sourceID {
			replaced = append(replaced, targetID)
			changed = true
		} else if trimmed != "" {
			replaced = append(replaced, trimmed)
		}
	}
	if !changed {
		return ids, false
	}
	cleaned := cleanSpeakerIDs(replaced)
	if cleaned == nil {
		cleaned = []string{}
	}
	return cleaned, true
}

func removeSpeakerIDs(ids []string, drop map[string]struct{}) ([]string, bool) {
	if len(ids) == 0 || len(drop) == 0 {
		return ids, false
	}
	changed := false
	out := make([]string, 0, len(ids))
	for _, id := range ids {
		trimmed := strings.TrimSpace(id)
		if _, rm := drop[trimmed]; rm {
			changed = true
			continue
		}
		if trimmed != "" {
			out = append(out, trimmed)
		}
	}
	if !changed {
		return ids, false
	}
	return out, true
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

// EntityLinkDisabled is the sentinel value stored in speakers.linked_entity_norm
// to explicitly opt a speaker out of automatic mention matching.
const EntityLinkDisabled = "-"

// IsEntityLinkDisabled reports whether a speaker's linked_entity_norm explicitly disables mention linking.
func IsEntityLinkDisabled(raw string) bool {
	s := strings.NewReplacer("–", "-", "—", "-").Replace(strings.TrimSpace(raw))
	return s == EntityLinkDisabled
}

// NormalizeEntityLink canonicalizes a speaker display name or explicit entity link
// to match transcript_entities.entity_norm (accent-folded, lowercased, single-spaced).
// A lone "-" is preserved as EntityLinkDisabled so operators can explicitly disable auto-matching.
func NormalizeEntityLink(raw string) string {
	s := strings.NewReplacer("’", "'", "‘", "'", "–", "-", "—", "-").Replace(strings.TrimSpace(raw))
	if s == "" {
		return ""
	}
	if s == EntityLinkDisabled {
		return EntityLinkDisabled
	}
	return strings.Join(strings.Fields(foldAccentsLower(s)), " ")
}

// ResolveSpeakerEntityNorms returns the ordered canonical entity_norm keys associated
// with a speaker (explicit linked_entity_norm if set, otherwise normalized display_name,
// plus bidirectional alias canonicals & variants when the speaker matches a configured alias).
// Returns nil when linked_entity_norm is set to EntityLinkDisabled.
func ResolveSpeakerEntityNorms(sp Speaker, aliases []SearchAlias) []string {
	if IsEntityLinkDisabled(sp.LinkedEntityNorm) {
		return nil
	}
	primary := NormalizeEntityLink(sp.LinkedEntityNorm)
	if primary == "" {
		primary = NormalizeEntityLink(sp.DisplayName)
	}
	if primary == "" || primary == EntityLinkDisabled {
		return nil
	}
	out := []string{primary}
	seen := map[string]struct{}{primary: {}}
	addNorm := func(n string) {
		if n == "" || n == EntityLinkDisabled {
			return
		}
		if _, ok := seen[n]; ok {
			return
		}
		seen[n] = struct{}{}
		out = append(out, n)
	}
	for _, a := range aliases {
		canon := NormalizeEntityLink(a.Canonical)
		if canon == "" || canon == EntityLinkDisabled {
			continue
		}
		matched := canon == primary
		if !matched {
			for _, al := range a.Aliases {
				if NormalizeEntityLink(al) == primary {
					matched = true
					break
				}
			}
		}
		if matched {
			addNorm(canon)
			for _, al := range a.Aliases {
				addNorm(NormalizeEntityLink(al))
			}
		}
	}
	return out
}

func speakerOutranksForEntity(cand, existing Speaker) bool {
	cExplicit := NormalizeEntityLink(cand.LinkedEntityNorm) != "" && !IsEntityLinkDisabled(cand.LinkedEntityNorm)
	eExplicit := NormalizeEntityLink(existing.LinkedEntityNorm) != "" && !IsEntityLinkDisabled(existing.LinkedEntityNorm)
	if cExplicit != eExplicit {
		return cExplicit
	}
	if cand.Verified != existing.Verified {
		return cand.Verified
	}
	if cand.TotalSpeechSec != existing.TotalSpeechSec {
		return cand.TotalSpeechSec > existing.TotalSpeechSec
	}
	return cand.SeqNum < existing.SeqNum
}

func buildEntitySpeakerIndex(speakers []Speaker, aliases []SearchAlias) map[string]Speaker {
	idx := make(map[string]Speaker)
	for _, sp := range speakers {
		if sp.Label == "" {
			sp.Label = FormatSpeakerLabel(sp.DisplayName, sp.SeqNum)
		}
		for _, normKey := range ResolveSpeakerEntityNorms(sp, aliases) {
			if cur, ok := idx[normKey]; !ok || speakerOutranksForEntity(sp, cur) {
				idx[normKey] = sp
			}
		}
	}
	return idx
}

// sampleUniformByStation downsamples a chronologically ordered slice to at most limit items
// while preserving proportional representation for every station across the full time range
// (so later hours/days are never truncated).
func sampleUniformByStation[T any](items []T, limit int, stationOf func(T) string) []T {
	total := len(items)
	if limit <= 0 || total <= limit {
		return items
	}
	totals := make(map[string]int)
	for _, it := range items {
		totals[stationOf(it)]++
	}
	quotas := make(map[string]int, len(totals))
	for st, stTotal := range totals {
		q := int((int64(stTotal) * int64(limit)) / int64(total))
		if q < 1 {
			q = 1
		}
		if q > stTotal {
			q = stTotal
		}
		quotas[st] = q
	}
	seen := make(map[string]int, len(totals))
	out := make([]T, 0, limit)
	for _, it := range items {
		if len(out) >= limit {
			break
		}
		st := stationOf(it)
		idx := seen[st]
		seen[st] = idx + 1
		stTotal := totals[st]
		stLimit := quotas[st]
		if stLimit >= stTotal || idx == 0 ||
			(int64(idx)*int64(stLimit))/int64(stTotal) > (int64(idx-1)*int64(stLimit))/int64(stTotal) {
			out = append(out, it)
		}
	}
	return out
}
