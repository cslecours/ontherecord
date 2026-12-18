package web

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/cslecours/ontherecord/internal/intel"
)

const (
	storiesCacheTTL      = 60 * time.Second
	storiesMaxDays       = 7
	storiesWindowLimit   = 8000
	storiesEntityLimit   = 50000
	storiesComputeWindow = 30 * time.Second
)

type storiesCacheEntry struct {
	resp      storiesResponse
	expiresAt time.Time
}

type storiesInflight struct {
	done chan struct{}
	resp storiesResponse
	err  error
}

type storiesCache struct {
	mu       sync.Mutex
	gen      uint64
	entries  map[string]storiesCacheEntry
	inflight map[string]*storiesInflight
}

func newStoriesCache() *storiesCache {
	return &storiesCache{
		entries:  make(map[string]storiesCacheEntry),
		inflight: make(map[string]*storiesInflight),
	}
}

func (c *storiesCache) getOrCompute(
	ctx context.Context,
	key string,
	compute func(context.Context) (storiesResponse, error),
) (storiesResponse, error) {
	if c == nil {
		return compute(ctx)
	}

	c.mu.Lock()
	if ent, ok := c.entries[key]; ok && !time.Now().After(ent.expiresAt) {
		c.mu.Unlock()
		return ent.resp, nil
	}
	if call, ok := c.inflight[key]; ok {
		c.mu.Unlock()
		select {
		case <-call.done:
			return call.resp, call.err
		case <-ctx.Done():
			return storiesResponse{}, ctx.Err()
		}
	}
	startGen := c.gen
	call := &storiesInflight{done: make(chan struct{})}
	c.inflight[key] = call
	c.mu.Unlock()

	computeCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), storiesComputeWindow)
	defer cancel()

	resp, err := compute(computeCtx)

	c.mu.Lock()
	call.resp = resp
	call.err = err
	if cur, ok := c.inflight[key]; ok && cur == call {
		delete(c.inflight, key)
	}
	if err == nil && c.gen == startGen {
		if len(c.entries) >= 32 {
			c.entries = make(map[string]storiesCacheEntry)
		}
		c.entries[key] = storiesCacheEntry{
			resp:      resp,
			expiresAt: time.Now().Add(storiesCacheTTL),
		}
	}
	close(call.done)
	c.mu.Unlock()

	return resp, err
}

func (c *storiesCache) invalidate() {
	if c == nil {
		return
	}
	c.mu.Lock()
	c.gen++
	c.entries = make(map[string]storiesCacheEntry)
	c.inflight = make(map[string]*storiesInflight)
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
	dateStr, days, fromUTC, toUTC, err := s.parseMentionWindowClamped(r, storiesMaxDays)
	if err != nil {
		http.Error(w, "invalid date (expected YYYY-MM-DD)", http.StatusBadRequest)
		return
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
	resp, err := s.storiesCache.getOrCompute(r.Context(), cacheKey, func(ctx context.Context) (storiesResponse, error) {
		windows, err := s.store.ListEmbeddedWindows(ctx, model, fromUTC, toUTC, stationID, storiesWindowLimit)
		if err != nil {
			return storiesResponse{}, err
		}
		entities, err := s.store.ListEntitiesInRange(ctx, fromUTC, toUTC, stationID, storiesEntityLimit)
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

		return storiesResponse{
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
		}, nil
	})
	if err != nil {
		http.Error(w, "failed to load embedded windows: "+err.Error(), http.StatusInternalServerError)
		return
	}

	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(resp)
}
