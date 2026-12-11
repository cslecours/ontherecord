package recorder

import (
	"context"
	"fmt"
	"log/slog"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"

	"github.com/google/uuid"

	"github.com/cslecours/ontherecord/internal/config"
	"github.com/cslecours/ontherecord/internal/scheduler"
	"github.com/cslecours/ontherecord/internal/storage"
	"github.com/cslecours/ontherecord/internal/store"
)

const (
	partSuffix                 = ".part.ogg"
	partTimestampLayout        = "20060102T150405Z"
	defaultMinChunkSec         = 5.0
	defaultFinalizeMinChunkSec = 1.0
	closedFileQuietWindow      = 2 * time.Second
)

type durationProber func(ctx context.Context, filePath string) (float64, error)

type ingester struct {
	cfg                 *config.Config
	backend             storage.Backend
	store               store.Store
	log                 *slog.Logger
	probeDur            durationProber
	minChunkSec         float64
	finalizeMinChunkSec float64
}

func newIngester(cfg *config.Config, backend storage.Backend, st store.Store, log *slog.Logger) *ingester {
	return &ingester{
		cfg:                 cfg,
		backend:             backend,
		store:               st,
		log:                 log,
		minChunkSec:         defaultMinChunkSec,
		finalizeMinChunkSec: defaultFinalizeMinChunkSec,
		probeDur: func(ctx context.Context, filePath string) (float64, error) {
			return probeDurationSec(ctx, cfg.Encoding.FFprobePath, filePath)
		},
	}
}

func parsePartFilename(name string) (time.Time, bool) {
	if !strings.HasSuffix(name, partSuffix) {
		return time.Time{}, false
	}
	base := strings.TrimSuffix(name, partSuffix)
	t, err := time.Parse(partTimestampLayout, base)
	if err != nil {
		return time.Time{}, false
	}
	return t.UTC(), true
}

// ingestDir scans stationStagingDir for closed *.part.ogg files and commits them
// atomically to Backend and Store. When finalizeAll is false, the newest file
// (actively being written by ffmpeg) is skipped.
func (ing *ingester) ingestDir(ctx context.Context, st config.Station, stationStagingDir string, finalizeAll bool) (int, *time.Time) {
	entries, err := os.ReadDir(stationStagingDir)
	if err != nil {
		return 0, nil
	}

	var partFiles []string
	for _, e := range entries {
		if !e.IsDir() && strings.HasSuffix(e.Name(), partSuffix) {
			partFiles = append(partFiles, e.Name())
		}
	}
	if len(partFiles) == 0 {
		return 0, nil
	}
	sort.Strings(partFiles)

	limit := len(partFiles)
	if !finalizeAll {
		// Keep the lexicographically newest file untouched; ffmpeg is still writing to it.
		limit = len(partFiles) - 1
	}
	if limit <= 0 {
		return 0, nil
	}

	ingested := 0
	var newestTime *time.Time
	expectedSec := float64(ing.cfg.Encoding.ChunkMinutes * 60)
	padBefore := time.Duration(ing.cfg.Encoding.PadBeforeSeconds) * time.Second
	padAfter := time.Duration(ing.cfg.Encoding.PadAfterSeconds) * time.Second

	for _, name := range partFiles[:limit] {
		fullPath := filepath.Join(stationStagingDir, name)
		info, err := os.Stat(fullPath)
		if err != nil {
			continue
		}
		if !finalizeAll && time.Since(info.ModTime()) < closedFileQuietWindow {
			continue
		}
		if info.Size() == 0 {
			_ = os.Remove(fullPath)
			continue
		}

		startedAt, ok := parsePartFilename(name)
		if !ok {
			startedAt = info.ModTime().UTC()
		}

		durSec, err := ing.probeDur(ctx, fullPath)
		if err != nil || durSec <= 0 {
			// Fallback to filesystem timestamps if ffprobe is unavailable or file header is partial.
			fallback := info.ModTime().UTC().Sub(startedAt).Seconds()
			if fallback > 0 && fallback <= expectedSec*1.5 {
				durSec = fallback
			} else {
				durSec = 0
			}
		}

		minSec := ing.minChunkSec
		if finalizeAll && ing.finalizeMinChunkSec > 0 && ing.finalizeMinChunkSec < minSec {
			minSec = ing.finalizeMinChunkSec
		}
		if durSec < minSec {
			ing.log.Debug("discarding tiny partial chunk",
				"station", st.ID, "file", name, "duration_sec", durSec, "size_bytes", info.Size())
			_ = os.Remove(fullPath)
			continue
		}

		endedAt := startedAt.Add(time.Duration(durSec * float64(time.Second)))
		midpoint := startedAt.Add(time.Duration(durSec/2.0*float64(time.Second)))
		showID, showName := scheduler.ShowAt(st, ing.cfg.Location, padBefore, padAfter, midpoint)
		isPartial := durSec < expectedSec*0.90

		objectKey := ing.backend.ObjectKey(st.ID, startedAt, "ogg")
		sizeBytes, shaHex, err := ing.backend.PutFromFile(ctx, objectKey, fullPath)
		if err != nil {
			ing.log.Error("failed to store finalized chunk", "station", st.ID, "file", name, "err", err)
			continue
		}

		chunk := store.AudioChunk{
			ID:               uuid.NewString(),
			StationID:        st.ID,
			ShowID:           showID,
			ShowName:         showName,
			ObjectKey:        objectKey,
			StorageBackend:   ing.backend.Name(),
			StartedAtUTC:     startedAt,
			EndedAtUTC:       endedAt,
			DurationSec:      durSec,
			SizeBytes:        sizeBytes,
			SHA256:           shaHex,
			IsPartial:        isPartial,
			TranscriptStatus: "pending",
		}
		if err := ing.store.InsertChunk(ctx, chunk); err != nil {
			ing.log.Error("failed to record chunk in metadata store", "station", st.ID, "key", objectKey, "err", err)
			continue
		}

		ing.log.Info("ingested audio chunk",
			"station", st.ID,
			"show", showName,
			"key", objectKey,
			"duration_sec", fmt.Sprintf("%.1f", durSec),
			"size_bytes", sizeBytes,
			"partial", isPartial,
		)

		ingested++
		t := endedAt
		newestTime = &t
	}

	return ingested, newestTime
}
