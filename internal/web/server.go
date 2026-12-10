package web

import (
	"context"
	"embed"
	"encoding/json"
	"errors"
	"fmt"
	"html/template"
	"log/slog"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/cslecours/ontherecord/internal/config"
	"github.com/cslecours/ontherecord/internal/storage"
	"github.com/cslecours/ontherecord/internal/store"
)

//go:embed templates/*.html
var templatesFS embed.FS

// Server serves the read-only LAN status dashboard, chunk browser, audio range streamer,
// JSON status endpoints, and /healthz.
type Server struct {
	cfg     *config.Config
	store   store.Store
	backend storage.Backend
	log     *slog.Logger
	tmpl    *template.Template
	mux     *http.ServeMux
}

func NewServer(cfg *config.Config, st store.Store, backend storage.Backend, log *slog.Logger) (*Server, error) {
	if log == nil {
		log = slog.Default()
	}

	funcMap := template.FuncMap{
		"fmtBytes":    formatBytes,
		"fmtDuration": formatDurationSec,
		"fmtLocal": func(t *time.Time) string {
			if t == nil || t.IsZero() {
				return "—"
			}
			return t.In(cfg.Location).Format("2006-01-02 15:04:05")
		},
		"fmtLocalVal": func(t time.Time) string {
			if t.IsZero() {
				return "—"
			}
			return t.In(cfg.Location).Format("2006-01-02 15:04:05")
		},
		"statusClass": func(status string) string {
			switch status {
			case "recording":
				return "badge-green"
			case "idle_off_schedule":
				return "badge-muted"
			case "reconnecting":
				return "badge-amber"
			default:
				return "badge-red"
			}
		},
	}

	tmpl, err := template.New("").Funcs(funcMap).ParseFS(templatesFS, "templates/*.html")
	if err != nil {
		return nil, fmt.Errorf("parse web templates: %w", err)
	}

	s := &Server{
		cfg:     cfg,
		store:   st,
		backend: backend,
		log:     log,
		tmpl:    tmpl,
		mux:     http.NewServeMux(),
	}
	s.routes()
	return s, nil
}

func (s *Server) Handler() http.Handler { return s.mux }

func (s *Server) routes() {
	s.mux.HandleFunc("GET /healthz", s.handleHealthz)
	s.mux.HandleFunc("GET /", s.handleDashboard)
	s.mux.HandleFunc("GET /chunks", s.handleChunksPage)
	s.mux.HandleFunc("GET /audio/{id}", s.handleAudioStream)
	s.mux.HandleFunc("GET /api/status", s.handleAPIStatus)
	s.mux.HandleFunc("GET /api/chunks", s.handleAPIChunks)
}

func (s *Server) handleHealthz(w http.ResponseWriter, r *http.Request) {
	ctx, cancel := context.WithTimeout(r.Context(), 3*time.Second)
	defer cancel()

	if err := s.store.Ping(ctx); err != nil {
		http.Error(w, "db unhealthy: "+err.Error(), http.StatusServiceUnavailable)
		return
	}
	// Confirm staging directory is accessible and writable.
	probeFile := filepath.Join(s.cfg.Storage.StagingPath, ".healthcheck")
	if err := os.WriteFile(probeFile, []byte("ok"), 0o644); err != nil {
		http.Error(w, "storage staging unhealthy: "+err.Error(), http.StatusServiceUnavailable)
		return
	}
	_ = os.Remove(probeFile)

	w.Header().Set("Content-Type", "application/json")
	_, _ = w.Write([]byte(`{"status":"ok"}` + "\n"))
}

type stationView struct {
	ID            string
	Name          string
	RecordingMode string
	BitrateKbps   int
	Channels      int
	State         store.StationState
	Usage         store.StationUsage
}

type dashboardData struct {
	Timezone       string
	NowLocal       string
	Stats          store.StorageStats
	QuotaBytes     int64
	SoftCapBytes   int64
	UsagePct       float64
	EstDaysLeft    string
	Stations       []stationView
}

func (s *Server) buildDashboardData(ctx context.Context) (dashboardData, error) {
	stats, err := s.store.StorageStats(ctx)
	if err != nil {
		return dashboardData{}, err
	}
	states, err := s.store.ListStationStates(ctx)
	if err != nil {
		return dashboardData{}, err
	}

	stateMap := make(map[string]store.StationState, len(states))
	for _, st := range states {
		stateMap[st.StationID] = st
	}
	usageMap := make(map[string]store.StationUsage, len(stats.ByStation))
	for _, u := range stats.ByStation {
		usageMap[u.StationID] = u
	}

	views := make([]stationView, 0, len(s.cfg.Stations))
	for _, st := range s.cfg.Stations {
		stState, ok := stateMap[st.ID]
		if !ok {
			stState = store.StationState{StationID: st.ID, Status: "starting"}
		}
		views = append(views, stationView{
			ID:            st.ID,
			Name:          st.Name,
			RecordingMode: st.RecordingMode,
			BitrateKbps:   s.cfg.EffectiveBitrateKbps(st),
			Channels:      s.cfg.EffectiveChannels(st),
			State:         stState,
			Usage:         usageMap[st.ID],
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

	return dashboardData{
		Timezone:     s.cfg.Timezone,
		NowLocal:     time.Now().In(s.cfg.Location).Format("2006-01-02 15:04:05 MST"),
		Stats:        stats,
		QuotaBytes:   quota,
		SoftCapBytes: softCap,
		UsagePct:     pct,
		EstDaysLeft:  estDays,
		Stations:     views,
	}, nil
}

func (s *Server) handleDashboard(w http.ResponseWriter, r *http.Request) {
	if r.URL.Path != "/" {
		http.NotFound(w, r)
		return
	}
	data, err := s.buildDashboardData(r.Context())
	if err != nil {
		http.Error(w, "failed to load dashboard: "+err.Error(), http.StatusInternalServerError)
		return
	}
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	if err := s.tmpl.ExecuteTemplate(w, "dashboard.html", data); err != nil {
		s.log.Error("render dashboard", "err", err)
	}
}

type chunksPageData struct {
	Timezone        string
	Stations        []config.Station
	SelectedStation string
	SelectedShow    string
	SelectedDate    string
	Chunks          []store.AudioChunk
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

func (s *Server) handleChunksPage(w http.ResponseWriter, r *http.Request) {
	filter, dateStr := s.parseChunkFilter(r)
	chunks, err := s.store.ListChunks(r.Context(), filter)
	if err != nil {
		http.Error(w, "failed to load chunks: "+err.Error(), http.StatusInternalServerError)
		return
	}
	data := chunksPageData{
		Timezone:        s.cfg.Timezone,
		Stations:        s.cfg.Stations,
		SelectedStation: filter.StationID,
		SelectedShow:    filter.ShowID,
		SelectedDate:    dateStr,
		Chunks:          chunks,
	}
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	if err := s.tmpl.ExecuteTemplate(w, "chunks.html", data); err != nil {
		s.log.Error("render chunks page", "err", err)
	}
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
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(chunks)
}

func formatBytes(b int64) string {
	const (
		kb = 1024.0
		mb = kb * 1024
		gb = mb * 1024
	)
	switch {
	case float64(b) >= gb:
		return fmt.Sprintf("%.2f GiB", float64(b)/gb)
	case float64(b) >= mb:
		return fmt.Sprintf("%.1f MiB", float64(b)/mb)
	case float64(b) >= kb:
		return fmt.Sprintf("%.1f KiB", float64(b)/kb)
	default:
		return fmt.Sprintf("%d B", b)
	}
}

func formatDurationSec(sec float64) string {
	d := time.Duration(sec * float64(time.Second)).Round(time.Second)
	mins := int(d.Minutes())
	remSec := int(d.Seconds()) % 60
	return fmt.Sprintf("%02d:%02d", mins, remSec)
}
