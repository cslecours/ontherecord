package web

import (
	"bytes"
	"context"
	"fmt"
	"net/http"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/cslecours/ontherecord/internal/config"
	otrembed "github.com/cslecours/ontherecord/internal/embed"
	"github.com/cslecours/ontherecord/internal/store"
)

// BuildInfo carries static build and process metadata exported by /metrics.
type BuildInfo struct {
	Version   string
	Commit    string
	Role      string
	StartedAt time.Time
}

var knownStationStatuses = []string{"recording", "idle_off_schedule", "reconnecting", "error", "starting"}

// NewMetricsHandler returns a zero-dependency Prometheus text-format exposition
// handler (`text/plain; version=0.0.4`) suitable for both web and recorder roles.
func NewMetricsHandler(cfg *config.Config, st store.Store, info BuildInfo) http.HandlerFunc {
	return newMetricsHandler(cfg, st, nil, info)
}

func newMetricsHandler(cfg *config.Config, st store.Store, embedder *otrembed.Worker, info BuildInfo) http.HandlerFunc {
	if info.Version == "" {
		info.Version = "dev"
	}
	if info.Commit == "" {
		info.Commit = "none"
	}
	if info.Role == "" {
		info.Role = "all"
	}
	if info.StartedAt.IsZero() {
		info.StartedAt = time.Now().UTC()
	}

	return func(w http.ResponseWriter, r *http.Request) {
		ctx, cancel := context.WithTimeout(r.Context(), 5*time.Second)
		defer cancel()

		var buf bytes.Buffer
		now := time.Now().UTC()

		writeMetricHeader(&buf, "ontherecord_build_info", "Static build and process role metadata.", "gauge")
		fmt.Fprintf(&buf, "ontherecord_build_info{version=%q,commit=%q,role=%q} 1\n",
			escapePromLabel(info.Version), escapePromLabel(info.Commit), escapePromLabel(info.Role))

		writeMetricHeader(&buf, "ontherecord_uptime_seconds", "Seconds since the ontherecord process started.", "gauge")
		fmt.Fprintf(&buf, "ontherecord_uptime_seconds %s\n", formatPromFloat(now.Sub(info.StartedAt).Seconds()))

		dbUp := 1
		if err := st.Ping(ctx); err != nil {
			dbUp = 0
		}
		writeMetricHeader(&buf, "ontherecord_db_up", "Whether the PostgreSQL store responded to Ping (1=up, 0=down).", "gauge")
		fmt.Fprintf(&buf, "ontherecord_db_up %d\n", dbUp)

		if dbUp == 1 {
			writeStoreMetrics(ctx, &buf, cfg, st, embedder)
		}

		w.Header().Set("Content-Type", "text/plain; version=0.0.4; charset=utf-8")
		w.Header().Set("Cache-Control", "no-store")
		_, _ = w.Write(buf.Bytes())
	}
}

func writeStoreMetrics(ctx context.Context, buf *bytes.Buffer, cfg *config.Config, st store.Store, embedder *otrembed.Worker) {
	if stats, err := st.StorageStats(ctx); err == nil {
		writeMetricHeader(buf, "ontherecord_storage_used_bytes", "Total active audio storage consumed across all stations.", "gauge")
		fmt.Fprintf(buf, "ontherecord_storage_used_bytes %d\n", stats.TotalBytes)

		writeMetricHeader(buf, "ontherecord_storage_quota_bytes", "Configured audio storage quota in bytes.", "gauge")
		fmt.Fprintf(buf, "ontherecord_storage_quota_bytes %d\n", cfg.QuotaBytes())

		writeMetricHeader(buf, "ontherecord_storage_soft_cap_bytes", "Configured FIFO retention soft cap in bytes.", "gauge")
		fmt.Fprintf(buf, "ontherecord_storage_soft_cap_bytes %d\n", cfg.SoftCapBytes())

		writeMetricHeader(buf, "ontherecord_storage_bytes_last_24h", "Audio bytes recorded over the last 24 hours.", "gauge")
		fmt.Fprintf(buf, "ontherecord_storage_bytes_last_24h %d\n", stats.BytesLast24h)

		writeMetricHeader(buf, "ontherecord_chunks_total", "Count of audio chunks by retention state.", "gauge")
		fmt.Fprintf(buf, "ontherecord_chunks_total{state=\"active\"} %d\n", stats.ActiveChunks)
		fmt.Fprintf(buf, "ontherecord_chunks_total{state=\"deleted\"} %d\n", stats.DeletedChunks)

		usageByStation := make([]store.StationUsage, len(stats.ByStation))
		copy(usageByStation, stats.ByStation)
		sort.Slice(usageByStation, func(i, j int) bool {
			return usageByStation[i].StationID < usageByStation[j].StationID
		})
		if len(usageByStation) > 0 {
			writeMetricHeader(buf, "ontherecord_station_storage_bytes", "Active audio storage bytes per station.", "gauge")
			for _, u := range usageByStation {
				fmt.Fprintf(buf, "ontherecord_station_storage_bytes{station=%q} %d\n", escapePromLabel(u.StationID), u.TotalBytes)
			}
			writeMetricHeader(buf, "ontherecord_station_chunks_active", "Active audio chunk count per station.", "gauge")
			for _, u := range usageByStation {
				fmt.Fprintf(buf, "ontherecord_station_chunks_active{station=%q} %d\n", escapePromLabel(u.StationID), u.ChunkCount)
			}
		}
	}

	if states, err := st.ListStationStates(ctx); err == nil && len(states) > 0 {
		sort.Slice(states, func(i, j int) bool {
			return states[i].StationID < states[j].StationID
		})
		writeMetricHeader(buf, "ontherecord_station_status", "Current operational status per station (1=active status).", "gauge")
		for _, s := range states {
			stLabel := escapePromLabel(s.StationID)
			matched := false
			for _, candidate := range knownStationStatuses {
				v := 0
				if s.Status == candidate {
					v = 1
					matched = true
				}
				fmt.Fprintf(buf, "ontherecord_station_status{station=%q,status=%q} %d\n", stLabel, candidate, v)
			}
			if !matched && s.Status != "" {
				fmt.Fprintf(buf, "ontherecord_station_status{station=%q,status=%q} 1\n", stLabel, escapePromLabel(s.Status))
			}
		}
		writeMetricHeader(buf, "ontherecord_station_reconnects_total", "Cumulative ffmpeg stream reconnect attempts per station.", "counter")
		for _, s := range states {
			fmt.Fprintf(buf, "ontherecord_station_reconnects_total{station=%q} %d\n", escapePromLabel(s.StationID), s.ReconnectCount)
		}
		writeMetricHeader(buf, "ontherecord_station_last_chunk_timestamp_seconds", "Unix timestamp of the last finalized chunk per station.", "gauge")
		for _, s := range states {
			if s.LastChunkAtUTC != nil {
				fmt.Fprintf(buf, "ontherecord_station_last_chunk_timestamp_seconds{station=%q} %s\n",
					escapePromLabel(s.StationID), formatPromFloat(float64(s.LastChunkAtUTC.Unix())))
			}
		}
	}

	if ts, err := st.TranscriptionStats(ctx); err == nil {
		writeMetricHeader(buf, "ontherecord_transcription_chunks", "Count of active chunks by transcription queue status.", "gauge")
		fmt.Fprintf(buf, "ontherecord_transcription_chunks{status=\"pending\"} %d\n", ts.Pending)
		fmt.Fprintf(buf, "ontherecord_transcription_chunks{status=\"processing\"} %d\n", ts.Processing)
		fmt.Fprintf(buf, "ontherecord_transcription_chunks{status=\"done\"} %d\n", ts.Done)
		fmt.Fprintf(buf, "ontherecord_transcription_chunks{status=\"failed\"} %d\n", ts.Failed)

		writeMetricHeader(buf, "ontherecord_transcription_pending_audio_seconds", "Seconds of audio waiting to be transcribed.", "gauge")
		fmt.Fprintf(buf, "ontherecord_transcription_pending_audio_seconds %s\n", formatPromFloat(ts.PendingAudioSec))

		writeMetricHeader(buf, "ontherecord_transcription_avg_speed_rt", "Rolling real-time speed multiplier across recent transcribed chunks.", "gauge")
		fmt.Fprintf(buf, "ontherecord_transcription_avg_speed_rt %s\n", formatPromFloat(ts.AvgSpeedRT))

		writeMetricHeader(buf, "ontherecord_transcription_eta_seconds", "Estimated seconds to drain pending transcription backlog.", "gauge")
		fmt.Fprintf(buf, "ontherecord_transcription_eta_seconds %s\n", formatPromFloat(ts.ETASec))

		writeMetricHeader(buf, "ontherecord_transcription_segments_total", "Total indexed searchable transcript segments.", "gauge")
		fmt.Fprintf(buf, "ontherecord_transcription_segments_total %d\n", ts.Segments)
	}

	if spk, err := st.SpeakerStats(ctx); err == nil {
		writeMetricHeader(buf, "ontherecord_speakers_total", "Total voice-indexed speaker profiles.", "gauge")
		fmt.Fprintf(buf, "ontherecord_speakers_total %d\n", spk.TotalSpeakers)

		writeMetricHeader(buf, "ontherecord_speakers_named", "Voice-indexed speaker profiles with a human-assigned name.", "gauge")
		fmt.Fprintf(buf, "ontherecord_speakers_named %d\n", spk.NamedSpeakers)

		writeMetricHeader(buf, "ontherecord_speaker_chunks", "Count of transcribed chunks by speaker diarization status.", "gauge")
		fmt.Fprintf(buf, "ontherecord_speaker_chunks{status=\"done\"} %d\n", spk.DiarizedChunks)
		fmt.Fprintf(buf, "ontherecord_speaker_chunks{status=\"pending\"} %d\n", spk.PendingChunks)
		fmt.Fprintf(buf, "ontherecord_speaker_chunks{status=\"eligible\"} %d\n", spk.EligibleChunks)
		fmt.Fprintf(buf, "ontherecord_speaker_chunks{status=\"failed\"} %d\n", spk.FailedChunks)
	}

	if workers, err := st.ListWorkers(ctx); err == nil && len(workers) > 0 {
		sort.Slice(workers, func(i, j int) bool {
			return workers[i].WorkerID < workers[j].WorkerID
		})
		writeMetricHeader(buf, "ontherecord_worker_online", "Whether a transcription worker is currently online (1=online, 0=offline/stopped).", "gauge")
		for _, wk := range workers {
			onlineVal := 0
			if wk.Online {
				onlineVal = 1
			}
			fmt.Fprintf(buf, "ontherecord_worker_online{worker_id=%q,backend=%q,device=%q,state=%q} %d\n",
				escapePromLabel(wk.WorkerID),
				escapePromLabel(wk.Backend),
				escapePromLabel(wk.Device),
				escapePromLabel(wk.State),
				onlineVal,
			)
		}
		writeMetricHeader(buf, "ontherecord_worker_host_load", "Last reported host 5-minute load average per transcription worker.", "gauge")
		for _, wk := range workers {
			fmt.Fprintf(buf, "ontherecord_worker_host_load{worker_id=%q} %s\n",
				escapePromLabel(wk.WorkerID), formatPromFloat(wk.HostLoad))
		}
		writeMetricHeader(buf, "ontherecord_worker_chunks_completed_total", "Cumulative chunks completed per transcription worker.", "counter")
		for _, wk := range workers {
			fmt.Fprintf(buf, "ontherecord_worker_chunks_completed_total{worker_id=%q} %d\n",
				escapePromLabel(wk.WorkerID), wk.ChunksCompleted)
		}
		writeMetricHeader(buf, "ontherecord_worker_last_seen_timestamp_seconds", "Unix timestamp when the transcription worker was last seen.", "gauge")
		for _, wk := range workers {
			fmt.Fprintf(buf, "ontherecord_worker_last_seen_timestamp_seconds{worker_id=%q} %s\n",
				escapePromLabel(wk.WorkerID), formatPromFloat(float64(wk.LastSeenAtUTC.Unix())))
		}
	}

	writeEmbeddingMetrics(ctx, buf, cfg, st, embedder)
}

func writeEmbeddingMetrics(ctx context.Context, buf *bytes.Buffer, cfg *config.Config, st store.Store, embedder *otrembed.Worker) {
	var status otrembed.Status
	if embedder != nil {
		status = embedder.Status(ctx)
	} else {
		model := strings.TrimSpace(cfg.Embeddings.Model)
		stStats, err := st.EmbeddingStats(ctx, model)
		if err != nil {
			return
		}
		status = otrembed.Status{
			Enabled:        cfg.Embeddings.Enabled,
			VectorReady:    stStats.VectorReady,
			Model:          model,
			EmbeddedChunks: stStats.EmbeddedChunks,
			PendingChunks:  stStats.PendingChunks,
			TotalWindows:   stStats.TotalWindows,
		}
	}

	enabledVal := 0
	if status.Enabled {
		enabledVal = 1
	}
	vectorVal := 0
	if status.VectorReady {
		vectorVal = 1
	}
	errVal := 0
	if status.LastError != "" {
		errVal = 1
	}

	writeMetricHeader(buf, "ontherecord_embeddings_enabled", "Whether semantic transcript embeddings are enabled (1=enabled, 0=disabled).", "gauge")
	fmt.Fprintf(buf, "ontherecord_embeddings_enabled{model=%q} %d\n", escapePromLabel(status.Model), enabledVal)

	writeMetricHeader(buf, "ontherecord_embeddings_vector_ready", "Whether PostgreSQL pgvector extension and embedding column are ready (1=ready, 0=unavailable).", "gauge")
	fmt.Fprintf(buf, "ontherecord_embeddings_vector_ready %d\n", vectorVal)

	writeMetricHeader(buf, "ontherecord_embeddings_chunks", "Count of transcribed chunks by semantic embedding status.", "gauge")
	fmt.Fprintf(buf, "ontherecord_embeddings_chunks{status=\"embedded\"} %d\n", status.EmbeddedChunks)
	fmt.Fprintf(buf, "ontherecord_embeddings_chunks{status=\"pending\"} %d\n", status.PendingChunks)

	writeMetricHeader(buf, "ontherecord_embeddings_windows_total", "Total indexed semantic transcript passage windows in pgvector.", "gauge")
	fmt.Fprintf(buf, "ontherecord_embeddings_windows_total %d\n", status.TotalWindows)

	writeMetricHeader(buf, "ontherecord_embeddings_error", "Whether the embedding backfill worker currently has an error (1=error, 0=ok).", "gauge")
	fmt.Fprintf(buf, "ontherecord_embeddings_error %d\n", errVal)

	if status.LastEmbeddedAtUTC != nil {
		writeMetricHeader(buf, "ontherecord_embeddings_last_embedded_timestamp_seconds", "Unix timestamp when the last chunk was embedded.", "gauge")
		fmt.Fprintf(buf, "ontherecord_embeddings_last_embedded_timestamp_seconds %s\n", formatPromFloat(float64(status.LastEmbeddedAtUTC.Unix())))
	}
}

func writeMetricHeader(buf *bytes.Buffer, name, help, kind string) {
	fmt.Fprintf(buf, "# HELP %s %s\n", name, help)
	fmt.Fprintf(buf, "# TYPE %s %s\n", name, kind)
}

// escapePromLabel sanitizes control characters before %q formatting in Prometheus labels.
func escapePromLabel(v string) string {
	v = strings.ReplaceAll(v, "\r", " ")
	v = strings.ReplaceAll(v, "\n", " ")
	return v
}

func formatPromFloat(v float64) string {
	return strconv.FormatFloat(v, 'f', -1, 64)
}
