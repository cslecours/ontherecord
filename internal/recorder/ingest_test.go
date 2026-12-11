package recorder

import (
	"context"
	"log/slog"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/cslecours/ontherecord/internal/config"
	"github.com/cslecours/ontherecord/internal/storage"
	"github.com/cslecours/ontherecord/internal/store"
)

func TestIngestClosedAndRecovery(t *testing.T) {
	ctx := context.Background()
	tmp := t.TempDir()
	audioDir := filepath.Join(tmp, "audio")
	stagingDir := filepath.Join(audioDir, ".tmp")
	stationStaging := filepath.Join(stagingDir, "station-a")
	if err := os.MkdirAll(stationStaging, 0o755); err != nil {
		t.Fatal(err)
	}

	cfg, err := config.Parse([]byte(`
timezone: "America/Toronto"
storage:
  path: "` + audioDir + `"
  staging_path: "` + stagingDir + `"
encoding:
  chunk_minutes: 15
stations:
  - id: "station-a"
    name: "Alpha"
    stream_url: "https://stream.example.invalid/a.aac"
    recording_mode: "scheduled_shows_only"
    shows:
      - id: "morning"
        name: "Morning Show"
        days: ["daily"]
        start: "06:00"
        end: "09:00"
`))
	if err != nil {
		t.Fatalf("config.Parse: %v", err)
	}

	backend, err := storage.NewLocalFS(audioDir, stagingDir)
	if err != nil {
		t.Fatal(err)
	}
	st, err := store.OpenSQLite(filepath.Join(tmp, "test.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()

	// Create 2 staged files: one older closed file (11:00 UTC = 07:00 EDT during Morning Show),
	// and one active newest file (11:15 UTC).
	oldFile := filepath.Join(stationStaging, "20260610T110000Z.part.ogg")
	newFile := filepath.Join(stationStaging, "20260610T111500Z.part.ogg")
	if err := os.WriteFile(oldFile, []byte("fake-opus-data-chunk-1"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(newFile, []byte("fake-opus-data-chunk-2"), 0o644); err != nil {
		t.Fatal(err)
	}
	past := time.Now().Add(-10 * time.Second)
	_ = os.Chtimes(oldFile, past, past)
	_ = os.Chtimes(newFile, past, past)

	ing := newIngester(cfg, backend, st, slog.Default())
	ing.probeDur = func(_ context.Context, path string) (float64, error) {
		if filepath.Base(path) == "20260610T110000Z.part.ogg" {
			return 900.0, nil
		}
		return 120.0, nil
	}

	// Non-finalizing pass: only the older file should be ingested; newest stays untouched.
	n, _ := ing.ingestDir(ctx, cfg.Stations[0], stationStaging, false)
	if n != 1 {
		t.Fatalf("expected 1 closed file ingested, got %d", n)
	}
	if _, err := os.Stat(newFile); err != nil {
		t.Fatalf("expected active newest file to remain in staging: %v", err)
	}

	// Finalizing pass (crash recovery / shutdown): remaining file salvaged as partial.
	n, _ = ing.ingestDir(ctx, cfg.Stations[0], stationStaging, true)
	if n != 1 {
		t.Fatalf("expected 1 salvaged file ingested, got %d", n)
	}

	chunks, err := st.ListChunks(ctx, store.ChunkFilter{StationID: "station-a", Limit: 10})
	if err != nil {
		t.Fatal(err)
	}
	if len(chunks) != 2 {
		t.Fatalf("expected 2 chunks in store, got %d", len(chunks))
	}
	// Ordered DESC: chunks[0] is the 11:15 partial, chunks[1] is the 11:00 full chunk.
	if !chunks[0].IsPartial || chunks[0].ShowID != "morning" {
		t.Errorf("expected newest chunk partial + show=morning, got %+v", chunks[0])
	}
	if chunks[1].IsPartial || chunks[1].ShowName != "Morning Show" {
		t.Errorf("expected older chunk full + show='Morning Show', got %+v", chunks[1])
	}
}

func TestBuildFFmpegArgsIncludesOggFlush(t *testing.T) {
	cfg, err := config.Parse([]byte(`
timezone: "America/Toronto"
stations:
  - id: "station-a"
    stream_url: "https://stream.example.invalid/a.aac"
`))
	if err != nil {
		t.Fatal(err)
	}
	args := buildFFmpegArgs(cfg, cfg.Stations[0], cfg.Stations[0].StreamURL, "/tmp/staging/station-a")
	joined := ""
	for i, a := range args {
		if i > 0 {
			joined += " "
		}
		joined += a
	}
	if want := "-segment_format ogg -segment_format_options page_duration=2000000:flush_packets=1"; !containsSubstr(joined, want) {
		t.Fatalf("expected ffmpeg args to contain %q, got %q", want, joined)
	}
	if want := "-reconnect 1 -reconnect_streamed 1"; !containsSubstr(joined, want) {
		t.Fatalf("expected non-HLS ffmpeg args to contain %q, got %q", want, joined)
	}
}

func TestBuildFFmpegArgsOmitsReconnectStreamedForHLS(t *testing.T) {
	cfg, err := config.Parse([]byte(`
timezone: "America/Toronto"
stations:
  - id: "station-hls"
    stream_url: "https://stream.example.invalid/live/master.m3u8"
`))
	if err != nil {
		t.Fatal(err)
	}
	resolved := "https://stream.example.invalid/live/adaptive_96/chunklist_ao.m3u8"
	args := buildFFmpegArgs(cfg, cfg.Stations[0], resolved, "/tmp/staging/station-hls")
	joined := ""
	for i, a := range args {
		if i > 0 {
			joined += " "
		}
		joined += a
	}
	if containsSubstr(joined, "-reconnect_streamed") {
		t.Fatalf("HLS ffmpeg args must not include -reconnect_streamed, got %q", joined)
	}
	if want := "-reconnect 1 -reconnect_on_network_error 1 -reconnect_delay_max 30"; !containsSubstr(joined, want) {
		t.Fatalf("expected HLS ffmpeg args to contain %q, got %q", want, joined)
	}
}

func containsSubstr(s, sub string) bool {
	return len(sub) == 0 || (len(s) >= len(sub) && indexSubstr(s, sub) >= 0)
}

func indexSubstr(s, sub string) int {
	for i := 0; i <= len(s)-len(sub); i++ {
		if s[i:i+len(sub)] == sub {
			return i
		}
	}
	return -1
}

func TestFinalizePreservesShortChunks(t *testing.T) {
	ctx := context.Background()
	tmp := t.TempDir()
	audioDir := filepath.Join(tmp, "audio")
	stagingDir := filepath.Join(audioDir, ".tmp")
	stationStaging := filepath.Join(stagingDir, "station-a")
	if err := os.MkdirAll(stationStaging, 0o755); err != nil {
		t.Fatal(err)
	}

	cfg, err := config.Parse([]byte(`
timezone: "America/Toronto"
storage:
  path: "` + audioDir + `"
  staging_path: "` + stagingDir + `"
encoding:
  chunk_minutes: 15
stations:
  - id: "station-a"
    name: "Alpha"
    stream_url: "https://stream.example.invalid/a.aac"
`))
	if err != nil {
		t.Fatal(err)
	}
	backend, err := storage.NewLocalFS(audioDir, stagingDir)
	if err != nil {
		t.Fatal(err)
	}
	st, err := store.OpenSQLite(filepath.Join(tmp, "test.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()

	shortKeep := filepath.Join(stationStaging, "20260610T110000Z.part.ogg")
	tinyDrop := filepath.Join(stationStaging, "20260610T110100Z.part.ogg")
	if err := os.WriteFile(shortKeep, []byte("short-2.5s-chunk"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(tinyDrop, []byte("tiny-0.4s-chunk"), 0o644); err != nil {
		t.Fatal(err)
	}
	past := time.Now().Add(-10 * time.Second)
	_ = os.Chtimes(shortKeep, past, past)
	_ = os.Chtimes(tinyDrop, past, past)

	ing := newIngester(cfg, backend, st, slog.Default())
	ing.probeDur = func(_ context.Context, path string) (float64, error) {
		if filepath.Base(path) == "20260610T110000Z.part.ogg" {
			return 2.5, nil
		}
		return 0.4, nil
	}

	// Finalizing pass preserves >= 1.0s partial chunk on shutdown while still dropping < 1.0s noise.
	n, _ := ing.ingestDir(ctx, cfg.Stations[0], stationStaging, true)
	if n != 1 {
		t.Fatalf("expected 1 preserved short chunk, got %d", n)
	}
	chunks, err := st.ListChunks(ctx, store.ChunkFilter{StationID: "station-a", Limit: 10})
	if err != nil {
		t.Fatal(err)
	}
	if len(chunks) != 1 || chunks[0].DurationSec != 2.5 || !chunks[0].IsPartial {
		t.Fatalf("unexpected chunks after finalize: %+v", chunks)
	}
}

func TestStageRecoveryIsolatesLeftoverFiles(t *testing.T) {
	ctx := context.Background()
	tmp := t.TempDir()
	audioDir := filepath.Join(tmp, "audio")
	stagingDir := filepath.Join(audioDir, ".tmp")
	stationStaging := filepath.Join(stagingDir, "station-a")
	if err := os.MkdirAll(stationStaging, 0o755); err != nil {
		t.Fatal(err)
	}

	cfg, err := config.Parse([]byte(`
timezone: "America/Toronto"
storage:
  path: "` + audioDir + `"
  staging_path: "` + stagingDir + `"
stations:
  - id: "station-a"
    name: "Alpha"
    stream_url: "https://stream.example.invalid/a.aac"
`))
	if err != nil {
		t.Fatal(err)
	}
	backend, err := storage.NewLocalFS(audioDir, stagingDir)
	if err != nil {
		t.Fatal(err)
	}
	st, err := store.OpenSQLite(filepath.Join(tmp, "test.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()

	leftover := filepath.Join(stationStaging, "20260610T110000Z.part.ogg")
	if err := os.WriteFile(leftover, []byte("leftover-before-restart"), 0o644); err != nil {
		t.Fatal(err)
	}

	mgr := NewManager(cfg, backend, st, nil, slog.Default())
	mgr.ingester.probeDur = func(_ context.Context, _ string) (float64, error) { return 42.0, nil }

	pending := mgr.stageRecoveryFiles(cfg.Stations)
	if len(pending) != 1 {
		t.Fatalf("expected 1 station with pending recovery, got %d", len(pending))
	}
	// Original staging dir must now be clean so a new ffmpeg process can write safely.
	if _, err := os.Stat(leftover); !os.IsNotExist(err) {
		t.Fatalf("expected leftover file moved out of active staging dir")
	}

	// Simulate a brand-new active ffmpeg file appearing before background recovery runs.
	activeFile := filepath.Join(stationStaging, "20260610T111500Z.part.ogg")
	if err := os.WriteFile(activeFile, []byte("live-ffmpeg-writing"), 0o644); err != nil {
		t.Fatal(err)
	}

	mgr.ingestStagedRecovery(ctx, pending)

	// Active file must remain untouched; leftover file must be ingested and .recover removed.
	if _, err := os.Stat(activeFile); err != nil {
		t.Fatalf("expected live active file untouched by background recovery: %v", err)
	}
	if _, err := os.Stat(filepath.Join(stationStaging, recoverSubdirName)); !os.IsNotExist(err) {
		t.Fatalf("expected empty .recover directory removed")
	}
	chunks, err := st.ListChunks(ctx, store.ChunkFilter{StationID: "station-a", Limit: 10})
	if err != nil {
		t.Fatal(err)
	}
	if len(chunks) != 1 || chunks[0].DurationSec != 42.0 {
		t.Fatalf("expected 1 recovered chunk, got %+v", chunks)
	}
}

type mockWatchStore struct {
	store.Store
	notifyCh chan struct{}
}

func (m *mockWatchStore) WatchStationChanges(ctx context.Context, onChange func()) error {
	for {
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-m.notifyCh:
			onChange()
		}
	}
}

func TestManagerLiveReloadsStationsViaWatcher(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()

	tmp := t.TempDir()
	audioDir := filepath.Join(tmp, "audio")
	stagingDir := filepath.Join(audioDir, ".tmp")

	// Disabled stations never spawn ffmpeg, allowing deterministic supervisor reconciliation tests.
	cfg, err := config.Parse([]byte(`
timezone: "America/Toronto"
storage:
  path: "` + audioDir + `"
  staging_path: "` + stagingDir + `"
stations:
  - id: "station-a"
    name: "Alpha"
    enabled: false
    stream_url: "https://stream.example.invalid/a.aac"
`))
	if err != nil {
		t.Fatal(err)
	}
	backend, err := storage.NewLocalFS(audioDir, stagingDir)
	if err != nil {
		t.Fatal(err)
	}
	sqliteSt, err := store.OpenSQLite(filepath.Join(tmp, "test.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer sqliteSt.Close()

	if err := sqliteSt.ReplaceStations(ctx, cfg.Stations); err != nil {
		t.Fatal(err)
	}

	ws := &mockWatchStore{Store: sqliteSt, notifyCh: make(chan struct{}, 4)}
	mgr := NewManager(cfg, backend, ws, nil, slog.Default())
	mgr.syncPollInterval = time.Hour // isolate push notification path

	done := make(chan struct{})
	go func() {
		defer close(done)
		mgr.Run(ctx, cfg.Stations)
	}()

	// Wait for initial runner to register and capture its identity to verify it is not restarted.
	var runnerA *stationRunner
	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		mgr.mu.Lock()
		runnerA = mgr.runners["station-a"]
		mgr.mu.Unlock()
		if runnerA != nil {
			break
		}
		time.Sleep(10 * time.Millisecond)
	}
	if runnerA == nil {
		t.Fatalf("expected station-a supervisor to register")
	}

	// Add station-b in the DB and trigger push notification.
	disabled := false
	updated := append([]config.Station(nil), cfg.Stations...)
	updated = append(updated, config.Station{
		ID:        "station-b",
		Name:      "Beta",
		Enabled:   &disabled,
		StreamURL: "https://stream.example.invalid/b.aac",
	})
	if err := sqliteSt.ReplaceStations(ctx, updated); err != nil {
		t.Fatal(err)
	}
	ws.notifyCh <- struct{}{}

	deadline = time.Now().Add(2 * time.Second)
	foundB := false
	for time.Now().Before(deadline) {
		mgr.mu.Lock()
		_, foundB = mgr.runners["station-b"]
		mgr.mu.Unlock()
		if foundB {
			break
		}
		time.Sleep(10 * time.Millisecond)
	}
	if !foundB {
		t.Fatalf("expected station-b supervisor to start via StationChangeWatcher notification")
	}
	mgr.mu.Lock()
	afterA := mgr.runners["station-a"]
	mgr.mu.Unlock()
	if afterA != runnerA {
		t.Fatalf("expected unchanged station-a supervisor to remain running without restart")
	}

	cancel()
	select {
	case <-done:
	case <-time.After(3 * time.Second):
		t.Fatalf("manager.Run did not shut down promptly")
	}
}
