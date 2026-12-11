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
	Query         string            `json:"query"`
	ExpandedTerms []string          `json:"expanded_terms,omitempty"`
	Timezone      string            `json:"timezone"`
	Count         int               `json:"count"`
	Hits          []store.SearchHit `json:"hits"`
}

func (s *Server) handleAPISearch(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	queryStr := strings.TrimSpace(q.Get("q"))
	filter := store.SearchFilter{
		Query:     queryStr,
		StationID: strings.TrimSpace(q.Get("station")),
		ShowID:    strings.TrimSpace(q.Get("show")),
		Limit:     50,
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
	if raw := strings.TrimSpace(q.Get("from")); raw != "" {
		if d, err := time.ParseInLocation("2006-01-02", raw, s.cfg.Location); err == nil {
			t := d.UTC()
			filter.FromUTC = &t
		}
	}
	if raw := strings.TrimSpace(q.Get("to")); raw != "" {
		if d, err := time.ParseInLocation("2006-01-02", raw, s.cfg.Location); err == nil {
			t := d.AddDate(0, 0, 1).UTC()
			filter.ToUTC = &t
		}
	}

	var addedAliases []string
	if queryStr != "" {
		if aliases, err := s.store.ListSearchAliases(r.Context()); err == nil && len(aliases) > 0 {
			allVariants, added := intel.ExpandQuery(queryStr, aliases)
			filter.ExpandedQueries = allVariants
			addedAliases = added
		}
	}

	hits, err := s.store.SearchTranscripts(r.Context(), filter)
	if err != nil {
		http.Error(w, "search failed: "+err.Error(), http.StatusInternalServerError)
		return
	}
	if hits == nil {
		hits = []store.SearchHit{}
	}

	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(searchResponse{
		Query:         queryStr,
		ExpandedTerms: addedAliases,
		Timezone:      s.cfg.Timezone,
		Count:         len(hits),
		Hits:          hits,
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
