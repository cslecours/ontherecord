package main

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"gopkg.in/yaml.v3"
)

type roundTripFunc func(*http.Request) (*http.Response, error)

func (f roundTripFunc) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

func TestDesktopSettingsSaveLoadAndValidate(t *testing.T) {
	tmp := t.TempDir()
	cfgPath := filepath.Join(tmp, "desktop.yaml")

	// Missing file returns defaults with existed=false.
	def, existed, err := LoadDesktopSettings(cfgPath)
	if err != nil {
		t.Fatalf("LoadDesktopSettings missing: %v", err)
	}
	if existed {
		t.Fatalf("expected existed=false for missing file")
	}
	if def.Mode != ModeLocal || def.ListenPort != DefaultListenPort || def.WorkerToken == "" {
		t.Fatalf("unexpected defaults: %+v", def)
	}

	// Remote mode requires valid URL.
	bad := def
	bad.Mode = ModeRemote
	bad.RemoteURL = "not-a-url"
	if err := SaveDesktopSettings(cfgPath, bad); err == nil {
		t.Fatalf("expected validation error for bad remote URL")
	}

	// Valid save + round-trip load.
	good := def
	good.Mode = ModeRemote
	good.RemoteURL = "https://ontherecord.example.lan/"
	good.ListenPort = 19090
	if err := SaveDesktopSettings(cfgPath, good); err != nil {
		t.Fatalf("SaveDesktopSettings failed: %v", err)
	}
	loaded, existed, err := LoadDesktopSettings(cfgPath)
	if err != nil || !existed {
		t.Fatalf("reload failed: existed=%v err=%v", existed, err)
	}
	if loaded.RemoteURL != "https://ontherecord.example.lan" {
		t.Fatalf("expected trailing slash trimmed, got %q", loaded.RemoteURL)
	}
	if loaded.ListenPort != 19090 {
		t.Fatalf("expected port 19090, got %d", loaded.ListenPort)
	}
}

func TestDiscoverBinariesFromBundleLayout(t *testing.T) {
	tmp := t.TempDir()
	// Simulate macOS OnTheRecord.app/Contents/{MacOS,Resources/{bin,postgres/bin}}
	macosDir := filepath.Join(tmp, "OnTheRecord.app", "Contents", "MacOS")
	resBin := filepath.Join(tmp, "OnTheRecord.app", "Contents", "Resources", "bin")
	pgBin := filepath.Join(tmp, "OnTheRecord.app", "Contents", "Resources", "postgres", "bin")
	pgLib := filepath.Join(tmp, "OnTheRecord.app", "Contents", "Resources", "postgres", "lib")
	for _, d := range []string{macosDir, resBin, pgBin, pgLib} {
		if err := os.MkdirAll(d, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	for _, f := range []string{
		filepath.Join(resBin, "ontherecord"),
		filepath.Join(resBin, "ffmpeg"),
		filepath.Join(resBin, "ffprobe"),
		filepath.Join(pgBin, "postgres"),
		filepath.Join(pgBin, "initdb"),
		filepath.Join(pgBin, "pg_ctl"),
		filepath.Join(pgBin, "createdb"),
	} {
		if err := os.WriteFile(f, []byte("#!/bin/sh\n"), 0o755); err != nil {
			t.Fatal(err)
		}
	}

	bins := discoverBinariesFrom(macosDir, tmp)
	if bins.OnTheRecord != filepath.Join(resBin, "ontherecord") {
		t.Fatalf("expected bundled ontherecord, got %q", bins.OnTheRecord)
	}
	if bins.FFmpeg != filepath.Join(resBin, "ffmpeg") {
		t.Fatalf("expected bundled ffmpeg, got %q", bins.FFmpeg)
	}
	if !bins.HasManagedPostgres() {
		t.Fatalf("expected HasManagedPostgres()=true, got %+v", bins)
	}
	if bins.PGLibDir != pgLib {
		t.Fatalf("expected PGLibDir=%q, got %q", pgLib, bins.PGLibDir)
	}
}

func TestEnsureServerConfigCreatesAndPreservesUserFields(t *testing.T) {
	dirs := NewAppDirs(t.TempDir())
	if err := dirs.Ensure(); err != nil {
		t.Fatal(err)
	}
	bins := ResolvedBinaries{
		FFmpeg:  "/bundle/bin/ffmpeg",
		FFprobe: "/bundle/bin/ffprobe",
	}
	cfg := defaultDesktopSettings()
	cfg.Timezone = "America/Toronto"
	cfg.StorageQuotaGB = 120

	if err := EnsureServerConfig(dirs, bins, cfg, "127.0.0.1:18080"); err != nil {
		t.Fatalf("EnsureServerConfig create: %v", err)
	}

	// Simulate user editing timezone and adding a custom top-level field.
	rawBytes, err := os.ReadFile(dirs.ServerCfg)
	if err != nil {
		t.Fatal(err)
	}
	var doc map[string]any
	if err := yaml.Unmarshal(rawBytes, &doc); err != nil {
		t.Fatal(err)
	}
	doc["glossary"] = []string{"Custom Term"}
	updated, _ := yaml.Marshal(doc)
	if err := os.WriteFile(dirs.ServerCfg, updated, 0o600); err != nil {
		t.Fatal(err)
	}

	// Re-running EnsureServerConfig with a new port updates listen_addr while keeping glossary.
	if err := EnsureServerConfig(dirs, bins, cfg, "127.0.0.1:18081"); err != nil {
		t.Fatalf("EnsureServerConfig update: %v", err)
	}
	rawBytes, _ = os.ReadFile(dirs.ServerCfg)
	var after map[string]any
	if err := yaml.Unmarshal(rawBytes, &after); err != nil {
		t.Fatal(err)
	}
	srv := after["server"].(map[string]any)
	if srv["listen_addr"] != "127.0.0.1:18081" {
		t.Fatalf("expected updated listen_addr, got %v", srv["listen_addr"])
	}
	enc := after["encoding"].(map[string]any)
	if enc["ffmpeg_path"] != "/bundle/bin/ffmpeg" {
		t.Fatalf("expected bundled ffmpeg_path, got %v", enc["ffmpeg_path"])
	}
	if _, ok := after["glossary"]; !ok {
		t.Fatalf("expected user glossary field to be preserved")
	}
}

func TestLauncherHandlerRemoteConnectAndLiveSummary(t *testing.T) {
	const remoteURL = "https://ontherecord.example.lan"
	mockClient := &http.Client{
		Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
			status := http.StatusOK
			body := ""
			switch r.URL.Path {
			case "/healthz":
				body = `{"status":"ok"}`
			case "/api/status":
				body = `{
					"Stations": [
						{"State": {"status": "recording"}},
						{"State": {"status": "idle_off_schedule"}}
					],
					"Transcription": {"Pending": 3, "Processing": 1}
				}`
			}
			return &http.Response{
				StatusCode: status,
				Header:     http.Header{"Content-Type": []string{"application/json"}},
				Body:       io.NopCloser(strings.NewReader(body)),
			}, nil
		}),
	}

	dirs := NewAppDirs(t.TempDir())
	if err := dirs.Ensure(); err != nil {
		t.Fatal(err)
	}
	sup := NewBackendSupervisor(dirs, ResolvedBinaries{}, defaultDesktopSettings())
	sup.httpClient = mockClient

	navCh := make(chan string, 1)
	h := NewLauncherHandler(sup, LauncherCallbacks{
		OnNavigate: func(u string) { navCh <- u },
	})

	// 1. Launcher root serves HTML.
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/", nil))
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), "OnTheRecord Desktop") {
		t.Fatalf("unexpected root response: %d", rec.Code)
	}

	// 2. Launcher stylesheet uses the design-system semantic tokens.
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/launcher.css", nil))
	if rec.Code != http.StatusOK ||
		rec.Header().Get("Content-Type") != "text/css; charset=utf-8" ||
		!strings.Contains(rec.Body.String(), "--color-accent-default") {
		t.Fatalf("unexpected launcher stylesheet response: %d", rec.Code)
	}

	// 3. Connect to mock remote server succeeds.
	body, _ := json.Marshal(DesktopSettings{Mode: ModeRemote, RemoteURL: remoteURL})
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/desktop-api/connect", bytes.NewReader(body)))
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200 on remote connect, got %d: %s", rec.Code, rec.Body.String())
	}
	if got := <-navCh; got != remoteURL {
		t.Fatalf("expected navigate to %s, got %s", remoteURL, got)
	}

	// 4. LiveSummary polls /api/status correctly.
	summary := sup.FetchLiveSummary(context.Background())
	if !summary.Reachable || summary.StationCount != 2 || summary.RecordingCount != 1 || summary.PendingJobs != 4 {
		t.Fatalf("unexpected live summary: %+v", summary)
	}
}

func TestLogRingBounding(t *testing.T) {
	ring := NewLogRing(3)
	ring.Add("one")
	ring.Add("two")
	ring.Add("three")
	ring.Add("four")
	snap := ring.Snapshot()
	if len(snap) != 3 {
		t.Fatalf("expected 3 lines, got %d", len(snap))
	}
	if !strings.HasSuffix(snap[0], "two") || !strings.HasSuffix(snap[2], "four") {
		t.Fatalf("unexpected ring contents: %v", snap)
	}
}
