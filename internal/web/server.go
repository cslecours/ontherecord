package web

import (
	"context"
	"embed"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"log/slog"
	"net/http"
	"os"
	"path"
	"path/filepath"
	"strings"
	"time"

	"github.com/cslecours/ontherecord/internal/alerts"
	"github.com/cslecours/ontherecord/internal/config"
	otrembed "github.com/cslecours/ontherecord/internal/embed"
	"github.com/cslecours/ontherecord/internal/storage"
	"github.com/cslecours/ontherecord/internal/store"
)

//go:embed all:dist
var distEmbedFS embed.FS

const defaultWatchlistAlertMaxAge = 24 * time.Hour

// Server serves the JSON REST API, HTTP Byte-Range audio streaming, ffmpeg clip
// exporter, worker queue API, transcript search, DB settings, /healthz, and the embedded SPA.
type Server struct {
	cfg                  *config.Config
	store                store.Store
	backend              storage.Backend
	log                  *slog.Logger
	mux                  *http.ServeMux
	clipSem              chan struct{}
	renderClip           clipRenderFunc
	liveHub              *LiveHub
	distFS               fs.FS
	fileServer           http.Handler
	handler              http.Handler
	onStationsReload     func([]config.Station)
	alertMgr             *alerts.Manager
	watchlistAlertMaxAge time.Duration
	embedder             *otrembed.Worker
	storiesCache         *storiesCache
	readOnlyStorage      bool
	buildInfo            BuildInfo
}

func NewServer(cfg *config.Config, st store.Store, backend storage.Backend, log *slog.Logger) (*Server, error) {
	if log == nil {
		log = slog.Default()
	}

	sub, err := fs.Sub(distEmbedFS, "dist")
	if err != nil {
		return nil, fmt.Errorf("init embedded dist fs: %w", err)
	}

	s := &Server{
		cfg:        cfg,
		store:      st,
		backend:    backend,
		log:        log,
		mux:        http.NewServeMux(),
		clipSem:    make(chan struct{}, maxConcurrentClipJobs),
		liveHub:              newLiveHub(cfg, log),
		watchlistAlertMaxAge: defaultWatchlistAlertMaxAge,
		embedder:             otrembed.NewWorker(cfg.Embeddings, st, log),
		storiesCache: newStoriesCache(),
		distFS:       sub,
		fileServer: http.FileServer(http.FS(sub)),
		buildInfo: BuildInfo{
			Version:   "dev",
			Commit:    "none",
			Role:      "all",
			StartedAt: time.Now().UTC(),
		},
	}
	s.renderClip = s.defaultClipRender
	if s.embedder != nil {
		s.embedder.SetOnChunkEmbedded(s.processChunkSemanticWatchlist)
	}
	s.routes()
	s.handler = withGzip(s.mux)
	return s, nil
}

// SetStationsReloadCallback registers a hook invoked whenever stations are updated via the Settings API.
func (s *Server) SetStationsReloadCallback(fn func([]config.Station)) {
	s.onStationsReload = fn
}

// SetAlertManager attaches an alerts.Manager for watchlist SMTPS notifications.
func (s *Server) SetAlertManager(mgr *alerts.Manager) {
	s.alertMgr = mgr
}

// SetWatchlistAlertMaxAge sets the maximum age of a chunk eligible to send real-time
// watchlist SMTPS alerts (default 24h; <= 0 disables age gating). Older chunks still
// persist watchlist_hits without firing emails or consuming cooldowns.
func (s *Server) SetWatchlistAlertMaxAge(d time.Duration) {
	s.watchlistAlertMaxAge = d
}

// EmbedWorker returns the background embedding worker (may be disabled if embeddings.enabled is false).
func (s *Server) EmbedWorker() *otrembed.Worker {
	return s.embedder
}

// SetEmbedWorker replaces the embedding worker (useful for tests).
func (s *Server) SetEmbedWorker(w *otrembed.Worker) {
	s.embedder = w
	if s.embedder != nil {
		s.embedder.SetOnChunkEmbedded(s.processChunkSemanticWatchlist)
	}
}

// SetReadOnlyStorage configures /healthz to verify storage readability without writing
// a staging probe file (used by --role=web containers mounting /audio read-only).
func (s *Server) SetReadOnlyStorage(readOnly bool) {
	s.readOnlyStorage = readOnly
}

// SetBuildInfo sets static version/commit/role metadata exposed by GET /metrics.
func (s *Server) SetBuildInfo(info BuildInfo) {
	if info.StartedAt.IsZero() {
		info.StartedAt = s.buildInfo.StartedAt
	}
	s.buildInfo = info
}

func (s *Server) Handler() http.Handler { return s.handler }

// Close terminates any active live audio relays during graceful server shutdown.
func (s *Server) Close() {
	if s.liveHub != nil {
		s.liveHub.Close()
	}
}

func (s *Server) routes() {
	s.mux.HandleFunc("GET /healthz", s.handleHealthz)
	s.mux.HandleFunc("GET /metrics", func(w http.ResponseWriter, r *http.Request) {
		newMetricsHandler(s.cfg, s.store, s.embedder, s.buildInfo)(w, r)
	})
	s.mux.HandleFunc("GET /audio/{id}", s.handleAudioStream)
	s.mux.HandleFunc("GET /api/status", s.handleAPIStatus)
	s.mux.HandleFunc("GET /api/chunks", s.handleAPIChunks)
	s.mux.HandleFunc("GET /api/timeline", s.handleAPITimeline)
	s.mux.HandleFunc("GET /api/shows", s.handleAPIShows)
	s.mux.HandleFunc("GET /api/shows/{station}/{show}", s.handleAPIShowDetail)
	s.mux.HandleFunc("GET /api/clip", s.handleAPIClip)
	s.mux.HandleFunc("GET /api/clips", s.handleAPIListClips)
	s.mux.HandleFunc("POST /api/clips", s.handleAPICreateClip)
	s.mux.HandleFunc("GET /api/clips/{id}", s.handleAPIGetClip)
	s.mux.HandleFunc("PUT /api/clips/{id}", s.handleAPIUpdateClip)
	s.mux.HandleFunc("DELETE /api/clips/{id}", s.handleAPIDeleteClip)
	s.mux.HandleFunc("GET /api/clips/{id}/audio", s.handleAPISavedClipAudio)
	s.mux.HandleFunc("GET /api/search", s.handleAPISearch)
	s.mux.HandleFunc("GET /api/related", s.handleAPIRelated)
	s.mux.HandleFunc("GET /api/embeddings/status", s.handleAPIEmbeddingStatus)
	s.mux.HandleFunc("POST /api/embeddings/retry-failed", s.handleAPIRetryFailedEmbedJobs)
	s.mux.HandleFunc("GET /api/transcript", s.handleAPITranscript)
	s.mux.HandleFunc("GET /api/transcript/export", s.handleAPITranscriptExport)
	s.mux.HandleFunc("GET /api/live/{station}", s.handleAPILive)
	s.mux.HandleFunc("GET /api/jobs", s.handleAPIJobs)
	s.mux.HandleFunc("POST /api/jobs/retry-failed", s.handleAPIRetryFailedJobs)
	s.mux.HandleFunc("POST /api/jobs/{id}/retry", s.handleAPIRetryJob)
	s.mux.HandleFunc("POST /api/jobs/{id}/retry-embed", s.handleAPIRetryEmbedJob)
	s.mux.HandleFunc("POST /api/jobs/{id}/retry-speaker", s.handleAPIRetrySpeakerJob)

	// DB-backed Settings
	s.mux.HandleFunc("GET /api/settings", s.handleAPIGetSettings)
	s.mux.HandleFunc("PUT /api/settings/stations", s.handleAPIPutStations)
	s.mux.HandleFunc("PUT /api/settings/glossary", s.handleAPIPutGlossary)
	s.mux.HandleFunc("PUT /api/settings/aliases", s.handleAPIPutAliases)
	s.mux.HandleFunc("PUT /api/settings/watchlist", s.handleAPIPutWatchlist)
	s.mux.HandleFunc("GET /api/settings/export.yaml", s.handleAPIExportSettingsYAML)
	s.mux.HandleFunc("POST /api/settings/import", s.handleAPIImportSettingsYAML)

	// Milestone 3A: Mentions, Watchlist Hit Feed & Story Radar
	s.mux.HandleFunc("GET /api/mentions", s.handleAPIMentions)
	s.mux.HandleFunc("GET /api/mentions/occurrences", s.handleAPIMentionOccurrences)
	s.mux.HandleFunc("GET /api/watchlist/hits", s.handleAPIWatchlistHits)
	s.mux.HandleFunc("GET /api/stories", s.handleAPIStories)
	s.mux.HandleFunc("POST /api/mentions/reindex", s.handleAPIMentionsReindex)

	// Voice-indexed Speakers
	s.mux.HandleFunc("GET /api/speakers", s.handleAPIListSpeakers)
	s.mux.HandleFunc("GET /api/speakers/stats", s.handleAPISpeakerStats)
	s.mux.HandleFunc("GET /api/speakers/duplicates", s.handleAPIListSpeakerDuplicates)
	s.mux.HandleFunc("POST /api/speakers/consolidate", s.handleAPIConsolidateSpeakers)
	s.mux.HandleFunc("POST /api/speakers/backfill", s.handleAPISpeakerBackfill)
	s.mux.HandleFunc("POST /api/speakers/bulk-delete", s.handleAPIBulkDeleteSpeakers)
	s.mux.HandleFunc("GET /api/speakers/{id}", s.handleAPIGetSpeaker)
	s.mux.HandleFunc("PUT /api/speakers/{id}", s.handleAPIUpdateSpeaker)
	s.mux.HandleFunc("POST /api/speakers/{id}/merge", s.handleAPIMergeSpeaker)
	s.mux.HandleFunc("DELETE /api/speakers/{id}", s.handleAPIDeleteSpeaker)
	s.mux.HandleFunc("PUT /api/segments/speaker", s.handleAPIReassignSegmentsSpeaker)

	// Pull-based Transcription & Diarization Worker API
	s.mux.HandleFunc("POST /api/worker/ping", s.handleWorkerPing)
	s.mux.HandleFunc("POST /api/worker/claim", s.handleWorkerClaim)
	s.mux.HandleFunc("POST /api/worker/chunks/{id}/heartbeat", s.handleWorkerHeartbeat)
	s.mux.HandleFunc("POST /api/worker/chunks/{id}/transcript", s.handleWorkerSubmitTranscript)
	s.mux.HandleFunc("POST /api/worker/chunks/{id}/fail", s.handleWorkerFail)
	s.mux.HandleFunc("POST /api/worker/speakers/claim", s.handleWorkerSpeakersClaim)
	s.mux.HandleFunc("POST /api/worker/chunks/{id}/speakers", s.handleWorkerSubmitSpeakers)
	s.mux.HandleFunc("POST /api/worker/chunks/{id}/speakers/fail", s.handleWorkerSpeakersFail)

	s.mux.HandleFunc("GET /", s.handleSPA)
}

func (s *Server) handleSPA(w http.ResponseWriter, r *http.Request) {
	cleanPath := strings.TrimPrefix(path.Clean("/"+r.URL.Path), "/")

	// Serve real static assets (JS/CSS/icons) when they exist in dist/.
	// Exclude index.html so GET /index.html serves 200 OK directly instead of
	// http.FileServer's 301 redirect to "./", which breaks Service Worker navigation caching.
	if cleanPath != "" && cleanPath != "." && cleanPath != "index.html" {
		if f, err := s.distFS.Open(cleanPath); err == nil {
			defer f.Close()
			if st, statErr := f.Stat(); statErr == nil && !st.IsDir() {
				if strings.HasPrefix(cleanPath, "assets/") {
					w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
				} else {
					w.Header().Set("Cache-Control", "no-cache")
				}
				if cleanPath == "manifest.webmanifest" {
					w.Header().Set("Content-Type", "application/manifest+json; charset=utf-8")
				} else if cleanPath == "sw.js" {
					w.Header().Set("Service-Worker-Allowed", "/")
				}
				s.fileServer.ServeHTTP(w, r)
				return
			}
		}
		// Don't fall back to SPA index for unknown /api/ or /audio/ routes.
		if strings.HasPrefix(cleanPath, "api/") || strings.HasPrefix(cleanPath, "audio/") {
			http.NotFound(w, r)
			return
		}
	}

	indexBytes, err := fs.ReadFile(s.distFS, "index.html")
	if err != nil {
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		_, _ = w.Write([]byte("<!doctype html><title>ontherecord</title><p>Web UI assets not built yet. Run <code>make build-web</code>.</p>"))
		return
	}

	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("Cache-Control", "no-cache")
	_, _ = w.Write(indexBytes)
}

func (s *Server) handleHealthz(w http.ResponseWriter, r *http.Request) {
	ctx, cancel := context.WithTimeout(r.Context(), 3*time.Second)
	defer cancel()

	if err := s.store.Ping(ctx); err != nil {
		http.Error(w, "db unhealthy: "+err.Error(), http.StatusServiceUnavailable)
		return
	}
	if s.readOnlyStorage {
		info, err := os.Stat(s.cfg.Storage.Path)
		if err != nil || !info.IsDir() {
			msg := "storage path not a directory"
			if err != nil {
				msg = err.Error()
			}
			http.Error(w, "storage unhealthy: "+msg, http.StatusServiceUnavailable)
			return
		}
	} else {
		probeFile := filepath.Join(s.cfg.Storage.StagingPath, fmt.Sprintf(".healthcheck-%d", os.Getpid()))
		if err := os.WriteFile(probeFile, []byte("ok"), 0o644); err != nil {
			http.Error(w, "storage staging unhealthy: "+err.Error(), http.StatusServiceUnavailable)
			return
		}
		_ = os.Remove(probeFile)
	}

	w.Header().Set("Content-Type", "application/json")
	_, _ = w.Write([]byte(`{"status":"ok"}` + "\n"))
}

type stationShowRef struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}

type stationView struct {
	ID            string
	Name          string
	RecordingMode string
	BitrateKbps   int
	Channels      int
	State         store.StationState
	Usage         store.StationUsage
	Shows         []stationShowRef `json:"Shows,omitempty"`
}

type dashboardData struct {
	Timezone      string
	NowLocal      string
	Stats         store.StorageStats
	Transcription store.TranscriptionStats
	Embeddings    *otrembed.Status    `json:"Embeddings,omitempty"`
	Speakers      *speakersJobsStatus `json:"Speakers,omitempty"`
	WorkersOnline int                 `json:"WorkersOnline"`
	WorkersTotal  int                 `json:"WorkersTotal"`
	QuotaBytes    int64
	SoftCapBytes  int64
	UsagePct      float64
	EstDaysLeft   string
	Stations      []stationView
}

func (s *Server) buildDashboardData(ctx context.Context) (dashboardData, error) {
	stats, err := s.store.StorageStats(ctx)
	if err != nil {
		return dashboardData{}, err
	}
	transStats, _ := s.store.TranscriptionStats(ctx)
	states, err := s.store.ListStationStates(ctx)
	if err != nil {
		return dashboardData{}, err
	}
	stations, err := s.store.ListStations(ctx)
	if err != nil || len(stations) == 0 {
		stations = s.cfg.Stations
	}

	stateMap := make(map[string]store.StationState, len(states))
	for _, st := range states {
		stateMap[st.StationID] = st
	}
	usageMap := make(map[string]store.StationUsage, len(stats.ByStation))
	for _, u := range stats.ByStation {
		usageMap[u.StationID] = u
	}

	views := make([]stationView, 0, len(stations))
	for _, st := range stations {
		stState, ok := stateMap[st.ID]
		if !ok {
			stState = store.StationState{StationID: st.ID, Status: "starting"}
		}
		shows := make([]stationShowRef, 0, len(st.Shows))
		for _, sh := range st.Shows {
			shows = append(shows, stationShowRef{ID: sh.ID, Name: sh.Name})
		}
		views = append(views, stationView{
			ID:            st.ID,
			Name:          st.Name,
			RecordingMode: st.RecordingMode,
			BitrateKbps:   s.cfg.EffectiveBitrateKbps(st),
			Channels:      s.cfg.EffectiveChannels(st),
			State:         stState,
			Usage:         usageMap[st.ID],
			Shows:         shows,
		})
	}

	quota := s.cfg.QuotaBytes()
	softCap := s.cfg.SoftCapBytes()
	pct := 0.0
	if quota > 0 {
		pct = float64(stats.TotalBytes) / float64(quota) * 100.0
		if pct > 100 {
			pct = 100
		}
	}

	estDays := "—"
	if stats.BytesLast24h > 0 && softCap > stats.TotalBytes {
		days := float64(softCap-stats.TotalBytes) / float64(stats.BytesLast24h)
		estDays = fmt.Sprintf("~%.0f days", days)
	} else if stats.TotalBytes >= softCap {
		estDays = "at cap (FIFO active)"
	}

	var embStatus *otrembed.Status
	if s.embedder != nil {
		st := s.embedder.Status(ctx)
		embStatus = &st
	}
	var spkStatus *speakersJobsStatus
	if spkStats, spkErr := s.store.SpeakerStats(ctx); spkErr == nil {
		spkStatus = &speakersJobsStatus{
			Enabled: s.cfg.Speakers.IsEnabled(),
			Stats:   spkStats,
		}
	}
	workersOnline, workersTotal := 0, 0
	if workers, wErr := s.store.ListWorkers(ctx); wErr == nil {
		workersTotal = len(workers)
		for _, w := range workers {
			if w.Online {
				workersOnline++
			}
		}
	}

	return dashboardData{
		Timezone:      s.cfg.Timezone,
		NowLocal:      time.Now().In(s.cfg.Location).Format("2006-01-02 15:04:05 MST"),
		Stats:         stats,
		Transcription: transStats,
		Embeddings:    embStatus,
		Speakers:      spkStatus,
		WorkersOnline: workersOnline,
		WorkersTotal:  workersTotal,
		QuotaBytes:    quota,
		SoftCapBytes:  softCap,
		UsagePct:      pct,
		EstDaysLeft:   estDays,
		Stations:      views,
	}, nil
}

func (s *Server) parseChunkFilter(r *http.Request) (store.ChunkFilter, string) {
	q := r.URL.Query()
	filter := store.ChunkFilter{
		StationID: strings.TrimSpace(q.Get("station")),
		ShowID:    strings.TrimSpace(q.Get("show")),
		Limit:     100,
	}
	dateStr := strings.TrimSpace(q.Get("date"))
	if dateStr != "" {
		if day, err := time.ParseInLocation("2006-01-02", dateStr, s.cfg.Location); err == nil {
			from := day.UTC()
			to := day.AddDate(0, 0, 1).UTC()
			filter.FromUTC = &from
			filter.ToUTC = &to
		}
	}
	return filter, dateStr
}

func (s *Server) handleAudioStream(w http.ResponseWriter, r *http.Request) {
	id := strings.TrimSpace(r.PathValue("id"))
	if id == "" {
		http.NotFound(w, r)
		return
	}
	chunk, err := s.store.GetChunk(r.Context(), id)
	if errors.Is(err, store.ErrNotFound) || chunk.DeletedAtUTC != nil {
		http.NotFound(w, r)
		return
	}
	if err != nil {
		http.Error(w, "failed to lookup chunk", http.StatusInternalServerError)
		return
	}

	rc, _, err := s.backend.Open(r.Context(), chunk.ObjectKey)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			http.NotFound(w, r)
			return
		}
		http.Error(w, "failed to open audio object", http.StatusInternalServerError)
		return
	}
	defer rc.Close()

	w.Header().Set("Content-Type", "audio/ogg")
	http.ServeContent(w, r, filepath.Base(chunk.ObjectKey), chunk.EndedAtUTC, rc)
}

func (s *Server) handleAPIStatus(w http.ResponseWriter, r *http.Request) {
	data, err := s.buildDashboardData(r.Context())
	if err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(data)
}

func (s *Server) handleAPIChunks(w http.ResponseWriter, r *http.Request) {
	filter, _ := s.parseChunkFilter(r)
	chunks, err := s.store.ListChunks(r.Context(), filter)
	if err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}
	if chunks == nil {
		chunks = []store.AudioChunk{}
	}
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(chunks)
}
