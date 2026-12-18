package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/cslecours/ontherecord/internal/alerts"
	"github.com/cslecours/ontherecord/internal/config"
	"github.com/cslecours/ontherecord/internal/probe"
	"github.com/cslecours/ontherecord/internal/recorder"
	"github.com/cslecours/ontherecord/internal/storage"
	"github.com/cslecours/ontherecord/internal/store"
	"github.com/cslecours/ontherecord/internal/web"
)

var (
	version = "dev"
	commit  = "none"
	date    = "unknown"
)

type stringSliceFlag []string

func (s *stringSliceFlag) String() string { return strings.Join(*s, ",") }
func (s *stringSliceFlag) Set(v string) error {
	*s = append(*s, v)
	return nil
}

func main() {
	if len(os.Args) < 2 {
		printUsage()
		os.Exit(2)
	}

	switch os.Args[1] {
	case "serve":
		os.Exit(runServe(os.Args[2:]))
	case "probe":
		os.Exit(runProbe(os.Args[2:]))
	case "healthcheck":
		os.Exit(runHealthcheck(os.Args[2:]))
	case "version", "-v", "--version":
		fmt.Printf("ontherecord %s (commit=%s, built=%s)\n", version, commit, date)
	case "help", "-h", "--help":
		printUsage()
	default:
		fmt.Fprintf(os.Stderr, "unknown subcommand %q\n\n", os.Args[1])
		printUsage()
		os.Exit(2)
	}
}

func printUsage() {
	fmt.Fprintln(os.Stderr, `ontherecord — radio stream archiver & diagnostics

Usage:
  ontherecord serve [flags]        Run the scheduled recorder daemon, retention sweeper, API, and Web UI
  ontherecord probe [flags]        Soak-test live Icecast/HLS streams for stability, bitrates, and CDN kicks
  ontherecord healthcheck [flags]  Check a running server's /healthz endpoint (for Docker HEALTHCHECK)
  ontherecord version              Print build version

Run 'ontherecord <subcommand> -h' for flags.`)
}

func runServe(args []string) int {
	fs := flag.NewFlagSet("serve", flag.ContinueOnError)
	fs.SetOutput(os.Stderr)
	configPath := fs.String("config", "/etc/ontherecord/config.yaml", "Path to declarative YAML config")
	logLevel := fs.String("log-level", "info", "Log level: debug, info, warn, error")
	roleFlag := fs.String("role", "all", "Process role: all, web, or recorder")

	if err := fs.Parse(args); err != nil {
		if err == flag.ErrHelp {
			return 0
		}
		return 2
	}

	role := strings.ToLower(strings.TrimSpace(*roleFlag))
	switch role {
	case "all", "web", "recorder":
	default:
		fmt.Fprintf(os.Stderr, "invalid --role %q (expected all, web, or recorder)\n", *roleFlag)
		return 2
	}
	runWeb := role == "all" || role == "web"
	runRecorder := role == "all" || role == "recorder"

	logger := newLogger(*logLevel)

	cfg, err := config.Load(*configPath)
	if err != nil {
		logger.Error("failed to load configuration", "path", *configPath, "err", err)
		return 1
	}

	initCtx, initCancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer initCancel()

	stagingPath := ""
	if runRecorder {
		stagingPath = cfg.Storage.StagingPath
	}
	backend, err := storage.NewLocalFS(cfg.Storage.Path, stagingPath)
	if err != nil {
		logger.Error("failed to initialize storage backend", "err", err)
		return 1
	}

	st, err := store.Open(initCtx, cfg.Database)
	if err != nil {
		logger.Error("failed to open database store", "driver", cfg.Database.Driver, "err", err)
		return 1
	}
	defer st.Close()

	// First-boot auto-seed: populate DB-backed stations & glossary from config.yaml if DB is empty.
	stations, err := st.ListStations(initCtx)
	if err != nil {
		logger.Error("failed to load stations from store", "err", err)
		return 1
	}
	if len(stations) == 0 && len(cfg.Stations) > 0 {
		if err := st.ReplaceStations(initCtx, cfg.Stations); err != nil {
			logger.Error("failed to seed initial stations", "err", err)
			return 1
		}
		stations = cfg.Stations
		logger.Info("seeded stations from config.yaml into database", "count", len(stations))
	}
	if existingGlossary, gErr := st.ListGlossary(initCtx); gErr == nil && len(existingGlossary) == 0 && len(cfg.Glossary) > 0 {
		if err := st.ReplaceGlossary(initCtx, cfg.Glossary); err != nil {
			logger.Warn("failed to seed initial glossary", "err", err)
		} else {
			logger.Info("seeded whisper glossary from config.yaml", "terms", len(cfg.Glossary))
		}
	}
	if existingAliases, aErr := st.ListSearchAliases(initCtx); aErr == nil && len(existingAliases) == 0 && len(cfg.Aliases) > 0 {
		seedAliases := make([]store.SearchAlias, 0, len(cfg.Aliases))
		for _, a := range cfg.Aliases {
			seedAliases = append(seedAliases, store.SearchAlias{
				Canonical:  a.Canonical,
				EntityType: a.EntityType,
				Aliases:    a.Aliases,
			})
		}
		if err := st.ReplaceSearchAliases(initCtx, seedAliases); err != nil {
			logger.Warn("failed to seed initial search aliases", "err", err)
		} else {
			logger.Info("seeded search aliases from config.yaml", "count", len(seedAliases))
		}
	}
	if existingRules, wErr := st.ListWatchlistRules(initCtx); wErr == nil && len(existingRules) == 0 && len(cfg.Watchlist) > 0 {
		seedRules := make([]store.WatchlistRule, 0, len(cfg.Watchlist))
		for _, r := range cfg.Watchlist {
			en := true
			if r.Enabled != nil {
				en = *r.Enabled
			}
			em := true
			if r.EmailEnabled != nil {
				em = *r.EmailEnabled
			}
			seedRules = append(seedRules, store.WatchlistRule{
				ID:                r.ID,
				Name:              r.Name,
				Terms:             r.Terms,
				SpeakerIDs:        r.SpeakerIDs,
				SemanticQuery:     r.SemanticQuery,
				SemanticThreshold: r.SemanticThreshold,
				StationIDs:        r.StationIDs,
				Enabled:           en,
				EmailEnabled:      em,
				CooldownMinutes:   r.CooldownMinutes,
			})
		}
		if err := st.ReplaceWatchlistRules(initCtx, seedRules); err != nil {
			logger.Warn("failed to seed initial watchlist rules", "err", err)
		} else {
			logger.Info("seeded watchlist rules from config.yaml", "count", len(seedRules))
		}
	}

	logger.Info("starting ontherecord",
		"version", version,
		"role", role,
		"db_driver", cfg.Database.Driver,
		"timezone", cfg.Timezone,
		"stations", len(stations),
		"storage_path", cfg.Storage.Path,
		"listen", cfg.Server.ListenAddr,
	)

	var (
		alertMgr *alerts.Manager
		sweeper  *storage.RetentionSweeper
		recMgr   *recorder.Manager
		webSrv   *web.Server
		handler  http.Handler
	)

	if runRecorder || runWeb {
		alertMgr = alerts.NewManager(cfg.Alerts, st, nil, logger)
	}

	if runRecorder {
		sweeper = storage.NewRetentionSweeper(
			backend, st,
			cfg.SoftCapBytes(), cfg.LowWatermarkBytes(),
			cfg.Storage.RetentionInterval,
			alertMgr, logger,
		)
		recMgr = recorder.NewManager(cfg, backend, st, alertMgr, logger)
	}

	buildInfo := web.BuildInfo{
		Version:   version,
		Commit:    commit,
		Role:      role,
		StartedAt: time.Now().UTC(),
	}

	if runWeb {
		var err error
		webSrv, err = web.NewServer(cfg, st, backend, logger)
		if err != nil {
			logger.Error("failed to initialize web server", "err", err)
			return 1
		}
		webSrv.SetReadOnlyStorage(!runRecorder)
		webSrv.SetAlertManager(alertMgr)
		webSrv.SetBuildInfo(buildInfo)
		if recMgr != nil {
			webSrv.SetStationsReloadCallback(recMgr.ApplyStations)
		}
		handler = webSrv.Handler()
	} else {
		handler = newRecorderHealthHandler(cfg, st, buildInfo)
	}

	httpServer := &http.Server{
		Addr:              cfg.Server.ListenAddr,
		Handler:           handler,
		ReadHeaderTimeout: 10 * time.Second,
	}

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	var wg sync.WaitGroup

	if runRecorder {
		wg.Add(1)
		go func() {
			defer wg.Done()
			sweeper.Run(ctx)
		}()

		wg.Add(1)
		go func() {
			defer wg.Done()
			recMgr.Run(ctx, stations)
		}()
	}

	if runWeb && webSrv != nil {
		wg.Add(1)
		go func() {
			defer wg.Done()
			webSrv.BackfillRecentEntitiesIfEmpty(ctx, 7)
		}()

		if ew := webSrv.EmbedWorker(); ew != nil && ew.Enabled() {
			wg.Add(1)
			go func() {
				defer wg.Done()
				ew.Run(ctx)
			}()
		}
	}

	httpErrCh := make(chan error, 1)
	go func() {
		logger.Info("HTTP server listening", "addr", cfg.Server.ListenAddr, "role", role)
		if err := httpServer.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
			httpErrCh <- err
		}
		close(httpErrCh)
	}()

	select {
	case <-ctx.Done():
		if runRecorder {
			logger.Info("shutdown signal received, flushing active recordings")
		} else {
			logger.Info("shutdown signal received, draining HTTP server")
		}
	case err := <-httpErrCh:
		if err != nil {
			logger.Error("HTTP server failed", "err", err)
			stop()
		}
	}

	shutCtx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	if webSrv != nil {
		webSrv.Close()
	}
	_ = httpServer.Shutdown(shutCtx)

	wg.Wait()
	logger.Info("ontherecord stopped cleanly", "role", role)
	return 0
}

func newRecorderHealthHandler(cfg *config.Config, st store.Store, buildInfo web.BuildInfo) http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /metrics", web.NewMetricsHandler(cfg, st, buildInfo))
	mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, r *http.Request) {
		ctx, cancel := context.WithTimeout(r.Context(), 3*time.Second)
		defer cancel()

		if err := st.Ping(ctx); err != nil {
			http.Error(w, "db unhealthy: "+err.Error(), http.StatusServiceUnavailable)
			return
		}
		probeFile := filepath.Join(cfg.Storage.StagingPath, fmt.Sprintf(".healthcheck-%d", os.Getpid()))
		if err := os.WriteFile(probeFile, []byte("ok"), 0o644); err != nil {
			http.Error(w, "storage staging unhealthy: "+err.Error(), http.StatusServiceUnavailable)
			return
		}
		_ = os.Remove(probeFile)

		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"status":"ok","role":"recorder"}` + "\n"))
	})
	return mux
}

func runHealthcheck(args []string) int {
	fs := flag.NewFlagSet("healthcheck", flag.ContinueOnError)
	fs.SetOutput(os.Stderr)
	targetURL := fs.String("url", "http://127.0.0.1:8080/healthz", "Healthcheck URL")
	timeout := fs.Duration("timeout", 5*time.Second, "Request timeout")
	if err := fs.Parse(args); err != nil {
		if err == flag.ErrHelp {
			return 0
		}
		return 2
	}

	client := &http.Client{Timeout: *timeout}
	resp, err := client.Get(*targetURL)
	if err != nil {
		fmt.Fprintf(os.Stderr, "healthcheck failed: %v\n", err)
		return 1
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		fmt.Fprintf(os.Stderr, "healthcheck HTTP %d\n", resp.StatusCode)
		return 1
	}
	return 0
}

func runProbe(args []string) int {
	defaults := probe.DefaultOptions()

	fs := flag.NewFlagSet("probe", flag.ContinueOnError)
	fs.SetOutput(os.Stderr)

	var streams stringSliceFlag
	fs.Var(&streams, "stream", "Stream target in 'id=url' format (repeatable)")
	filePath := fs.String("file", "", "Path to stream list file (JSON array or line-based 'id=url')")
	duration := fs.Duration("duration", defaults.Duration, "Total soak-test duration (e.g. 15m, 2h)")
	stallTimeout := fs.Duration("stall-timeout", defaults.StallTimeout, "Max silence/no-bytes before flagging a stall and reconnecting")
	reconnectDelay := fs.Duration("reconnect-delay", defaults.ReconnectDelay, "Initial delay before reconnecting after a drop")
	userAgent := fs.String("user-agent", defaults.UserAgent, "HTTP User-Agent header")
	saveSample := fs.Duration("save-sample", 0, "Optional raw audio sample duration to save per station (e.g. 60s)")
	sampleDir := fs.String("sample-dir", "./samples", "Directory for saved audio samples when --save-sample > 0")
	logInterval := fs.Duration("log-interval", defaults.LogInterval, "Periodic heartbeat log interval (0 to disable)")
	minUptime := fs.Float64("min-uptime", defaults.MinUptimePct, "Minimum uptime percentage required for PASS")
	maxDrops := fs.Int("max-drops", defaults.MaxDrops, "Maximum drops allowed for PASS (-1 = unlimited, gate on --min-uptime only)")
	jsonReport := fs.String("json-report", "", "Optional file path to write JSON summary report")

	if err := fs.Parse(args); err != nil {
		if err == flag.ErrHelp {
			return 0
		}
		return 2
	}

	var targets []probe.Target
	if *filePath != "" {
		loaded, err := probe.LoadTargetsFile(*filePath)
		if err != nil {
			fmt.Fprintf(os.Stderr, "error: %v\n", err)
			return 2
		}
		targets = append(targets, loaded...)
	}
	for _, raw := range streams {
		t, err := probe.ParseTargetFlag(raw)
		if err != nil {
			fmt.Fprintf(os.Stderr, "error: %v\n", err)
			return 2
		}
		targets = append(targets, t)
	}
	if len(targets) == 0 {
		fmt.Fprintln(os.Stderr, "error: specify at least one target via --stream id=url or --file path")
		fs.Usage()
		return 2
	}

	opts := probe.Options{
		Duration:       *duration,
		StallTimeout:   *stallTimeout,
		ReconnectDelay: *reconnectDelay,
		MaxReconnect:   30 * time.Second,
		UserAgent:      *userAgent,
		SaveSample:     *saveSample,
		SampleDir:      *sampleDir,
		LogInterval:    *logInterval,
		MinUptimePct:   *minUptime,
		MaxDrops:       *maxDrops,
	}

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	reports := probe.Run(ctx, targets, opts, os.Stdout)
	probe.PrintSummary(os.Stdout, reports)

	if *jsonReport != "" {
		if err := probe.WriteJSONReport(*jsonReport, reports); err != nil {
			fmt.Fprintf(os.Stderr, "error writing JSON report: %v\n", err)
			return 1
		}
		fmt.Printf("\nWrote JSON report to %s\n", *jsonReport)
	}

	for _, r := range reports {
		if !r.Passed {
			return 1
		}
	}
	return 0
}

func newLogger(level string) *slog.Logger {
	var lvl slog.Level
	switch strings.ToLower(strings.TrimSpace(level)) {
	case "debug":
		lvl = slog.LevelDebug
	case "warn", "warning":
		lvl = slog.LevelWarn
	case "error":
		lvl = slog.LevelError
	default:
		lvl = slog.LevelInfo
	}
	return slog.New(slog.NewTextHandler(os.Stdout, &slog.HandlerOptions{Level: lvl}))
}
