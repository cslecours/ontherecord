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

// ProcessBatch embeds up to limit pending transcribed chunks and returns how many succeeded.
func (w *Worker) ProcessBatch(ctx context.Context, limit int) int {
	if !w.Enabled() || !w.store.HasVectorSupport(ctx) {
		return 0
	}
	chunks, err := w.store.ListChunksNeedingEmbeddings(ctx, w.Model(), limit)
	if err != nil {
		w.setError("list pending embedding chunks: " + err.Error())
		w.log.Warn("embedding worker failed to list pending chunks", "err", err)
		return 0
	}
	done := 0
	for _, chunk := range chunks {
		if ctx.Err() != nil {
			break
		}
		if err := w.EmbedChunk(ctx, chunk); err != nil {
			w.setError(err.Error())
			w.log.Warn("failed to embed chunk", "chunk_id", chunk.ID, "err", err)
			// Stop this batch on endpoint errors to avoid hammering a down server.
			break
		}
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
	windows := BuildWindows(chunk, segs, w.cfg.WindowSeconds, w.cfg.StrideSeconds)
	if len(windows) == 0 {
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

	model := w.Model()
	for i := range windows {
		windows[i].Embedding = vecs[i]
		windows[i].EmbeddingDim = len(vecs[i])
		windows[i].EmbeddingModel = model
	}

	if err := w.store.ReplaceChunkWindows(ctx, chunk.ID, windows); err != nil {
		return fmt.Errorf("store chunk windows %s: %w", chunk.ID, err)
	}

	now := time.Now().UTC()
	w.mu.Lock()
	w.lastError = ""
	w.lastEmbeddedAtUTC = &now
	w.mu.Unlock()
	return nil
}

func (w *Worker) setError(msg string) {
	w.mu.Lock()
	w.lastError = msg
	w.mu.Unlock()
}
