package intel

import (
	"slices"
	"strings"

	"github.com/cslecours/ontherecord/internal/store"
)

// WatchlistRuleMatch groups all hits for a single WatchlistRule within one chunk.
type WatchlistRuleMatch struct {
	Rule store.WatchlistRule
	Hits []store.WatchlistHit
}

// EvaluateWatchlist checks all enabled watchlist rules against a chunk's segments.
// Rule terms automatically inherit configured SearchAlias expansions.
func EvaluateWatchlist(
	chunk store.AudioChunk,
	segments []store.TranscriptSegment,
	rules []store.WatchlistRule,
	aliases []store.SearchAlias,
) []WatchlistRuleMatch {
	if len(segments) == 0 || len(rules) == 0 {
		return nil
	}

	var results []WatchlistRuleMatch
	for _, rule := range rules {
		if !rule.Enabled || len(rule.Terms) == 0 {
			continue
		}
		if len(rule.StationIDs) > 0 && !slices.Contains(rule.StationIDs, chunk.StationID) {
			continue
		}

		// Expand each configured term with any matching SearchAlias variants.
		seenTerm := make(map[string]struct{}, len(rule.Terms)*2)
		var expandedTerms []string
		for _, rawTerm := range rule.Terms {
			variants, _ := ExpandQuery(rawTerm, aliases)
			for _, v := range variants {
				k := FoldLower(v)
				if _, dup := seenTerm[k]; dup {
					continue
				}
				seenTerm[k] = struct{}{}
				expandedTerms = append(expandedTerms, v)
			}
		}

		var ruleHits []store.WatchlistHit
		for _, seg := range segments {
			matchedTerm := ""
			for _, term := range expandedTerms {
				if ContainsTerm(seg.Text, term) {
					matchedTerm = term
					break
				}
			}
			if matchedTerm == "" {
				continue
			}
			ruleHits = append(ruleHits, store.WatchlistHit{
				RuleID:       rule.ID,
				RuleName:     rule.Name,
				MatchedTerm:  matchedTerm,
				ChunkID:      chunk.ID,
				SegmentID:    seg.ID,
				StationID:    chunk.StationID,
				ShowID:       chunk.ShowID,
				ShowName:     chunk.ShowName,
				StartedAtUTC: seg.StartedAtUTC.UTC(),
				EndedAtUTC:   seg.EndedAtUTC.UTC(),
				Snippet:      strings.TrimSpace(seg.Text),
			})
		}

		if len(ruleHits) > 0 {
			results = append(results, WatchlistRuleMatch{
				Rule: rule,
				Hits: ruleHits,
			})
		}
	}
	return results
}
