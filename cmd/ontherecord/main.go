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
	case "import-sqlite":
		os.Exit(runImportSQLite(os.Args[2:]))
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
  ontherecord serve [flags]          Run the scheduled recorder daemon, retention sweeper, API, and Web UI
  ontherecord import-sqlite [flags]  Import legacy SQLite chunks & state into PostgreSQL
  ontherecord probe [flags]          Soak-test live Icecast/HLS streams for stability, bitrates, and CDN kicks
  ontherecord healthcheck [flags]    Check a running server's /healthz endpoint (for Docker HEALTHCHECK)
  ontherecord version                Print build version

Run 'ontherecord <subcommand> -h' for flags.`)
}

func runServe(args []string) int {
	fs := flag.NewFlagSet("serve", flag.ContinueOnError)
	fs.SetOutput(os.Stderr)
	configPath := fs.String("config", "/etc/ontherecord/config.yaml", "Path to declarative YAML config")
	logLevel := fs.String("log-level", "info", "Log level: debug, info, warn, error")

	if err := fs.Parse(args); err != nil {
		if err == flag.ErrHelp {
			return 0
		}
		return 2
	}

	logger := newLogger(*logLevel)

	cfg, err := config.Load(*configPath)
	if err != nil {
		logger.Error("failed to load configuration", "path", *configPath, "err", err)
		return 1
	}

	initCtx, initCancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer initCancel()

	backend, err := storage.NewLocalFS(cfg.Storage.Path, cfg.Storage.StagingPath)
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

	// Automatic one-time SQLite migration into PostgreSQL when migrating from Milestone 1.
	if cfg.Database.Driver == "postgres" && cfg.Database.Path != "" {
		if _, statErr := os.Stat(cfg.Database.Path); statErr == nil {
			stats, sErr := st.StorageStats(initCtx)
			if sErr == nil && stats.ActiveChunks == 0 && stats.DeletedChunks == 0 {
				if nChunks, nStates, impErr := store.ImportSQLite(initCtx, cfg.Database.Path, st); impErr != nil {
					logger.Warn("auto-import from legacy sqlite failed", "path", cfg.Database.Path, "err", impErr)
				} else if nChunks > 0 {
					logger.Info("auto-imported legacy sqlite history into postgres",
						"sqlite_path", cfg.Database.Path, "chunks", nChunks, "states", nStates)
				}
			}
		}
	}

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

	logger.Info("starting ontherecord",
		"version", version,
		"db_driver", cfg.Database.Driver,
		"timezone", cfg.Timezone,
		"stations", len(stations),
		"storage_path", cfg.Storage.Path,
		"listen", cfg.Server.ListenAddr,
	)

	alertMgr := alerts.NewManager(cfg.Alerts, st, nil, logger)
	sweeper := storage.NewRetentionSweeper(
		backend, st,
		cfg.SoftCapBytes(), cfg.LowWatermarkBytes(),
		cfg.Storage.RetentionInterval,
		alertMgr, logger,
	)
	recMgr := recorder.NewManager(cfg, backend, st, alertMgr, logger)

	webSrv, err := web.NewServer(cfg, st, backend, logger)
	if err != nil {
		logger.Error("failed to initialize web server", "err", err)
		return 1
	}
	webSrv.SetStationsReloadCallback(recMgr.ApplyStations)

	httpServer := &http.Server{
		Addr:              cfg.Server.ListenAddr,
		Handler:           webSrv.Handler(),
		ReadHeaderTimeout: 10 * time.Second,
	}

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	var wg sync.WaitGroup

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

	httpErrCh := make(chan error, 1)
	go func() {
		logger.Info("HTTP server listening", "addr", cfg.Server.ListenAddr)
		if err := httpServer.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
			httpErrCh <- err
		}
		close(httpErrCh)
	}()

	select {
	case <-ctx.Done():
		logger.Info("shutdown signal received, flushing active recordings")
	case err := <-httpErrCh:
		if err != nil {
			logger.Error("HTTP server failed", "err", err)
			stop()
		}
	}

	shutCtx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	_ = httpServer.Shutdown(shutCtx)

	wg.Wait()
	logger.Info("ontherecord stopped cleanly")
	return 0
}

func runImportSQLite(args []string) int {
	fs := flag.NewFlagSet("import-sqlite", flag.ContinueOnError)
	fs.SetOutput(os.Stderr)
	configPath := fs.String("config", "/etc/ontherecord/config.yaml", "Path to target config.yaml")
	sqlitePath := fs.String("sqlite", "/data/ontherecord.db", "Path to legacy SQLite database")
	if err := fs.Parse(args); err != nil {
		if err == flag.ErrHelp {
			return 0
		}
		return 2
	}
	cfg, err := config.Load(*configPath)
	if err != nil {
		fmt.Fprintf(os.Stderr, "load config failed: %v\n", err)
		return 1
	}
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
	defer cancel()
	dst, err := store.Open(ctx, cfg.Database)
	if err != nil {
		fmt.Fprintf(os.Stderr, "open destination db failed: %v\n", err)
		return 1
	}
	defer dst.Close()
	nChunks, nStates, err := store.ImportSQLite(ctx, *sqlitePath, dst)
	if err != nil {
		fmt.Fprintf(os.Stderr, "import failed: %v\n", err)
		return 1
	}
	fmt.Printf("Imported %d chunks and %d station states from %s\n", nChunks, nStates, *sqlitePath)
	return 0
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
