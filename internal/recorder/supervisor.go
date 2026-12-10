package recorder

import (
	"context"
	"fmt"
	"log/slog"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/cslecours/ontherecord/internal/config"
	"github.com/cslecours/ontherecord/internal/scheduler"
	"github.com/cslecours/ontherecord/internal/storage"
	"github.com/cslecours/ontherecord/internal/store"
)

// StreamAlertHook receives deduplicated stream outage and recovery notifications.
type StreamAlertHook interface {
	NotifyStreamDown(ctx context.Context, stationID, stationName string, downSince time.Time, lastErr string)
	NotifyStreamRecovered(ctx context.Context, stationID, stationName string, downDur time.Duration)
}

// Manager supervises all configured radio stations concurrently.
type Manager struct {
	cfg      *config.Config
	backend  storage.Backend
	store    store.Store
	alerts   StreamAlertHook
	log      *slog.Logger
	ingester *ingester
}

func NewManager(cfg *config.Config, backend storage.Backend, st store.Store, alerts StreamAlertHook, log *slog.Logger) *Manager {
	if log == nil {
		log = slog.Default()
	}
	return &Manager{
		cfg:      cfg,
		backend:  backend,
		store:    st,
		alerts:   alerts,
		log:      log,
		ingester: newIngester(cfg, backend, st, log),
	}
}

// RecoverStaging salvages any leftover *.part.ogg files from an abrupt shutdown.
func (m *Manager) RecoverStaging(ctx context.Context) {
	for _, st := range m.cfg.Stations {
		dir := filepath.Join(m.cfg.Storage.StagingPath, st.ID)
		count, _ := m.ingester.ingestDir(ctx, st, dir, true)
		if count > 0 {
			m.log.Info("recovered partial chunks on startup", "station", st.ID, "count", count)
		}
	}
}

// Run recovers staged files, spawns one supervisor goroutine per station, and waits
// for graceful shutdown when ctx is cancelled.
func (m *Manager) Run(ctx context.Context) {
	m.RecoverStaging(ctx)

	var wg sync.WaitGroup
	for _, st := range m.cfg.Stations {
		wg.Add(1)
		go func(station config.Station) {
			defer wg.Done()
			m.superviseStation(ctx, station)
		}(st)
	}
	wg.Wait()
}

func (m *Manager) superviseStation(ctx context.Context, st config.Station) {
	stationDir := filepath.Join(m.cfg.Storage.StagingPath, st.ID)
	padBefore := time.Duration(m.cfg.Encoding.PadBeforeSeconds) * time.Second
	padAfter := time.Duration(m.cfg.Encoding.PadAfterSeconds) * time.Second
	stallTimeout := time.Duration(m.cfg.Encoding.StallTimeoutSeconds) * time.Second
	downAlertAfter := time.Duration(m.cfg.Alerts.StreamDownAfterMinutes) * time.Minute

	var (
		reconnects   int64
		downSince    *time.Time
		lastErr      string
		backoff      = 5 * time.Second
		maxBackoff   = 60 * time.Second
		lastChunkAt  *time.Time
	)

	updateState := func(status, showName, errMsg string) {
		_ = m.store.UpsertStationState(context.Background(), store.StationState{
			StationID:         st.ID,
			Status:            status,
			CurrentShowName:   showName,
			LastChunkAtUTC:    lastChunkAt,
			DowntimeStartedAt: downSince,
			ReconnectCount:    reconnects,
			LastError:         errMsg,
			UpdatedAtUTC:      time.Now().UTC(),
		})
	}

	markHealthy := func(showName string) {
		if downSince != nil {
			downDur := time.Since(*downSince)
			downSince = nil
			lastErr = ""
			if m.alerts != nil {
				m.alerts.NotifyStreamRecovered(ctx, st.ID, st.Name, downDur)
			}
		}
		updateState("recording", showName, "")
	}

	markOutage := func(showName, errMsg string) {
		now := time.Now().UTC()
		if downSince == nil {
			downSince = &now
		}
		lastErr = errMsg
		updateState("reconnecting", showName, errMsg)
		if m.alerts != nil && time.Since(*downSince) >= downAlertAfter {
			m.alerts.NotifyStreamDown(ctx, st.ID, st.Name, *downSince, errMsg)
		}
	}

	for {
		if ctx.Err() != nil {
			return
		}

		dec := scheduler.Evaluate(st, m.cfg.Location, padBefore, padAfter, time.Now())
		if !dec.ShouldRecord {
			// Clear downtime tracking when legitimately off-schedule.
			downSince = nil
			lastErr = ""
			backoff = 5 * time.Second
			updateState("idle_off_schedule", "", "")

			select {
			case <-ctx.Done():
				return
			case <-time.After(5 * time.Second):
				continue
			}
		}

		m.log.Info("starting recorder session", "station", st.ID, "show", dec.ShowName)
		cmd, stderrTail, err := startFFmpegProcess(ctx, m.cfg, st, stationDir, m.log)
		if err != nil {
			reconnects++
			m.log.Error("failed to launch ffmpeg", "station", st.ID, "err", err)
			markOutage(dec.ShowName, err.Error())
			select {
			case <-ctx.Done():
				return
			case <-time.After(backoff):
			}
			backoff = nextBackoff(backoff, maxBackoff)
			continue
		}

		waitCh := make(chan error, 1)
		go func() {
			waitCh <- cmd.Wait()
		}()

		sessionStart := time.Now()
		lastGrowTime := time.Now()
		lastSnapName := ""
		lastSnapSize := int64(-1)
		sawBytes := false

		updateState("recording", dec.ShowName, lastErr)

		ticker := time.NewTicker(3 * time.Second)
		stoppedBySchedule := false
		stalled := false
		var exitErr error

	sessionLoop:
		for {
			select {
			case <-ctx.Done():
				ticker.Stop()
				_ = stopFFmpegGracefully(cmd, waitCh, 8*time.Second)
				if n, t := m.ingester.ingestDir(context.Background(), st, stationDir, true); n > 0 && t != nil {
					lastChunkAt = t
				}
				updateState("idle_off_schedule", "", "")
				return

			case exitErr = <-waitCh:
				ticker.Stop()
				break sessionLoop

			case <-ticker.C:
				curDec := scheduler.Evaluate(st, m.cfg.Location, padBefore, padAfter, time.Now())
				if !curDec.ShouldRecord {
					m.log.Info("recording window ended, stopping ffmpeg gracefully", "station", st.ID)
					ticker.Stop()
					_ = stopFFmpegGracefully(cmd, waitCh, 8*time.Second)
					stoppedBySchedule = true
					break sessionLoop
				}

				if n, t := m.ingester.ingestDir(ctx, st, stationDir, false); n > 0 && t != nil {
					lastChunkAt = t
					markHealthy(curDec.ShowName)
				}

				// Stall watchdog: verify newest .part.ogg is actively growing.
				snapName, snapSize := newestPartStat(stationDir)
				if snapName != "" && (snapName != lastSnapName || snapSize > lastSnapSize) {
					lastSnapName = snapName
					lastSnapSize = snapSize
					lastGrowTime = time.Now()
					if !sawBytes && snapSize > 0 {
						sawBytes = true
						markHealthy(curDec.ShowName)
					} else {
						updateState("recording", curDec.ShowName, "")
					}
				} else if time.Since(lastGrowTime) >= stallTimeout {
					m.log.Warn("ffmpeg output stalled, restarting stream",
						"station", st.ID, "stalled_for", time.Since(lastGrowTime).Round(time.Second))
					ticker.Stop()
					_ = stopFFmpegGracefully(cmd, waitCh, 5*time.Second)
					stalled = true
					break sessionLoop
				} else if downSince != nil && m.alerts != nil && time.Since(*downSince) >= downAlertAfter {
					m.alerts.NotifyStreamDown(ctx, st.ID, st.Name, *downSince, lastErr)
				}
			}
		}

		// Finalize any closed/remaining chunks left in staging after ffmpeg exits.
		if n, t := m.ingester.ingestDir(context.Background(), st, stationDir, true); n > 0 && t != nil {
			lastChunkAt = t
		}

		if stoppedBySchedule {
			backoff = 5 * time.Second
			continue
		}

		reconnects++
		reason := "ffmpeg exited unexpectedly"
		if stalled {
			reason = fmt.Sprintf("stream stalled (no new audio bytes for %s)", stallTimeout)
		} else if exitErr != nil {
			reason = fmt.Sprintf("ffmpeg exited: %v", exitErr)
		}
		if tail := stderrTail.String(); tail != "" {
			if len(tail) > 300 {
				tail = tail[len(tail)-300:]
			}
			reason = reason + " | " + tail
		}

		m.log.Warn("recorder session interrupted, scheduling reconnect",
			"station", st.ID, "backoff", backoff, "reason", reason)

		if time.Since(sessionStart) > 2*time.Minute && sawBytes {
			backoff = 5 * time.Second
		}

		markOutage(dec.ShowName, reason)

		select {
		case <-ctx.Done():
			return
		case <-time.After(backoff):
		}
		backoff = nextBackoff(backoff, maxBackoff)
	}
}

func newestPartStat(dir string) (string, int64) {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return "", -1
	}
	var names []string
	for _, e := range entries {
		if !e.IsDir() && strings.HasSuffix(e.Name(), partSuffix) {
			names = append(names, e.Name())
		}
	}
	if len(names) == 0 {
		return "", -1
	}
	sort.Strings(names)
	newest := names[len(names)-1]
	info, err := os.Stat(filepath.Join(dir, newest))
	if err != nil {
		return "", -1
	}
	return newest, info.Size()
}

func nextBackoff(cur, max time.Duration) time.Duration {
	next := cur * 2
	if next > max {
		return max
	}
	return next
}
