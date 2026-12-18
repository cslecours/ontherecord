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
	speakerStatus         string
	speakerClaimedBy      string
	speakerLeaseExpiresAt *time.Time
	speakerAttempts       int
	speakerError          string
	embedStatus           string
	embedClaimedBy        string
	embedLeaseExpiresAt   *time.Time
	embedAttempts         int
	embedError            string
	embedModel            string
}

// MemStore is a thread-safe in-memory Store implementation used for fast,
// zero-dependency Go unit tests outside of PostgreSQL integration tests.
type MemStore struct {
	mu             sync.RWMutex
	chunks         map[string]*memChunkRec
	byKey          map[string]string
	states         map[string]StationState
	alerts         map[string]AlertState
	workers        map[string]WorkerNode
	clips          map[string]SavedClip
	stations       []config.Station
	glossary       []string
	aliases        []SearchAlias
	watchlistRules []WatchlistRule
	watchlistHits  []WatchlistHit
	entities       []TranscriptEntity
	segments          []TranscriptSegment
	windows           []TranscriptWindow
	speakers          map[string]*memSpeakerRec
	speakerEmbeddings []memSpeakerEmbedding
	nextSeg           int64
	nextHit           int64
	nextEnt           int64
	nextWin           int64
	nextSpeakerSeq    int64
	nextSpeakerEmbID  int64
}

// NewMemStore creates an empty in-memory Store.
func NewMemStore() *MemStore {
	return &MemStore{
		chunks:           make(map[string]*memChunkRec),
		byKey:            make(map[string]string),
		states:           make(map[string]StationState),
		alerts:           make(map[string]AlertState),
		workers:          make(map[string]WorkerNode),
		clips:            make(map[string]SavedClip),
		speakers:         make(map[string]*memSpeakerRec),
		nextSeg:          1,
		nextHit:          1,
		nextEnt:          1,
		nextWin:          1,
		nextSpeakerSeq:   1,
		nextSpeakerEmbID: 1,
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
	m.chunks[cp.ID] = &memChunkRec{chunk: cp, speakerStatus: "none"}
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

func (m *MemStore) isChunkPinnedLocked(c AudioChunk) bool {
	for _, clip := range m.clips {
		if clip.StationID == c.StationID &&
			c.StartedAtUTC.Before(clip.EndedAtUTC) &&
			c.EndedAtUTC.After(clip.StartedAtUTC) {
			return true
		}
	}
	return false
}

func (m *MemStore) ListShowEpisodes(_ context.Context, f EpisodeFilter, loc *time.Location) ([]ShowEpisode, error) {
	if loc == nil {
		loc = time.UTC
	}
	m.mu.RLock()
	defer m.mu.RUnlock()

	type showKey struct {
		stationID string
		showID    string
		showName  string
	}
	byShow := make(map[showKey][]AudioChunk)
	for _, rec := range m.chunks {
		c := rec.chunk
		if c.DeletedAtUTC != nil {
			continue
		}
		if f.StationID != "" && c.StationID != f.StationID {
			continue
		}
		if f.FilterByShow {
			if c.ShowID != f.ShowID {
				continue
			}
			if f.ShowID == "" && c.ShowName != f.ShowName {
				continue
			}
		}
		k := showKey{stationID: c.StationID, showID: c.ShowID, showName: c.ShowName}
		byShow[k] = append(byShow[k], c)
	}

	out := make([]ShowEpisode, 0)
	for k, chunks := range byShow {
		sort.Slice(chunks, func(i, j int) bool {
			return chunks[i].StartedAtUTC.Before(chunks[j].StartedAtUTC)
		})
		unscheduled := k.showID == "" && k.showName == ""
		var cur *ShowEpisode
		var prevStart, prevEnd time.Time
		for _, c := range chunks {
			startNew := cur == nil || c.StartedAtUTC.Sub(prevEnd) > episodeGapThreshold
			if !startNew && unscheduled {
				if c.StartedAtUTC.In(loc).Format("2006-01-02") != prevStart.In(loc).Format("2006-01-02") {
					startNew = true
				}
			}
			if startNew {
				if cur != nil {
					out = append(out, *cur)
				}
				cur = &ShowEpisode{
					StationID:    c.StationID,
					ShowID:       c.ShowID,
					ShowName:     c.ShowName,
					StartedAtUTC: c.StartedAtUTC.UTC(),
					EndedAtUTC:   c.EndedAtUTC.UTC(),
					DurationSec:  c.DurationSec,
					SizeBytes:    c.SizeBytes,
					ChunkCount:   1,
					FirstChunkID: c.ID,
				}
				if c.TranscriptStatus == "done" {
					cur.TranscribedChunks = 1
				}
			} else {
				if c.EndedAtUTC.After(cur.EndedAtUTC) {
					cur.EndedAtUTC = c.EndedAtUTC.UTC()
				}
				cur.DurationSec += c.DurationSec
				cur.SizeBytes += c.SizeBytes
				cur.ChunkCount++
				if c.TranscriptStatus == "done" {
					cur.TranscribedChunks++
				}
			}
			prevStart = c.StartedAtUTC
			prevEnd = c.EndedAtUTC
		}
		if cur != nil {
			out = append(out, *cur)
		}
	}

	sort.Slice(out, func(i, j int) bool {
		return out[i].StartedAtUTC.After(out[j].StartedAtUTC)
	})
	return out, nil
}

func (m *MemStore) ListChunkPreviewTexts(_ context.Context, chunkIDs []string, maxChars int) (map[string]string, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()

	out := make(map[string]string)
	if len(chunkIDs) == 0 {
		return out, nil
	}
	wanted := make(map[string]struct{}, len(chunkIDs))
	for _, id := range chunkIDs {
		wanted[id] = struct{}{}
	}
	byChunk := make(map[string][]TranscriptSegment)
	for _, seg := range m.segments {
		if _, ok := wanted[seg.ChunkID]; ok {
			byChunk[seg.ChunkID] = append(byChunk[seg.ChunkID], seg)
		}
	}
	for cid, segs := range byChunk {
		sort.Slice(segs, func(i, j int) bool {
			if segs[i].StartedAtUTC.Equal(segs[j].StartedAtUTC) {
				return segs[i].ID < segs[j].ID
			}
			return segs[i].StartedAtUTC.Before(segs[j].StartedAtUTC)
		})
		limit := len(segs)
		if limit > 8 {
			limit = 8
		}
		parts := make([]string, 0, limit)
		for _, s := range segs[:limit] {
			parts = append(parts, s.Text)
		}
		if preview := truncatePreviewText(parts, maxChars); preview != "" {
			out[cid] = preview
		}
	}
	return out, nil
}

func (m *MemStore) OldestActiveChunks(_ context.Context, limit int) ([]AudioChunk, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()
	if limit <= 0 {
		limit = 64
	}
	var out []AudioChunk
	for _, rec := range m.chunks {
		if rec.chunk.DeletedAtUTC == nil && !m.isChunkPinnedLocked(rec.chunk) {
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
		lang = "auto"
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
	rec.embedStatus = "pending"
	rec.embedClaimedBy = ""
	rec.embedLeaseExpiresAt = nil
	rec.embedAttempts = 0
	rec.embedError = ""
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
			EmbedStatus:           rec.embedStatus,
			EmbedError:            rec.embedError,
			SpeakerStatus:         rec.speakerStatus,
			SpeakerError:          rec.speakerError,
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
			out = append(out, m.enrichSegmentSpeakerLocked(seg))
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

func (m *MemStore) SearchTranscripts(ctx context.Context, f SearchFilter) ([]SearchHit, error) {
	res, err := m.SearchTranscriptsRich(ctx, f)
	if err != nil {
		return nil, err
	}
	return res.Hits, nil
}

func (m *MemStore) SearchTranscriptsRich(_ context.Context, f SearchFilter) (SearchResult, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()

	variants := collectSearchVariants(f.Query, f.ExpandedQueries)
	if len(variants) == 0 && strings.TrimSpace(f.SpeakerID) == "" {
		return SearchResult{Hits: []SearchHit{}}, nil
	}
	limit := f.Limit
	if limit <= 0 || limit > 200 {
		limit = 50
	}
	offset := f.Offset
	if offset < 0 {
		offset = 0
	}

	variantTokens := make([][]string, 0, len(variants))
	for _, v := range variants {
		if toks := strings.Fields(foldAccentsLower(v)); len(toks) > 0 {
			variantTokens = append(variantTokens, toks)
		}
	}
	highlightTokens := collectHighlightTokens(variants)

	var all []TranscriptSegment
	for _, seg := range m.segments {
		if f.StationID != "" && seg.StationID != f.StationID {
			continue
		}
		if f.ShowID != "" && seg.ShowID != f.ShowID {
			continue
		}
		if strings.TrimSpace(f.SpeakerID) != "" && seg.SpeakerID != strings.TrimSpace(f.SpeakerID) {
			continue
		}
		if f.FromUTC != nil && seg.StartedAtUTC.Before(f.FromUTC.UTC()) {
			continue
		}
		if f.ToUTC != nil && !seg.StartedAtUTC.Before(f.ToUTC.UTC()) {
			continue
		}
		all = append(all, m.enrichSegmentSpeakerLocked(seg))
	}
	sort.Slice(all, func(i, j int) bool {
		if !all[i].StartedAtUTC.Equal(all[j].StartedAtUTC) {
			return all[i].StartedAtUTC.After(all[j].StartedAtUTC)
		}
		return all[i].ID > all[j].ID
	})

	var matchedSegs []TranscriptSegment
	if len(variantTokens) == 0 {
		matchedSegs = all
	} else {
		for _, seg := range all {
			hay := foldAccentsLower(seg.Text)
			hayWords := strings.FieldsFunc(hay, func(r rune) bool {
				return !((r >= 'a' && r <= 'z') || (r >= '0' && r <= '9'))
			})
			segMatch := false
			for _, toks := range variantTokens {
				allMatch := true
				for _, tok := range toks {
					if len([]rune(tok)) <= 2 {
						foundWord := false
						for _, w := range hayWords {
							if w == tok {
								foundWord = true
								break
							}
						}
						if !foundWord {
							allMatch = false
							break
						}
					} else if !strings.Contains(hay, tok) {
						allMatch = false
						break
					}
				}
				if allMatch {
					segMatch = true
					break
				}
			}
			if segMatch {
				matchedSegs = append(matchedSegs, seg)
			}
		}
	}

	total := len(matchedSegs)
	hits := make([]SearchHit, 0)
	if offset < total {
		end := offset + limit
		if end > total {
			end = total
		}
		for _, seg := range matchedSegs[offset:end] {
			prevSeg, nextSeg := m.findAdjacentSegmentsLocked(seg)
			hits = append(hits, SearchHit{
				TranscriptSegment: seg,
				Headline:          highlightMatch(seg.Text, highlightTokens),
				Rank:              1.0,
				PrevSegment:       prevSeg,
				NextSegment:       nextSeg,
			})
		}
	}

	res := SearchResult{
		Total: total,
		Hits:  hits,
	}

	interval := strings.ToLower(strings.TrimSpace(f.BucketInterval))
	if interval == "hour" || interval == "day" {
		loc := time.UTC
		if tzName := strings.TrimSpace(f.Timezone); tzName != "" {
			if parsedLoc, err := time.LoadLocation(tzName); err == nil {
				loc = parsedLoc
			}
		}
		counts := make(map[int64]*SearchTimelineBucket)
		for _, seg := range matchedSegs {
			local := seg.StartedAtUTC.In(loc)
			var bStart, bEnd time.Time
			if interval == "hour" {
				bStart = time.Date(local.Year(), local.Month(), local.Day(), local.Hour(), 0, 0, 0, loc)
				bEnd = bStart.Add(time.Hour)
			} else {
				bStart = time.Date(local.Year(), local.Month(), local.Day(), 0, 0, 0, 0, loc)
				bEnd = bStart.AddDate(0, 0, 1)
			}
			key := bStart.UTC().Unix()
			b, ok := counts[key]
			if !ok {
				b = &SearchTimelineBucket{
					StartUTC: bStart.UTC(),
					EndUTC:   bEnd.UTC(),
				}
				counts[key] = b
			}
			b.Count++
		}
		buckets := make([]SearchTimelineBucket, 0, len(counts))
		for _, b := range counts {
			buckets = append(buckets, *b)
		}
		sort.Slice(buckets, func(i, j int) bool {
			return buckets[i].StartUTC.Before(buckets[j].StartUTC)
		})
		res.Buckets = buckets
	}

	return res, nil
}

func (m *MemStore) findAdjacentSegmentsLocked(target TranscriptSegment) (*ContextSegment, *ContextSegment) {
	const contextWindow = 5 * time.Minute
	minPrev := target.StartedAtUTC.Add(-contextWindow)
	maxNext := target.StartedAtUTC.Add(contextWindow)

	var bestPrev *TranscriptSegment
	var bestNext *TranscriptSegment

	for i := range m.segments {
		cand := &m.segments[i]
		if cand.StationID != target.StationID || cand.ID == target.ID {
			continue
		}
		if (cand.StartedAtUTC.Before(target.StartedAtUTC) ||
			(cand.StartedAtUTC.Equal(target.StartedAtUTC) && cand.ID < target.ID)) &&
			!cand.StartedAtUTC.Before(minPrev) {
			if bestPrev == nil ||
				cand.StartedAtUTC.After(bestPrev.StartedAtUTC) ||
				(cand.StartedAtUTC.Equal(bestPrev.StartedAtUTC) && cand.ID > bestPrev.ID) {
				bestPrev = cand
			}
		} else if (cand.StartedAtUTC.After(target.StartedAtUTC) ||
			(cand.StartedAtUTC.Equal(target.StartedAtUTC) && cand.ID > target.ID)) &&
			!cand.StartedAtUTC.After(maxNext) {
			if bestNext == nil ||
				cand.StartedAtUTC.Before(bestNext.StartedAtUTC) ||
				(cand.StartedAtUTC.Equal(bestNext.StartedAtUTC) && cand.ID < bestNext.ID) {
				bestNext = cand
			}
		}
	}

	var prevOut, nextOut *ContextSegment
	if bestPrev != nil {
		prevOut = &ContextSegment{
			ID:           bestPrev.ID,
			StartedAtUTC: bestPrev.StartedAtUTC,
			EndedAtUTC:   bestPrev.EndedAtUTC,
			Text:         bestPrev.Text,
		}
	}
	if bestNext != nil {
		nextOut = &ContextSegment{
			ID:           bestNext.ID,
			StartedAtUTC: bestNext.StartedAtUTC,
			EndedAtUTC:   bestNext.EndedAtUTC,
			Text:         bestNext.Text,
		}
	}
	return prevOut, nextOut
}

func (m *MemStore) CreateSavedClip(_ context.Context, clip SavedClip) (SavedClip, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	now := time.Now().UTC()
	cp := clip
	cp.StartedAtUTC = cp.StartedAtUTC.UTC()
	cp.EndedAtUTC = cp.EndedAtUTC.UTC()
	cp.Tags = NormalizeTags(cp.Tags)
	if cp.CreatedAtUTC.IsZero() {
		cp.CreatedAtUTC = now
	}
	cp.UpdatedAtUTC = cp.CreatedAtUTC
	m.clips[cp.ID] = cp
	return cloneSavedClip(cp), nil
}

func (m *MemStore) GetSavedClip(_ context.Context, id string) (SavedClip, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()
	c, ok := m.clips[id]
	if !ok {
		return SavedClip{}, ErrNotFound
	}
	return cloneSavedClip(c), nil
}

func (m *MemStore) ListSavedClips(_ context.Context, f ClipFilter) ([]SavedClip, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()

	limit := f.Limit
	if limit <= 0 || limit > 200 {
		limit = 100
	}
	offset := f.Offset
	if offset < 0 {
		offset = 0
	}
	qFold := foldAccentsLower(strings.TrimSpace(f.Query))
	tagFold := foldAccentsLower(strings.TrimSpace(f.Tag))

	var out []SavedClip
	for _, c := range m.clips {
		if f.StationID != "" && c.StationID != f.StationID {
			continue
		}
		if tagFold != "" {
			hasTag := false
			for _, t := range c.Tags {
				if foldAccentsLower(t) == tagFold {
					hasTag = true
					break
				}
			}
			if !hasTag {
				continue
			}
		}
		if qFold != "" {
			hay := foldAccentsLower(c.Title + " " + c.Notes + " " + c.TranscriptExcerpt + " " + c.ShowName + " " + strings.Join(c.Tags, " "))
			if !strings.Contains(hay, qFold) {
				continue
			}
		}
		out = append(out, cloneSavedClip(c))
	}

	sort.Slice(out, func(i, j int) bool {
		if !out[i].CreatedAtUTC.Equal(out[j].CreatedAtUTC) {
			return out[i].CreatedAtUTC.After(out[j].CreatedAtUTC)
		}
		return out[i].ID > out[j].ID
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

func (m *MemStore) UpdateSavedClip(_ context.Context, id, title, notes string, tags []string, transcriptExcerpt *string) (SavedClip, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	c, ok := m.clips[id]
	if !ok {
		return SavedClip{}, ErrNotFound
	}
	c.Title = title
	c.Notes = notes
	c.Tags = NormalizeTags(tags)
	if transcriptExcerpt != nil {
		c.TranscriptExcerpt = *transcriptExcerpt
	}
	c.UpdatedAtUTC = time.Now().UTC()
	m.clips[id] = c
	return cloneSavedClip(c), nil
}

func (m *MemStore) DeleteSavedClip(_ context.Context, id string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	if _, ok := m.clips[id]; !ok {
		return ErrNotFound
	}
	delete(m.clips, id)
	return nil
}

func cloneSavedClip(c SavedClip) SavedClip {
	cp := c
	cp.Tags = append([]string{}, c.Tags...)
	if cp.Tags == nil {
		cp.Tags = []string{}
	}
	return cp
}

func (m *MemStore) ListChunkTranscriptSegments(_ context.Context, chunkID string) ([]TranscriptSegment, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()
	var out []TranscriptSegment
	for _, seg := range m.segments {
		if seg.ChunkID == chunkID {
			out = append(out, m.enrichSegmentSpeakerLocked(seg))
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

func (m *MemStore) ListTranscribedChunks(_ context.Context, fromUTC *time.Time, limit int) ([]AudioChunk, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()
	if limit <= 0 || limit > 5000 {
		limit = 500
	}
	var out []AudioChunk
	for _, rec := range m.chunks {
		if rec.chunk.TranscriptStatus != "done" {
			continue
		}
		if fromUTC != nil && rec.chunk.StartedAtUTC.Before(fromUTC.UTC()) {
			continue
		}
		out = append(out, rec.chunk)
	}
	sort.Slice(out, func(i, j int) bool {
		return out[i].StartedAtUTC.After(out[j].StartedAtUTC)
	})
	if len(out) > limit {
		out = out[:limit]
	}
	return out, nil
}

func (m *MemStore) ListSearchAliases(_ context.Context) ([]SearchAlias, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()
	out := make([]SearchAlias, len(m.aliases))
	for i, a := range m.aliases {
		cp := a
		cp.Aliases = append([]string(nil), a.Aliases...)
		out[i] = cp
	}
	return out, nil
}

func (m *MemStore) ReplaceSearchAliases(_ context.Context, aliases []SearchAlias) error {
	clean := NormalizeSearchAliases(aliases)
	m.mu.Lock()
	defer m.mu.Unlock()
	m.aliases = clean
	return nil
}

func (m *MemStore) ListWatchlistRules(_ context.Context) ([]WatchlistRule, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()
	out := make([]WatchlistRule, len(m.watchlistRules))
	for i, r := range m.watchlistRules {
		cp := r
		cp.Terms = append([]string{}, r.Terms...)
		cp.SpeakerIDs = append([]string{}, r.SpeakerIDs...)
		cp.StationIDs = append([]string{}, r.StationIDs...)
		if len(r.SemanticEmbedding) > 0 {
			cp.SemanticEmbedding = append([]float32(nil), r.SemanticEmbedding...)
		}
		out[i] = cp
	}
	return out, nil
}

func (m *MemStore) ReplaceWatchlistRules(_ context.Context, rules []WatchlistRule) error {
	clean := NormalizeWatchlistRules(rules)
	keep := make(map[string]struct{}, len(clean))
	for _, r := range clean {
		keep[r.ID] = struct{}{}
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	m.watchlistRules = clean
	keptHits := m.watchlistHits[:0]
	for _, h := range m.watchlistHits {
		if _, ok := keep[h.RuleID]; ok {
			keptHits = append(keptHits, h)
		}
	}
	m.watchlistHits = keptHits
	return nil
}

func (m *MemStore) UpdateWatchlistRuleEmbedding(_ context.Context, ruleID, model string, embedding []float32) error {
	if len(embedding) == 0 {
		return nil
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	id := strings.TrimSpace(ruleID)
	for i := range m.watchlistRules {
		if m.watchlistRules[i].ID == id {
			m.watchlistRules[i].SemanticModel = strings.TrimSpace(model)
			m.watchlistRules[i].SemanticEmbedding = append([]float32(nil), embedding...)
			return nil
		}
	}
	return nil
}

func (m *MemStore) ReplaceChunkEntities(_ context.Context, chunkID string, entities []TranscriptEntity) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	kept := m.entities[:0]
	for _, e := range m.entities {
		if e.ChunkID != chunkID {
			kept = append(kept, e)
		}
	}
	m.entities = kept
	for _, e := range entities {
		if strings.TrimSpace(e.EntityText) == "" || strings.TrimSpace(e.EntityNorm) == "" {
			continue
		}
		cp := e
		cp.ID = m.nextEnt
		m.nextEnt++
		cp.ChunkID = chunkID
		cp.StartedAtUTC = cp.StartedAtUTC.UTC()
		cp.EndedAtUTC = cp.EndedAtUTC.UTC()
		m.entities = append(m.entities, cp)
	}
	return nil
}

func (m *MemStore) CountTranscriptEntities(_ context.Context) (int64, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()
	return int64(len(m.entities)), nil
}

func (m *MemStore) ListMentionSummaries(_ context.Context, f MentionFilter) ([]EntitySummary, error) {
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
	wantType := strings.ToUpper(strings.TrimSpace(f.EntityType))

	type agg struct {
		summary  EntitySummary
		stations map[string]struct{}
		shows    map[string]struct{}
		lastID   int64
	}
	byKey := make(map[string]*agg)
	for _, e := range m.entities {
		if f.StationID != "" && e.StationID != f.StationID {
			continue
		}
		if wantType != "" && e.EntityType != wantType {
			continue
		}
		if f.FromUTC != nil && e.StartedAtUTC.Before(f.FromUTC.UTC()) {
			continue
		}
		if f.ToUTC != nil && !e.StartedAtUTC.Before(f.ToUTC.UTC()) {
			continue
		}
		key := e.EntityNorm + "|" + e.EntityType
		a, ok := byKey[key]
		if !ok {
			a = &agg{
				summary: EntitySummary{
					EntityText:    e.EntityText,
					EntityNorm:    e.EntityNorm,
					EntityType:    e.EntityType,
					FirstSeenUTC:  e.StartedAtUTC,
					LastSeenUTC:   e.StartedAtUTC,
					SampleSnippet: e.Snippet,
				},
				stations: make(map[string]struct{}),
				shows:    make(map[string]struct{}),
				lastID:   e.ID,
			}
			byKey[key] = a
		}
		a.summary.MentionCount++
		a.stations[e.StationID] = struct{}{}
		if e.ShowName != "" {
			a.shows[e.ShowName] = struct{}{}
		}
		if e.StartedAtUTC.Before(a.summary.FirstSeenUTC) {
			a.summary.FirstSeenUTC = e.StartedAtUTC
		}
		if e.StartedAtUTC.After(a.summary.LastSeenUTC) || (e.StartedAtUTC.Equal(a.summary.LastSeenUTC) && e.ID > a.lastID) {
			a.summary.LastSeenUTC = e.StartedAtUTC
			a.summary.EntityText = e.EntityText
			a.summary.SampleSnippet = e.Snippet
			a.lastID = e.ID
		}
	}

	out := make([]EntitySummary, 0, len(byKey))
	for _, a := range byKey {
		for st := range a.stations {
			a.summary.Stations = append(a.summary.Stations, st)
		}
		sort.Strings(a.summary.Stations)
		a.summary.StationCount = len(a.summary.Stations)
		for sh := range a.shows {
			a.summary.Shows = append(a.summary.Shows, sh)
		}
		sort.Strings(a.summary.Shows)
		out = append(out, a.summary)
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].MentionCount != out[j].MentionCount {
			return out[i].MentionCount > out[j].MentionCount
		}
		if out[i].StationCount != out[j].StationCount {
			return out[i].StationCount > out[j].StationCount
		}
		return out[i].LastSeenUTC.After(out[j].LastSeenUTC)
	})
	if offset >= len(out) {
		return nil, nil
	}
	out = out[offset:]
	if len(out) > limit {
		out = out[:limit]
	}

	if len(out) > 0 && len(m.speakers) > 0 {
		namedSpeakers := make([]Speaker, 0, len(m.speakers))
		for _, spRec := range m.speakers {
			if strings.TrimSpace(spRec.speaker.DisplayName) != "" || strings.TrimSpace(spRec.speaker.LinkedEntityNorm) != "" {
				sp := spRec.speaker
				sp.Label = FormatSpeakerLabel(sp.DisplayName, sp.SeqNum)
				namedSpeakers = append(namedSpeakers, sp)
			}
		}
		if len(namedSpeakers) > 0 {
			idx := buildEntitySpeakerIndex(namedSpeakers, m.aliases)
			for i := range out {
				if out[i].EntityType != "PERSON" {
					continue
				}
				if sp, ok := idx[out[i].EntityNorm]; ok {
					out[i].LinkedSpeakerID = sp.ID
					out[i].LinkedSpeakerLabel = sp.Label
				}
			}
		}
	}
	return out, nil
}

func (m *MemStore) ListEntityOccurrences(_ context.Context, f OccurrenceFilter) ([]TranscriptEntity, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()

	normKey := foldAccentsLower(strings.TrimSpace(f.EntityNorm))
	if normKey == "" {
		return []TranscriptEntity{}, nil
	}
	limit := f.Limit
	if limit <= 0 || limit > 200 {
		limit = 50
	}
	offset := f.Offset
	if offset < 0 {
		offset = 0
	}
	wantType := strings.ToUpper(strings.TrimSpace(f.EntityType))

	var out []TranscriptEntity
	for _, e := range m.entities {
		if e.EntityNorm != normKey {
			continue
		}
		if wantType != "" && e.EntityType != wantType {
			continue
		}
		if f.StationID != "" && e.StationID != f.StationID {
			continue
		}
		if f.FromUTC != nil && e.StartedAtUTC.Before(f.FromUTC.UTC()) {
			continue
		}
		if f.ToUTC != nil && !e.StartedAtUTC.Before(f.ToUTC.UTC()) {
			continue
		}
		out = append(out, e)
	}
	sort.Slice(out, func(i, j int) bool {
		if !out[i].StartedAtUTC.Equal(out[j].StartedAtUTC) {
			return out[i].StartedAtUTC.After(out[j].StartedAtUTC)
		}
		return out[i].ID > out[j].ID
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

func (m *MemStore) ListEntitiesInRange(_ context.Context, fromUTC, toUTC time.Time, stationID string, limit int) ([]TranscriptEntity, error) {
	if limit <= 0 {
		limit = 25000
	} else if limit > 100000 {
		limit = 100000
	}
	from := fromUTC.UTC()
	to := toUTC.UTC()
	wantStation := strings.TrimSpace(stationID)

	m.mu.RLock()
	defer m.mu.RUnlock()

	var out []TranscriptEntity
	for _, e := range m.entities {
		if wantStation != "" && e.StationID != wantStation {
			continue
		}
		if e.StartedAtUTC.Before(from) || !e.StartedAtUTC.Before(to) {
			continue
		}
		out = append(out, e)
	}
	sort.Slice(out, func(i, j int) bool {
		if !out[i].StartedAtUTC.Equal(out[j].StartedAtUTC) {
			return out[i].StartedAtUTC.Before(out[j].StartedAtUTC)
		}
		return out[i].ID < out[j].ID
	})
	return sampleUniformByStation(out, limit, func(e TranscriptEntity) string { return e.StationID }), nil
}

func (m *MemStore) ReplaceChunkWatchlistHits(_ context.Context, chunkID string, hits []WatchlistHit) error {
	return m.replaceChunkWatchlistHitsLocked(chunkID, "", hits)
}

func (m *MemStore) ReplaceChunkWatchlistHitsByKind(_ context.Context, chunkID, matchKind string, hits []WatchlistHit) error {
	return m.replaceChunkWatchlistHitsLocked(chunkID, normalizeMatchKind(matchKind), hits)
}

func (m *MemStore) replaceChunkWatchlistHitsLocked(chunkID, matchKind string, hits []WatchlistHit) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	kept := m.watchlistHits[:0]
	for _, h := range m.watchlistHits {
		if h.ChunkID != chunkID {
			kept = append(kept, h)
			continue
		}
		if matchKind != "" && normalizeMatchKind(h.MatchKind) != matchKind {
			kept = append(kept, h)
		}
	}
	m.watchlistHits = kept
	now := time.Now().UTC()
	for _, h := range hits {
		cp := h
		cp.ID = m.nextHit
		m.nextHit++
		cp.ChunkID = chunkID
		if matchKind != "" {
			cp.MatchKind = matchKind
		} else {
			cp.MatchKind = normalizeMatchKind(cp.MatchKind)
		}
		cp.StartedAtUTC = cp.StartedAtUTC.UTC()
		cp.EndedAtUTC = cp.EndedAtUTC.UTC()
		if cp.CreatedAtUTC.IsZero() {
			cp.CreatedAtUTC = now
		}
		m.watchlistHits = append(m.watchlistHits, cp)
	}
	return nil
}

func (m *MemStore) ListWatchlistHits(_ context.Context, f WatchlistHitFilter) ([]WatchlistHit, error) {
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
	wantKind := ""
	if strings.TrimSpace(f.MatchKind) != "" {
		wantKind = normalizeMatchKind(f.MatchKind)
	}
	var out []WatchlistHit
	for _, h := range m.watchlistHits {
		if f.RuleID != "" && h.RuleID != f.RuleID {
			continue
		}
		if f.StationID != "" && h.StationID != f.StationID {
			continue
		}
		if wantKind != "" && normalizeMatchKind(h.MatchKind) != wantKind {
			continue
		}
		if f.FromUTC != nil && h.StartedAtUTC.Before(f.FromUTC.UTC()) {
			continue
		}
		if f.ToUTC != nil && !h.StartedAtUTC.Before(f.ToUTC.UTC()) {
			continue
		}
		if h.MatchKind == "" {
			h.MatchKind = "term"
		}
		out = append(out, h)
	}
	sort.Slice(out, func(i, j int) bool {
		if !out[i].StartedAtUTC.Equal(out[j].StartedAtUTC) {
			return out[i].StartedAtUTC.After(out[j].StartedAtUTC)
		}
		return out[i].ID > out[j].ID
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

func (m *MemStore) UpsertWorkerPresence(_ context.Context, w WorkerNode, completedDelta int64) error {
	workerID := strings.TrimSpace(w.WorkerID)
	if workerID == "" {
		return nil
	}
	m.mu.Lock()
	defer m.mu.Unlock()

	now := w.LastSeenAtUTC.UTC()
	if now.IsZero() {
		now = time.Now().UTC()
	}
	started := w.StartedAtUTC.UTC()
	if started.IsZero() {
		started = now
	}
	state := strings.TrimSpace(w.State)
	if state == "" {
		state = "idle"
	}
	if completedDelta < 0 {
		completedDelta = 0
	}

	existing, exists := m.workers[workerID]
	if !exists {
		initLoad := w.HostLoad
		if initLoad < 0 {
			initLoad = 0
		}
		curChunk := ""
		if state == "working" {
			curChunk = strings.TrimSpace(w.CurrentChunkID)
		}
		m.workers[workerID] = WorkerNode{
			WorkerID:        workerID,
			Backend:         strings.TrimSpace(w.Backend),
			ModelID:         strings.TrimSpace(w.ModelID),
			Device:          strings.TrimSpace(w.Device),
			State:           state,
			StateDetail:     strings.TrimSpace(w.StateDetail),
			CurrentChunkID:  curChunk,
			HostLoad:        initLoad,
			DrainOnly:       w.DrainOnly,
			ChunksCompleted: completedDelta,
			LastSpeedRT:     w.LastSpeedRT,
			StartedAtUTC:    started,
			LastSeenAtUTC:   now,
		}
		return nil
	}

	if b := strings.TrimSpace(w.Backend); b != "" {
		existing.Backend = b
		existing.DrainOnly = w.DrainOnly
	}
	if mdl := strings.TrimSpace(w.ModelID); mdl != "" {
		existing.ModelID = mdl
	}
	if dev := strings.TrimSpace(w.Device); dev != "" {
		existing.Device = dev
	}
	existing.State = state
	existing.StateDetail = strings.TrimSpace(w.StateDetail)
	if state == "working" {
		existing.CurrentChunkID = strings.TrimSpace(w.CurrentChunkID)
	} else {
		existing.CurrentChunkID = ""
	}
	if w.HostLoad >= 0 {
		existing.HostLoad = w.HostLoad
	}
	existing.ChunksCompleted += completedDelta
	if w.LastSpeedRT > 0 {
		existing.LastSpeedRT = w.LastSpeedRT
	}
	if state == "starting" {
		existing.StartedAtUTC = started
	}
	existing.LastSeenAtUTC = now
	m.workers[workerID] = existing
	return nil
}

func (m *MemStore) ListWorkers(_ context.Context) ([]WorkerNode, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()

	now := time.Now().UTC()
	out := make([]WorkerNode, 0, len(m.workers))
	for _, w := range m.workers {
		cp := w
		cp.Online = cp.State != "stopped" && now.Sub(cp.LastSeenAtUTC) <= WorkerOnlineTTL
		out = append(out, cp)
	}
	sort.Slice(out, func(i, j int) bool {
		if !out[i].LastSeenAtUTC.Equal(out[j].LastSeenAtUTC) {
			return out[i].LastSeenAtUTC.After(out[j].LastSeenAtUTC)
		}
		return out[i].WorkerID < out[j].WorkerID
	})
	return out, nil
}
