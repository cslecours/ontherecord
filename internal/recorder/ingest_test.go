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
