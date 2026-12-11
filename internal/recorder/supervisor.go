package recorder

import (
	"context"
	"encoding/json"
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

type stationRunner struct {
	mu      sync.RWMutex
	station config.Station
	sig     string
	cancel  context.CancelFunc
	done    chan struct{}
}

func (r *stationRunner) current() config.Station {
	r.mu.RLock()
	defer r.mu.RUnlock()
	return r.station
}

func (r *stationRunner) update(st config.Station) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.station = st
}

// streamSignature hashes the fields that require restarting an active ffmpeg process.
func streamSignature(st config.Station) string {
	hdr, _ := json.Marshal(st.Headers)
	return fmt.Sprintf("%s|%d|%d|%s", st.StreamURL, st.BitrateKbps, st.Channels, string(hdr))
}

// Manager supervises all configured radio stations concurrently and supports
// live station/schedule reloads from the DB without restarting the container.
type Manager struct {
	cfg      *config.Config
	backend  storage.Backend
	store    store.Store
	alerts   StreamAlertHook
	log      *slog.Logger
	ingester *ingester

	mu      sync.Mutex
	runCtx  context.Context
	runners map[string]*stationRunner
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
		runners:  make(map[string]*stationRunner),
	}
}

// RecoverStaging salvages any leftover *.part.ogg files from an abrupt shutdown.
func (m *Manager) RecoverStaging(ctx context.Context, stations []config.Station) {
	for _, st := range stations {
		dir := filepath.Join(m.cfg.Storage.StagingPath, st.ID)
		count, _ := m.ingester.ingestDir(ctx, st, dir, true)
		if count > 0 {
			m.log.Info("recovered partial chunks on startup", "station", st.ID, "count", count)
		}
	}
}

// Run recovers staged files, spawns supervisors for initialStations, and waits
// for graceful shutdown when ctx is cancelled.
func (m *Manager) Run(ctx context.Context, initialStations []config.Station) {
	m.RecoverStaging(ctx, initialStations)

	m.mu.Lock()
	m.runCtx = ctx
	m.mu.Unlock()

	m.ApplyStations(initialStations)

	<-ctx.Done()

	// Wait for all active station supervisors to flush and exit cleanly.
	m.mu.Lock()
	active := make([]*stationRunner, 0, len(m.runners))
	for _, r := range m.runners {
		active = append(active, r)
	}
	m.mu.Unlock()

	for _, r := range active {
		<-r.done
	}
}

// ApplyStations reconciles running station goroutines with the latest station list
// from the database (starting new stations, updating schedules in place, restarting
// stations whose stream URL/encoding changed, and stopping removed stations).
func (m *Manager) ApplyStations(stations []config.Station) {
	m.mu.Lock()
	parentCtx := m.runCtx
	if parentCtx == nil || parentCtx.Err() != nil {
		m.mu.Unlock()
		return
	}

	desired := make(map[string]config.Station, len(stations))
	for _, st := range stations {
		desired[st.ID] = st
	}

	var toStop []*stationRunner
	for id, runner := range m.runners {
		newSt, keep := desired[id]
		if !keep {
			runner.cancel()
			toStop = append(toStop, runner)
			delete(m.runners, id)
			continue
		}
		if runner.sig != streamSignature(newSt) {
			m.log.Info("stream parameters changed, restarting station supervisor", "station", id)
			runner.cancel()
			toStop = append(toStop, runner)
			delete(m.runners, id)
			continue
		}
		// Schedule / name / enabled updates apply seamlessly in-place.
		runner.update(newSt)
	}

	var toStart []config.Station
	for _, st := range stations {
		if _, exists := m.runners[st.ID]; !exists {
			toStart = append(toStart, st)
		}
	}
	m.mu.Unlock()

	// Wait for stopped/restarting stations to flush their staged files before respawning.
	for _, r := range toStop {
		<-r.done
	}

	m.mu.Lock()
	defer m.mu.Unlock()
	if m.runCtx == nil || m.runCtx.Err() != nil {
		return
	}
	for _, st := range toStart {
		stCtx, cancel := context.WithCancel(m.runCtx)
		runner := &stationRunner{
			station: st,
			sig:     streamSignature(st),
			cancel:  cancel,
			done:    make(chan struct{}),
		}
		m.runners[st.ID] = runner
		go func(r *stationRunner) {
			defer close(r.done)
			m.superviseStation(stCtx, r)
		}(runner)
	}
}

func (m *Manager) superviseStation(ctx context.Context, runner *stationRunner) {
	initialSt := runner.current()
	stationDir := filepath.Join(m.cfg.Storage.StagingPath, initialSt.ID)
	padBefore := time.Duration(m.cfg.Encoding.PadBeforeSeconds) * time.Second
	padAfter := time.Duration(m.cfg.Encoding.PadAfterSeconds) * time.Second
	stallTimeout := time.Duration(m.cfg.Encoding.StallTimeoutSeconds) * time.Second
	downAlertAfter := time.Duration(m.cfg.Alerts.StreamDownAfterMinutes) * time.Minute

	var (
		reconnects  int64
		downSince   *time.Time
		lastErr     string
		backoff     = 5 * time.Second
		maxBackoff  = 60 * time.Second
		lastChunkAt *time.Time
	)

	updateState := func(st config.Station, status, showName, errMsg string) {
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

	markHealthy := func(st config.Station, showName string) {
		if downSince != nil {
			downDur := time.Since(*downSince)
			downSince = nil
			lastErr = ""
			if m.alerts != nil {
				m.alerts.NotifyStreamRecovered(ctx, st.ID, st.Name, downDur)
			}
		}
		updateState(st, "recording", showName, "")
	}

	markOutage := func(st config.Station, showName, errMsg string) {
		now := time.Now().UTC()
		if downSince == nil {
			downSince = &now
		}
		lastErr = errMsg
		updateState(st, "reconnecting", showName, errMsg)
		if m.alerts != nil && time.Since(*downSince) >= downAlertAfter {
			m.alerts.NotifyStreamDown(ctx, st.ID, st.Name, *downSince, errMsg)
		}
	}

	for {
		if ctx.Err() != nil {
			return
		}

		st := runner.current()
		dec := scheduler.Evaluate(st, m.cfg.Location, padBefore, padAfter, time.Now())
		if !dec.ShouldRecord {
			downSince = nil
			lastErr = ""
			backoff = 5 * time.Second
			updateState(st, "idle_off_schedule", "", "")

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
			markOutage(st, dec.ShowName, err.Error())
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

		updateState(st, "recording", dec.ShowName, lastErr)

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
				curSt := runner.current()
				if n, t := m.ingester.ingestDir(context.Background(), curSt, stationDir, true); n > 0 && t != nil {
					lastChunkAt = t
				}
				updateState(curSt, "idle_off_schedule", "", "")
				return

			case exitErr = <-waitCh:
				ticker.Stop()
				break sessionLoop

			case <-ticker.C:
				curSt := runner.current()
				curDec := scheduler.Evaluate(curSt, m.cfg.Location, padBefore, padAfter, time.Now())
				if !curDec.ShouldRecord {
					m.log.Info("recording window ended, stopping ffmpeg gracefully", "station", curSt.ID)
					ticker.Stop()
					_ = stopFFmpegGracefully(cmd, waitCh, 8*time.Second)
					stoppedBySchedule = true
					break sessionLoop
				}

				if n, t := m.ingester.ingestDir(ctx, curSt, stationDir, false); n > 0 && t != nil {
					lastChunkAt = t
					markHealthy(curSt, curDec.ShowName)
				}

				snapName, snapSize := newestPartStat(stationDir)
				if snapName != "" && (snapName != lastSnapName || snapSize > lastSnapSize) {
					lastSnapName = snapName
					lastSnapSize = snapSize
					lastGrowTime = time.Now()
					if !sawBytes && snapSize > 0 {
						sawBytes = true
						markHealthy(curSt, curDec.ShowName)
					} else {
						updateState(curSt, "recording", curDec.ShowName, "")
					}
				} else if time.Since(lastGrowTime) >= stallTimeout {
					m.log.Warn("ffmpeg output stalled, restarting stream",
						"station", curSt.ID, "stalled_for", time.Since(lastGrowTime).Round(time.Second))
					ticker.Stop()
					_ = stopFFmpegGracefully(cmd, waitCh, 5*time.Second)
					stalled = true
					break sessionLoop
				} else if downSince != nil && m.alerts != nil && time.Since(*downSince) >= downAlertAfter {
					m.alerts.NotifyStreamDown(ctx, curSt.ID, curSt.Name, *downSince, lastErr)
				}
			}
		}

		curSt := runner.current()
		if n, t := m.ingester.ingestDir(context.Background(), curSt, stationDir, true); n > 0 && t != nil {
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
			"station", curSt.ID, "backoff", backoff, "reason", reason)

		if time.Since(sessionStart) > 2*time.Minute && sawBytes {
			backoff = 5 * time.Second
		}

		markOutage(curSt, dec.ShowName, reason)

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
