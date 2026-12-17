package web

import (
	"encoding/json"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/cslecours/ontherecord/internal/intel"
	"github.com/cslecours/ontherecord/internal/store"
)

type searchResponse struct {
	Query             string                       `json:"query"`
	Mode              string                       `json:"mode"`
	SemanticAvailable bool                         `json:"semantic_available"`
	ExpandedTerms     []string                     `json:"expanded_terms,omitempty"`
	Timezone          string                       `json:"timezone"`
	Count             int                          `json:"count"`
	Total             int                          `json:"total"`
	BucketInterval    string                       `json:"bucket_interval,omitempty"`
	Timeline          []store.SearchTimelineBucket `json:"timeline,omitempty"`
	Hits              []store.SearchHit            `json:"hits"`
}

func (s *Server) handleAPISearch(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	queryStr := strings.TrimSpace(q.Get("q"))
	filter := store.SearchFilter{
		Query:     queryStr,
		StationID: strings.TrimSpace(q.Get("station")),
		ShowID:    strings.TrimSpace(q.Get("show")),
		SpeakerID: strings.TrimSpace(q.Get("speaker")),
		Limit:     50,
		Timezone:  s.cfg.Timezone,
	}

	if raw := strings.TrimSpace(q.Get("limit")); raw != "" {
		if n, err := strconv.Atoi(raw); err == nil && n > 0 && n <= 200 {
			filter.Limit = n
		}
	}
	if raw := strings.TrimSpace(q.Get("offset")); raw != "" {
		if n, err := strconv.Atoi(raw); err == nil && n >= 0 {
			filter.Offset = n
		}
	}
	fromRaw := strings.TrimSpace(q.Get("from"))
	toRaw := strings.TrimSpace(q.Get("to"))
	if fromRaw != "" {
		if d, err := time.ParseInLocation("2006-01-02", fromRaw, s.cfg.Location); err == nil {
			t := d.UTC()
			filter.FromUTC = &t
		}
	}
	if toRaw != "" {
		if d, err := time.ParseInLocation("2006-01-02", toRaw, s.cfg.Location); err == nil {
			t := d.AddDate(0, 0, 1).UTC()
			filter.ToUTC = &t
		}
	}

	// Choose hourly buckets for a single-day window, daily buckets otherwise.
	if fromRaw != "" && fromRaw == toRaw {
		filter.BucketInterval = "hour"
	} else {
		filter.BucketInterval = "day"
	}

	semAvail := s.semanticAvailable(r.Context())
	mode := strings.ToLower(strings.TrimSpace(q.Get("mode")))
	switch mode {
	case "keyword", "semantic", "hybrid":
	case "":
		if semAvail {
			mode = "hybrid"
		} else {
			mode = "keyword"
		}
	default:
		mode = "keyword"
	}

	if mode == "semantic" {
		if !semAvail || queryStr == "" {
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(searchResponse{
				Query:             queryStr,
				Mode:              mode,
				SemanticAvailable: semAvail,
				Timezone:          s.cfg.Timezone,
				Hits:              []store.SearchHit{},
			})
			return
		}
		qVec, err := s.embedder.EmbedQuery(r.Context(), queryStr)
		if err != nil {
			http.Error(w, "semantic query embedding failed: "+err.Error(), http.StatusBadGateway)
			return
		}
		semLimit := filter.Offset + filter.Limit
		if semLimit > 200 {
			semLimit = 200
		}
		semHits, err := s.store.SearchSemanticWindows(r.Context(), store.SemanticSearchFilter{
			Embedding:     qVec,
			Model:         s.embedder.Model(),
			StationID:     filter.StationID,
			ShowID:        filter.ShowID,
			SpeakerID:     filter.SpeakerID,
			FromUTC:       filter.FromUTC,
			ToUTC:         filter.ToUTC,
			Limit:         semLimit,
			MinSimilarity: 0.25,
		})
		if err != nil {
			http.Error(w, "semantic search failed: "+err.Error(), http.StatusInternalServerError)
			return
		}
		total := len(semHits)
		start := min(filter.Offset, total)
		end := min(start+filter.Limit, total)
		hits := make([]store.SearchHit, 0, end-start)
		for _, sh := range semHits[start:end] {
			hits = append(hits, semanticHitToSearchHit(sh))
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(searchResponse{
			Query:             queryStr,
			Mode:              mode,
			SemanticAvailable: semAvail,
			Timezone:          s.cfg.Timezone,
			Count:             len(hits),
			Total:             total,
			BucketInterval:    filter.BucketInterval,
			Hits:              hits,
		})
		return
	}

	var addedAliases []string
	if queryStr != "" {
		if aliases, err := s.store.ListSearchAliases(r.Context()); err == nil && len(aliases) > 0 {
			allVariants, added := intel.ExpandQuery(queryStr, aliases)
			filter.ExpandedQueries = allVariants
			addedAliases = added
		}
	}

	res, err := s.store.SearchTranscriptsRich(r.Context(), filter)
	if err != nil {
		http.Error(w, "search failed: "+err.Error(), http.StatusInternalServerError)
		return
	}
	if res.Hits == nil {
		res.Hits = []store.SearchHit{}
	}

	if mode == "hybrid" && semAvail && queryStr != "" && filter.Offset == 0 {
		qVec, embErr := s.embedder.EmbedQuery(r.Context(), queryStr)
		if embErr != nil {
			s.log.Warn("hybrid search semantic query failed, falling back to keyword", "err", embErr)
		} else {
			semHits, semErr := s.store.SearchSemanticWindows(r.Context(), store.SemanticSearchFilter{
				Embedding:     qVec,
				Model:         s.embedder.Model(),
				StationID:     filter.StationID,
				ShowID:        filter.ShowID,
				SpeakerID:     filter.SpeakerID,
				FromUTC:       filter.FromUTC,
				ToUTC:         filter.ToUTC,
				Limit:         filter.Limit,
				MinSimilarity: 0.25,
			})
			if semErr != nil {
				s.log.Warn("hybrid search semantic lookup failed, falling back to keyword", "err", semErr)
			} else if len(semHits) > 0 {
				res.Hits = fuseHybridHits(res.Hits, semHits, filter.Limit)
				if len(res.Hits) > res.Total {
					res.Total = len(res.Hits)
				}
			}
		}
	} else if mode == "hybrid" && !semAvail {
		mode = "keyword"
	}

	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(searchResponse{
		Query:             queryStr,
		Mode:              mode,
		SemanticAvailable: semAvail,
		ExpandedTerms:     addedAliases,
		Timezone:          s.cfg.Timezone,
		Count:             len(res.Hits),
		Total:             res.Total,
		BucketInterval:    filter.BucketInterval,
		Timeline:          res.Buckets,
		Hits:              res.Hits,
	})
}

type transcriptResponse struct {
	Timezone string                    `json:"timezone"`
	Station  string                    `json:"station"`
	Date     string                    `json:"date"`
	Segments []store.TranscriptSegment `json:"segments"`
}

func (s *Server) handleAPITranscript(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	stationID := strings.TrimSpace(q.Get("station"))
	if stationID == "" {
		http.Error(w, "station is required", http.StatusBadRequest)
		return
	}
	dateStr := strings.TrimSpace(q.Get("date"))
	var dayLocal time.Time
	if dateStr == "" {
		now := time.Now().In(s.cfg.Location)
		dayLocal = time.Date(now.Year(), now.Month(), now.Day(), 0, 0, 0, 0, s.cfg.Location)
		dateStr = dayLocal.Format("2006-01-02")
	} else {
		parsed, err := time.ParseInLocation("2006-01-02", dateStr, s.cfg.Location)
		if err != nil {
			http.Error(w, "invalid date (expected YYYY-MM-DD)", http.StatusBadRequest)
			return
		}
		dayLocal = parsed
	}

	segs, err := s.store.ListTranscriptSegments(r.Context(), stationID, dayLocal.UTC(), dayLocal.AddDate(0, 0, 1).UTC())
	if err != nil {
		http.Error(w, "failed to load transcript: "+err.Error(), http.StatusInternalServerError)
		return
	}
	if segs == nil {
		segs = []store.TranscriptSegment{}
	}

	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(transcriptResponse{
		Timezone: s.cfg.Timezone,
		Station:  stationID,
		Date:     dateStr,
		Segments: segs,
	})
}
