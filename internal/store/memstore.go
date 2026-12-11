package store

import (
	"context"
	"fmt"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/cslecours/ontherecord/internal/config"
)

type memChunkRec struct {
	chunk                 AudioChunk
	claimedBy             string
	claimedAtUTC          *time.Time
	leaseExpiresAtUTC     *time.Time
	transcribedAtUTC      *time.Time
	transcribeDurationSec float64
	progressPct           float64
	stage                 string
	segmentsCount         int
	attempts              int
	transcriptError       string
}

// MemStore is a thread-safe in-memory Store implementation used for fast,
// zero-dependency Go unit tests outside of PostgreSQL integration tests.
type MemStore struct {
	mu       sync.RWMutex
	chunks   map[string]*memChunkRec
	byKey    map[string]string
	states   map[string]StationState
	alerts   map[string]AlertState
	stations []config.Station
	glossary []string
	segments []TranscriptSegment
	nextSeg  int64
}

// NewMemStore creates an empty in-memory Store.
func NewMemStore() *MemStore {
	return &MemStore{
		chunks:  make(map[string]*memChunkRec),
		byKey:   make(map[string]string),
		states:  make(map[string]StationState),
		alerts:  make(map[string]AlertState),
		nextSeg: 1,
	}
}

func (m *MemStore) Ping(_ context.Context) error { return nil }
func (m *MemStore) Close() error                 { return nil }

func (m *MemStore) InsertChunk(_ context.Context, c AudioChunk) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	if c.TranscriptStatus == "" {
		c.TranscriptStatus = "pending"
	}
	if c.StorageBackend == "" {
		c.StorageBackend = "local"
	}
	if _, exists := m.byKey[c.ObjectKey]; exists {
		return nil
	}
	cp := c
	cp.StartedAtUTC = cp.StartedAtUTC.UTC()
	cp.EndedAtUTC = cp.EndedAtUTC.UTC()
	m.chunks[cp.ID] = &memChunkRec{chunk: cp}
	m.byKey[cp.ObjectKey] = cp.ID
	return nil
}

func (m *MemStore) GetChunk(_ context.Context, id string) (AudioChunk, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()
	rec, ok := m.chunks[id]
	if !ok {
		return AudioChunk{}, ErrNotFound
	}
	return rec.chunk, nil
}

func (m *MemStore) ListChunks(_ context.Context, f ChunkFilter) ([]AudioChunk, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()

	var out []AudioChunk
	for _, rec := range m.chunks {
		c := rec.chunk
		if !f.IncludeDeleted && c.DeletedAtUTC != nil {
			continue
		}
		if f.StationID != "" && c.StationID != f.StationID {
			continue
		}
		if f.ShowID != "" && c.ShowID != f.ShowID {
			continue
		}
		if f.FromUTC != nil && c.StartedAtUTC.Before(f.FromUTC.UTC()) {
			continue
		}
		if f.ToUTC != nil && !c.StartedAtUTC.Before(f.ToUTC.UTC()) {
			continue
		}
		out = append(out, c)
	}
	sort.Slice(out, func(i, j int) bool {
		return out[i].StartedAtUTC.After(out[j].StartedAtUTC)
	})
	if f.Offset > 0 {
		if f.Offset >= len(out) {
			return nil, nil
		}
		out = out[f.Offset:]
	}
	if f.Limit > 0 && len(out) > f.Limit {
		out = out[:f.Limit]
	}
	return out, nil
}

func (m *MemStore) ListChunksOverlapping(_ context.Context, stationID string, startUTC, endUTC time.Time) ([]AudioChunk, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()

	start := startUTC.UTC()
	end := endUTC.UTC()
	var out []AudioChunk
	for _, rec := range m.chunks {
		c := rec.chunk
		if c.DeletedAtUTC != nil || c.StationID != stationID {
			continue
		}
		if c.StartedAtUTC.Before(end) && c.EndedAtUTC.After(start) {
			out = append(out, c)
		}
	}
	sort.Slice(out, func(i, j int) bool {
		return out[i].StartedAtUTC.Before(out[j].StartedAtUTC)
	})
	return out, nil
}

func (m *MemStore) ListAvailableDates(_ context.Context, stationID string, loc *time.Location) ([]string, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()
	if loc == nil {
		loc = time.UTC
	}
	seen := make(map[string]struct{})
	var dates []string
	for _, rec := range m.chunks {
		c := rec.chunk
		if c.DeletedAtUTC != nil || c.StationID != stationID {
			continue
		}
		d := c.StartedAtUTC.In(loc).Format("2006-01-02")
		if _, ok := seen[d]; !ok {
			seen[d] = struct{}{}
			dates = append(dates, d)
		}
	}
	sort.Slice(dates, func(i, j int) bool { return dates[i] > dates[j] })
	return dates, nil
}

func (m *MemStore) OldestActiveChunks(_ context.Context, limit int) ([]AudioChunk, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()
	if limit <= 0 {
		limit = 64
	}
	var out []AudioChunk
	for _, rec := range m.chunks {
		if rec.chunk.DeletedAtUTC == nil {
			out = append(out, rec.chunk)
		}
	}
	sort.Slice(out, func(i, j int) bool {
		return out[i].StartedAtUTC.Before(out[j].StartedAtUTC)
	})
	if len(out) > limit {
		out = out[:limit]
	}
	return out, nil
}

func (m *MemStore) MarkChunkDeleted(_ context.Context, id string, deletedAt time.Time) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	rec, ok := m.chunks[id]
	if !ok {
		return nil
	}
	t := deletedAt.UTC()
	rec.chunk.DeletedAtUTC = &t
	return nil
}

func (m *MemStore) StorageStats(_ context.Context) (StorageStats, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()

	var st StorageStats
	cutoff := time.Now().UTC().Add(-24 * time.Hour)
	usageMap := make(map[string]*StationUsage)
	for _, rec := range m.chunks {
		c := rec.chunk
		if c.DeletedAtUTC != nil {
			st.DeletedChunks++
			continue
		}
		st.ActiveChunks++
		st.TotalBytes += c.SizeBytes
		if !c.StartedAtUTC.Before(cutoff) {
			st.BytesLast24h += c.SizeBytes
		}
		if st.OldestChunkUTC == nil || c.StartedAtUTC.Before(*st.OldestChunkUTC) {
			t := c.StartedAtUTC
			st.OldestChunkUTC = &t
		}
		if st.NewestChunkUTC == nil || c.StartedAtUTC.After(*st.NewestChunkUTC) {
			t := c.StartedAtUTC
			st.NewestChunkUTC = &t
		}
		u, ok := usageMap[c.StationID]
		if !ok {
			u = &StationUsage{StationID: c.StationID}
			usageMap[c.StationID] = u
		}
		u.ChunkCount++
		u.TotalBytes += c.SizeBytes
	}
	for _, u := range usageMap {
		st.ByStation = append(st.ByStation, *u)
	}
	sort.Slice(st.ByStation, func(i, j int) bool {
		return st.ByStation[i].StationID < st.ByStation[j].StationID
	})
	return st, nil
}

func (m *MemStore) UpsertStationState(_ context.Context, st StationState) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	cp := st
	if cp.UpdatedAtUTC.IsZero() {
		cp.UpdatedAtUTC = time.Now().UTC()
	}
	m.states[cp.StationID] = cp
	return nil
}

func (m *MemStore) ListStationStates(_ context.Context) ([]StationState, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()
	out := make([]StationState, 0, len(m.states))
	for _, st := range m.states {
		out = append(out, st)
	}
	sort.Slice(out, func(i, j int) bool {
		return out[i].StationID < out[j].StationID
	})
	return out, nil
}

func (m *MemStore) GetAlertState(_ context.Context, alertKey string) (AlertState, bool, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()
	st, ok := m.alerts[alertKey]
	return st, ok, nil
}

func (m *MemStore) UpsertAlertState(_ context.Context, st AlertState) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.alerts[st.AlertKey] = st
	return nil
}

func (m *MemStore) ListStations(_ context.Context) ([]config.Station, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()
	if len(m.stations) == 0 {
		return nil, nil
	}
	out := make([]config.Station, len(m.stations))
	copy(out, m.stations)
	if err := config.ValidateStations(out); err != nil {
		return nil, err
	}
	return out, nil
}

func (m *MemStore) ReplaceStations(_ context.Context, stations []config.Station) error {
	cp := make([]config.Station, len(stations))
	copy(cp, stations)
	if err := config.ValidateStations(cp); err != nil {
		return err
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	m.stations = cp
	return nil
}

func (m *MemStore) ListGlossary(_ context.Context) ([]string, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()
	out := make([]string, len(m.glossary))
	copy(out, m.glossary)
	return out, nil
}

func (m *MemStore) ReplaceGlossary(_ context.Context, terms []string) error {
	clean := normalizeGlossary(terms)
	sort.Strings(clean)
	m.mu.Lock()
	defer m.mu.Unlock()
	m.glossary = clean
	return nil
}

func (m *MemStore) ClaimNextTranscriptionJob(_ context.Context, workerID string, lease time.Duration, defaultLang string) (*ClaimedJob, error) {
	m.mu.Lock()
	defer m.mu.Unlock()

	if lease <= 0 {
		lease = 30 * time.Minute
	}
	now := time.Now().UTC()

	// Reclaim expired processing leases.
	for _, rec := range m.chunks {
		if rec.chunk.TranscriptStatus == "processing" && rec.leaseExpiresAtUTC != nil && rec.leaseExpiresAtUTC.Before(now) {
			rec.chunk.TranscriptStatus = "pending"
			rec.claimedBy = ""
			rec.claimedAtUTC = nil
			rec.leaseExpiresAtUTC = nil
			rec.progressPct = 0
			rec.stage = ""
		}
	}

	stationCfg := make(map[string]config.Station, len(m.stations))
	for _, s := range m.stations {
		stationCfg[s.ID] = s
	}

	var best *memChunkRec
	bestPrio := -1
	for _, rec := range m.chunks {
		if rec.chunk.DeletedAtUTC != nil || rec.chunk.TranscriptStatus != "pending" || rec.attempts >= 3 {
			continue
		}
		prio := 5
		if s, ok := stationCfg[rec.chunk.StationID]; ok {
			if !s.ShouldTranscribe() {
				continue
			}
			prio = s.TranscribePriority
		}
		if best == nil || prio > bestPrio || (prio == bestPrio && rec.chunk.StartedAtUTC.After(best.chunk.StartedAtUTC)) {
			best = rec
			bestPrio = prio
		}
	}
	if best == nil {
		return nil, nil
	}

	leaseExp := now.Add(lease)
	best.chunk.TranscriptStatus = "processing"
	best.claimedBy = workerID
	best.claimedAtUTC = &now
	best.leaseExpiresAtUTC = &leaseExp
	best.attempts++
	best.progressPct = 0
	best.stage = "claimed"

	// Previous contiguous chunk for cross-chunk boundary overlap.
	var prev *AudioChunk
	for _, rec := range m.chunks {
		c := rec.chunk
		if c.DeletedAtUTC != nil || c.StationID != best.chunk.StationID || !c.StartedAtUTC.Before(best.chunk.StartedAtUTC) {
			continue
		}
		if prev == nil || c.StartedAtUTC.After(prev.StartedAtUTC) {
			cp := c
			prev = &cp
		}
	}

	lang := defaultLang
	if s, ok := stationCfg[best.chunk.StationID]; ok && strings.TrimSpace(s.Language) != "" {
		lang = s.Language
	}
	if lang == "" {
		lang = "<|fr|>"
	}
	gloss := make([]string, len(m.glossary))
	copy(gloss, m.glossary)

	return &ClaimedJob{
		Chunk:     best.chunk,
		PrevChunk: prev,
		Glossary:  gloss,
		Language:  lang,
	}, nil
}

func (m *MemStore) HeartbeatTranscriptionJob(_ context.Context, chunkID, workerID string, extend time.Duration, progressPct float64, stage string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	rec, ok := m.chunks[chunkID]
	if !ok || rec.chunk.TranscriptStatus != "processing" || (rec.claimedBy != workerID && rec.claimedBy != "") {
		return ErrNotFound
	}
	if extend <= 0 {
		extend = 30 * time.Minute
	}
	exp := time.Now().UTC().Add(extend)
	rec.leaseExpiresAtUTC = &exp
	if progressPct >= 0 {
		if progressPct > 100 {
			progressPct = 100
		}
		rec.progressPct = progressPct
	}
	if s := strings.TrimSpace(stage); s != "" {
		rec.stage = s
	}
	return nil
}

func (m *MemStore) SaveTranscript(_ context.Context, chunkID, workerID string, wallSec float64, segments []TranscriptSegment) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	rec, ok := m.chunks[chunkID]
	if !ok {
		return ErrNotFound
	}

	// Replace existing segments for this chunk.
	kept := m.segments[:0]
	for _, seg := range m.segments {
		if seg.ChunkID != chunkID {
			kept = append(kept, seg)
		}
	}
	m.segments = kept

	savedCount := 0
	for _, seg := range segments {
		txt := strings.TrimSpace(seg.Text)
		if txt == "" {
			continue
		}
		m.segments = append(m.segments, TranscriptSegment{
			ID:           m.nextSeg,
			ChunkID:      chunkID,
			StationID:    rec.chunk.StationID,
			ShowID:       rec.chunk.ShowID,
			ShowName:     rec.chunk.ShowName,
			StartedAtUTC: seg.StartedAtUTC.UTC(),
			EndedAtUTC:   seg.EndedAtUTC.UTC(),
			Text:         txt,
			AvgLogProb:   seg.AvgLogProb,
		})
		m.nextSeg++
		savedCount++
	}

	now := time.Now().UTC()
	dur := wallSec
	if dur <= 0 && rec.claimedAtUTC != nil {
		dur = now.Sub(*rec.claimedAtUTC).Seconds()
		if dur < 0 {
			dur = 0
		}
	}
	rec.chunk.TranscriptStatus = "done"
	rec.claimedBy = workerID
	rec.leaseExpiresAtUTC = nil
	rec.transcribedAtUTC = &now
	rec.transcribeDurationSec = dur
	rec.progressPct = 100
	rec.stage = "done"
	rec.segmentsCount = savedCount
	rec.transcriptError = ""
	return nil
}

func (m *MemStore) FailTranscriptionJob(_ context.Context, chunkID, workerID, errMsg string, retryable bool) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	rec, ok := m.chunks[chunkID]
	if !ok {
		return nil
	}
	status := "failed"
	if retryable && rec.attempts < 3 {
		status = "pending"
	}
	rec.chunk.TranscriptStatus = status
	rec.claimedBy = ""
	rec.claimedAtUTC = nil
	rec.leaseExpiresAtUTC = nil
	rec.progressPct = 0
	rec.stage = ""
	rec.transcriptError = fmt.Sprintf("[%s] %s", workerID, errMsg)
	return nil
}

func (m *MemStore) TranscriptionStats(_ context.Context) (TranscriptionStats, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()

	var st TranscriptionStats
	hourAgo := time.Now().UTC().Add(-time.Hour)
	var recentDone []*memChunkRec
	for _, rec := range m.chunks {
		if rec.chunk.DeletedAtUTC != nil {
			continue
		}
		switch rec.chunk.TranscriptStatus {
		case "pending":
			st.Pending++
			st.PendingAudioSec += rec.chunk.DurationSec
		case "processing":
			st.Processing++
			st.PendingAudioSec += rec.chunk.DurationSec
		case "done":
			st.Done++
			st.DoneAudioSec += rec.chunk.DurationSec
			if rec.transcribedAtUTC != nil && !rec.transcribedAtUTC.Before(hourAgo) {
				st.ChunksLastHour++
			}
			if rec.transcribeDurationSec > 0 {
				recentDone = append(recentDone, rec)
			}
		case "failed":
			st.Failed++
		}
	}
	st.Segments = int64(len(m.segments))

	sort.Slice(recentDone, func(i, j int) bool {
		var ti, tj time.Time
		if recentDone[i].transcribedAtUTC != nil {
			ti = *recentDone[i].transcribedAtUTC
		}
		if recentDone[j].transcribedAtUTC != nil {
			tj = *recentDone[j].transcribedAtUTC
		}
		return ti.After(tj)
	})
	if len(recentDone) > 30 {
		recentDone = recentDone[:30]
	}
	var sumAudio, sumWall float64
	for _, rec := range recentDone {
		sumAudio += rec.chunk.DurationSec
		sumWall += rec.transcribeDurationSec
	}
	if sumWall > 0 && sumAudio > 0 {
		st.AvgSpeedRT = sumAudio / sumWall
		if st.PendingAudioSec > 0 {
			st.ETASec = st.PendingAudioSec / st.AvgSpeedRT
		}
	}
	return st, nil
}

func (m *MemStore) ListStationTranscriptionStats(_ context.Context) ([]StationTranscriptionStats, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()
	bySt := make(map[string]*StationTranscriptionStats)
	for _, rec := range m.chunks {
		if rec.chunk.DeletedAtUTC != nil {
			continue
		}
		ss, ok := bySt[rec.chunk.StationID]
		if !ok {
			ss = &StationTranscriptionStats{StationID: rec.chunk.StationID}
			bySt[rec.chunk.StationID] = ss
		}
		switch rec.chunk.TranscriptStatus {
		case "pending":
			ss.Pending++
			ss.PendingAudioSec += rec.chunk.DurationSec
		case "processing":
			ss.Processing++
			ss.PendingAudioSec += rec.chunk.DurationSec
		case "done":
			ss.Done++
			ss.DoneAudioSec += rec.chunk.DurationSec
		case "failed":
			ss.Failed++
		}
		ss.Segments += int64(rec.segmentsCount)
	}
	out := make([]StationTranscriptionStats, 0, len(bySt))
	for _, ss := range bySt {
		out = append(out, *ss)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].StationID < out[j].StationID })
	return out, nil
}

func (m *MemStore) ListTranscriptionJobs(_ context.Context, f JobFilter) ([]TranscriptionJob, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()

	limit := f.Limit
	if limit <= 0 || limit > 200 {
		limit = 50
	}
	offset := f.Offset
	if offset < 0 {
		offset = 0
	}
	status := strings.TrimSpace(f.Status)

	var out []TranscriptionJob
	for _, rec := range m.chunks {
		if rec.chunk.DeletedAtUTC != nil {
			continue
		}
		if f.StationID != "" && rec.chunk.StationID != f.StationID {
			continue
		}
		if status != "" && rec.chunk.TranscriptStatus != status {
			continue
		}
		var speed float64
		if rec.transcribeDurationSec > 0 && rec.chunk.DurationSec > 0 {
			speed = rec.chunk.DurationSec / rec.transcribeDurationSec
		}
		out = append(out, TranscriptionJob{
			ID:                    rec.chunk.ID,
			StationID:             rec.chunk.StationID,
			ShowID:                rec.chunk.ShowID,
			ShowName:              rec.chunk.ShowName,
			StartedAtUTC:          rec.chunk.StartedAtUTC,
			EndedAtUTC:            rec.chunk.EndedAtUTC,
			DurationSec:           rec.chunk.DurationSec,
			TranscriptStatus:      rec.chunk.TranscriptStatus,
			ClaimedBy:             rec.claimedBy,
			ClaimedAtUTC:          rec.claimedAtUTC,
			LeaseExpiresAtUTC:     rec.leaseExpiresAtUTC,
			TranscribedAtUTC:      rec.transcribedAtUTC,
			TranscribeDurationSec: rec.transcribeDurationSec,
			SpeedRT:               speed,
			SegmentsCount:         rec.segmentsCount,
			Attempts:              rec.attempts,
			ProgressPct:           rec.progressPct,
			Stage:                 rec.stage,
			Error:                 rec.transcriptError,
		})
	}
	sort.Slice(out, func(i, j int) bool {
		return out[i].StartedAtUTC.After(out[j].StartedAtUTC)
	})
	if offset >= len(out) {
		return nil, nil
	}
	out = out[offset:]
	if len(out) > limit {
		out = out[:limit]
	}
	return out, nil
}

func (m *MemStore) RetryTranscriptionJob(_ context.Context, chunkID string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	rec, ok := m.chunks[chunkID]
	if !ok || rec.chunk.DeletedAtUTC != nil {
		return ErrNotFound
	}
	rec.chunk.TranscriptStatus = "pending"
	rec.claimedBy = ""
	rec.claimedAtUTC = nil
	rec.leaseExpiresAtUTC = nil
	rec.attempts = 0
	rec.progressPct = 0
	rec.stage = ""
	rec.transcriptError = ""
	return nil
}

func (m *MemStore) RetryFailedTranscriptionJobs(_ context.Context) (int64, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	var n int64
	for _, rec := range m.chunks {
		if rec.chunk.DeletedAtUTC == nil && rec.chunk.TranscriptStatus == "failed" {
			rec.chunk.TranscriptStatus = "pending"
			rec.claimedBy = ""
			rec.claimedAtUTC = nil
			rec.leaseExpiresAtUTC = nil
			rec.attempts = 0
			rec.progressPct = 0
			rec.stage = ""
			rec.transcriptError = ""
			n++
		}
	}
	return n, nil
}

func (m *MemStore) ListTranscriptSegments(_ context.Context, stationID string, startUTC, endUTC time.Time) ([]TranscriptSegment, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()
	start := startUTC.UTC()
	end := endUTC.UTC()
	var out []TranscriptSegment
	for _, seg := range m.segments {
		if seg.StationID == stationID && seg.StartedAtUTC.Before(end) && seg.EndedAtUTC.After(start) {
			out = append(out, seg)
		}
	}
	sort.Slice(out, func(i, j int) bool {
		if !out[i].StartedAtUTC.Equal(out[j].StartedAtUTC) {
			return out[i].StartedAtUTC.Before(out[j].StartedAtUTC)
		}
		return out[i].ID < out[j].ID
	})
	return out, nil
}

func (m *MemStore) SearchTranscripts(_ context.Context, f SearchFilter) ([]SearchHit, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()

	qNorm := foldAccentsLower(strings.TrimSpace(f.Query))
	if qNorm == "" {
		return []SearchHit{}, nil
	}
	limit := f.Limit
	if limit <= 0 || limit > 200 {
		limit = 50
	}
	offset := f.Offset
	if offset < 0 {
		offset = 0
	}

	tokens := strings.Fields(qNorm)
	var all []TranscriptSegment
	for _, seg := range m.segments {
		if f.StationID != "" && seg.StationID != f.StationID {
			continue
		}
		if f.ShowID != "" && seg.ShowID != f.ShowID {
			continue
		}
		if f.FromUTC != nil && seg.StartedAtUTC.Before(f.FromUTC.UTC()) {
			continue
		}
		if f.ToUTC != nil && !seg.StartedAtUTC.Before(f.ToUTC.UTC()) {
			continue
		}
		all = append(all, seg)
	}
	sort.Slice(all, func(i, j int) bool {
		return all[i].StartedAtUTC.After(all[j].StartedAtUTC)
	})

	var hits []SearchHit
	matched := 0
	for _, seg := range all {
		hay := foldAccentsLower(seg.Text)
		ok := true
		for _, tok := range tokens {
			if !strings.Contains(hay, tok) {
				ok = false
				break
			}
		}
		if !ok {
			continue
		}
		if matched < offset {
			matched++
			continue
		}
		hits = append(hits, SearchHit{
			TranscriptSegment: seg,
			Headline:          highlightMatch(seg.Text, tokens),
			Rank:              1.0,
		})
		matched++
		if len(hits) >= limit {
			break
		}
	}
	return hits, nil
}
