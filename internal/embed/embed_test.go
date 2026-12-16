package embed

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/cslecours/ontherecord/internal/config"
	"github.com/cslecours/ontherecord/internal/store"
)

type roundTripFunc func(*http.Request) (*http.Response, error)

func (f roundTripFunc) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

func TestBuildWindowsSlidingOverlap(t *testing.T) {
	base := time.Date(2026, 12, 12, 8, 0, 0, 0, time.UTC)
	chunk := store.AudioChunk{
		ID:        "chunk-1",
		StationID: "station-a",
		ShowID:    "morning",
		ShowName:  "Morning Show",
	}
	var segs []store.TranscriptSegment
	for i := 0; i < 8; i++ {
		segs = append(segs, store.TranscriptSegment{
			ID:           int64(i + 1),
			ChunkID:      chunk.ID,
			StationID:    chunk.StationID,
			StartedAtUTC: base.Add(time.Duration(i*15) * time.Second),
			EndedAtUTC:   base.Add(time.Duration((i+1)*15) * time.Second),
			Text:         "segment-" + string(rune('a'+i)),
		})
	}

	windows := BuildWindows(chunk, segs, 60, 45)
	if len(windows) != 3 {
		t.Fatalf("expected 3 overlapping windows for 120s of segments (60s/45s), got %d", len(windows))
	}
	if !strings.Contains(windows[0].Text, "segment-a") || !strings.Contains(windows[0].Text, "segment-d") {
		t.Errorf("unexpected window[0] text: %q", windows[0].Text)
	}
	if !strings.Contains(windows[1].Text, "segment-d") || !strings.Contains(windows[1].Text, "segment-g") {
		t.Errorf("expected overlap at segment-d through segment-g in window[1], got: %q", windows[1].Text)
	}
	if !strings.Contains(windows[2].Text, "segment-g") || !strings.Contains(windows[2].Text, "segment-h") {
		t.Errorf("expected trailing overlap at segment-g through segment-h in window[2], got: %q", windows[2].Text)
	}
	if windows[0].FirstSegmentID != 1 || windows[0].LastSegmentID != 4 {
		t.Errorf("unexpected window[0] segment bounds: %d..%d", windows[0].FirstSegmentID, windows[0].LastSegmentID)
	}
	if windows[1].FirstSegmentID != 4 || windows[1].LastSegmentID != 7 {
		t.Errorf("unexpected window[1] segment bounds: %d..%d", windows[1].FirstSegmentID, windows[1].LastSegmentID)
	}
	if windows[2].FirstSegmentID != 7 || windows[2].LastSegmentID != 8 {
		t.Errorf("unexpected window[2] segment bounds: %d..%d", windows[2].FirstSegmentID, windows[2].LastSegmentID)
	}
}

func TestClientEmbedAndWorkerBackfill(t *testing.T) {
	var sawAuth string
	client := NewClient("http://embeddings.local/v1/embeddings", "secret-key", "bge-m3", 0, 8)
	client.httpClient = &http.Client{
		Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
			sawAuth = r.Header.Get("Authorization")
			var req struct {
				Model string   `json:"model"`
				Input []string `json:"input"`
			}
			if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
				return &http.Response{StatusCode: http.StatusBadRequest, Body: io.NopCloser(strings.NewReader(err.Error()))}, nil
			}
			type item struct {
				Index     int       `json:"index"`
				Embedding []float32 `json:"embedding"`
			}
			resp := struct {
				Data []item `json:"data"`
			}{}
			for i, text := range req.Input {
				if strings.Contains(strings.ToLower(text), "housing") {
					resp.Data = append(resp.Data, item{Index: i, Embedding: []float32{1, 0, 0}})
				} else {
					resp.Data = append(resp.Data, item{Index: i, Embedding: []float32{0, 1, 0}})
				}
			}
			b, _ := json.Marshal(resp)
			return &http.Response{
				StatusCode: http.StatusOK,
				Header:     http.Header{"Content-Type": []string{"application/json"}},
				Body:       io.NopCloser(bytes.NewReader(b)),
			}, nil
		}),
	}

	st := store.NewMemStore()
	base := time.Date(2026, 12, 12, 9, 0, 0, 0, time.UTC)
	if err := st.InsertChunk(context.Background(), store.AudioChunk{
		ID:               "c1",
		StationID:        "st1",
		ShowName:         "News",
		ObjectKey:        "st1/c1.ogg",
		StorageBackend:   "local",
		StartedAtUTC:     base,
		EndedAtUTC:       base.Add(15 * time.Minute),
		DurationSec:      900,
		TranscriptStatus: "done",
	}); err != nil {
		t.Fatal(err)
	}
	if err := st.SaveTranscript(context.Background(), "c1", "w1", 2.0, []store.TranscriptSegment{
		{
			ChunkID:      "c1",
			StationID:    "st1",
			ShowName:     "News",
			StartedAtUTC: base,
			EndedAtUTC:   base.Add(20 * time.Second),
			Text:         "Discussion about housing affordability in the city.",
		},
	}); err != nil {
		t.Fatal(err)
	}

	cfg := config.EmbeddingsConfig{
		Enabled:       true,
		APIURL:        "http://embeddings.local/v1/embeddings",
		APIKey:        "secret-key",
		Model:         "bge-m3",
		WindowSeconds: 60,
		StrideSeconds: 45,
		BatchSize:     8,
		PollInterval:  time.Second,
	}
	worker := NewWorkerWithClient(cfg, st, client, nil)
	if n := worker.ProcessBatch(context.Background(), 5); n != 1 {
		t.Fatalf("expected 1 embedded chunk, got %d", n)
	}
	if sawAuth != "Bearer secret-key" {
		t.Errorf("expected Bearer auth header, got %q", sawAuth)
	}

	status := worker.Status(context.Background())
	if !status.Enabled || !status.VectorReady || status.EmbeddedChunks != 1 || status.PendingChunks != 0 || status.TotalWindows != 1 {
		t.Fatalf("unexpected embedding status: %+v", status)
	}

	qVec, err := worker.EmbedQuery(context.Background(), "housing crisis")
	if err != nil {
		t.Fatal(err)
	}
	hits, err := st.SearchSemanticWindows(context.Background(), store.SemanticSearchFilter{
		Embedding: qVec,
		Model:     "bge-m3",
		Limit:     5,
	})
	if err != nil {
		t.Fatal(err)
	}
	if len(hits) != 1 || hits[0].Similarity < 0.99 {
		t.Fatalf("expected 1 high-similarity hit, got %+v", hits)
	}

	// Verify embedder-local worker presence was recorded.
	workers, err := st.ListWorkers(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	foundEmbedder := false
	for _, w := range workers {
		if w.WorkerID == "embedder-local" && w.Backend == "embedder" && w.ChunksCompleted == 1 {
			foundEmbedder = true
		}
	}
	if !foundEmbedder {
		t.Fatalf("expected embedder-local worker presence with 1 completed chunk, got %+v", workers)
	}
}

type failingEmbedder struct {
	model string
	err   error
}

func (f failingEmbedder) Model() string { return f.model }
func (f failingEmbedder) Embed(_ context.Context, _ []string) ([][]float32, error) {
	return nil, f.err
}
func (f failingEmbedder) EmbedOne(_ context.Context, _ string) ([]float32, error) {
	return nil, f.err
}

func TestWorkerPoisonChunkIsolationAndRetry(t *testing.T) {
	st := store.NewMemStore()
	ctx := context.Background()
	base := time.Date(2026, 4, 2, 9, 0, 0, 0, time.UTC)

	if err := st.InsertChunk(ctx, store.AudioChunk{
		ID: "poison-1", StationID: "st1", StartedAtUTC: base, EndedAtUTC: base.Add(2 * time.Minute),
		DurationSec: 120, TranscriptStatus: "pending",
	}); err != nil {
		t.Fatal(err)
	}
	if err := st.SaveTranscript(ctx, "poison-1", "w1", 1.0, []store.TranscriptSegment{
		{StartedAtUTC: base, EndedAtUTC: base.Add(10 * time.Second), Text: "Test segment text."},
	}); err != nil {
		t.Fatal(err)
	}

	worker := NewWorkerWithClient(config.EmbeddingsConfig{
		Enabled:       true,
		Model:         "bge-m3",
		WindowSeconds: 60,
		StrideSeconds: 30,
	}, st, failingEmbedder{model: "bge-m3", err: context.DeadlineExceeded}, nil)

	// Fail 3 times -> should transition from pending to failed.
	for i := 0; i < 3; i++ {
		if n := worker.ProcessBatch(ctx, 5); n != 0 {
			t.Fatalf("expected 0 completed on attempt %d, got %d", i+1, n)
		}
	}

	status := worker.Status(ctx)
	if status.FailedChunks != 1 || status.PendingChunks != 0 {
		t.Fatalf("expected 1 failed / 0 pending after 3 failures, got %+v", status)
	}

	// RetryFailedEmbedJobs should move it back to pending.
	requeued, err := st.RetryFailedEmbedJobs(ctx)
	if err != nil || requeued != 1 {
		t.Fatalf("expected 1 requeued embed job, got %d err=%v", requeued, err)
	}
	status = worker.Status(ctx)
	if status.FailedChunks != 0 || status.PendingChunks != 1 {
		t.Fatalf("expected 0 failed / 1 pending after retry, got %+v", status)
	}
}
