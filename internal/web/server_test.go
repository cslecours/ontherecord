package web

import (
	"compress/gzip"
	"context"
	"encoding/json"
	"io"
	"io/fs"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"testing/fstest"
	"time"

	"github.com/cslecours/ontherecord/internal/config"
	"github.com/cslecours/ontherecord/internal/storage"
	"github.com/cslecours/ontherecord/internal/store"
)

func setupTestServer(t *testing.T) (*Server, *storage.LocalFS, *store.MemStore, string) {
	t.Helper()
	tmp := t.TempDir()
	audioDir := filepath.Join(tmp, "audio")
	stagingDir := filepath.Join(audioDir, ".tmp")

	cfg, err := config.Parse([]byte(`
timezone: "America/Toronto"
database:
  host: "127.0.0.1"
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
	st := store.NewMemStore()
	t.Cleanup(func() { _ = st.Close() })

	srv, err := NewServer(cfg, st, backend, nil)
	if err != nil {
		t.Fatal(err)
	}
	return srv, backend, st, stagingDir
}

func seedChunk(t *testing.T, backend *storage.LocalFS, st *store.MemStore, stagingDir, id, showID, showName string, started time.Time, dur time.Duration, payload []byte) {
	t.Helper()
	ctx := context.Background()
	src := filepath.Join(stagingDir, id+".ogg")
	if err := os.WriteFile(src, payload, 0o644); err != nil {
		t.Fatal(err)
	}
	key := backend.ObjectKey("station-alpha", started, "ogg")
	size, sum, err := backend.PutFromFile(ctx, key, src)
	if err != nil {
		t.Fatal(err)
	}
	if err := st.InsertChunk(ctx, store.AudioChunk{
		ID:             id,
		StationID:      "station-alpha",
		ShowID:         showID,
		ShowName:       showName,
		ObjectKey:      key,
		StorageBackend: backend.Name(),
		StartedAtUTC:   started,
		EndedAtUTC:     started.Add(dur),
		DurationSec:    dur.Seconds(),
		SizeBytes:      size,
		SHA256:         sum,
	}); err != nil {
		t.Fatal(err)
	}
}

func TestWebHealthRangeTimelineAndClip(t *testing.T) {
	srv, backend, st, stagingDir := setupTestServer(t)

	// 2026-06-10 11:00 UTC = 07:00 EDT
	t1 := time.Date(2026, 6, 10, 11, 0, 0, 0, time.UTC)
	t2 := time.Date(2026, 6, 10, 11, 15, 0, 0, time.UTC)
	seedChunk(t, backend, st, stagingDir, "chunk-1", "morning", "Morning Show", t1, 15*time.Minute, []byte("0123456789abcdefghijklmnopqrstuvwxyz"))
	seedChunk(t, backend, st, stagingDir, "chunk-2", "morning", "Morning Show", t2, 15*time.Minute, []byte("ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789"))

	// 1. /healthz
	rec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/healthz", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("/healthz expected 200, got %d: %s", rec.Code, rec.Body.String())
	}

	// 2. SPA routes return 200 HTML
	for _, route := range []string{"/", "/listen", "/status", "/chunks"} {
		rec = httptest.NewRecorder()
		srv.Handler().ServeHTTP(rec, httptest.NewRequest(http.MethodGet, route, nil))
		if rec.Code != http.StatusOK || !strings.Contains(rec.Header().Get("Content-Type"), "text/html") {
			t.Fatalf("%s expected 200 text/html, got %d (%s)", route, rec.Code, rec.Header().Get("Content-Type"))
		}
	}

	// 3. HTTP Byte-Range audio streaming
	req := httptest.NewRequest(http.MethodGet, "/audio/chunk-1", nil)
	req.Header.Set("Range", "bytes=0-9")
	rec = httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec, req)
	if rec.Code != http.StatusPartialContent || rec.Body.String() != "0123456789" {
		t.Fatalf("/audio/chunk-1 Range expected 206 '0123456789', got %d %q", rec.Code, rec.Body.String())
	}

	// 4. /api/timeline returns ASC chunks, merged show block, and available_dates
	rec = httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/timeline?station=station-alpha&date=2026-06-10", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("/api/timeline expected 200, got %d: %s", rec.Code, rec.Body.String())
	}
	var tl timelineResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &tl); err != nil {
		t.Fatalf("decode timeline JSON: %v", err)
	}
	if len(tl.Chunks) != 2 || tl.Chunks[0].ID != "chunk-1" || tl.Chunks[1].ID != "chunk-2" {
		t.Fatalf("expected 2 ASC chunks, got %+v", tl.Chunks)
	}
	if len(tl.ShowBlocks) != 1 || tl.ShowBlocks[0].ShowName != "Morning Show" {
		t.Fatalf("expected 1 merged show block, got %+v", tl.ShowBlocks)
	}
	if len(tl.AvailableDates) != 1 || tl.AvailableDates[0] != "2026-06-10" {
		t.Fatalf("expected available_dates=[2026-06-10], got %+v", tl.AvailableDates)
	}

	// 5. /api/clip validates max duration (>60m)
	rec = httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/clip?station=station-alpha&start=2026-06-10T11:00:00Z&end=2026-06-10T12:30:00Z", nil))
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 for >60m clip, got %d", rec.Code)
	}

	// 6. /api/clip invokes renderer across chunk-1 + chunk-2 boundary with exact offset & duration
	var gotOffset, gotDur float64
	var gotFormat string
	var gotConcat string
	srv.renderClip = func(_ context.Context, listPath string, offsetSec, durSec float64, format, outPath string) error {
		b, err := os.ReadFile(listPath)
		if err != nil {
			return err
		}
		gotConcat = string(b)
		gotOffset = offsetSec
		gotDur = durSec
		gotFormat = format
		return os.WriteFile(outPath, []byte("EXPORTED_MP3_BYTES"), 0o644)
	}

	rec = httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/clip?station=station-alpha&start=2026-06-10T11:10:00Z&end=2026-06-10T11:20:00Z&format=mp3", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("/api/clip expected 200, got %d: %s", rec.Code, rec.Body.String())
	}
	if gotFormat != "mp3" || gotOffset != 600 || gotDur != 600 {
		t.Fatalf("unexpected clip render params: format=%s offset=%.1f dur=%.1f", gotFormat, gotOffset, gotDur)
	}
	if strings.Count(gotConcat, "file '") != 2 {
		t.Fatalf("expected 2 files in ffconcat list, got:\n%s", gotConcat)
	}
	if rec.Body.String() != "EXPORTED_MP3_BYTES" || !strings.Contains(rec.Header().Get("Content-Disposition"), ".mp3") {
		t.Fatalf("unexpected clip response body=%q cd=%q", rec.Body.String(), rec.Header().Get("Content-Disposition"))
	}
}

func TestGzipAndAssetCaching(t *testing.T) {
	srv, backend, st, stagingDir := setupTestServer(t)
	t1 := time.Date(2026, 6, 10, 11, 0, 0, 0, time.UTC)
	seedChunk(t, backend, st, stagingDir, "chunk-gz", "morning", "Morning Show", t1, 5*time.Minute, []byte("RAW_AUDIO_BYTES"))

	// 1. JSON API compresses when Accept-Encoding: gzip is sent.
	req := httptest.NewRequest(http.MethodGet, "/api/status", nil)
	req.Header.Set("Accept-Encoding", "gzip, deflate")
	rec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("/api/status expected 200, got %d", rec.Code)
	}
	if rec.Header().Get("Content-Encoding") != "gzip" {
		t.Fatalf("expected Content-Encoding: gzip, got %q", rec.Header().Get("Content-Encoding"))
	}
	if !strings.Contains(rec.Header().Get("Vary"), "Accept-Encoding") {
		t.Fatalf("expected Vary: Accept-Encoding, got %q", rec.Header().Get("Vary"))
	}
	gzr, err := gzip.NewReader(rec.Body)
	if err != nil {
		t.Fatalf("open gzip reader: %v", err)
	}
	defer gzr.Close()
	raw, err := io.ReadAll(gzr)
	if err != nil {
		t.Fatalf("read gzip body: %v", err)
	}
	var status map[string]any
	if err := json.Unmarshal(raw, &status); err != nil {
		t.Fatalf("unmarshal decompressed status: %v", err)
	}

	// 2. Audio streaming skips gzip even when Accept-Encoding: gzip is sent.
	req = httptest.NewRequest(http.MethodGet, "/audio/chunk-gz", nil)
	req.Header.Set("Accept-Encoding", "gzip")
	rec = httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec, req)
	if rec.Code != http.StatusOK || rec.Header().Get("Content-Encoding") != "" || rec.Body.String() != "RAW_AUDIO_BYTES" {
		t.Fatalf("expected uncompressed audio, got code=%d enc=%q body=%q", rec.Code, rec.Header().Get("Content-Encoding"), rec.Body.String())
	}

	// 3. Hashed assets under /assets/ get immutable Cache-Control + gzip compression.
	var assetPath string
	_ = fs.WalkDir(srv.distFS, "assets", func(p string, d fs.DirEntry, err error) error {
		if err == nil && !d.IsDir() && strings.HasSuffix(p, ".js") && assetPath == "" {
			assetPath = "/" + p
		}
		return nil
	})
	if assetPath != "" {
		req = httptest.NewRequest(http.MethodGet, assetPath, nil)
		req.Header.Set("Accept-Encoding", "gzip")
		rec = httptest.NewRecorder()
		srv.Handler().ServeHTTP(rec, req)
		if rec.Code != http.StatusOK {
			t.Fatalf("%s expected 200, got %d", assetPath, rec.Code)
		}
		if cc := rec.Header().Get("Cache-Control"); !strings.Contains(cc, "immutable") {
			t.Fatalf("%s expected immutable Cache-Control, got %q", assetPath, cc)
		}
		if rec.Header().Get("Content-Encoding") != "gzip" {
			t.Fatalf("%s expected Content-Encoding: gzip, got %q", assetPath, rec.Header().Get("Content-Encoding"))
		}
	}
}

func TestHealthzReadOnlyStorageMode(t *testing.T) {
	srv, _, _, stagingDir := setupTestServer(t)
	srv.SetReadOnlyStorage(true)

	// Remove staging dir to ensure read-only web mode doesn't attempt to write to staging.
	if err := os.RemoveAll(stagingDir); err != nil {
		t.Fatal(err)
	}

	req := httptest.NewRequest(http.MethodGet, "/healthz", nil)
	rec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200 in read-only storage mode, got %d: %s", rec.Code, rec.Body.String())
	}
	if _, err := os.Stat(stagingDir); !os.IsNotExist(err) {
		t.Fatalf("expected read-only healthz not to recreate staging directory")
	}
}

func TestPWAShellManifestAndServiceWorker(t *testing.T) {
	srv, _, _, _ := setupTestServer(t)

	mockDist := fstest.MapFS{
		"index.html":            &fstest.MapFile{Data: []byte("<!doctype html><title>ontherecord</title>")},
		"manifest.webmanifest":  &fstest.MapFile{Data: []byte(`{"name":"ontherecord","start_url":"/listen"}`)},
		"sw.js":                 &fstest.MapFile{Data: []byte("self.addEventListener('fetch', () => {});")},
		"icon-192.png":          &fstest.MapFile{Data: []byte("\x89PNG\r\n\x1a\n192")},
		"icon-maskable-512.png": &fstest.MapFile{Data: []byte("\x89PNG\r\n\x1a\n512")},
	}
	srv.distFS = mockDist
	srv.fileServer = http.FileServer(http.FS(mockDist))

	// /index.html must serve 200 OK directly (never http.FileServer's 301 redirect to "./").
	for _, p := range []string{"/", "/index.html", "/listen"} {
		rec := httptest.NewRecorder()
		srv.Handler().ServeHTTP(rec, httptest.NewRequest(http.MethodGet, p, nil))
		if rec.Code != http.StatusOK {
			t.Fatalf("GET %s expected 200, got %d (location=%q)", p, rec.Code, rec.Header().Get("Location"))
		}
		if loc := rec.Header().Get("Location"); loc != "" {
			t.Fatalf("GET %s must not redirect, got Location=%q", p, loc)
		}
		if ct := rec.Header().Get("Content-Type"); !strings.HasPrefix(ct, "text/html") {
			t.Fatalf("GET %s expected text/html Content-Type, got %q", p, ct)
		}
		if cc := rec.Header().Get("Cache-Control"); cc != "no-cache" {
			t.Fatalf("GET %s expected Cache-Control: no-cache, got %q", p, cc)
		}
		if !strings.Contains(rec.Body.String(), "<title>ontherecord</title>") {
			t.Fatalf("GET %s unexpected body: %q", p, rec.Body.String())
		}
	}

	// /manifest.webmanifest serves proper manifest MIME type and no-cache.
	rec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/manifest.webmanifest", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("GET /manifest.webmanifest expected 200, got %d", rec.Code)
	}
	if ct := rec.Header().Get("Content-Type"); ct != "application/manifest+json; charset=utf-8" {
		t.Fatalf("manifest Content-Type = %q", ct)
	}
	if cc := rec.Header().Get("Cache-Control"); cc != "no-cache" {
		t.Fatalf("manifest Cache-Control = %q", cc)
	}

	// /sw.js serves with Service-Worker-Allowed: / and no-cache.
	rec = httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/sw.js", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("GET /sw.js expected 200, got %d", rec.Code)
	}
	if swa := rec.Header().Get("Service-Worker-Allowed"); swa != "/" {
		t.Fatalf("sw.js Service-Worker-Allowed = %q, want /", swa)
	}
	if cc := rec.Header().Get("Cache-Control"); cc != "no-cache" {
		t.Fatalf("sw.js Cache-Control = %q", cc)
	}

	// PWA icons serve 200 OK without SPA fallback.
	for _, icon := range []string{"/icon-192.png", "/icon-maskable-512.png"} {
		rec = httptest.NewRecorder()
		srv.Handler().ServeHTTP(rec, httptest.NewRequest(http.MethodGet, icon, nil))
		if rec.Code != http.StatusOK {
			t.Fatalf("GET %s expected 200, got %d", icon, rec.Code)
		}
		if !strings.HasPrefix(rec.Body.String(), "\x89PNG") {
			t.Fatalf("GET %s expected PNG payload, got %q", icon, rec.Body.String())
		}
	}

	// Unknown /api/* and /audio/* paths must return 404, not SPA index.html.
	for _, missing := range []string{"/api/does-not-exist", "/audio/does-not-exist"} {
		rec = httptest.NewRecorder()
		srv.Handler().ServeHTTP(rec, httptest.NewRequest(http.MethodGet, missing, nil))
		if rec.Code != http.StatusNotFound {
			t.Fatalf("GET %s expected 404, got %d", missing, rec.Code)
		}
	}
}
