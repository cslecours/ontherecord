package intel

import (
	"math"
	"slices"
	"sort"
	"strings"

	"github.com/cslecours/ontherecord/internal/store"
)

// WatchlistRuleMatch groups all hits for a single WatchlistRule within one chunk.
type WatchlistRuleMatch struct {
	Rule store.WatchlistRule
	Hits []store.WatchlistHit
}

// EvaluateWatchlist checks all enabled keyword/alias watchlist rules against a chunk's segments.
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
				MatchKind:    "term",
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

// EvaluateSpeakerWatchlist checks enabled speaker-aware watchlist rules against a chunk's
// diarized transcript segments. Produces at most one representative hit per matched speaker
// per chunk when total matched speech meets minSpeechSec (default 2.0s).
func EvaluateSpeakerWatchlist(
	chunk store.AudioChunk,
	segments []store.TranscriptSegment,
	rules []store.WatchlistRule,
	minSpeechSec float64,
) []WatchlistRuleMatch {
	if len(segments) == 0 || len(rules) == 0 {
		return nil
	}
	if minSpeechSec <= 0 {
		minSpeechSec = 2.0
	}

	type speakerBucket struct {
		totalSec float64
		best     store.TranscriptSegment
		bestDur  float64
		hasBest  bool
	}
	bySpeaker := make(map[string]*speakerBucket)
	for _, seg := range segments {
		sid := strings.TrimSpace(seg.SpeakerID)
		if sid == "" {
			continue
		}
		dur := seg.EndedAtUTC.Sub(seg.StartedAtUTC).Seconds()
		if dur < 0 {
			dur = 0
		}
		b, ok := bySpeaker[sid]
		if !ok {
			b = &speakerBucket{}
			bySpeaker[sid] = b
		}
		b.totalSec += dur
		if !b.hasBest || isBetterSpeakerSample(seg, dur, b.best, b.bestDur) {
			b.best = seg
			b.bestDur = dur
			b.hasBest = true
		}
	}
	if len(bySpeaker) == 0 {
		return nil
	}

	var results []WatchlistRuleMatch
	for _, rule := range rules {
		if !rule.Enabled || len(rule.SpeakerIDs) == 0 {
			continue
		}
		if len(rule.StationIDs) > 0 && !slices.Contains(rule.StationIDs, chunk.StationID) {
			continue
		}
		var ruleHits []store.WatchlistHit
		for _, wantID := range rule.SpeakerIDs {
			b, ok := bySpeaker[strings.TrimSpace(wantID)]
			if !ok || !b.hasBest || b.totalSec < minSpeechSec {
				continue
			}
			seg := b.best
			label := strings.TrimSpace(seg.SpeakerName)
			if label == "" {
				label = seg.SpeakerID
			}
			ruleHits = append(ruleHits, store.WatchlistHit{
				RuleID:       rule.ID,
				RuleName:     rule.Name,
				MatchKind:    "speaker",
				MatchScore:   math.Round(seg.SpeakerConfidence*1000) / 1000,
				SpeakerID:    seg.SpeakerID,
				MatchedTerm:  label,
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
			sort.Slice(ruleHits, func(i, j int) bool {
				return ruleHits[i].StartedAtUTC.Before(ruleHits[j].StartedAtUTC)
			})
			results = append(results, WatchlistRuleMatch{
				Rule: rule,
				Hits: ruleHits,
			})
		}
	}
	return results
}

func isBetterSpeakerSample(cand store.TranscriptSegment, candDur float64, cur store.TranscriptSegment, curDur float64) bool {
	candClear := candDur >= 2.5 && len(strings.TrimSpace(cand.Text)) >= 20
	curClear := curDur >= 2.5 && len(strings.TrimSpace(cur.Text)) >= 20
	if candClear != curClear {
		return candClear
	}
	if math.Abs(cand.SpeakerConfidence-cur.SpeakerConfidence) >= 0.05 {
		return cand.SpeakerConfidence > cur.SpeakerConfidence
	}
	if math.Abs(candDur-curDur) >= 1.5 {
		return candDur > curDur
	}
	return len(strings.TrimSpace(cand.Text)) > len(strings.TrimSpace(cur.Text))
}

// EvaluateSemanticWatchlist compares newly embedded chunk windows against enabled rules
// carrying a SemanticEmbedding and keeps up to 3 non-overlapping top hits per rule.
func EvaluateSemanticWatchlist(
	chunk store.AudioChunk,
	windows []store.TranscriptWindow,
	rules []store.WatchlistRule,
) []WatchlistRuleMatch {
	if len(windows) == 0 || len(rules) == 0 {
		return nil
	}

	type scoredWin struct {
		win store.TranscriptWindow
		sim float64
	}

	var results []WatchlistRuleMatch
	for _, rule := range rules {
		if !rule.Enabled || strings.TrimSpace(rule.SemanticQuery) == "" || len(rule.SemanticEmbedding) == 0 {
			continue
		}
		if len(rule.StationIDs) > 0 && !slices.Contains(rule.StationIDs, chunk.StationID) {
			continue
		}
		threshold := rule.SemanticThreshold
		if threshold <= 0 {
			threshold = 0.62
		}

		ruleModel := strings.TrimSpace(rule.SemanticModel)
		var candidates []scoredWin
		for _, w := range windows {
			if len(w.Embedding) != len(rule.SemanticEmbedding) {
				continue
			}
			winModel := strings.TrimSpace(w.EmbeddingModel)
			if ruleModel != "" && winModel != "" && !strings.EqualFold(ruleModel, winModel) {
				continue
			}
			sim := cosineSim(w.Embedding, rule.SemanticEmbedding)
			if sim >= threshold {
				candidates = append(candidates, scoredWin{win: w, sim: sim})
			}
		}
		if len(candidates) == 0 {
			continue
		}

		sort.Slice(candidates, func(i, j int) bool {
			if candidates[i].sim != candidates[j].sim {
				return candidates[i].sim > candidates[j].sim
			}
			return candidates[i].win.StartedAtUTC.Before(candidates[j].win.StartedAtUTC)
		})

		const maxHitsPerRulePerChunk = 3
		var chosen []scoredWin
		for _, cand := range candidates {
			overlaps := false
			for _, kept := range chosen {
				if cand.win.StartedAtUTC.Before(kept.win.EndedAtUTC) && cand.win.EndedAtUTC.After(kept.win.StartedAtUTC) {
					overlaps = true
					break
				}
			}
			if overlaps {
				continue
			}
			chosen = append(chosen, cand)
			if len(chosen) >= maxHitsPerRulePerChunk {
				break
			}
		}

		sort.Slice(chosen, func(i, j int) bool {
			return chosen[i].win.StartedAtUTC.Before(chosen[j].win.StartedAtUTC)
		})

		ruleHits := make([]store.WatchlistHit, 0, len(chosen))
		for _, c := range chosen {
			ruleHits = append(ruleHits, store.WatchlistHit{
				RuleID:       rule.ID,
				RuleName:     rule.Name,
				MatchKind:    "semantic",
				MatchScore:   math.Round(c.sim*1000) / 1000,
				MatchedTerm:  strings.TrimSpace(rule.SemanticQuery),
				ChunkID:      chunk.ID,
				SegmentID:    c.win.FirstSegmentID,
				StationID:    chunk.StationID,
				ShowID:       chunk.ShowID,
				ShowName:     chunk.ShowName,
				StartedAtUTC: c.win.StartedAtUTC.UTC(),
				EndedAtUTC:   c.win.EndedAtUTC.UTC(),
				Snippet:      strings.TrimSpace(c.win.Text),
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

func cosineSim(a, b []float32) float64 {
	if len(a) == 0 || len(a) != len(b) {
		return 0
	}
	var dot, normA, normB float64
	for i := range a {
		fa, fb := float64(a[i]), float64(b[i])
		dot += fa * fb
		normA += fa * fa
		normB += fb * fb
	}
	if normA == 0 || normB == 0 {
		return 0
	}
	sim := dot / (math.Sqrt(normA) * math.Sqrt(normB))
	if sim < 0 {
		return 0
	}
	if sim > 1 {
		return 1
	}
	return sim
}
