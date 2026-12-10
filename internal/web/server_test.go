package web

import (
	"context"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/cslecours/ontherecord/internal/config"
	"github.com/cslecours/ontherecord/internal/storage"
	"github.com/cslecours/ontherecord/internal/store"
)

func TestWebDashboardHealthAndRangeAudio(t *testing.T) {
	ctx := context.Background()
	tmp := t.TempDir()
	audioDir := filepath.Join(tmp, "audio")
	stagingDir := filepath.Join(audioDir, ".tmp")

	cfg, err := config.Parse([]byte(`
timezone: "America/Toronto"
storage:
  path: "` + audioDir + `"
  staging_path: "` + stagingDir + `"
stations:
  - id: "station-alpha"
    name: "Alpha Talk"
    stream_url: "https://stream.example.invalid/alpha.aac"
`))
	if err != nil {
		t.Fatal(err)
	}

	backend, err := storage.NewLocalFS(audioDir, stagingDir)
	if err != nil {
		t.Fatal(err)
	}
	st, err := store.OpenSQLite(filepath.Join(tmp, "web.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()

	// Seed one audio chunk.
	src := filepath.Join(stagingDir, "seed.ogg")
	payload := []byte("0123456789abcdefghijklmnopqrstuvwxyz")
	if err := os.WriteFile(src, payload, 0o644); err != nil {
		t.Fatal(err)
	}
	started := time.Date(2026, 6, 10, 12, 0, 0, 0, time.UTC)
	key := backend.ObjectKey("station-alpha", started, "ogg")
	size, sum, err := backend.PutFromFile(ctx, key, src)
	if err != nil {
		t.Fatal(err)
	}
	if err := st.InsertChunk(ctx, store.AudioChunk{
		ID:             "chunk-1",
		StationID:      "station-alpha",
		ShowID:         "morning",
		ShowName:       "Morning Show",
		ObjectKey:      key,
		StorageBackend: backend.Name(),
		StartedAtUTC:   started,
		EndedAtUTC:     started.Add(15 * time.Minute),
		DurationSec:    900,
		SizeBytes:      size,
		SHA256:         sum,
	}); err != nil {
		t.Fatal(err)
	}

	srv, err := NewServer(cfg, st, backend, nil)
	if err != nil {
		t.Fatal(err)
	}

	// 1. /healthz
	rec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/healthz", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("/healthz expected 200, got %d: %s", rec.Code, rec.Body.String())
	}

	// 2. Dashboard HTML
	rec = httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/", nil))
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), "Alpha Talk") {
		t.Fatalf("/ expected 200 containing Alpha Talk, got %d", rec.Code)
	}

	// 3. Chunks HTML
	rec = httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/chunks?station=station-alpha", nil))
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), "/audio/chunk-1") {
		t.Fatalf("/chunks expected 200 containing /audio/chunk-1, got %d", rec.Code)
	}

	// 4. HTTP Byte-Range audio streaming
	req := httptest.NewRequest(http.MethodGet, "/audio/chunk-1", nil)
	req.Header.Set("Range", "bytes=0-9")
	rec = httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec, req)
	if rec.Code != http.StatusPartialContent {
		t.Fatalf("/audio/chunk-1 Range expected 206, got %d", rec.Code)
	}
	if rec.Body.String() != "0123456789" {
		t.Fatalf("unexpected Range body %q", rec.Body.String())
	}
}
