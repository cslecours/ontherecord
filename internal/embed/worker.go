package embed

import (
	"context"
	"fmt"
	"log/slog"
	"sync"
	"time"

	"github.com/cslecours/ontherecord/internal/config"
	"github.com/cslecours/ontherecord/internal/store"
)

// Embedder is the minimal interface used by Worker and web handlers (mockable in tests).
type Embedder interface {
	Model() string
	Embed(ctx context.Context, texts []string) ([][]float32, error)
	EmbedOne(ctx context.Context, text string) ([]float32, error)
}

// Status summarizes embedding readiness, backfill progress, and worker health.
type Status struct {
	Enabled           bool       `json:"enabled"`
	VectorReady       bool       `json:"vector_ready"`
	Model             string     `json:"model,omitempty"`
	EmbeddedChunks    int64      `json:"embedded_chunks"`
	PendingChunks     int64      `json:"pending_chunks"`
	ProcessingChunks  int64      `json:"processing_chunks"`
	FailedChunks      int64      `json:"failed_chunks"`
	TotalWindows      int64      `json:"total_windows"`
	LastError         string     `json:"last_error,omitempty"`
	LastEmbeddedAtUTC *time.Time `json:"last_embedded_at_utc,omitempty"`
}

// Worker asynchronously embeds transcribed chunks into sliding transcript_windows
// and serves live query embeddings for semantic/hybrid search.
type Worker struct {
	cfg      config.EmbeddingsConfig
	store    store.Store
	client   Embedder
	log      *slog.Logger
	notifyCh chan struct{}

	mu                sync.RWMutex
	lastError         string
	lastEmbeddedAtUTC *time.Time
	onChunkEmbedded   func(ctx context.Context, chunk store.AudioChunk, windows []store.TranscriptWindow)
}

// SetOnChunkEmbedded registers a post-embedding callback invoked after a chunk's windows
// are persisted (e.g. for semantic watchlist evaluation).
func (w *Worker) SetOnChunkEmbedded(fn func(ctx context.Context, chunk store.AudioChunk, windows []store.TranscriptWindow)) {
	if w == nil {
		return
	}
	w.mu.Lock()
	w.onChunkEmbedded = fn
	w.mu.Unlock()
}

// NewWorker constructs an embedding worker from config. If cfg.Enabled is false,
// client is nil and the worker only reports disabled status.
func NewWorker(cfg config.EmbeddingsConfig, st store.Store, log *slog.Logger) *Worker {
	if log == nil {
		log = slog.Default()
	}
	var client Embedder
	if cfg.Enabled {
		client = NewClient(cfg.APIURL, cfg.APIKey, cfg.Model, cfg.Dimensions, cfg.BatchSize)
	}
	return NewWorkerWithClient(cfg, st, client, log)
}

// NewWorkerWithClient constructs an embedding worker with a custom/mock Embedder.
func NewWorkerWithClient(cfg config.EmbeddingsConfig, st store.Store, client Embedder, log *slog.Logger) *Worker {
	if log == nil {
		log = slog.Default()
	}
	return &Worker{
		cfg:      cfg,
		store:    st,
		client:   client,
		log:      log,
		notifyCh: make(chan struct{}, 1),
	}
}

func (w *Worker) Enabled() bool {
	return w != nil && w.cfg.Enabled && w.client != nil
}

func (w *Worker) Model() string {
	if w == nil {
		return ""
	}
	if w.client != nil {
		return w.client.Model()
	}
	return w.cfg.Model
}

// Notify signals the background worker that new transcripts are ready to embed.
func (w *Worker) Notify() {
	if !w.Enabled() {
		return
	}
	select {
	case w.notifyCh <- struct{}{}:
	default:
	}
}

// EmbedQuery generates a dense vector for a live search query.
func (w *Worker) EmbedQuery(ctx context.Context, query string) ([]float32, error) {
	if !w.Enabled() {
		return nil, fmt.Errorf("embeddings are not enabled")
	}
	return w.client.EmbedOne(ctx, query)
}

// Status returns combined DB backfill stats and live worker health.
func (w *Worker) Status(ctx context.Context) Status {
	if w == nil {
		return Status{}
	}
	st, err := w.store.EmbeddingStats(ctx, w.Model())
	w.mu.RLock()
	lastErr := w.lastError
	lastAt := w.lastEmbeddedAtUTC
	w.mu.RUnlock()

	if err != nil && lastErr == "" {
		lastErr = err.Error()
	}
	return Status{
		Enabled:           w.Enabled(),
		VectorReady:       st.VectorReady,
		Model:             w.Model(),
		EmbeddedChunks:    st.EmbeddedChunks,
		PendingChunks:     st.PendingChunks,
		ProcessingChunks:  st.ProcessingChunks,
		FailedChunks:      st.FailedChunks,
		TotalWindows:      st.TotalWindows,
		LastError:         lastErr,
		LastEmbeddedAtUTC: lastAt,
	}
}

// Run loops until ctx is cancelled, embedding any chunks missing vectors for the configured model.
func (w *Worker) Run(ctx context.Context) {
	if !w.Enabled() {
		return
	}
	if !w.store.HasVectorSupport(ctx) {
		msg := "pgvector extension not available in PostgreSQL; switch database image to pgvector/pgvector:pg18"
		w.setError(msg)
		w.log.Warn(msg)
		return
	}

	interval := w.cfg.PollInterval
	if interval <= 0 {
		interval = 15 * time.Second
	}
	w.log.Info("embedding backfill worker started",
		"model", w.Model(),
		"window_sec", w.cfg.WindowSeconds,
		"stride_sec", w.cfg.StrideSeconds,
		"poll_interval", interval.String(),
	)

	// Drain immediately on startup, then react to notifications or poll ticks.
	w.ProcessBatch(ctx, 10)

	ticker := time.NewTicker(interval)
	defer ticker.Stop()

	for {
		select {
		case <-ctx.Done():
			return
		case <-w.notifyCh:
			w.ProcessBatch(ctx, 10)
		case <-ticker.C:
			w.ProcessBatch(ctx, 10)
		}
	}
}

const localEmbedWorkerID = "embedder-local"

func (w *Worker) reportPresence(ctx context.Context, state, detail, chunkID string, speedRT float64, completedDelta int64) {
	_ = w.store.UpsertWorkerPresence(ctx, store.WorkerNode{
		WorkerID:       localEmbedWorkerID,
		Backend:        "embedder",
		ModelID:        w.Model(),
		State:          state,
		StateDetail:    detail,
		CurrentChunkID: chunkID,
		HostLoad:       -1,
		LastSpeedRT:    speedRT,
		LastSeenAtUTC:  time.Now().UTC(),
	}, completedDelta)
}

// ProcessBatch claims and embeds up to limit pending transcribed chunks and returns how many succeeded.
func (w *Worker) ProcessBatch(ctx context.Context, limit int) int {
	if !w.Enabled() || !w.store.HasVectorSupport(ctx) {
		return 0
	}
	if limit <= 0 {
		limit = 10
	}
	model := w.Model()
	done := 0
	for i := 0; i < limit; i++ {
		if ctx.Err() != nil {
			break
		}
		chunk, err := w.store.ClaimNextEmbedJob(ctx, localEmbedWorkerID, model, 5*time.Minute)
		if err != nil {
			w.setError("claim embed job: " + err.Error())
			w.log.Warn("embedding worker failed to claim chunk", "err", err)
			w.reportPresence(ctx, "idle", "claim error", "", 0, 0)
			break
		}
		if chunk == nil {
			if done == 0 {
				w.reportPresence(ctx, "idle", "", "", 0, 0)
			}
			break
		}
		w.reportPresence(ctx, "working", "embedding passages", chunk.ID, 0, 0)
		t0 := time.Now()
		if err := w.EmbedChunk(ctx, *chunk); err != nil {
			w.setError(err.Error())
			w.log.Warn("failed to embed chunk", "chunk_id", chunk.ID, "err", err)
			_ = w.store.FailEmbedJob(ctx, chunk.ID, localEmbedWorkerID, err.Error(), true)
			w.reportPresence(ctx, "idle", "last embed failed", "", 0, 0)
			// Stop this batch on endpoint errors to avoid hammering a down server.
			break
		}
		wallSec := time.Since(t0).Seconds()
		speedRT := 0.0
		if wallSec > 0 && chunk.DurationSec > 0 {
			speedRT = chunk.DurationSec / wallSec
		}
		w.reportPresence(ctx, "idle", "", "", speedRT, 1)
		done++
	}
	return done
}

// EmbedChunk builds sliding windows for a single chunk, calls the embeddings API, and persists them.
func (w *Worker) EmbedChunk(ctx context.Context, chunk store.AudioChunk) error {
	segs, err := w.store.ListChunkTranscriptSegments(ctx, chunk.ID)
	if err != nil {
		return fmt.Errorf("load segments for chunk %s: %w", chunk.ID, err)
	}
	model := w.Model()
	windows := BuildWindows(chunk, segs, w.cfg.WindowSeconds, w.cfg.StrideSeconds)
	if len(windows) == 0 {
		if err := w.store.CompleteEmbedJob(ctx, chunk.ID, localEmbedWorkerID, model, nil); err != nil {
			return fmt.Errorf("complete empty embed job %s: %w", chunk.ID, err)
		}
		return nil
	}

	texts := make([]string, len(windows))
	for i, win := range windows {
		texts[i] = win.Text
	}
	vecs, err := w.client.Embed(ctx, texts)
	if err != nil {
		return err
	}
	if len(vecs) != len(windows) {
		return fmt.Errorf("embedding count mismatch for chunk %s: got %d, want %d", chunk.ID, len(vecs), len(windows))
	}

	for i := range windows {
		windows[i].Embedding = vecs[i]
		windows[i].EmbeddingDim = len(vecs[i])
		windows[i].EmbeddingModel = model
	}

	if err := w.store.CompleteEmbedJob(ctx, chunk.ID, localEmbedWorkerID, model, windows); err != nil {
		return fmt.Errorf("store chunk windows %s: %w", chunk.ID, err)
	}

	now := time.Now().UTC()
	w.mu.Lock()
	w.lastError = ""
	w.lastEmbeddedAtUTC = &now
	cb := w.onChunkEmbedded
	w.mu.Unlock()
	if cb != nil {
		cb(ctx, chunk, windows)
	}
	return nil
}

func (w *Worker) setError(msg string) {
	w.mu.Lock()
	w.lastError = msg
	w.mu.Unlock()
}
