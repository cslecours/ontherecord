package main

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"gopkg.in/yaml.v3"
)

// LogRing keeps the most recent log lines in memory for the launcher UI.
type LogRing struct {
	mu    sync.Mutex
	max   int
	lines []string
}

func NewLogRing(max int) *LogRing {
	if max <= 0 {
		max = 200
	}
	return &LogRing{max: max}
}

func (l *LogRing) Add(line string) {
	line = strings.TrimRight(line, "\r\n")
	if line == "" {
		return
	}
	ts := time.Now().Format("15:04:05")
	l.mu.Lock()
	l.lines = append(l.lines, ts+" "+line)
	if len(l.lines) > l.max {
		l.lines = append([]string(nil), l.lines[len(l.lines)-l.max:]...)
	}
	l.mu.Unlock()
}

func (l *LogRing) Addf(format string, args ...any) {
	l.Add(fmt.Sprintf(format, args...))
}

func (l *LogRing) Snapshot() []string {
	l.mu.Lock()
	defer l.mu.Unlock()
	out := make([]string, len(l.lines))
	copy(out, l.lines)
	return out
}

// BackendSupervisor manages the full desktop runtime lifecycle:
// either a local Postgres + `ontherecord serve` stack or a remote server connection.
type BackendSupervisor struct {
	dirs     AppDirs
	bins     ResolvedBinaries
	logs     *LogRing
	pg       *PostgresManager
	settings DesktopSettings

	mu         sync.RWMutex
	state      string // "idle" | "starting" | "ready" | "error"
	lastError  string
	targetURL  string
	cmd        *exec.Cmd
	waitCh     chan error
	logFile    *os.File
	onChange   func(RuntimeStatus)
	httpClient *http.Client
}

// RuntimeStatus summarizes the launcher state for both the UI and system tray.
type RuntimeStatus struct {
	State      string           `json:"state"`
	Mode       string           `json:"mode"`
	TargetURL  string           `json:"target_url"`
	LastError  string           `json:"last_error,omitempty"`
	DataDir    string           `json:"data_dir"`
	Settings   DesktopSettings  `json:"settings"`
	Binaries   ResolvedBinaries `json:"binaries"`
	Logs       []string         `json:"logs"`
	CanLocal   bool             `json:"can_local"`
	NeedsDB    bool             `json:"needs_db"`
	AutoPGUsed bool             `json:"auto_pg_used"`
}

// LiveSummary is polled from /api/status to populate the system tray menu.
type LiveSummary struct {
	Reachable       bool
	RecordingCount  int
	StationCount    int
	ActiveError     string
	TranscribedPct  int
	PendingJobs     int
}

func NewBackendSupervisor(dirs AppDirs, bins ResolvedBinaries, settings DesktopSettings) *BackendSupervisor {
	logs := NewLogRing(300)
	return &BackendSupervisor{
		dirs:     dirs,
		bins:     bins,
		logs:     logs,
		pg:       NewPostgresManager(dirs, bins, logs),
		settings: settings,
		state:    "idle",
	}
}

func (s *BackendSupervisor) SetOnChange(fn func(RuntimeStatus)) {
	s.mu.Lock()
	s.onChange = fn
	s.mu.Unlock()
}

func (s *BackendSupervisor) Status() RuntimeStatus {
	s.mu.RLock()
	defer s.mu.RUnlock()
	hasDB := s.settings.DatabaseDSN != "" || strings.TrimSpace(os.Getenv("DATABASE_URL")) != "" || s.bins.HasManagedPostgres()
	return RuntimeStatus{
		State:      s.state,
		Mode:       s.settings.Mode,
		TargetURL:  s.targetURL,
		LastError:  s.lastError,
		DataDir:    s.dirs.Base,
		Settings:   s.settings,
		Binaries:   s.bins,
		Logs:       s.logs.Snapshot(),
		CanLocal:   s.bins.OnTheRecord != "" && hasDB,
		NeedsDB:    !hasDB,
		AutoPGUsed: s.settings.DatabaseDSN == "" && strings.TrimSpace(os.Getenv("DATABASE_URL")) == "" && s.bins.HasManagedPostgres(),
	}
}

func (s *BackendSupervisor) emitChange() {
	s.mu.RLock()
	fn := s.onChange
	s.mu.RUnlock()
	if fn != nil {
		fn(s.Status())
	}
}

func (s *BackendSupervisor) setState(state, targetURL, errMsg string) {
	s.mu.Lock()
	s.state = state
	s.targetURL = targetURL
	s.lastError = errMsg
	s.mu.Unlock()
	s.emitChange()
}

// Start launches the configured mode (local or remote) and returns the URL to load.
func (s *BackendSupervisor) Start(ctx context.Context, cfg DesktopSettings) (string, error) {
	cfg.normalize()
	if err := cfg.Validate(); err != nil {
		s.setState("error", "", err.Error())
		return "", err
	}

	s.Stop()

	s.mu.Lock()
	s.settings = cfg
	s.mu.Unlock()

	if err := SaveDesktopSettings(s.dirs.DesktopCfg, cfg); err != nil {
		s.logs.Addf("[desktop] warning: could not save settings: %v", err)
	}

	if cfg.Mode == ModeRemote {
		return s.startRemote(ctx, cfg.RemoteURL)
	}
	return s.startLocal(ctx, cfg)
}

func (s *BackendSupervisor) startRemote(ctx context.Context, remoteURL string) (string, error) {
	s.setState("starting", remoteURL, "")
	s.logs.Addf("[desktop] connecting to remote server %s", remoteURL)

	checkCtx, cancel := context.WithTimeout(ctx, 8*time.Second)
	defer cancel()

	// Reachability probe: /healthz for real backends, fallback to root GET (e.g. demo site).
	if err := checkRemoteReachable(checkCtx, s.client(6*time.Second), remoteURL); err != nil {
		s.logs.Addf("[desktop] remote check failed: %v", err)
		s.setState("error", "", fmt.Sprintf("could not reach %s: %v", remoteURL, err))
		return "", err
	}

	s.logs.Addf("[desktop] connected to %s", remoteURL)
	s.setState("ready", remoteURL, "")
	return remoteURL, nil
}

func (s *BackendSupervisor) startLocal(ctx context.Context, cfg DesktopSettings) (string, error) {
	s.setState("starting", "", "")
	if err := s.dirs.Ensure(); err != nil {
		s.setState("error", "", err.Error())
		return "", err
	}

	if s.bins.OnTheRecord == "" {
		err := errors.New("ontherecord binary not found (run `make build` or bundle it in Resources/bin)")
		s.setState("error", "", err.Error())
		return "", err
	}

	dsn := cfg.DatabaseDSN
	if dsn == "" {
		dsn = strings.TrimSpace(os.Getenv("DATABASE_URL"))
	}
	if dsn == "" {
		if !s.bins.HasManagedPostgres() {
			err := errors.New("PostgreSQL 18 is not bundled or installed locally — provide a PostgreSQL DSN, start docker compose, or switch to Remote Server mode")
			s.setState("error", "", err.Error())
			return "", err
		}
		var err error
		dsn, err = s.pg.Start(ctx, cfg.PostgresPort)
		if err != nil {
			s.setState("error", "", err.Error())
			return "", err
		}
	} else {
		s.logs.Add("[desktop] using configured PostgreSQL DSN")
	}

	listenPort, err := pickPort(cfg.ListenPort)
	if err != nil {
		_ = s.pg.Stop()
		s.setState("error", "", err.Error())
		return "", err
	}
	listenAddr := fmt.Sprintf("127.0.0.1:%d", listenPort)

	if err := EnsureServerConfig(s.dirs, s.bins, cfg, listenAddr); err != nil {
		_ = s.pg.Stop()
		s.setState("error", "", err.Error())
		return "", err
	}

	s.logs.Addf("[desktop] starting %s serve on http://%s", filepath.Base(s.bins.OnTheRecord), listenAddr)
	cmd := exec.Command(s.bins.OnTheRecord, "serve", "--config", s.dirs.ServerCfg)
	cmd.Env = append(os.Environ(),
		"DATABASE_URL="+dsn,
		"WORKER_TOKEN="+cfg.WorkerToken,
	)

	pr, pw := io.Pipe()
	cmd.Stdout = pw
	cmd.Stderr = pw

	if err := cmd.Start(); err != nil {
		_ = pw.Close()
		_ = pr.Close()
		_ = s.pg.Stop()
		s.setState("error", "", fmt.Sprintf("failed to launch ontherecord: %v", err))
		return "", err
	}

	logFile, _ := os.OpenFile(filepath.Join(s.dirs.Logs, "ontherecord.log"), os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o644)
	go s.pumpLogs(pr, logFile)

	waitCh := make(chan error, 1)
	go func() {
		err := cmd.Wait()
		_ = pw.Close()
		waitCh <- err
		close(waitCh)
	}()

	s.mu.Lock()
	s.cmd = cmd
	s.waitCh = waitCh
	s.logFile = logFile
	s.mu.Unlock()

	targetURL := fmt.Sprintf("http://%s", listenAddr)
	if err := waitForHealthz(ctx, targetURL+"/healthz", waitCh, 25*time.Second); err != nil {
		s.Stop()
		s.setState("error", "", err.Error())
		return "", err
	}

	s.logs.Addf("[desktop] ontherecord ready at %s", targetURL)
	s.setState("ready", targetURL, "")

	// Watch for unexpected backend exit while running.
	go func() {
		err, ok := <-waitCh
		if !ok {
			return
		}
		s.mu.RLock()
		stillSame := s.cmd == cmd
		s.mu.RUnlock()
		if stillSame && err != nil {
			s.logs.Addf("[desktop] ontherecord exited unexpectedly: %v", err)
			s.setState("error", "", fmt.Sprintf("backend exited: %v", err))
		}
	}()

	return targetURL, nil
}

func (s *BackendSupervisor) pumpLogs(r io.Reader, logFile *os.File) {
	scanner := bufio.NewScanner(r)
	scanner.Buffer(make([]byte, 0, 16*1024), 256*1024)
	for scanner.Scan() {
		line := scanner.Text()
		s.logs.Add(line)
		if logFile != nil {
			_, _ = io.WriteString(logFile, line+"\n")
		}
	}
}

// Stop gracefully shuts down `ontherecord` and then managed PostgreSQL.
func (s *BackendSupervisor) Stop() {
	s.mu.Lock()
	cmd := s.cmd
	waitCh := s.waitCh
	logFile := s.logFile
	s.cmd = nil
	s.waitCh = nil
	s.logFile = nil
	s.mu.Unlock()

	if cmd != nil && cmd.Process != nil {
		s.logs.Add("[desktop] stopping ontherecord backend")
		_ = terminateProcess(cmd.Process)
		select {
		case <-waitCh:
		case <-time.After(8 * time.Second):
			s.logs.Add("[desktop] backend did not exit in time; forcing kill")
			_ = cmd.Process.Kill()
			<-waitCh
		}
	}
	if logFile != nil {
		_ = logFile.Close()
	}
	_ = s.pg.Stop()
}

// FetchLiveSummary queries /api/status on the active target URL for tray telemetry.
func (s *BackendSupervisor) FetchLiveSummary(ctx context.Context) LiveSummary {
	st := s.Status()
	if st.State != "ready" || st.TargetURL == "" {
		return LiveSummary{}
	}

	req, err := http.NewRequestWithContext(ctx, http.MethodGet, st.TargetURL+"/api/status", nil)
	if err != nil {
		return LiveSummary{}
	}
	client := s.client(3 * time.Second)
	resp, err := client.Do(req)
	if err != nil {
		return LiveSummary{ActiveError: "unreachable"}
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return LiveSummary{Reachable: true}
	}

	var payload struct {
		Stations []struct {
			State struct {
				Status string `json:"status"`
			} `json:"State"`
		} `json:"Stations"`
		Transcription struct {
			Pending    int `json:"Pending"`
			Processing int `json:"Processing"`
		} `json:"Transcription"`
	}
	if err := json.NewDecoder(io.LimitReader(resp.Body, 512*1024)).Decode(&payload); err != nil {
		return LiveSummary{Reachable: true}
	}

	summary := LiveSummary{
		Reachable:    true,
		StationCount: len(payload.Stations),
		PendingJobs:  payload.Transcription.Pending + payload.Transcription.Processing,
	}
	for _, st := range payload.Stations {
		if st.State.Status == "recording" {
			summary.RecordingCount++
		}
	}
	return summary
}

// EnsureServerConfig writes or updates the runtime-managed fields of config.yaml
// (listen_addr, ffmpeg/ffprobe paths, database dsn_env) while preserving any user edits.
func EnsureServerConfig(dirs AppDirs, bins ResolvedBinaries, desktopCfg DesktopSettings, listenAddr string) error {
	var raw map[string]any
	if existing, err := os.ReadFile(dirs.ServerCfg); err == nil {
		_ = yaml.Unmarshal(existing, &raw)
	}
	if raw == nil {
		softCap := desktopCfg.StorageQuotaGB * 0.95
		lowWater := desktopCfg.StorageQuotaGB * 0.90
		raw = map[string]any{
			"timezone": desktopCfg.Timezone,
			"storage": map[string]any{
				"backend":            "local",
				"path":               dirs.Audio,
				"staging_path":       dirs.Staging,
				"quota_gb":           desktopCfg.StorageQuotaGB,
				"soft_cap_gb":        softCap,
				"low_watermark_gb":   lowWater,
				"retention_interval": "1h",
			},
			"worker": map[string]any{
				"token_env":        "WORKER_TOKEN",
				"default_language": "auto",
			},
			"encoding": map[string]any{
				"codec":                 "libopus",
				"bitrate_kbps":          32,
				"channels":              1,
				"chunk_minutes":         15,
				"pad_before_seconds":    60,
				"pad_after_seconds":     120,
				"stall_timeout_seconds": 60,
			},
			"alerts": map[string]any{
				"enabled": false,
			},
			"stations": []any{},
		}
	}

	serverSec := ensureMap(raw, "server")
	serverSec["listen_addr"] = listenAddr

	dbSec := ensureMap(raw, "database")
	dbSec["driver"] = "postgres"
	dbSec["dsn_env"] = "DATABASE_URL"

	encSec := ensureMap(raw, "encoding")
	if bins.FFmpeg != "" {
		encSec["ffmpeg_path"] = bins.FFmpeg
	}
	if bins.FFprobe != "" {
		encSec["ffprobe_path"] = bins.FFprobe
	}

	out, err := yaml.Marshal(raw)
	if err != nil {
		return fmt.Errorf("marshal server config: %w", err)
	}
	tmp := dirs.ServerCfg + ".tmp"
	if err := os.WriteFile(tmp, out, 0o600); err != nil {
		return fmt.Errorf("write server config: %w", err)
	}
	return os.Rename(tmp, dirs.ServerCfg)
}

func ensureMap(root map[string]any, key string) map[string]any {
	if v, ok := root[key]; ok {
		if m, ok := v.(map[string]any); ok {
			return m
		}
	}
	m := map[string]any{}
	root[key] = m
	return m
}

func waitForHealthz(ctx context.Context, healthURL string, waitCh <-chan error, timeout time.Duration) error {
	deadline := time.Now().Add(timeout)
	client := &http.Client{Timeout: 1500 * time.Millisecond}
	var lastErr string

	for {
		select {
		case <-ctx.Done():
			return ctx.Err()
		case err := <-waitCh:
			if err != nil {
				return fmt.Errorf("ontherecord exited during startup: %w", err)
			}
			return errors.New("ontherecord exited during startup")
		default:
		}

		req, _ := http.NewRequestWithContext(ctx, http.MethodGet, healthURL, nil)
		resp, err := client.Do(req)
		if err == nil {
			body, _ := io.ReadAll(io.LimitReader(resp.Body, 512))
			_ = resp.Body.Close()
			if resp.StatusCode == http.StatusOK {
				return nil
			}
			lastErr = fmt.Sprintf("HTTP %d: %s", resp.StatusCode, strings.TrimSpace(string(body)))
		} else {
			lastErr = err.Error()
		}

		if time.Now().After(deadline) {
			return fmt.Errorf("timed out waiting for %s (%s)", healthURL, lastErr)
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case err := <-waitCh:
			if err != nil {
				return fmt.Errorf("ontherecord exited during startup: %w", err)
			}
			return errors.New("ontherecord exited during startup")
		case <-time.After(250 * time.Millisecond):
		}
	}
}

func (s *BackendSupervisor) client(timeout time.Duration) *http.Client {
	s.mu.RLock()
	custom := s.httpClient
	s.mu.RUnlock()
	if custom != nil {
		return custom
	}
	return &http.Client{Timeout: timeout}
}

func checkRemoteReachable(ctx context.Context, client *http.Client, remoteURL string) error {
	for _, path := range []string{"/healthz", "/"} {
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, remoteURL+path, nil)
		if err != nil {
			return err
		}
		resp, err := client.Do(req)
		if err != nil {
			return err
		}
		_ = resp.Body.Close()
		if resp.StatusCode >= 200 && resp.StatusCode < 400 {
			return nil
		}
	}
	return fmt.Errorf("server returned non-2xx status")
}
