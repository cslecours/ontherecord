package web

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/cslecours/ontherecord/internal/config"
	"github.com/cslecours/ontherecord/internal/embed"
	"github.com/cslecours/ontherecord/internal/storage"
	"github.com/cslecours/ontherecord/internal/store"
)

type fakeEmbedder struct {
	model string
}

func (f fakeEmbedder) Model() string { return f.model }

func (f fakeEmbedder) Embed(_ context.Context, texts []string) ([][]float32, error) {
	out := make([][]float32, len(texts))
	for i, t := range texts {
		out[i] = f.vec(t)
	}
	return out, nil
}

func (f fakeEmbedder) EmbedOne(_ context.Context, text string) ([]float32, error) {
	return f.vec(text), nil
}

func (f fakeEmbedder) vec(text string) []float32 {
	low := strings.ToLower(text)
	switch {
	case strings.Contains(low, "transit") || strings.Contains(low, "metro") || strings.Contains(low, "subway"):
		return []float32{1, 0, 0}
	case strings.Contains(low, "housing") || strings.Contains(low, "rent"):
		return []float32{0, 1, 0}
	default:
		return []float32{0, 0, 1}
	}
}

func TestHybridSearchAndRelatedCoverage(t *testing.T) {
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

	base := time.Date(2026, 12, 12, 8, 0, 0, 0, time.UTC)
	chunks := []struct {
		id      string
		station string
		show    string
		start   time.Time
		text    string
	}{
		{"c1", "station-a", "Morning A", base, "The new metro extension budget is under review."},
		{"c2", "station-b", "Morning B", base.Add(2 * time.Minute), "Subway delays and public transit funding dominated city hall."},
		{"c3", "station-a", "Afternoon A", base.Add(4 * time.Hour), "Rent prices and housing supply are rising quickly."},
	}

	ctx := context.Background()
	for _, c := range chunks {
		if err := st.InsertChunk(ctx, store.AudioChunk{
			ID:               c.id,
			StationID:        c.station,
			ShowName:         c.show,
			ObjectKey:        c.station + "/" + c.id + ".ogg",
			StorageBackend:   "local",
			StartedAtUTC:     c.start,
			EndedAtUTC:       c.start.Add(15 * time.Minute),
			DurationSec:      900,
			TranscriptStatus: "done",
		}); err != nil {
			t.Fatal(err)
		}
		if err := st.SaveTranscript(ctx, c.id, "worker-1", 1.0, []store.TranscriptSegment{
			{
				ChunkID:      c.id,
				StationID:    c.station,
				ShowName:     c.show,
				StartedAtUTC: c.start,
				EndedAtUTC:   c.start.Add(30 * time.Second),
				Text:         c.text,
			},
		}); err != nil {
			t.Fatal(err)
		}
	}

	if n := ew.ProcessBatch(ctx, 10); n != 3 {
		t.Fatalf("expected 3 chunks embedded, got %d", n)
	}

	// 1. Check /api/embeddings/status
	rec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/embeddings/status", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("embeddings status HTTP %d: %s", rec.Code, rec.Body.String())
	}
	var embStatus embed.Status
	if err := json.NewDecoder(rec.Body).Decode(&embStatus); err != nil {
		t.Fatal(err)
	}
	if !embStatus.Enabled || !embStatus.VectorReady || embStatus.EmbeddedChunks != 3 || embStatus.PendingChunks != 0 {
		t.Fatalf("unexpected embedding status: %+v", embStatus)
	}

	// 2. Hybrid search for "transit": c2 matches both keyword+semantic, c1 ("metro") matches semantically!
	rec = httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/search?q=transit&mode=hybrid", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("hybrid search HTTP %d: %s", rec.Code, rec.Body.String())
	}
	var sr searchResponse
	if err := json.NewDecoder(rec.Body).Decode(&sr); err != nil {
		t.Fatal(err)
	}
	if sr.Mode != "hybrid" || !sr.SemanticAvailable {
		t.Fatalf("expected hybrid+semantic_available, got mode=%q avail=%v", sr.Mode, sr.SemanticAvailable)
	}
	if len(sr.Hits) != 2 {
		t.Fatalf("expected 2 hybrid hits (c2 both + c1 semantic), got %d: %+v", len(sr.Hits), sr.Hits)
	}
	if sr.Hits[0].ChunkID != "c2" || sr.Hits[0].MatchType != "both" {
		t.Errorf("expected top hit c2 with match_type=both, got chunk=%s type=%s", sr.Hits[0].ChunkID, sr.Hits[0].MatchType)
	}
	if sr.Hits[1].ChunkID != "c1" || sr.Hits[1].MatchType != "semantic" {
		t.Errorf("expected second hit c1 with match_type=semantic, got chunk=%s type=%s", sr.Hits[1].ChunkID, sr.Hits[1].MatchType)
	}

	// 3. Related coverage from station-a at 08:00:10 should find station-b's transit coverage (c2), not c3 (housing).
	rec = httptest.NewRecorder()
	reqURL := "/api/related?station=station-a&at=" + base.Add(10*time.Second).Format(time.RFC3339)
	srv.Handler().ServeHTTP(rec, httptest.NewRequest(http.MethodGet, reqURL, nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("related HTTP %d: %s", rec.Code, rec.Body.String())
	}
	var rr relatedResponse
	if err := json.NewDecoder(rec.Body).Decode(&rr); err != nil {
		t.Fatal(err)
	}
	if !rr.SemanticAvailable || len(rr.Related) != 1 || rr.Related[0].ChunkID != "c2" {
		t.Fatalf("expected c2 as related coverage, got %+v", rr)
	}

	// 4. Verify /metrics exposes ontherecord_embeddings_* gauges
	rec = httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/metrics", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("metrics HTTP %d: %s", rec.Code, rec.Body.String())
	}
	metricsBody := rec.Body.String()
	for _, want := range []string{
		`ontherecord_embeddings_enabled{model="bge-m3"} 1`,
		`ontherecord_embeddings_vector_ready 1`,
		`ontherecord_embeddings_chunks{status="embedded"} 3`,
		`ontherecord_embeddings_chunks{status="pending"} 0`,
		`ontherecord_embeddings_windows_total 3`,
		`ontherecord_embeddings_error 0`,
	} {
		if !strings.Contains(metricsBody, want) {
			t.Errorf("expected /metrics to contain %q", want)
		}
	}

	// 5. Verify /api/jobs includes embeddings status
	rec = httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/jobs", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("jobs HTTP %d: %s", rec.Code, rec.Body.String())
	}
	var jr jobsResponse
	if err := json.NewDecoder(rec.Body).Decode(&jr); err != nil {
		t.Fatal(err)
	}
	if jr.Embeddings == nil || !jr.Embeddings.Enabled || jr.Embeddings.EmbeddedChunks != 3 {
		t.Fatalf("expected /api/jobs embeddings status with 3 embedded chunks, got %+v", jr.Embeddings)
	}
	if len(jr.Jobs) == 0 || jr.Jobs[0].EmbedStatus != "done" {
		t.Fatalf("expected /api/jobs rows to include embed_status=done, got %+v", jr.Jobs)
	}

	// 6. Verify /api/status includes Embeddings, Speakers, and worker counts.
	rec = httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/status", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("status HTTP %d: %s", rec.Code, rec.Body.String())
	}
	var dash dashboardData
	if err := json.NewDecoder(rec.Body).Decode(&dash); err != nil {
		t.Fatal(err)
	}
	if dash.Embeddings == nil || dash.Embeddings.EmbeddedChunks != 3 || dash.Speakers == nil || dash.WorkersTotal < 1 {
		t.Fatalf("expected enriched /api/status with embeddings, speakers, and workers, got %+v", dash)
	}

	// 4. Verify GET /api/stories clusters station-a + station-b transit coverage into 1 cross-station story.
	rec = httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/stories?date=2026-12-12&days=1&min_stations=2", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("stories HTTP %d: %s", rec.Code, rec.Body.String())
	}
	var stResp storiesResponse
	if err := json.NewDecoder(rec.Body).Decode(&stResp); err != nil {
		t.Fatal(err)
	}
	if !stResp.SemanticAvailable || stResp.AnalyzedWindows != 3 || stResp.Count != 1 {
		t.Fatalf("expected 1 cross-station story from 3 windows, got %+v", stResp)
	}
	if stResp.Stories[0].StationCount != 2 || len(stResp.Stories[0].Spans) != 2 {
		t.Fatalf("expected 2 stations & 2 spans for transit story, got %+v", stResp.Stories[0])
	}

	// 7. Verify POST /api/jobs/{id}/retry-embed & POST /api/embeddings/retry-failed.
	rec = httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/api/jobs/c1/retry-embed", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("retry-embed HTTP %d: %s", rec.Code, rec.Body.String())
	}
	rec = httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/api/embeddings/retry-failed", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("retry-failed embed HTTP %d: %s", rec.Code, rec.Body.String())
	}
}
