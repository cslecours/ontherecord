package web

import (
	"encoding/json"
	"fmt"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/cslecours/ontherecord/internal/intel"
)

const storiesCacheTTL = 60 * time.Second

type storiesCacheEntry struct {
	resp      storiesResponse
	expiresAt time.Time
}

type storiesCache struct {
	mu      sync.RWMutex
	entries map[string]storiesCacheEntry
}

func newStoriesCache() *storiesCache {
	return &storiesCache{entries: make(map[string]storiesCacheEntry)}
}

func (c *storiesCache) get(key string) (storiesResponse, bool) {
	if c == nil {
		return storiesResponse{}, false
	}
	c.mu.RLock()
	ent, ok := c.entries[key]
	c.mu.RUnlock()
	if !ok || time.Now().After(ent.expiresAt) {
		return storiesResponse{}, false
	}
	return ent.resp, true
}

func (c *storiesCache) set(key string, resp storiesResponse) {
	if c == nil {
		return
	}
	c.mu.Lock()
	if len(c.entries) >= 32 {
		c.entries = make(map[string]storiesCacheEntry)
	}
	c.entries[key] = storiesCacheEntry{
		resp:      resp,
		expiresAt: time.Now().Add(storiesCacheTTL),
	}
	c.mu.Unlock()
}

func (c *storiesCache) invalidate() {
	if c == nil {
		return
	}
	c.mu.Lock()
	c.entries = make(map[string]storiesCacheEntry)
	c.mu.Unlock()
}

type storiesResponse struct {
	Timezone          string               `json:"timezone"`
	Date              string               `json:"date"`
	Days              int                  `json:"days"`
	WindowFromUTC     time.Time            `json:"window_from_utc"`
	WindowToUTC       time.Time            `json:"window_to_utc"`
	SemanticAvailable bool                 `json:"semantic_available"`
	Model             string               `json:"model,omitempty"`
	MinStations       int                  `json:"min_stations"`
	AnalyzedWindows   int                  `json:"analyzed_windows"`
	Count             int                  `json:"count"`
	Stories           []intel.StoryCluster `json:"stories"`
}

func (s *Server) handleAPIStories(w http.ResponseWriter, r *http.Request) {
	dateStr, days, fromUTC, toUTC, err := s.parseMentionWindow(r)
	if err != nil {
		http.Error(w, "invalid date (expected YYYY-MM-DD)", http.StatusBadRequest)
		return
	}
	if days > 7 {
		days = 7
	}

	q := r.URL.Query()
	stationID := strings.TrimSpace(q.Get("station"))
	minStations := 2
	if stationID != "" {
		// Filtering to a single station naturally switches to sustained stories on that station.
		minStations = 1
	}
	if raw := strings.TrimSpace(q.Get("min_stations")); raw != "" {
		if n, err := strconv.Atoi(raw); err == nil && n >= 1 && n <= 10 {
			minStations = n
		}
	}
	limit := 20
	if raw := strings.TrimSpace(q.Get("limit")); raw != "" {
		if n, err := strconv.Atoi(raw); err == nil && n >= 1 && n <= 50 {
			limit = n
		}
	}
	threshold := 0.68
	if raw := strings.TrimSpace(q.Get("threshold")); raw != "" {
		if v, err := strconv.ParseFloat(raw, 64); err == nil && v >= 0.45 && v <= 0.90 {
			threshold = v
		}
	}

	semAvail := s.semanticAvailable(r.Context())
	model := ""
	if s.embedder != nil {
		model = s.embedder.Model()
	}
	if !semAvail {
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(storiesResponse{
			Timezone:          s.cfg.Timezone,
			Date:              dateStr,
			Days:              days,
			WindowFromUTC:     fromUTC,
			WindowToUTC:       toUTC,
			SemanticAvailable: false,
			Model:             model,
			MinStations:       minStations,
			Stories:           []intel.StoryCluster{},
		})
		return
	}

	cacheKey := fmt.Sprintf("%s|%d|%s|%d|%d|%.2f|%s", dateStr, days, stationID, minStations, limit, threshold, model)
	if cached, ok := s.storiesCache.get(cacheKey); ok {
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(cached)
		return
	}

	windows, err := s.store.ListEmbeddedWindows(r.Context(), model, fromUTC, toUTC, stationID, 3000)
	if err != nil {
		http.Error(w, "failed to load embedded windows: "+err.Error(), http.StatusInternalServerError)
		return
	}
	entities, err := s.store.ListEntitiesInRange(r.Context(), fromUTC, toUTC, stationID, 5000)
	if err != nil {
		s.log.Warn("stories: failed to load entities for labeling", "err", err)
	}

	stories := intel.ClusterStories(windows, entities, intel.StoryClusterOptions{
		ClusterThreshold: threshold,
		MergeThreshold:   min(0.95, threshold+0.06),
		MinStations:      minStations,
		Limit:            limit,
	})
	if stories == nil {
		stories = []intel.StoryCluster{}
	}

	resp := storiesResponse{
		Timezone:          s.cfg.Timezone,
		Date:              dateStr,
		Days:              days,
		WindowFromUTC:     fromUTC,
		WindowToUTC:       toUTC,
		SemanticAvailable: true,
		Model:             model,
		MinStations:       minStations,
		AnalyzedWindows:   len(windows),
		Count:             len(stories),
		Stories:           stories,
	}
	s.storiesCache.set(cacheKey, resp)

	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(resp)
}
