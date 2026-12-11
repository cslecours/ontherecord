package web

import (
	"crypto/subtle"
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"time"

	"github.com/cslecours/ontherecord/internal/intel"
	"github.com/cslecours/ontherecord/internal/store"
)

func (s *Server) authorizeWorker(w http.ResponseWriter, r *http.Request) bool {
	expected := strings.TrimSpace(s.cfg.Worker.Token)
	if expected == "" {
		return true
	}
	auth := strings.TrimSpace(r.Header.Get("Authorization"))
	const prefix = "Bearer "
	if !strings.HasPrefix(auth, prefix) {
		http.Error(w, "missing bearer token", http.StatusUnauthorized)
		return false
	}
	got := strings.TrimSpace(strings.TrimPrefix(auth, prefix))
	if subtle.ConstantTimeCompare([]byte(got), []byte(expected)) != 1 {
		http.Error(w, "invalid worker token", http.StatusUnauthorized)
		return false
	}
	return true
}

type claimRequest struct {
	WorkerID     string `json:"worker_id"`
	LeaseMinutes int    `json:"lease_minutes"`
}

func (s *Server) handleWorkerClaim(w http.ResponseWriter, r *http.Request) {
	if !s.authorizeWorker(w, r) {
		return
	}
	var req claimRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		http.Error(w, "invalid JSON body", http.StatusBadRequest)
		return
	}
	workerID := strings.TrimSpace(req.WorkerID)
	if workerID == "" {
		workerID = "worker"
	}
	lease := 30 * time.Minute
	if req.LeaseMinutes > 0 && req.LeaseMinutes <= 180 {
		lease = time.Duration(req.LeaseMinutes) * time.Minute
	}

	job, err := s.store.ClaimNextTranscriptionJob(r.Context(), workerID, lease, s.cfg.Worker.DefaultLanguage)
	if err != nil {
		http.Error(w, "claim failed: "+err.Error(), http.StatusInternalServerError)
		return
	}
	if job == nil {
		w.WriteHeader(http.StatusNoContent)
		return
	}

	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(job)
}

type heartbeatRequest struct {
	WorkerID      string   `json:"worker_id"`
	ExtendMinutes int      `json:"extend_minutes"`
	ProgressPct   *float64 `json:"progress_pct,omitempty"`
	Stage         string   `json:"stage,omitempty"`
}

func (s *Server) handleWorkerHeartbeat(w http.ResponseWriter, r *http.Request) {
	if !s.authorizeWorker(w, r) {
		return
	}
	chunkID := strings.TrimSpace(r.PathValue("id"))
	var req heartbeatRequest
	_ = json.NewDecoder(r.Body).Decode(&req)

	extend := 30 * time.Minute
	if req.ExtendMinutes > 0 && req.ExtendMinutes <= 180 {
		extend = time.Duration(req.ExtendMinutes) * time.Minute
	}
	progress := -1.0
	if req.ProgressPct != nil {
		progress = *req.ProgressPct
	}
	err := s.store.HeartbeatTranscriptionJob(r.Context(), chunkID, strings.TrimSpace(req.WorkerID), extend, progress, req.Stage)
	if errors.Is(err, store.ErrNotFound) {
		http.Error(w, "job lease not found", http.StatusNotFound)
		return
	}
	if err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

type submitSegment struct {
	StartSec   float64 `json:"start_sec"`
	EndSec     float64 `json:"end_sec"`
	Text       string  `json:"text"`
	AvgLogProb float64 `json:"avg_logprob,omitempty"`
}

type submitTranscriptRequest struct {
	WorkerID string               `json:"worker_id"`
	WallSec  float64              `json:"wall_sec,omitempty"`
	Segments []submitSegment      `json:"segments"`
	Entities []intel.WorkerEntity `json:"entities,omitempty"`
}

func (s *Server) handleWorkerSubmitTranscript(w http.ResponseWriter, r *http.Request) {
	if !s.authorizeWorker(w, r) {
		return
	}
	chunkID := strings.TrimSpace(r.PathValue("id"))
	var req submitTranscriptRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		http.Error(w, "invalid JSON body", http.StatusBadRequest)
		return
	}

	chunk, err := s.store.GetChunk(r.Context(), chunkID)
	if errors.Is(err, store.ErrNotFound) {
		http.Error(w, "chunk not found", http.StatusNotFound)
		return
	}
	if err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}

	segs := make([]store.TranscriptSegment, 0, len(req.Segments))
	for _, seg := range req.Segments {
		txt := strings.TrimSpace(seg.Text)
		if txt == "" {
			continue
		}
		startSec := seg.StartSec
		if startSec < 0 {
			startSec = 0
		}
		endSec := seg.EndSec
		if endSec < startSec {
			endSec = startSec
		}
		segs = append(segs, store.TranscriptSegment{
			ChunkID:      chunkID,
			StationID:    chunk.StationID,
			ShowID:       chunk.ShowID,
			ShowName:     chunk.ShowName,
			StartedAtUTC: chunk.StartedAtUTC.Add(time.Duration(startSec * float64(time.Second))),
			EndedAtUTC:   chunk.StartedAtUTC.Add(time.Duration(endSec * float64(time.Second))),
			Text:         txt,
			AvgLogProb:   seg.AvgLogProb,
		})
	}

	if err := s.store.SaveTranscript(r.Context(), chunkID, strings.TrimSpace(req.WorkerID), req.WallSec, segs); err != nil {
		http.Error(w, "save transcript failed: "+err.Error(), http.StatusInternalServerError)
		return
	}

	entCount, hitCount := s.processChunkIntelligence(r.Context(), chunk, req.Entities)
	s.log.Info("saved chunk transcript",
		"chunk_id", chunkID,
		"station", chunk.StationID,
		"segments", len(segs),
		"entities", entCount,
		"watchlist_hits", hitCount,
	)
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(map[string]any{
		"status":         "done",
		"segments":       len(segs),
		"entities":       entCount,
		"watchlist_hits": hitCount,
	})
}

type failRequest struct {
	WorkerID  string `json:"worker_id"`
	Error     string `json:"error"`
	Retryable bool   `json:"retryable"`
}

func (s *Server) handleWorkerFail(w http.ResponseWriter, r *http.Request) {
	if !s.authorizeWorker(w, r) {
		return
	}
	chunkID := strings.TrimSpace(r.PathValue("id"))
	var req failRequest
	_ = json.NewDecoder(r.Body).Decode(&req)

	if err := s.store.FailTranscriptionJob(r.Context(), chunkID, strings.TrimSpace(req.WorkerID), req.Error, req.Retryable); err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
