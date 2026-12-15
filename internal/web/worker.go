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

type pingRequest struct {
	WorkerID       string   `json:"worker_id"`
	Backend        string   `json:"backend,omitempty"`
	ModelID        string   `json:"model_id,omitempty"`
	Device         string   `json:"device,omitempty"`
	State          string   `json:"state,omitempty"`
	StateDetail    string   `json:"state_detail,omitempty"`
	CurrentChunkID string   `json:"current_chunk_id,omitempty"`
	HostLoad       *float64 `json:"host_load,omitempty"`
	DrainOnly      bool     `json:"drain_only,omitempty"`
}

func normalizeWorkerState(raw string) string {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "starting", "idle", "working", "blackout", "load_throttled", "stopped":
		return strings.ToLower(strings.TrimSpace(raw))
	default:
		return "idle"
	}
}

func (s *Server) handleWorkerPing(w http.ResponseWriter, r *http.Request) {
	if !s.authorizeWorker(w, r) {
		return
	}
	var req pingRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		http.Error(w, "invalid JSON body", http.StatusBadRequest)
		return
	}
	workerID := strings.TrimSpace(req.WorkerID)
	if workerID == "" {
		http.Error(w, "worker_id is required", http.StatusBadRequest)
		return
	}
	hostLoad := -1.0
	if req.HostLoad != nil && *req.HostLoad >= 0 {
		hostLoad = *req.HostLoad
	}
	node := store.WorkerNode{
		WorkerID:       workerID,
		Backend:        strings.TrimSpace(req.Backend),
		ModelID:        strings.TrimSpace(req.ModelID),
		Device:         strings.TrimSpace(req.Device),
		State:          normalizeWorkerState(req.State),
		StateDetail:    strings.TrimSpace(req.StateDetail),
		CurrentChunkID: strings.TrimSpace(req.CurrentChunkID),
		HostLoad:       hostLoad,
		DrainOnly:      req.DrainOnly,
		LastSeenAtUTC:  time.Now().UTC(),
	}
	if err := s.store.UpsertWorkerPresence(r.Context(), node, 0); err != nil {
		http.Error(w, "worker ping failed: "+err.Error(), http.StatusInternalServerError)
		return
	}
	w.WriteHeader(http.StatusNoContent)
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
		if err := s.store.UpsertWorkerPresence(r.Context(), store.WorkerNode{
			WorkerID:      workerID,
			State:         "idle",
			HostLoad:      -1,
			LastSeenAtUTC: time.Now().UTC(),
		}, 0); err != nil {
			s.log.Warn("failed to update worker idle presence", "worker_id", workerID, "err", err)
		}
		w.WriteHeader(http.StatusNoContent)
		return
	}

	if err := s.store.UpsertWorkerPresence(r.Context(), store.WorkerNode{
		WorkerID:       workerID,
		State:          "working",
		StateDetail:    "claimed",
		CurrentChunkID: job.Chunk.ID,
		HostLoad:       -1,
		LastSeenAtUTC:  time.Now().UTC(),
	}, 0); err != nil {
		s.log.Warn("failed to update worker working presence", "worker_id", workerID, "err", err)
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
	workerID := strings.TrimSpace(req.WorkerID)
	err := s.store.HeartbeatTranscriptionJob(r.Context(), chunkID, workerID, extend, progress, req.Stage)
	if errors.Is(err, store.ErrNotFound) {
		http.Error(w, "job lease not found", http.StatusNotFound)
		return
	}
	if err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}
	if workerID != "" {
		if err := s.store.UpsertWorkerPresence(r.Context(), store.WorkerNode{
			WorkerID:       workerID,
			State:          "working",
			StateDetail:    strings.TrimSpace(req.Stage),
			CurrentChunkID: chunkID,
			HostLoad:       -1,
			LastSeenAtUTC:  time.Now().UTC(),
		}, 0); err != nil {
			s.log.Warn("failed to update worker heartbeat presence", "worker_id", workerID, "err", err)
		}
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

	workerID := strings.TrimSpace(req.WorkerID)
	if err := s.store.SaveTranscript(r.Context(), chunkID, workerID, req.WallSec, segs); err != nil {
		http.Error(w, "save transcript failed: "+err.Error(), http.StatusInternalServerError)
		return
	}
	if s.cfg.Speakers.IsEnabled() && len(segs) > 0 {
		if err := s.store.MarkChunkSpeakerPending(r.Context(), chunkID); err != nil {
			s.log.Warn("failed to queue chunk for speaker diarization", "chunk_id", chunkID, "err", err)
		}
	}
	if s.embedder != nil {
		s.embedder.Notify()
	}

	if workerID != "" {
		speedRT := 0.0
		if req.WallSec > 0 && chunk.DurationSec > 0 {
			speedRT = chunk.DurationSec / req.WallSec
		}
		if err := s.store.UpsertWorkerPresence(r.Context(), store.WorkerNode{
			WorkerID:      workerID,
			State:         "idle",
			HostLoad:      -1,
			LastSpeedRT:   speedRT,
			LastSeenAtUTC: time.Now().UTC(),
		}, 1); err != nil {
			s.log.Warn("failed to update worker completion presence", "worker_id", workerID, "err", err)
		}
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

	workerID := strings.TrimSpace(req.WorkerID)
	if err := s.store.FailTranscriptionJob(r.Context(), chunkID, workerID, req.Error, req.Retryable); err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}
	if workerID != "" {
		if err := s.store.UpsertWorkerPresence(r.Context(), store.WorkerNode{
			WorkerID:      workerID,
			State:         "idle",
			StateDetail:   "last job failed",
			HostLoad:      -1,
			LastSeenAtUTC: time.Now().UTC(),
		}, 0); err != nil {
			s.log.Warn("failed to update worker failure presence", "worker_id", workerID, "err", err)
		}
	}
	w.WriteHeader(http.StatusNoContent)
}
