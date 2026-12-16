package web

import (
	"encoding/json"
	"errors"
	"net/http"
	"strconv"
	"strings"
	"time"

	otrembed "github.com/cslecours/ontherecord/internal/embed"
	"github.com/cslecours/ontherecord/internal/store"
)

type jobStationSummary struct {
	ID              string  `json:"id"`
	Name            string  `json:"name"`
	Transcribe      bool    `json:"transcribe"`
	Priority        int     `json:"priority"`
	Pending         int64   `json:"pending"`
	Processing      int64   `json:"processing"`
	Done            int64   `json:"done"`
	Failed          int64   `json:"failed"`
	PendingAudioSec float64 `json:"pending_audio_sec"`
	DoneAudioSec    float64 `json:"done_audio_sec"`
	Segments        int64   `json:"segments"`
}

type speakersJobsStatus struct {
	Enabled bool               `json:"enabled"`
	Stats   store.SpeakerStats `json:"stats"`
}

type jobsResponse struct {
	Timezone   string                   `json:"timezone"`
	NowUTC     time.Time                `json:"now_utc"`
	Summary    store.TranscriptionStats `json:"summary"`
	Embeddings *otrembed.Status         `json:"embeddings,omitempty"`
	Speakers   *speakersJobsStatus      `json:"speakers,omitempty"`
	Workers    []store.WorkerNode       `json:"workers"`
	Active     []store.TranscriptionJob `json:"active"`
	ByStation  []jobStationSummary      `json:"by_station"`
	Jobs       []store.TranscriptionJob `json:"jobs"`
}

func (s *Server) handleAPIJobs(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	q := r.URL.Query()

	statusFilter := strings.TrimSpace(q.Get("status"))
	stationFilter := strings.TrimSpace(q.Get("station"))
	limit := 50
	if raw := strings.TrimSpace(q.Get("limit")); raw != "" {
		if n, err := strconv.Atoi(raw); err == nil && n > 0 && n <= 200 {
			limit = n
		}
	}
	offset := 0
	if raw := strings.TrimSpace(q.Get("offset")); raw != "" {
		if n, err := strconv.Atoi(raw); err == nil && n >= 0 {
			offset = n
		}
	}

	summary, err := s.store.TranscriptionStats(ctx)
	if err != nil {
		http.Error(w, "failed to load transcription stats: "+err.Error(), http.StatusInternalServerError)
		return
	}
	active, err := s.store.ListTranscriptionJobs(ctx, store.JobFilter{Status: "processing", Limit: 20})
	if err != nil {
		http.Error(w, "failed to load active jobs: "+err.Error(), http.StatusInternalServerError)
		return
	}
	jobs, err := s.store.ListTranscriptionJobs(ctx, store.JobFilter{
		Status:    statusFilter,
		StationID: stationFilter,
		Limit:     limit,
		Offset:    offset,
	})
	if err != nil {
		http.Error(w, "failed to load jobs: "+err.Error(), http.StatusInternalServerError)
		return
	}
	stStats, err := s.store.ListStationTranscriptionStats(ctx)
	if err != nil {
		http.Error(w, "failed to load station transcription stats: "+err.Error(), http.StatusInternalServerError)
		return
	}

	stStatsMap := make(map[string]store.StationTranscriptionStats, len(stStats))
	for _, st := range stStats {
		stStatsMap[st.StationID] = st
	}

	stations := s.currentStations(r)
	seen := make(map[string]struct{}, len(stations))
	byStation := make([]jobStationSummary, 0, len(stations))
	for _, cfgSt := range stations {
		seen[cfgSt.ID] = struct{}{}
		ss := stStatsMap[cfgSt.ID]
		byStation = append(byStation, jobStationSummary{
			ID:              cfgSt.ID,
			Name:            cfgSt.Name,
			Transcribe:      cfgSt.ShouldTranscribe(),
			Priority:        cfgSt.TranscribePriority,
			Pending:         ss.Pending,
			Processing:      ss.Processing,
			Done:            ss.Done,
			Failed:          ss.Failed,
			PendingAudioSec: ss.PendingAudioSec,
			DoneAudioSec:    ss.DoneAudioSec,
			Segments:        ss.Segments,
		})
	}
	// Include any historical station IDs still in audio_chunks.
	for _, ss := range stStats {
		if _, ok := seen[ss.StationID]; ok {
			continue
		}
		byStation = append(byStation, jobStationSummary{
			ID:              ss.StationID,
			Name:            ss.StationID,
			Transcribe:      false,
			Priority:        0,
			Pending:         ss.Pending,
			Processing:      ss.Processing,
			Done:            ss.Done,
			Failed:          ss.Failed,
			PendingAudioSec: ss.PendingAudioSec,
			DoneAudioSec:    ss.DoneAudioSec,
			Segments:        ss.Segments,
		})
	}

	workers, err := s.store.ListWorkers(ctx)
	if err != nil {
		s.log.Warn("failed to load worker presence", "err", err)
	}
	if workers == nil {
		workers = []store.WorkerNode{}
	}

	if active == nil {
		active = []store.TranscriptionJob{}
	}
	if jobs == nil {
		jobs = []store.TranscriptionJob{}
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

	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(jobsResponse{
		Timezone:   s.cfg.Timezone,
		NowUTC:     time.Now().UTC(),
		Summary:    summary,
		Embeddings: embStatus,
		Speakers:   spkStatus,
		Workers:    workers,
		Active:     active,
		ByStation:  byStation,
		Jobs:       jobs,
	})
}

func (s *Server) handleAPIRetryJob(w http.ResponseWriter, r *http.Request) {
	chunkID := strings.TrimSpace(r.PathValue("id"))
	if chunkID == "" {
		http.Error(w, "chunk id required", http.StatusBadRequest)
		return
	}
	err := s.store.RetryTranscriptionJob(r.Context(), chunkID)
	if errors.Is(err, store.ErrNotFound) {
		http.Error(w, "chunk not found", http.StatusNotFound)
		return
	}
	if err != nil {
		http.Error(w, "retry failed: "+err.Error(), http.StatusInternalServerError)
		return
	}
	s.log.Info("requeued transcription job via API", "chunk_id", chunkID)
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(map[string]any{"status": "pending", "chunk_id": chunkID})
}

func (s *Server) handleAPIRetryFailedJobs(w http.ResponseWriter, r *http.Request) {
	n, err := s.store.RetryFailedTranscriptionJobs(r.Context())
	if err != nil {
		http.Error(w, "retry failed jobs error: "+err.Error(), http.StatusInternalServerError)
		return
	}
	s.log.Info("requeued failed transcription jobs via API", "count", n)
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(map[string]any{"status": "pending", "requeued": n})
}

func (s *Server) handleAPIRetryEmbedJob(w http.ResponseWriter, r *http.Request) {
	chunkID := strings.TrimSpace(r.PathValue("id"))
	if chunkID == "" {
		http.Error(w, "chunk id required", http.StatusBadRequest)
		return
	}
	err := s.store.RetryEmbedJob(r.Context(), chunkID)
	if errors.Is(err, store.ErrNotFound) {
		http.Error(w, "chunk not found", http.StatusNotFound)
		return
	}
	if err != nil {
		http.Error(w, "retry embed failed: "+err.Error(), http.StatusInternalServerError)
		return
	}
	if s.embedder != nil {
		s.embedder.Notify()
	}
	s.log.Info("requeued embedding job via API", "chunk_id", chunkID)
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(map[string]any{"status": "pending", "chunk_id": chunkID})
}

func (s *Server) handleAPIRetryFailedEmbedJobs(w http.ResponseWriter, r *http.Request) {
	n, err := s.store.RetryFailedEmbedJobs(r.Context())
	if err != nil {
		http.Error(w, "retry failed embed jobs error: "+err.Error(), http.StatusInternalServerError)
		return
	}
	if n > 0 && s.embedder != nil {
		s.embedder.Notify()
	}
	s.log.Info("requeued failed embedding jobs via API", "count", n)
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(map[string]any{"status": "pending", "requeued": n})
}

func (s *Server) handleAPIRetrySpeakerJob(w http.ResponseWriter, r *http.Request) {
	chunkID := strings.TrimSpace(r.PathValue("id"))
	if chunkID == "" {
		http.Error(w, "chunk id required", http.StatusBadRequest)
		return
	}
	if err := s.store.MarkChunkSpeakerPending(r.Context(), chunkID); err != nil {
		http.Error(w, "retry speaker failed: "+err.Error(), http.StatusInternalServerError)
		return
	}
	s.log.Info("requeued speaker diarization job via API", "chunk_id", chunkID)
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(map[string]any{"status": "pending", "chunk_id": chunkID})
}
