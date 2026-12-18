package web

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"slices"
	"testing"
	"time"

	"github.com/cslecours/ontherecord/internal/config"
	"github.com/cslecours/ontherecord/internal/embed"
	"github.com/cslecours/ontherecord/internal/storage"
	"github.com/cslecours/ontherecord/internal/store"
)

func TestStoriesDaysClampAndCacheIsolation(t *testing.T) {
	cfg := &config.Config{
		Timezone: "UTC",
		Location: time.UTC,
		Storage:  config.StorageConfig{Path: t.TempDir(), StagingPath: t.TempDir()},
		Embeddings: config.EmbeddingsConfig{
			Enabled:       true,
			APIURL:        "http://127.0.0.1:11434/v1/embeddings",
			Model:         "bge-m3",
			WindowSeconds: 60,
			StrideSeconds: 45,
			BatchSize:     8,
		},
	}
	st := store.NewMemStore()
	backend, err := storage.NewLocalFS(cfg.Storage.Path, cfg.Storage.StagingPath)
	if err != nil {
		t.Fatal(err)
	}
	srv, err := NewServer(cfg, st, backend, nil)
	if err != nil {
		t.Fatal(err)
	}
	ew := embed.NewWorkerWithClient(cfg.Embeddings, st, fakeEmbedder{model: "bge-m3"}, nil)
	srv.SetEmbedWorker(ew)

	ctx := context.Background()
	endDate := time.Date(2026, 12, 16, 10, 0, 0, 0, time.UTC)
	oldDate := endDate.AddDate(0, 0, -15) // Outside 7d window, inside 30d window.

	seedChunk := func(id, station string, start time.Time, text string) {
		t.Helper()
		if err := st.InsertChunk(ctx, store.AudioChunk{
			ID:               id,
			StationID:        station,
			ObjectKey:        station + "/" + id + ".ogg",
			StorageBackend:   "local",
			StartedAtUTC:     start,
			EndedAtUTC:       start.Add(15 * time.Minute),
			DurationSec:      900,
			TranscriptStatus: "done",
		}); err != nil {
			t.Fatal(err)
		}
		if err := st.SaveTranscript(ctx, id, "w1", 1.0, []store.TranscriptSegment{
			{
				ChunkID:      id,
				StationID:    station,
				StartedAtUTC: start,
				EndedAtUTC:   start.Add(30 * time.Second),
				Text:         text,
			},
		}); err != nil {
			t.Fatal(err)
		}
	}

	// Recent 2-station transit story (within 7d).
	seedChunk("recent-a", "station-a", endDate, "The metro transit budget is being debated today.")
	seedChunk("recent-b", "station-b", endDate.Add(2*time.Minute), "Subway transit funding dominates morning coverage.")
	// Older 2-station housing story (15 days prior: must NOT be included when days=30 clamps to 7).
	seedChunk("old-a", "station-a", oldDate, "Housing and rent prices surged sharply.")
	seedChunk("old-b", "station-b", oldDate.Add(2*time.Minute), "Rent control and housing supply led the news.")

	if n := ew.ProcessBatch(ctx, 10); n != 4 {
		t.Fatalf("expected 4 embedded chunks, got %d", n)
	}

	// Request with days=30 must clamp to 7 AND recompute WindowFromUTC to 2026-12-10T00:00:00Z.
	rec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/stories?date=2026-12-16&days=30&min_stations=2", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("stories HTTP %d: %s", rec.Code, rec.Body.String())
	}
	var resp30 storiesResponse
	if err := json.NewDecoder(rec.Body).Decode(&resp30); err != nil {
		t.Fatal(err)
	}
	wantFrom := time.Date(2026, 12, 10, 0, 0, 0, 0, time.UTC)
	if resp30.Days != 7 {
		t.Fatalf("expected days=7 after clamp, got %d", resp30.Days)
	}
	if !resp30.WindowFromUTC.Equal(wantFrom) {
		t.Fatalf("expected WindowFromUTC=%s, got %s", wantFrom, resp30.WindowFromUTC)
	}
	if resp30.AnalyzedWindows != 2 || resp30.Count != 1 {
		t.Fatalf("expected only the 2 recent windows (1 story), got analyzed=%d count=%d", resp30.AnalyzedWindows, resp30.Count)
	}

	// Subsequent days=7 request must also see the exact same clean 7d result (no cache poisoning).
	rec = httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/stories?date=2026-12-16&days=7&min_stations=2", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("stories 7d HTTP %d: %s", rec.Code, rec.Body.String())
	}
	var resp7 storiesResponse
	if err := json.NewDecoder(rec.Body).Decode(&resp7); err != nil {
		t.Fatal(err)
	}
	if !resp7.WindowFromUTC.Equal(wantFrom) || resp7.AnalyzedWindows != 2 || resp7.Count != 1 {
		t.Fatalf("expected clean 7d cached response, got %+v", resp7)
	}

	// days > 90 must also clamp to 7 instead of falling back to 1.
	rec = httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/stories?date=2026-12-16&days=120&min_stations=2", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("stories 120d HTTP %d: %s", rec.Code, rec.Body.String())
	}
	var resp120 storiesResponse
	if err := json.NewDecoder(rec.Body).Decode(&resp120); err != nil {
		t.Fatal(err)
	}
	if resp120.Days != 7 || !resp120.WindowFromUTC.Equal(wantFrom) {
		t.Fatalf("expected days=120 clamped to 7 (%s), got days=%d from=%s", wantFrom, resp120.Days, resp120.WindowFromUTC)
	}
}

func TestStoriesCacheInvalidatedOnReindexAndChunkIntelligence(t *testing.T) {
	cfg := &config.Config{
		Timezone: "UTC",
		Location: time.UTC,
		Storage:  config.StorageConfig{Path: t.TempDir(), StagingPath: t.TempDir()},
		Embeddings: config.EmbeddingsConfig{
			Enabled:       true,
			APIURL:        "http://127.0.0.1:11434/v1/embeddings",
			Model:         "bge-m3",
			WindowSeconds: 60,
			StrideSeconds: 45,
			BatchSize:     8,
		},
	}
	st := store.NewMemStore()
	backend, err := storage.NewLocalFS(cfg.Storage.Path, cfg.Storage.StagingPath)
	if err != nil {
		t.Fatal(err)
	}
	srv, err := NewServer(cfg, st, backend, nil)
	if err != nil {
		t.Fatal(err)
	}
	ew := embed.NewWorkerWithClient(cfg.Embeddings, st, fakeEmbedder{model: "bge-m3"}, nil)
	srv.SetEmbedWorker(ew)

	ctx := context.Background()
	now := time.Now().UTC().Truncate(time.Minute)
	todayStr := now.Format("2006-01-02")

	for _, c := range []struct {
		id, station, text string
	}{
		{"r1", "station-a", "the metro operator announced new transit schedules today"},
		{"r2", "station-b", "subway riders reacted to the metro operator transit plan"},
	} {
		if err := st.InsertChunk(ctx, store.AudioChunk{
			ID:               c.id,
			StationID:        c.station,
			ObjectKey:        c.station + "/" + c.id + ".ogg",
			StorageBackend:   "local",
			StartedAtUTC:     now,
			EndedAtUTC:       now.Add(15 * time.Minute),
			DurationSec:      900,
			TranscriptStatus: "done",
		}); err != nil {
			t.Fatal(err)
		}
		if err := st.SaveTranscript(ctx, c.id, "w1", 1.0, []store.TranscriptSegment{
			{
				ChunkID:      c.id,
				StationID:    c.station,
				StartedAtUTC: now,
				EndedAtUTC:   now.Add(30 * time.Second),
				Text:         c.text,
			},
		}); err != nil {
			t.Fatal(err)
		}
	}
	if n := ew.ProcessBatch(ctx, 10); n != 2 {
		t.Fatalf("expected 2 embedded chunks, got %d", n)
	}

	// Prime the stories cache before aliases exist (no entities extracted yet).
	rec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/stories?date="+todayStr+"&days=1&min_stations=2", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("initial stories HTTP %d: %s", rec.Code, rec.Body.String())
	}
	var before storiesResponse
	if err := json.NewDecoder(rec.Body).Decode(&before); err != nil {
		t.Fatal(err)
	}
	if before.Count != 1 || slices.Contains(before.Stories[0].Entities, "STM Transit") {
		t.Fatalf("unexpected initial stories before reindex: %+v", before.Stories)
	}

	// Add a search alias and trigger POST /api/mentions/reindex; stories cache must invalidate immediately.
	if err := st.ReplaceSearchAliases(ctx, []store.SearchAlias{
		{Canonical: "STM Transit", EntityType: "ORG", Aliases: []string{"metro operator"}},
	}); err != nil {
		t.Fatal(err)
	}
	reindexReq := httptest.NewRequest(http.MethodPost, "/api/mentions/reindex", bytes.NewBufferString(`{"days":7}`))
	reindexRec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(reindexRec, reindexReq)
	if reindexRec.Code != http.StatusOK {
		t.Fatalf("reindex HTTP %d: %s", reindexRec.Code, reindexRec.Body.String())
	}

	rec = httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/stories?date="+todayStr+"&days=1&min_stations=2", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("post-reindex stories HTTP %d: %s", rec.Code, rec.Body.String())
	}
	var after storiesResponse
	if err := json.NewDecoder(rec.Body).Decode(&after); err != nil {
		t.Fatal(err)
	}
	if after.Count != 1 || !slices.Contains(after.Stories[0].Entities, "STM Transit") {
		t.Fatalf("expected stories cache to invalidate after reindex and include STM Transit, got %+v", after.Stories)
	}

	// Also verify processChunkIntelligence invalidates the cache.
	if err := st.ReplaceSearchAliases(ctx, []store.SearchAlias{
		{Canonical: "City Metro Agency", EntityType: "ORG", Aliases: []string{"metro operator"}},
	}); err != nil {
		t.Fatal(err)
	}
	chunk1, err := st.GetChunk(ctx, "r1")
	if err != nil {
		t.Fatal(err)
	}
	srv.processChunkIntelligence(ctx, chunk1, nil)

	rec = httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/stories?date="+todayStr+"&days=1&min_stations=2", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("post-intel stories HTTP %d: %s", rec.Code, rec.Body.String())
	}
	var afterIntel storiesResponse
	if err := json.NewDecoder(rec.Body).Decode(&afterIntel); err != nil {
		t.Fatal(err)
	}
	if afterIntel.Count != 1 || !slices.Contains(afterIntel.Stories[0].Entities, "City Metro Agency") {
		t.Fatalf("expected stories cache to invalidate after processChunkIntelligence, got %+v", afterIntel.Stories)
	}
}
