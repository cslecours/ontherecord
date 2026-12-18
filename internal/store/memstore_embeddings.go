package store

import (
	"context"
	"math"
	"sort"
	"strings"
	"time"
)

func cosineSimilarity(a, b []float32) float64 {
	if len(a) == 0 || len(a) != len(b) {
		return 0
	}
	var dot, normA, normB float64
	for i := range a {
		fa, fb := float64(a[i]), float64(b[i])
		dot += fa * fb
		normA += fa * fa
		normB += fb * fb
	}
	if normA == 0 || normB == 0 {
		return 0
	}
	sim := dot / (math.Sqrt(normA) * math.Sqrt(normB))
	if sim < 0 {
		return 0
	}
	if sim > 1 {
		return 1
	}
	return sim
}

func (m *MemStore) HasVectorSupport(_ context.Context) bool {
	return true
}

func (m *MemStore) ReplaceChunkWindows(_ context.Context, chunkID string, windows []TranscriptWindow) error {
	m.mu.Lock()
	defer m.mu.Unlock()

	kept := m.windows[:0]
	for _, w := range m.windows {
		if w.ChunkID != chunkID {
			kept = append(kept, w)
		}
	}
	m.windows = kept

	for _, w := range windows {
		if len(w.Embedding) == 0 {
			continue
		}
		cp := w
		cp.ID = m.nextWin
		m.nextWin++
		cp.ChunkID = chunkID
		if cp.EmbeddingDim <= 0 {
			cp.EmbeddingDim = len(cp.Embedding)
		}
		cp.Embedding = append([]float32(nil), w.Embedding...)
		m.windows = append(m.windows, cp)
	}
	return nil
}

func (m *MemStore) ListChunksNeedingEmbeddings(_ context.Context, model string, limit int) ([]AudioChunk, error) {
	if limit <= 0 || limit > 200 {
		limit = 20
	}
	m.mu.RLock()
	defer m.mu.RUnlock()

	hasSeg := make(map[string]bool)
	for _, s := range m.segments {
		hasSeg[s.ChunkID] = true
	}
	hasWin := make(map[string]bool)
	for _, w := range m.windows {
		if len(w.Embedding) > 0 && (model == "" || w.EmbeddingModel == model) {
			hasWin[w.ChunkID] = true
		}
	}

	var out []AudioChunk
	for _, rec := range m.chunks {
		if rec.chunk.TranscriptStatus != "done" || !hasSeg[rec.chunk.ID] || hasWin[rec.chunk.ID] {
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

func (m *MemStore) ClaimNextEmbedJob(_ context.Context, workerID, model string, lease time.Duration) (*AudioChunk, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if lease <= 0 {
		lease = 5 * time.Minute
	}
	now := time.Now().UTC()
	model = strings.TrimSpace(model)

	// Reclaim expired embed leases.
	for _, rec := range m.chunks {
		if rec.embedStatus == "processing" && rec.embedLeaseExpiresAt != nil && rec.embedLeaseExpiresAt.Before(now) {
			rec.embedStatus = "pending"
			rec.embedClaimedBy = ""
			rec.embedLeaseExpiresAt = nil
		}
	}

	hasSeg := make(map[string]bool)
	for _, s := range m.segments {
		hasSeg[s.ChunkID] = true
	}

	var best *memChunkRec
	for _, rec := range m.chunks {
		if rec.chunk.DeletedAtUTC != nil || rec.chunk.TranscriptStatus != "done" || !hasSeg[rec.chunk.ID] {
			continue
		}
		st := rec.embedStatus
		eligible := st == "" || st == "none" || st == "pending" || (st == "done" && model != "" && rec.embedModel != model)
		if !eligible {
			continue
		}
		if best == nil || rec.chunk.StartedAtUTC.After(best.chunk.StartedAtUTC) {
			best = rec
		}
	}
	if best == nil {
		return nil, nil
	}

	exp := now.Add(lease)
	best.embedStatus = "processing"
	best.embedClaimedBy = workerID
	best.embedLeaseExpiresAt = &exp
	best.embedAttempts++
	best.embedError = ""
	cp := best.chunk
	return &cp, nil
}

func (m *MemStore) CompleteEmbedJob(_ context.Context, chunkID, workerID, model string, windows []TranscriptWindow) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	rec, ok := m.chunks[chunkID]
	if !ok {
		return ErrNotFound
	}

	kept := m.windows[:0]
	for _, w := range m.windows {
		if w.ChunkID != chunkID {
			kept = append(kept, w)
		}
	}
	m.windows = kept

	for _, w := range windows {
		if len(w.Embedding) == 0 {
			continue
		}
		cp := w
		cp.ID = m.nextWin
		m.nextWin++
		cp.ChunkID = chunkID
		if cp.EmbeddingDim <= 0 {
			cp.EmbeddingDim = len(cp.Embedding)
		}
		cp.Embedding = append([]float32(nil), w.Embedding...)
		m.windows = append(m.windows, cp)
	}

	rec.embedStatus = "done"
	rec.embedClaimedBy = workerID
	rec.embedLeaseExpiresAt = nil
	rec.embedError = ""
	rec.embedModel = strings.TrimSpace(model)
	return nil
}

func (m *MemStore) FailEmbedJob(_ context.Context, chunkID, workerID, errMsg string, retryable bool) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	rec, ok := m.chunks[chunkID]
	if !ok {
		return ErrNotFound
	}
	status := "failed"
	if retryable && rec.embedAttempts < 3 {
		status = "pending"
	}
	rec.embedStatus = status
	if status == "pending" {
		rec.embedClaimedBy = ""
	} else {
		rec.embedClaimedBy = workerID
	}
	rec.embedLeaseExpiresAt = nil
	rec.embedError = strings.TrimSpace(errMsg)
	return nil
}

func (m *MemStore) RetryEmbedJob(_ context.Context, chunkID string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	rec, ok := m.chunks[chunkID]
	if !ok || rec.chunk.DeletedAtUTC != nil || rec.chunk.TranscriptStatus != "done" {
		return ErrNotFound
	}
	rec.embedStatus = "pending"
	rec.embedClaimedBy = ""
	rec.embedLeaseExpiresAt = nil
	rec.embedAttempts = 0
	rec.embedError = ""
	return nil
}

func (m *MemStore) RetryFailedEmbedJobs(_ context.Context) (int64, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	var n int64
	for _, rec := range m.chunks {
		if rec.chunk.DeletedAtUTC != nil || rec.chunk.TranscriptStatus != "done" || rec.embedStatus != "failed" {
			continue
		}
		rec.embedStatus = "pending"
		rec.embedClaimedBy = ""
		rec.embedLeaseExpiresAt = nil
		rec.embedAttempts = 0
		rec.embedError = ""
		n++
	}
	return n, nil
}

func (m *MemStore) EmbeddingStats(_ context.Context, model string) (EmbeddingStats, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()

	stats := EmbeddingStats{
		VectorReady: true,
		Model:       model,
	}
	hasSeg := make(map[string]bool)
	for _, s := range m.segments {
		hasSeg[s.ChunkID] = true
	}
	embeddedChunks := make(map[string]bool)
	for _, w := range m.windows {
		if len(w.Embedding) == 0 {
			continue
		}
		if model != "" && w.EmbeddingModel != model {
			continue
		}
		stats.TotalWindows++
		embeddedChunks[w.ChunkID] = true
	}
	stats.EmbeddedChunks = int64(len(embeddedChunks))
	for _, rec := range m.chunks {
		if rec.chunk.DeletedAtUTC != nil || rec.chunk.TranscriptStatus != "done" {
			continue
		}
		switch rec.embedStatus {
		case "processing":
			stats.ProcessingChunks++
		case "failed":
			stats.FailedChunks++
		default:
			if hasSeg[rec.chunk.ID] && !embeddedChunks[rec.chunk.ID] {
				stats.PendingChunks++
			}
		}
	}
	return stats, nil
}

func (m *MemStore) SearchSemanticWindows(_ context.Context, filter SemanticSearchFilter) ([]SemanticHit, error) {
	if len(filter.Embedding) == 0 {
		return nil, nil
	}
	limit := filter.Limit
	if limit <= 0 || limit > 200 {
		limit = 50
	}
	dim := len(filter.Embedding)

	m.mu.RLock()
	defer m.mu.RUnlock()

	var out []SemanticHit
	for _, w := range m.windows {
		if len(w.Embedding) != dim {
			continue
		}
		if filter.Model != "" && w.EmbeddingModel != filter.Model {
			continue
		}
		if filter.StationID != "" && w.StationID != filter.StationID {
			continue
		}
		if filter.ShowID != "" && w.ShowID != filter.ShowID {
			continue
		}
		if filter.SpeakerID != "" && !m.windowHasSpeakerLocked(w, filter.SpeakerID) {
			continue
		}
		if filter.FromUTC != nil && w.EndedAtUTC.Before(filter.FromUTC.UTC()) {
			continue
		}
		if filter.ToUTC != nil && !w.StartedAtUTC.Before(filter.ToUTC.UTC()) {
			continue
		}
		sim := cosineSimilarity(filter.Embedding, w.Embedding)
		if filter.MinSimilarity > 0 && sim < filter.MinSimilarity {
			continue
		}
		cp := w
		cp.Embedding = nil
		spkID, spkName := m.dominantWindowSpeakerLocked(w, filter.SpeakerID)
		out = append(out, SemanticHit{
			TranscriptWindow: cp,
			Similarity:       sim,
			SpeakerID:        spkID,
			SpeakerName:      spkName,
		})
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].Similarity != out[j].Similarity {
			return out[i].Similarity > out[j].Similarity
		}
		return out[i].StartedAtUTC.After(out[j].StartedAtUTC)
	})
	if len(out) > limit {
		out = out[:limit]
	}
	return out, nil
}

func (m *MemStore) FindRelatedWindows(_ context.Context, filter RelatedFilter) ([]SemanticHit, error) {
	if filter.StationID == "" || filter.AtUTC.IsZero() {
		return nil, nil
	}
	limit := filter.Limit
	if limit <= 0 || limit > 50 {
		limit = 8
	}
	excludeWithin := filter.ExcludeWithin
	if excludeWithin <= 0 {
		excludeWithin = 10 * time.Minute
	}
	atUTC := filter.AtUTC.UTC()

	m.mu.RLock()
	defer m.mu.RUnlock()

	var anchor *TranscriptWindow
	bestDist := 24 * time.Hour
	bestExact := false
	for i := range m.windows {
		w := &m.windows[i]
		if w.StationID != filter.StationID || len(w.Embedding) == 0 {
			continue
		}
		if filter.Model != "" && w.EmbeddingModel != filter.Model {
			continue
		}
		if w.StartedAtUTC.After(atUTC.Add(5*time.Minute)) || w.EndedAtUTC.Before(atUTC.Add(-5*time.Minute)) {
			continue
		}
		exact := !w.StartedAtUTC.After(atUTC) && !w.EndedAtUTC.Before(atUTC)
		d := w.StartedAtUTC.Sub(atUTC)
		if d < 0 {
			d = -d
		}
		if anchor == nil || (exact && !bestExact) || (exact == bestExact && d < bestDist) {
			anchor = w
			bestExact = exact
			bestDist = d
		}
	}
	if anchor == nil {
		return nil, nil
	}

	var out []SemanticHit
	for _, w := range m.windows {
		if w.ID == anchor.ID || len(w.Embedding) != len(anchor.Embedding) || w.EmbeddingModel != anchor.EmbeddingModel {
			continue
		}
		if filter.ExcludeSameStation && w.StationID == filter.StationID {
			continue
		}
		if !filter.ExcludeSameStation && w.StationID == filter.StationID {
			if !w.StartedAtUTC.Before(atUTC.Add(-excludeWithin)) && !w.StartedAtUTC.After(atUTC.Add(excludeWithin)) {
				continue
			}
		}
		sim := cosineSimilarity(anchor.Embedding, w.Embedding)
		if filter.MinSimilarity > 0 && sim < filter.MinSimilarity {
			continue
		}
		cp := w
		cp.Embedding = nil
		spkID, spkName := m.dominantWindowSpeakerLocked(w, "")
		out = append(out, SemanticHit{
			TranscriptWindow: cp,
			Similarity:       sim,
			SpeakerID:        spkID,
			SpeakerName:      spkName,
		})
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].Similarity != out[j].Similarity {
			return out[i].Similarity > out[j].Similarity
		}
		return out[i].StartedAtUTC.After(out[j].StartedAtUTC)
	})
	if len(out) > limit {
		out = out[:limit]
	}
	return out, nil
}

func (m *MemStore) ListEmbeddedWindows(_ context.Context, model string, fromUTC, toUTC time.Time, stationID string, limit int) ([]TranscriptWindow, error) {
	if limit <= 0 {
		limit = 8000
	} else if limit > 20000 {
		limit = 20000
	}
	wantModel := strings.TrimSpace(model)
	wantStation := strings.TrimSpace(stationID)
	from := fromUTC.UTC()
	to := toUTC.UTC()

	m.mu.RLock()
	defer m.mu.RUnlock()

	var out []TranscriptWindow
	for _, w := range m.windows {
		if len(w.Embedding) == 0 {
			continue
		}
		if wantModel != "" && w.EmbeddingModel != wantModel {
			continue
		}
		if wantStation != "" && w.StationID != wantStation {
			continue
		}
		if w.StartedAtUTC.Before(from) || !w.StartedAtUTC.Before(to) {
			continue
		}
		cp := w
		cp.Embedding = append([]float32(nil), w.Embedding...)
		out = append(out, cp)
	}
	sort.Slice(out, func(i, j int) bool {
		if !out[i].StartedAtUTC.Equal(out[j].StartedAtUTC) {
			return out[i].StartedAtUTC.Before(out[j].StartedAtUTC)
		}
		return out[i].ID < out[j].ID
	})
	return sampleUniformByStation(out, limit, func(w TranscriptWindow) string { return w.StationID }), nil
}

func segmentInWindow(w TranscriptWindow, s TranscriptSegment) bool {
	if s.ChunkID != w.ChunkID {
		return false
	}
	if w.FirstSegmentID > 0 && w.LastSegmentID >= w.FirstSegmentID {
		return s.ID >= w.FirstSegmentID && s.ID <= w.LastSegmentID
	}
	return s.StartedAtUTC.Before(w.EndedAtUTC) && s.EndedAtUTC.After(w.StartedAtUTC)
}

func (m *MemStore) windowHasSpeakerLocked(w TranscriptWindow, speakerID string) bool {
	for _, s := range m.segments {
		if s.SpeakerID != speakerID {
			continue
		}
		if segmentInWindow(w, s) {
			return true
		}
	}
	return false
}

func (m *MemStore) dominantWindowSpeakerLocked(w TranscriptWindow, filterSpeakerID string) (string, string) {
	durBySpeaker := make(map[string]float64)
	cntBySpeaker := make(map[string]int)
	for _, s := range m.segments {
		if s.SpeakerID == "" {
			continue
		}
		if filterSpeakerID != "" && s.SpeakerID != filterSpeakerID {
			continue
		}
		if !segmentInWindow(w, s) {
			continue
		}
		dur := s.EndedAtUTC.Sub(s.StartedAtUTC).Seconds()
		if dur < 0 {
			dur = 0
		}
		durBySpeaker[s.SpeakerID] += dur
		cntBySpeaker[s.SpeakerID]++
	}
	bestID := ""
	bestDur := -1.0
	bestCnt := -1
	for spkID, dur := range durBySpeaker {
		cnt := cntBySpeaker[spkID]
		if bestID == "" || dur > bestDur || (dur == bestDur && (cnt > bestCnt || (cnt == bestCnt && spkID < bestID))) {
			bestID = spkID
			bestDur = dur
			bestCnt = cnt
		}
	}
	if bestID == "" {
		return "", ""
	}
	if rec, ok := m.speakers[bestID]; ok {
		return bestID, FormatSpeakerLabel(rec.speaker.DisplayName, rec.speaker.SeqNum)
	}
	return bestID, ""
}
