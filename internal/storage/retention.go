package storage

import (
	"context"
	"log/slog"
	"time"

	"github.com/cslecours/ontherecord/internal/store"
)

// StorageAlertHook receives notifications when storage remains above soft cap after sweeping.
type StorageAlertHook interface {
	NotifyStorageHigh(ctx context.Context, usedBytes, softCapBytes int64)
	NotifyStorageRecovered(ctx context.Context, usedBytes, softCapBytes int64)
}

// RetentionSweeper enforces FIFO disk usage watermarks across stored audio chunks.
type RetentionSweeper struct {
	backend      Backend
	store        store.Store
	softCapBytes int64
	lowBytes     int64
	interval     time.Duration
	alerts       StorageAlertHook
	log          *slog.Logger
}

func NewRetentionSweeper(backend Backend, st store.Store, softCapBytes, lowBytes int64, interval time.Duration, alerts StorageAlertHook, log *slog.Logger) *RetentionSweeper {
	if log == nil {
		log = slog.Default()
	}
	if interval <= 0 {
		interval = time.Hour
	}
	return &RetentionSweeper{
		backend:      backend,
		store:        st,
		softCapBytes: softCapBytes,
		lowBytes:     lowBytes,
		interval:     interval,
		alerts:       alerts,
		log:          log,
	}
}

// Run executes an initial sweep and then sweeps periodically until ctx is cancelled.
func (r *RetentionSweeper) Run(ctx context.Context) {
	if _, err := r.SweepOnce(ctx); err != nil && ctx.Err() == nil {
		r.log.Error("initial retention sweep failed", "err", err)
	}

	ticker := time.NewTicker(r.interval)
	defer ticker.Stop()

	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			if _, err := r.SweepOnce(ctx); err != nil && ctx.Err() == nil {
				r.log.Error("retention sweep failed", "err", err)
			}
		}
	}
}

// SweepResult describes one retention sweep run.
type SweepResult struct {
	InitialBytes int64
	FinalBytes   int64
	DeletedCount int
	FreedBytes   int64
}

// SweepOnce deletes oldest active chunks FIFO when storage exceeds softCapBytes
// until usage drops to or below lowBytes.
func (r *RetentionSweeper) SweepOnce(ctx context.Context) (SweepResult, error) {
	stats, err := r.store.StorageStats(ctx)
	if err != nil {
		return SweepResult{}, err
	}
	fsBytes, err := r.backend.UsageBytes(ctx)
	if err != nil {
		return SweepResult{}, err
	}

	used := stats.TotalBytes
	if fsBytes > used {
		used = fsBytes
	}

	res := SweepResult{
		InitialBytes: used,
		FinalBytes:   used,
	}

	if used <= r.softCapBytes {
		if r.alerts != nil {
			r.alerts.NotifyStorageRecovered(ctx, used, r.softCapBytes)
		}
		return res, nil
	}

	r.log.Info("storage above soft cap, starting FIFO retention sweep",
		"used_bytes", used, "soft_cap_bytes", r.softCapBytes, "target_bytes", r.lowBytes)

	for used > r.lowBytes {
		if ctx.Err() != nil {
			return res, ctx.Err()
		}
		batch, err := r.store.OldestActiveChunks(ctx, 100)
		if err != nil {
			return res, err
		}
		if len(batch) == 0 {
			break
		}

		for _, chunk := range batch {
			if used <= r.lowBytes {
				break
			}
			if err := r.backend.Delete(ctx, chunk.ObjectKey); err != nil {
				r.log.Error("failed to delete chunk file during retention", "chunk_id", chunk.ID, "key", chunk.ObjectKey, "err", err)
				continue
			}
			if err := r.store.MarkChunkDeleted(ctx, chunk.ID, time.Now().UTC()); err != nil {
				r.log.Error("failed to mark chunk deleted in db", "chunk_id", chunk.ID, "err", err)
				continue
			}
			used -= chunk.SizeBytes
			if used < 0 {
				used = 0
			}
			res.DeletedCount++
			res.FreedBytes += chunk.SizeBytes
		}
	}

	res.FinalBytes = used
	r.log.Info("retention sweep completed",
		"deleted_chunks", res.DeletedCount, "freed_bytes", res.FreedBytes, "remaining_bytes", res.FinalBytes)

	if r.alerts != nil {
		if res.FinalBytes > r.softCapBytes {
			r.alerts.NotifyStorageHigh(ctx, res.FinalBytes, r.softCapBytes)
		} else {
			r.alerts.NotifyStorageRecovered(ctx, res.FinalBytes, r.softCapBytes)
		}
	}
	return res, nil
}
