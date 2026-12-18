package web

import (
	"context"
	"encoding/json"
	"net/http"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/cslecours/ontherecord/internal/store"
)

func (s *Server) semanticAvailable(ctx context.Context) bool {
	return s.embedder != nil && s.embedder.Enabled() && s.store.HasVectorSupport(ctx)
}

func (s *Server) handleAPIEmbeddingStatus(w http.ResponseWriter, r *http.Request) {
	status := s.embedder.Status(r.Context())
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(status)
}

type relatedResponse struct {
	Station           string              `json:"station"`
	AtUTC             time.Time           `json:"at_utc"`
	Timezone          string              `json:"timezone"`
	SemanticAvailable bool                `json:"semantic_available"`
	Model             string              `json:"model,omitempty"`
	Related           []store.SemanticHit `json:"related"`
}

func (s *Server) handleAPIRelated(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	stationID := strings.TrimSpace(q.Get("station"))
	if stationID == "" {
		http.Error(w, "station is required", http.StatusBadRequest)
		return
	}
	atRaw := strings.TrimSpace(q.Get("at"))
	if atRaw == "" {
		http.Error(w, "at (RFC3339 timestamp) is required", http.StatusBadRequest)
		return
	}
	atUTC, err := time.Parse(time.RFC3339, atRaw)
	if err != nil {
		if atUTC2, err2 := time.Parse(time.RFC3339Nano, atRaw); err2 == nil {
			atUTC = atUTC2
		} else {
			http.Error(w, "invalid at timestamp (expected RFC3339)", http.StatusBadRequest)
			return
		}
	}

	limit := 8
	if raw := strings.TrimSpace(q.Get("limit")); raw != "" {
		if n, err := strconv.Atoi(raw); err == nil && n > 0 && n <= 25 {
			limit = n
		}
	}
	excludeSameStation := strings.EqualFold(strings.TrimSpace(q.Get("exclude_same_station")), "true")
	minSim := 0.35
	if raw := strings.TrimSpace(q.Get("min_similarity")); raw != "" {
		if f, err := strconv.ParseFloat(raw, 64); err == nil && f >= 0 && f <= 1 {
			minSim = f
		}
	}

	resp := relatedResponse{
		Station:           stationID,
		AtUTC:             atUTC.UTC(),
		Timezone:          s.cfg.Timezone,
		SemanticAvailable: s.semanticAvailable(r.Context()),
		Related:           []store.SemanticHit{},
	}
	if s.embedder != nil {
		resp.Model = s.embedder.Model()
	}
	if !resp.SemanticAvailable {
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(resp)
		return
	}

	hits, err := s.store.FindRelatedWindows(r.Context(), store.RelatedFilter{
		StationID:          stationID,
		AtUTC:              atUTC.UTC(),
		Model:              resp.Model,
		ExcludeSameStation: excludeSameStation,
		ExcludeWithin:      10 * time.Minute,
		Limit:              limit,
		MinSimilarity:      minSim,
	})
	if err != nil {
		http.Error(w, "related lookup failed: "+err.Error(), http.StatusInternalServerError)
		return
	}
	if hits != nil {
		resp.Related = hits
	}
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(resp)
}

func semanticHitToSearchHit(sh store.SemanticHit) store.SearchHit {
	id := sh.FirstSegmentID
	if id == 0 {
		id = sh.ID
	}
	return store.SearchHit{
		TranscriptSegment: store.TranscriptSegment{
			ID:           id,
			ChunkID:      sh.ChunkID,
			StationID:    sh.StationID,
			ShowID:       sh.ShowID,
			ShowName:     sh.ShowName,
			StartedAtUTC: sh.StartedAtUTC,
			EndedAtUTC:   sh.EndedAtUTC,
			Text:         sh.Text,
			SpeakerID:    sh.SpeakerID,
			SpeakerName:  sh.SpeakerName,
		},
		Headline:   sh.Text,
		Rank:       sh.Similarity,
		MatchType:  "semantic",
		Similarity: sh.Similarity,
	}
}

// fuseHybridHits blends keyword and semantic hits using Reciprocal Rank Fusion (RRF),
// deduplicating semantic windows that overlap an existing keyword hit in the same chunk.
func fuseHybridHits(keywordHits []store.SearchHit, semanticHits []store.SemanticHit, limit int) []store.SearchHit {
	const rrfK = 60.0

	type entry struct {
		hit   store.SearchHit
		score float64
	}

	entries := make([]entry, 0, len(keywordHits)+len(semanticHits))
	for i, kh := range keywordHits {
		h := kh
		if h.MatchType == "" {
			h.MatchType = "keyword"
		}
		entries = append(entries, entry{
			hit:   h,
			score: 1.0 / (rrfK + float64(i+1)),
		})
	}

	const overlapPad = 15 * time.Second
	for i, sh := range semanticHits {
		semScore := 1.0 / (rrfK + float64(i+1))
		merged := false
		for j := range entries {
			eh := &entries[j]
			if eh.hit.ChunkID == sh.ChunkID &&
				!eh.hit.StartedAtUTC.After(sh.EndedAtUTC.Add(overlapPad)) &&
				!eh.hit.EndedAtUTC.Before(sh.StartedAtUTC.Add(-overlapPad)) {
				eh.score += semScore
				eh.hit.MatchType = "both"
				if sh.Similarity > eh.hit.Similarity {
					eh.hit.Similarity = sh.Similarity
				}
				merged = true
				break
			}
		}
		if !merged {
			entries = append(entries, entry{
				hit:   semanticHitToSearchHit(sh),
				score: semScore,
			})
		}
	}

	sort.SliceStable(entries, func(i, j int) bool {
		if entries[i].score != entries[j].score {
			return entries[i].score > entries[j].score
		}
		return entries[i].hit.StartedAtUTC.After(entries[j].hit.StartedAtUTC)
	})

	if limit > 0 && len(entries) > limit {
		entries = entries[:limit]
	}
	out := make([]store.SearchHit, len(entries))
	for i, e := range entries {
		h := e.hit
		h.Rank = e.score
		out[i] = h
	}
	return out
}
