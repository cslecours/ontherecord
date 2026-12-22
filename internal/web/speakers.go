package web

import (
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/cslecours/ontherecord/internal/store"
)

func (s *Server) handleAPIListSpeakers(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	filter := store.SpeakerFilter{
		Query:     strings.TrimSpace(q.Get("q")),
		Named:     strings.TrimSpace(q.Get("named")),
		StationID: strings.TrimSpace(q.Get("station")),
		ShowID:    strings.TrimSpace(q.Get("show")),
		Sort:      strings.TrimSpace(q.Get("sort")),
		Limit:     50,
	}
	if raw := strings.TrimSpace(q.Get("limit")); raw != "" {
		if n, err := strconv.Atoi(raw); err == nil && n > 0 {
			if n > 500 {
				n = 500
			}
			filter.Limit = n
		}
	}
	if raw := strings.TrimSpace(q.Get("offset")); raw != "" {
		if n, err := strconv.Atoi(raw); err == nil && n >= 0 {
			filter.Offset = n
		}
	}
	if raw := strings.TrimSpace(q.Get("min_speech_sec")); raw != "" {
		if v, err := strconv.ParseFloat(raw, 64); err == nil && v > 0 {
			filter.MinSpeechSec = v
		}
	}

	speakers, total, err := s.store.ListSpeakers(r.Context(), filter)
	if err != nil {
		http.Error(w, "list speakers failed: "+err.Error(), http.StatusInternalServerError)
		return
	}
	if speakers == nil {
		speakers = []store.Speaker{}
	}
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(map[string]any{
		"total":    total,
		"count":    len(speakers),
		"speakers": speakers,
	})
}

func (s *Server) handleAPISpeakerStats(w http.ResponseWriter, r *http.Request) {
	stats, err := s.store.SpeakerStats(r.Context())
	if err != nil {
		http.Error(w, "speaker stats failed: "+err.Error(), http.StatusInternalServerError)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(map[string]any{
		"enabled": s.cfg.Speakers.IsEnabled(),
		"stats":   stats,
	})
}

func (s *Server) handleAPIGetSpeaker(w http.ResponseWriter, r *http.Request) {
	id := strings.TrimSpace(r.PathValue("id"))
	if id == "" {
		http.Error(w, "speaker id is required", http.StatusBadRequest)
		return
	}
	detail, err := s.store.GetSpeaker(r.Context(), id)
	if errors.Is(err, store.ErrNotFound) {
		http.Error(w, "speaker not found", http.StatusNotFound)
		return
	}
	if err != nil {
		http.Error(w, "get speaker failed: "+err.Error(), http.StatusInternalServerError)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(detail)
}

type updateSpeakerRequest struct {
	DisplayName      string  `json:"display_name"`
	Notes            string  `json:"notes"`
	Verified         *bool   `json:"verified,omitempty"`
	LinkedEntityNorm *string `json:"linked_entity_norm,omitempty"`
}

func (s *Server) handleAPIUpdateSpeaker(w http.ResponseWriter, r *http.Request) {
	id := strings.TrimSpace(r.PathValue("id"))
	if id == "" {
		http.Error(w, "speaker id is required", http.StatusBadRequest)
		return
	}
	var req updateSpeakerRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		http.Error(w, "invalid JSON body", http.StatusBadRequest)
		return
	}
	sp, err := s.store.UpdateSpeaker(r.Context(), id, req.DisplayName, req.Notes, req.Verified, req.LinkedEntityNorm)
	if errors.Is(err, store.ErrNotFound) {
		http.Error(w, "speaker not found", http.StatusNotFound)
		return
	}
	if err != nil {
		http.Error(w, "update speaker failed: "+err.Error(), http.StatusInternalServerError)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(sp)
}

type mergeSpeakerRequest struct {
	TargetID string `json:"target_id"`
}

func (s *Server) handleAPIMergeSpeaker(w http.ResponseWriter, r *http.Request) {
	sourceID := strings.TrimSpace(r.PathValue("id"))
	var req mergeSpeakerRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		http.Error(w, "invalid JSON body", http.StatusBadRequest)
		return
	}
	targetID := strings.TrimSpace(req.TargetID)
	if sourceID == "" || targetID == "" || sourceID == targetID {
		http.Error(w, "source id and distinct target_id are required", http.StatusBadRequest)
		return
	}
	merged, err := s.store.MergeSpeakers(r.Context(), sourceID, targetID)
	if errors.Is(err, store.ErrNotFound) {
		http.Error(w, "speaker not found", http.StatusNotFound)
		return
	}
	if err != nil {
		http.Error(w, "merge speaker failed: "+err.Error(), http.StatusInternalServerError)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(merged)
}

func (s *Server) handleAPIDeleteSpeaker(w http.ResponseWriter, r *http.Request) {
	id := strings.TrimSpace(r.PathValue("id"))
	if id == "" {
		http.Error(w, "speaker id is required", http.StatusBadRequest)
		return
	}
	err := s.store.DeleteSpeaker(r.Context(), id)
	if errors.Is(err, store.ErrNotFound) {
		http.Error(w, "speaker not found", http.StatusNotFound)
		return
	}
	if err != nil {
		http.Error(w, "delete speaker failed: "+err.Error(), http.StatusInternalServerError)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (s *Server) handleAPIListSpeakerDuplicates(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	minSim := 0.65
	if raw := strings.TrimSpace(q.Get("min_similarity")); raw != "" {
		if v, err := strconv.ParseFloat(raw, 64); err == nil && v > 0 {
			minSim = v
		}
	}
	limit := 25
	if raw := strings.TrimSpace(q.Get("limit")); raw != "" {
		if n, err := strconv.Atoi(raw); err == nil && n > 0 {
			limit = n
		}
	}
	pairs, err := s.store.ListSpeakerDuplicates(r.Context(), minSim, limit)
	if err != nil {
		http.Error(w, "list speaker duplicates failed: "+err.Error(), http.StatusInternalServerError)
		return
	}
	if pairs == nil {
		pairs = []store.SpeakerDuplicatePair{}
	}
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(map[string]any{
		"count": len(pairs),
		"pairs": pairs,
	})
}

func (s *Server) handleAPIConsolidateSpeakers(w http.ResponseWriter, r *http.Request) {
	var req store.ConsolidateSpeakersOptions
	if r.Body != nil {
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil && !errors.Is(err, io.EOF) {
			http.Error(w, "invalid JSON body", http.StatusBadRequest)
			return
		}
	}
	res, err := s.store.ConsolidateSpeakers(r.Context(), req)
	if err != nil {
		http.Error(w, "consolidate speakers failed: "+err.Error(), http.StatusInternalServerError)
		return
	}
	if res.PreviewClusters == nil {
		res.PreviewClusters = []store.ConsolidateClusterPreview{}
	}
	if !res.DryRun && (res.SpeakersMerged > 0 || res.SpeakersPruned > 0) {
		s.log.Info("consolidated speakers",
			"min_similarity", res.MinSimilarity,
			"prune_below_sec", res.PruneBelowSpeechSec,
			"clusters_merged", res.ClustersMerged,
			"speakers_merged", res.SpeakersMerged,
			"speakers_pruned", res.SpeakersPruned,
			"segments_reassigned", res.SegmentsReassigned,
			"before", res.TotalSpeakersBefore,
			"after", res.TotalSpeakersAfter,
			"duration_ms", res.DurationMs,
		)
	}
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(res)
}

type bulkDeleteSpeakersRequest struct {
	IDs []string `json:"ids"`
}

func (s *Server) handleAPIBulkDeleteSpeakers(w http.ResponseWriter, r *http.Request) {
	var req bulkDeleteSpeakersRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		http.Error(w, "invalid JSON body", http.StatusBadRequest)
		return
	}
	if len(req.IDs) == 0 {
		http.Error(w, "ids is required", http.StatusBadRequest)
		return
	}
	deleted, err := s.store.DeleteSpeakers(r.Context(), req.IDs)
	if err != nil {
		http.Error(w, "bulk delete speakers failed: "+err.Error(), http.StatusInternalServerError)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(map[string]any{
		"deleted": deleted,
	})
}

type reassignSegmentsSpeakerRequest struct {
	SegmentIDs []int64 `json:"segment_ids"`
	SpeakerID  string  `json:"speaker_id"`
}

func (s *Server) handleAPIReassignSegmentsSpeaker(w http.ResponseWriter, r *http.Request) {
	var req reassignSegmentsSpeakerRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		http.Error(w, "invalid JSON body", http.StatusBadRequest)
		return
	}
	if len(req.SegmentIDs) == 0 {
		http.Error(w, "segment_ids is required", http.StatusBadRequest)
		return
	}
	chunkIDs, err := s.store.ReassignSegmentsSpeaker(r.Context(), req.SegmentIDs, req.SpeakerID)
	if errors.Is(err, store.ErrNotFound) {
		http.Error(w, "speaker not found", http.StatusNotFound)
		return
	}
	if err != nil {
		http.Error(w, "reassign segments failed: "+err.Error(), http.StatusInternalServerError)
		return
	}
	watchlistHits := 0
	for _, cid := range chunkIDs {
		watchlistHits += s.processChunkSpeakerWatchlist(r.Context(), cid)
	}
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(map[string]any{
		"updated":        len(req.SegmentIDs),
		"speaker_id":     strings.TrimSpace(req.SpeakerID),
		"watchlist_hits": watchlistHits,
	})
}

type backfillSpeakersRequest struct {
	StationID string `json:"station_id,omitempty"`
}

func (s *Server) handleAPISpeakerBackfill(w http.ResponseWriter, r *http.Request) {
	var req backfillSpeakersRequest
	_ = json.NewDecoder(r.Body).Decode(&req)
	queued, err := s.store.QueueSpeakerBackfill(r.Context(), req.StationID)
	if err != nil {
		http.Error(w, "queue speaker backfill failed: "+err.Error(), http.StatusInternalServerError)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(map[string]any{
		"queued": queued,
	})
}

// --- Diarizer Worker Endpoints (Bearer WORKER_TOKEN) ---

func (s *Server) handleWorkerSpeakersClaim(w http.ResponseWriter, r *http.Request) {
	if !s.authorizeWorker(w, r) {
		return
	}
	var req claimRequest
	_ = json.NewDecoder(r.Body).Decode(&req)
	workerID := strings.TrimSpace(req.WorkerID)
	if workerID == "" {
		workerID = "diarizer"
	}
	lease := 20 * time.Minute
	if req.LeaseMinutes > 0 && req.LeaseMinutes <= 180 {
		lease = time.Duration(req.LeaseMinutes) * time.Minute
	}

	job, err := s.store.ClaimNextSpeakerJob(r.Context(), workerID, lease)
	if err != nil {
		http.Error(w, "speaker claim failed: "+err.Error(), http.StatusInternalServerError)
		return
	}
	if job == nil {
		_ = s.store.UpsertWorkerPresence(r.Context(), store.WorkerNode{
			WorkerID:      workerID,
			Backend:       "diarizer",
			State:         "idle",
			HostLoad:      -1,
			LastSeenAtUTC: time.Now().UTC(),
		}, 0)
		w.WriteHeader(http.StatusNoContent)
		return
	}
	_ = s.store.UpsertWorkerPresence(r.Context(), store.WorkerNode{
		WorkerID:       workerID,
		Backend:        "diarizer",
		State:          "working",
		StateDetail:    "diarizing",
		CurrentChunkID: job.Chunk.ID,
		HostLoad:       -1,
		LastSeenAtUTC:  time.Now().UTC(),
	}, 0)
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(job)
}

type submitSpeakersRequest struct {
	WorkerID       string                           `json:"worker_id"`
	WallSec        float64                          `json:"wall_sec,omitempty"`
	EmbeddingModel string                           `json:"embedding_model,omitempty"`
	Speakers       []store.LocalSpeakerInput        `json:"speakers"`
	Assignments    []store.SegmentSpeakerAssignment `json:"assignments"`
}

func (s *Server) handleWorkerSubmitSpeakers(w http.ResponseWriter, r *http.Request) {
	if !s.authorizeWorker(w, r) {
		return
	}
	chunkID := strings.TrimSpace(r.PathValue("id"))
	var req submitSpeakersRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		http.Error(w, "invalid JSON body", http.StatusBadRequest)
		return
	}
	workerID := strings.TrimSpace(req.WorkerID)
	if workerID == "" {
		workerID = "diarizer"
	}
	assigned, err := s.store.SaveChunkSpeakers(
		r.Context(),
		chunkID,
		workerID,
		req.EmbeddingModel,
		req.Speakers,
		req.Assignments,
		s.cfg.Speakers,
	)
	if errors.Is(err, store.ErrNotFound) {
		http.Error(w, "chunk not found", http.StatusNotFound)
		return
	}
	if err != nil {
		http.Error(w, "save speakers failed: "+err.Error(), http.StatusInternalServerError)
		return
	}
	speedRT := 0.0
	if req.WallSec > 0 {
		if ch, chErr := s.store.GetChunk(r.Context(), chunkID); chErr == nil && ch.DurationSec > 0 {
			speedRT = ch.DurationSec / req.WallSec
		}
	}
	_ = s.store.UpsertWorkerPresence(r.Context(), store.WorkerNode{
		WorkerID:      workerID,
		Backend:       "diarizer",
		ModelID:       strings.TrimSpace(req.EmbeddingModel),
		State:         "idle",
		HostLoad:      -1,
		LastSpeedRT:   speedRT,
		LastSeenAtUTC: time.Now().UTC(),
	}, 1)
	speakerHits := s.processChunkSpeakerWatchlist(r.Context(), chunkID)
	s.log.Info("saved chunk speakers",
		"chunk_id", chunkID,
		"worker_id", workerID,
		"local_speakers", len(req.Speakers),
		"assigned_segments", assigned,
		"watchlist_hits", speakerHits,
		"wall_sec", req.WallSec,
	)
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(map[string]any{
		"status":            "done",
		"local_speakers":    len(req.Speakers),
		"assigned_segments": assigned,
		"watchlist_hits":    speakerHits,
	})
}

func (s *Server) handleWorkerSpeakersFail(w http.ResponseWriter, r *http.Request) {
	if !s.authorizeWorker(w, r) {
		return
	}
	chunkID := strings.TrimSpace(r.PathValue("id"))
	var req failRequest
	_ = json.NewDecoder(r.Body).Decode(&req)
	workerID := strings.TrimSpace(req.WorkerID)
	if workerID == "" {
		workerID = "diarizer"
	}
	if err := s.store.FailSpeakerJob(r.Context(), chunkID, workerID, req.Error, req.Retryable); err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}
	_ = s.store.UpsertWorkerPresence(r.Context(), store.WorkerNode{
		WorkerID:      workerID,
		Backend:       "diarizer",
		State:         "idle",
		StateDetail:   "last diarization failed",
		HostLoad:      -1,
		LastSeenAtUTC: time.Now().UTC(),
	}, 0)
	w.WriteHeader(http.StatusNoContent)
}
