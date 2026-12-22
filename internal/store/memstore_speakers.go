package store

import (
	"context"
	"fmt"
	"math"
	"sort"
	"strings"
	"time"

	"github.com/cslecours/ontherecord/internal/config"
)

type memSpeakerRec struct {
	speaker  Speaker
	centroid []float32
}

type memSpeakerEmbedding struct {
	id        int64
	speakerID string
	chunkID   string
	stationID string
	showID    string
	speechSec float64
	model     string
	dim       int
	embedding []float32
	createdAt time.Time
}

func (m *MemStore) enrichSegmentSpeakerLocked(seg TranscriptSegment) TranscriptSegment {
	if seg.SpeakerID != "" {
		if sp, ok := m.speakers[seg.SpeakerID]; ok {
			seg.SpeakerName = FormatSpeakerLabel(sp.speaker.DisplayName, sp.speaker.SeqNum)
		}
	}
	return seg
}

func (m *MemStore) chunkHasSegmentsLocked(chunkID string) bool {
	for _, seg := range m.segments {
		if seg.ChunkID == chunkID {
			return true
		}
	}
	return false
}

func (m *MemStore) MarkChunkSpeakerPending(_ context.Context, chunkID string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	rec, ok := m.chunks[chunkID]
	if !ok || rec.chunk.DeletedAtUTC != nil || rec.chunk.TranscriptStatus != "done" {
		return nil
	}
	rec.speakerStatus = "pending"
	rec.speakerClaimedBy = ""
	rec.speakerLeaseExpiresAt = nil
	rec.speakerAttempts = 0
	rec.speakerError = ""
	return nil
}

func (m *MemStore) QueueSpeakerBackfill(_ context.Context, stationID string) (int64, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	stationID = strings.TrimSpace(stationID)
	var count int64
	for _, rec := range m.chunks {
		if rec.chunk.DeletedAtUTC != nil || rec.chunk.TranscriptStatus != "done" {
			continue
		}
		if stationID != "" && rec.chunk.StationID != stationID {
			continue
		}
		if rec.speakerStatus != "" && rec.speakerStatus != "none" && rec.speakerStatus != "failed" {
			continue
		}
		if !m.chunkHasSegmentsLocked(rec.chunk.ID) {
			continue
		}
		rec.speakerStatus = "pending"
		rec.speakerClaimedBy = ""
		rec.speakerLeaseExpiresAt = nil
		rec.speakerAttempts = 0
		rec.speakerError = ""
		count++
	}
	return count, nil
}

func (m *MemStore) ClaimNextSpeakerJob(_ context.Context, workerID string, lease time.Duration) (*ClaimedSpeakerJob, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if lease <= 0 {
		lease = 20 * time.Minute
	}
	now := time.Now().UTC()

	// Reclaim expired leases.
	for _, rec := range m.chunks {
		if rec.speakerStatus == "processing" && rec.speakerLeaseExpiresAt != nil && rec.speakerLeaseExpiresAt.Before(now) {
			rec.speakerStatus = "pending"
			rec.speakerClaimedBy = ""
			rec.speakerLeaseExpiresAt = nil
		}
	}

	var best *memChunkRec
	for _, rec := range m.chunks {
		if rec.chunk.DeletedAtUTC != nil || rec.chunk.TranscriptStatus != "done" || rec.speakerStatus != "pending" {
			continue
		}
		if !m.chunkHasSegmentsLocked(rec.chunk.ID) {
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
	best.speakerStatus = "processing"
	best.speakerClaimedBy = workerID
	best.speakerLeaseExpiresAt = &exp
	best.speakerAttempts++
	best.speakerError = ""

	var rawSegs []TranscriptSegment
	for _, seg := range m.segments {
		if seg.ChunkID == best.chunk.ID {
			rawSegs = append(rawSegs, seg)
		}
	}
	sort.Slice(rawSegs, func(i, j int) bool {
		if !rawSegs[i].StartedAtUTC.Equal(rawSegs[j].StartedAtUTC) {
			return rawSegs[i].StartedAtUTC.Before(rawSegs[j].StartedAtUTC)
		}
		return rawSegs[i].ID < rawSegs[j].ID
	})

	jobSegs := make([]SpeakerJobSegment, 0, len(rawSegs))
	for _, s := range rawSegs {
		startSec := s.StartedAtUTC.Sub(best.chunk.StartedAtUTC).Seconds()
		endSec := s.EndedAtUTC.Sub(best.chunk.StartedAtUTC).Seconds()
		if startSec < 0 {
			startSec = 0
		}
		if endSec < startSec {
			endSec = startSec
		}
		jobSegs = append(jobSegs, SpeakerJobSegment{
			ID:       s.ID,
			StartSec: math.Round(startSec*100) / 100,
			EndSec:   math.Round(endSec*100) / 100,
		})
	}
	return &ClaimedSpeakerJob{Chunk: best.chunk, Segments: jobSegs}, nil
}

func (m *MemStore) FailSpeakerJob(_ context.Context, chunkID, workerID, errMsg string, retryable bool) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	rec, ok := m.chunks[chunkID]
	if !ok {
		return ErrNotFound
	}
	if rec.speakerStatus != "processing" {
		return nil
	}
	workerID = strings.TrimSpace(workerID)
	if workerID != "" && rec.speakerClaimedBy != "" && rec.speakerClaimedBy != workerID {
		return nil
	}
	status := "failed"
	if retryable && rec.speakerAttempts < 3 {
		status = "pending"
	}
	rec.speakerStatus = status
	if status == "pending" {
		rec.speakerClaimedBy = ""
	} else {
		rec.speakerClaimedBy = workerID
	}
	rec.speakerLeaseExpiresAt = nil
	rec.speakerError = strings.TrimSpace(errMsg)
	return nil
}

func (m *MemStore) recomputeSpeakerCentroidLocked(speakerID string) {
	spRec, ok := m.speakers[speakerID]
	if !ok {
		return
	}
	var vecs [][]float32
	var weights []float64
	var totalSpeech float64
	count := 0
	for i := len(m.speakerEmbeddings) - 1; i >= 0; i-- {
		emb := m.speakerEmbeddings[i]
		if emb.speakerID != speakerID {
			continue
		}
		count++
		totalSpeech += emb.speechSec
		if len(vecs) < 50 && len(emb.embedding) > 0 {
			vecs = append(vecs, emb.embedding)
			w := emb.speechSec
			if w <= 0 {
				w = 1
			}
			weights = append(weights, w)
		}
	}
	spRec.speaker.SampleCount = count
	spRec.speaker.TotalSpeechSec = totalSpeech
	if c := weightedAverageEmbeddings(vecs, weights); len(c) > 0 {
		spRec.centroid = c
		spRec.speaker.EmbeddingDim = len(c)
	}
}

func (m *MemStore) SaveChunkSpeakers(
	_ context.Context,
	chunkID, workerID, model string,
	speakers []LocalSpeakerInput,
	assignments []SegmentSpeakerAssignment,
	cfg config.SpeakersConfig,
) (int, error) {
	m.mu.Lock()
	defer m.mu.Unlock()

	rec, ok := m.chunks[chunkID]
	if !ok {
		return 0, ErrNotFound
	}
	chunk := rec.chunk

	threshold := cfg.AutoMatchThreshold
	if threshold <= 0 {
		threshold = 0.66
	}
	showBoost := cfg.ShowBoost
	if showBoost < 0 {
		showBoost = 0
	}
	adjacentBoost := cfg.AdjacentChunkBoost
	if adjacentBoost < 0 {
		adjacentBoost = 0
	}
	minEnroll := cfg.MinEnrollSpeechSec
	if minEnroll <= 0 {
		minEnroll = 8.0
	}
	model = strings.TrimSpace(model)
	if model == "" {
		model = "wespeaker_en_voxceleb_resnet34_LM"
	}

	touched := make(map[string]struct{})
	keptEmbs := m.speakerEmbeddings[:0]
	for _, emb := range m.speakerEmbeddings {
		if emb.chunkID == chunkID {
			touched[emb.speakerID] = struct{}{}
			continue
		}
		keptEmbs = append(keptEmbs, emb)
	}
	m.speakerEmbeddings = keptEmbs

	for i := range m.segments {
		if m.segments[i].ChunkID == chunkID {
			m.segments[i].SpeakerID = ""
			m.segments[i].SpeakerName = ""
			m.segments[i].SpeakerConfidence = 0
		}
	}

	// Fetch speakers active in immediately adjacent chunks on the same station (±5 min around boundaries).
	adjacentSpeakers := make(map[string]struct{})
	if adjacentBoost > 0 && chunk.StationID != "" {
		adjStart := chunk.StartedAtUTC.UTC().Add(-5 * time.Minute)
		adjEnd := chunk.EndedAtUTC.UTC().Add(5 * time.Minute)
		adjChunkIDs := make(map[string]struct{})
		for cid, other := range m.chunks {
			if cid == chunkID || other.chunk.DeletedAtUTC != nil || other.chunk.StationID != chunk.StationID {
				continue
			}
			if !other.chunk.EndedAtUTC.Before(adjStart) && !other.chunk.StartedAtUTC.After(adjEnd) {
				adjChunkIDs[cid] = struct{}{}
			}
		}
		if len(adjChunkIDs) > 0 {
			for _, emb := range m.speakerEmbeddings {
				if emb.model != model {
					continue
				}
				if _, ok := adjChunkIDs[emb.chunkID]; ok {
					adjacentSpeakers[emb.speakerID] = struct{}{}
				}
			}
		}
	}

	type resolvedLocal struct {
		speakerID  string
		confidence float64
	}
	resolved := make(map[string]resolvedLocal, len(speakers))
	usedSpeakers := make(map[string]struct{})
	now := time.Now().UTC()

	for _, ls := range speakers {
		localID := strings.TrimSpace(ls.LocalID)
		if localID == "" {
			continue
		}
		normVec := normalizeEmbedding(ls.Embedding)
		if len(normVec) == 0 {
			continue
		}

		type candInfo struct {
			maxSim   float64
			sameShow bool
		}
		cands := make(map[string]*candInfo)
		for _, emb := range m.speakerEmbeddings {
			if emb.model != model || emb.dim != len(normVec) {
				continue
			}
			sim := cosineSimilarity(normVec, emb.embedding)
			ci, exists := cands[emb.speakerID]
			if !exists {
				ci = &candInfo{maxSim: sim}
				cands[emb.speakerID] = ci
			} else if sim > ci.maxSim {
				ci.maxSim = sim
			}
			if chunk.ShowID != "" && emb.showID == chunk.ShowID {
				ci.sameShow = true
			}
		}
		for sid, spRec := range m.speakers {
			if spRec.speaker.EmbeddingModel != model || len(spRec.centroid) != len(normVec) {
				continue
			}
			sim := cosineSimilarity(normVec, spRec.centroid)
			ci, exists := cands[sid]
			if !exists {
				ci = &candInfo{maxSim: sim}
				cands[sid] = ci
			} else if sim > ci.maxSim {
				ci.maxSim = sim
			}
		}

		bestID := ""
		bestScore := 0.0
		for sid, ci := range cands {
			_, alreadyUsed := usedSpeakers[sid]
			bonus := 0.0
			if !alreadyUsed {
				if ci.sameShow && chunk.ShowID != "" && showBoost > bonus {
					bonus = showBoost
				}
				if _, isAdj := adjacentSpeakers[sid]; isAdj && adjacentBoost > bonus {
					bonus = adjacentBoost
				}
			}
			score := math.Min(1.0, ci.maxSim+bonus)
			if score > bestScore {
				bestScore = score
				bestID = sid
			}
		}

		var matchedID string
		var confidence float64
		if bestID != "" && bestScore >= threshold {
			matchedID = bestID
			confidence = math.Round(bestScore*1000) / 1000
			spRec := m.speakers[matchedID]
			if chunk.StartedAtUTC.Before(spRec.speaker.FirstSeenAtUTC) {
				spRec.speaker.FirstSeenAtUTC = chunk.StartedAtUTC.UTC()
			}
			if chunk.EndedAtUTC.After(spRec.speaker.LastSeenAtUTC) {
				spRec.speaker.LastSeenAtUTC = chunk.EndedAtUTC.UTC()
			}
		} else if ls.SpeechSec >= minEnroll {
			matchedID = newSpeakerID()
			confidence = 1.0
			seq := m.nextSpeakerSeq
			m.nextSpeakerSeq++
			m.speakers[matchedID] = &memSpeakerRec{
				speaker: Speaker{
					ID:             matchedID,
					SeqNum:         seq,
					Label:          FormatSpeakerLabel("", seq),
					EmbeddingModel: model,
					EmbeddingDim:   len(normVec),
					FirstSeenAtUTC: chunk.StartedAtUTC.UTC(),
					LastSeenAtUTC:  chunk.EndedAtUTC.UTC(),
				},
				centroid: normVec,
			}
		} else {
			continue
		}

		m.speakerEmbeddings = append(m.speakerEmbeddings, memSpeakerEmbedding{
			id:        m.nextSpeakerEmbID,
			speakerID: matchedID,
			chunkID:   chunkID,
			stationID: chunk.StationID,
			showID:    chunk.ShowID,
			speechSec: ls.SpeechSec,
			model:     model,
			dim:       len(normVec),
			embedding: normVec,
			createdAt: now,
		})
		m.nextSpeakerEmbID++

		usedSpeakers[matchedID] = struct{}{}
		touched[matchedID] = struct{}{}
		resolved[localID] = resolvedLocal{speakerID: matchedID, confidence: confidence}
	}

	for sid := range touched {
		m.recomputeSpeakerCentroidLocked(sid)
	}

	assignBySeg := make(map[int64]resolvedLocal, len(assignments))
	for _, a := range assignments {
		if r, ok := resolved[strings.TrimSpace(a.LocalSpeaker)]; ok {
			assignBySeg[a.SegmentID] = r
		}
	}
	assigned := 0
	for i := range m.segments {
		if m.segments[i].ChunkID != chunkID {
			continue
		}
		if r, ok := assignBySeg[m.segments[i].ID]; ok {
			m.segments[i].SpeakerID = r.speakerID
			m.segments[i].SpeakerConfidence = r.confidence
			assigned++
		}
	}

	rec.speakerStatus = "done"
	rec.speakerClaimedBy = workerID
	rec.speakerLeaseExpiresAt = nil
	rec.speakerError = ""
	return assigned, nil
}

func (m *MemStore) hydrateSpeakerLocked(spRec *memSpeakerRec) Speaker {
	sp := spRec.speaker
	sp.Label = FormatSpeakerLabel(sp.DisplayName, sp.SeqNum)
	chunkSet := make(map[string]struct{})
	stationSet := make(map[string]struct{})
	for _, emb := range m.speakerEmbeddings {
		if emb.speakerID != sp.ID {
			continue
		}
		chunkSet[emb.chunkID] = struct{}{}
		if emb.stationID != "" {
			stationSet[emb.stationID] = struct{}{}
		}
	}
	sp.ChunkCount = len(chunkSet)
	for st := range stationSet {
		sp.Stations = append(sp.Stations, st)
	}
	sort.Strings(sp.Stations)

	showCounts := make(map[string]int)
	for _, seg := range m.segments {
		if seg.SpeakerID == sp.ID && seg.ShowName != "" {
			showCounts[seg.ShowName]++
		}
	}
	type sc struct {
		name  string
		count int
	}
	var shows []sc
	for name, cnt := range showCounts {
		shows = append(shows, sc{name: name, count: cnt})
	}
	sort.Slice(shows, func(i, j int) bool {
		if shows[i].count != shows[j].count {
			return shows[i].count > shows[j].count
		}
		return shows[i].name < shows[j].name
	})
	for i := 0; i < len(shows) && i < 3; i++ {
		sp.TopShows = append(sp.TopShows, shows[i].name)
	}
	return sp
}

func (m *MemStore) ListSpeakers(_ context.Context, f SpeakerFilter) ([]Speaker, int, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()

	limit := f.Limit
	if limit <= 0 {
		limit = 50
	} else if limit > 500 {
		limit = 500
	}
	offset := f.Offset
	if offset < 0 {
		offset = 0
	}
	q := foldAccentsLower(strings.TrimSpace(f.Query))
	named := strings.ToLower(strings.TrimSpace(f.Named))
	stFilter := strings.TrimSpace(f.StationID)
	shFilter := strings.TrimSpace(f.ShowID)

	var all []Speaker
	for _, spRec := range m.speakers {
		sp := m.hydrateSpeakerLocked(spRec)
		if named == "named" && sp.DisplayName == "" {
			continue
		}
		if named == "unnamed" && sp.DisplayName != "" {
			continue
		}
		if q != "" && !strings.Contains(foldAccentsLower(sp.Label), q) {
			continue
		}
		if stFilter != "" {
			found := false
			for _, emb := range m.speakerEmbeddings {
				if emb.speakerID == sp.ID && emb.stationID == stFilter {
					found = true
					break
				}
			}
			if !found {
				continue
			}
		}
		if shFilter != "" {
			found := false
			for _, emb := range m.speakerEmbeddings {
				if emb.speakerID == sp.ID && emb.showID == shFilter {
					found = true
					break
				}
			}
			if !found {
				continue
			}
		}
		if f.MinSpeechSec > 0 && sp.TotalSpeechSec < f.MinSpeechSec {
			continue
		}
		all = append(all, sp)
	}

	switch strings.ToLower(strings.TrimSpace(f.Sort)) {
	case "speech":
		sort.Slice(all, func(i, j int) bool {
			if all[i].TotalSpeechSec != all[j].TotalSpeechSec {
				return all[i].TotalSpeechSec > all[j].TotalSpeechSec
			}
			return all[i].LastSeenAtUTC.After(all[j].LastSeenAtUTC)
		})
	case "name":
		sort.Slice(all, func(i, j int) bool {
			ai := all[i].DisplayName == ""
			aj := all[j].DisplayName == ""
			if ai != aj {
				return !ai
			}
			if ai {
				return all[i].SeqNum < all[j].SeqNum
			}
			return foldAccentsLower(all[i].DisplayName) < foldAccentsLower(all[j].DisplayName)
		})
	default:
		sort.Slice(all, func(i, j int) bool {
			if !all[i].LastSeenAtUTC.Equal(all[j].LastSeenAtUTC) {
				return all[i].LastSeenAtUTC.After(all[j].LastSeenAtUTC)
			}
			return all[i].SeqNum > all[j].SeqNum
		})
	}

	total := len(all)
	if offset >= total {
		return []Speaker{}, total, nil
	}
	end := offset + limit
	if end > total {
		end = total
	}
	return all[offset:end], total, nil
}

func (m *MemStore) GetSpeaker(_ context.Context, id string) (SpeakerDetail, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()
	spRec, ok := m.speakers[id]
	if !ok {
		return SpeakerDetail{}, ErrNotFound
	}
	sp := m.hydrateSpeakerLocked(spRec)
	detail := SpeakerDetail{
		Speaker:        sp,
		Similar:        make([]SimilarSpeaker, 0),
		RecentSegments: make([]TranscriptSegment, 0),
		ShowBreakdown:  make([]SpeakerShowStat, 0),
	}

	if len(spRec.centroid) > 0 {
		for otherID, otherRec := range m.speakers {
			if otherID == id || len(otherRec.centroid) != len(spRec.centroid) || otherRec.speaker.EmbeddingModel != spRec.speaker.EmbeddingModel {
				continue
			}
			sim := cosineSimilarity(spRec.centroid, otherRec.centroid)
			if sim >= 0.40 {
				detail.Similar = append(detail.Similar, SimilarSpeaker{
					Speaker:    m.hydrateSpeakerLocked(otherRec),
					Similarity: math.Round(sim*1000) / 1000,
				})
			}
		}
		sort.Slice(detail.Similar, func(i, j int) bool {
			return detail.Similar[i].Similarity > detail.Similar[j].Similarity
		})
		if len(detail.Similar) > 8 {
			detail.Similar = detail.Similar[:8]
		}
	}

	type showAgg struct {
		stat SpeakerShowStat
	}
	showMap := make(map[string]*showAgg)
	for _, seg := range m.segments {
		if seg.SpeakerID == id {
			detail.RecentSegments = append(detail.RecentSegments, m.enrichSegmentSpeakerLocked(seg))
			key := seg.StationID + "|" + seg.ShowID + "|" + seg.ShowName
			a, ok := showMap[key]
			if !ok {
				a = &showAgg{
					stat: SpeakerShowStat{
						StationID: seg.StationID,
						ShowID:    seg.ShowID,
						ShowName:  seg.ShowName,
					},
				}
				showMap[key] = a
			}
			dur := seg.EndedAtUTC.Sub(seg.StartedAtUTC).Seconds()
			if dur > 0 {
				a.stat.SpeechSec += dur
			}
			a.stat.SegmentCount++
		}
	}
	for _, a := range showMap {
		a.stat.SpeechSec = math.Round(a.stat.SpeechSec*10) / 10
		detail.ShowBreakdown = append(detail.ShowBreakdown, a.stat)
	}
	sort.Slice(detail.ShowBreakdown, func(i, j int) bool {
		if detail.ShowBreakdown[i].SpeechSec != detail.ShowBreakdown[j].SpeechSec {
			return detail.ShowBreakdown[i].SpeechSec > detail.ShowBreakdown[j].SpeechSec
		}
		return detail.ShowBreakdown[i].SegmentCount > detail.ShowBreakdown[j].SegmentCount
	})
	if len(detail.ShowBreakdown) > 10 {
		detail.ShowBreakdown = detail.ShowBreakdown[:10]
	}

	sort.Slice(detail.RecentSegments, func(i, j int) bool {
		return detail.RecentSegments[i].StartedAtUTC.After(detail.RecentSegments[j].StartedAtUTC)
	})
	if len(detail.RecentSegments) > 15 {
		detail.RecentSegments = detail.RecentSegments[:15]
	}

	if entityNorms := ResolveSpeakerEntityNorms(sp, m.aliases); len(entityNorms) > 0 {
		normSet := make(map[string]struct{}, len(entityNorms))
		for _, n := range entityNorms {
			normSet[n] = struct{}{}
		}
		cutoff30d := time.Now().UTC().AddDate(0, 0, -30)
		ms := &SpeakerMentionSummary{
			EntityNorm:     entityNorms[0],
			EntityText:     sp.DisplayName,
			RecentMentions: make([]TranscriptEntity, 0),
		}
		matched := make([]TranscriptEntity, 0)
		for _, e := range m.entities {
			if e.EntityType != "PERSON" {
				continue
			}
			if _, ok := normSet[e.EntityNorm]; !ok {
				continue
			}
			ms.TotalMentions++
			if !e.StartedAtUTC.Before(cutoff30d) {
				ms.Mentions30d++
			}
			matched = append(matched, e)
		}
		sort.Slice(matched, func(i, j int) bool {
			if !matched[i].StartedAtUTC.Equal(matched[j].StartedAtUTC) {
				return matched[i].StartedAtUTC.After(matched[j].StartedAtUTC)
			}
			return matched[i].ID > matched[j].ID
		})
		if len(matched) > 0 && matched[0].EntityText != "" {
			ms.EntityText = matched[0].EntityText
		}
		if len(matched) > 12 {
			matched = matched[:12]
		}
		ms.RecentMentions = matched
		detail.Mentions = ms
	}

	return detail, nil
}

func (m *MemStore) UpdateSpeaker(_ context.Context, id, displayName, notes string, verified *bool, linkedEntityNorm *string) (Speaker, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	spRec, ok := m.speakers[id]
	if !ok {
		return Speaker{}, ErrNotFound
	}
	spRec.speaker.DisplayName = strings.TrimSpace(displayName)
	spRec.speaker.Notes = strings.TrimSpace(notes)
	if linkedEntityNorm != nil {
		spRec.speaker.LinkedEntityNorm = NormalizeEntityLink(*linkedEntityNorm)
	}
	if verified != nil {
		spRec.speaker.Verified = *verified
	} else {
		spRec.speaker.Verified = spRec.speaker.DisplayName != ""
	}
	label := FormatSpeakerLabel(spRec.speaker.DisplayName, spRec.speaker.SeqNum)
	for i := range m.watchlistHits {
		if m.watchlistHits[i].MatchKind == "speaker" && m.watchlistHits[i].SpeakerID == id {
			m.watchlistHits[i].MatchedTerm = label
		}
	}
	return m.hydrateSpeakerLocked(spRec), nil
}

func (m *MemStore) MergeSpeakers(_ context.Context, sourceID, targetID string) (Speaker, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	sourceID = strings.TrimSpace(sourceID)
	targetID = strings.TrimSpace(targetID)
	if sourceID == "" || targetID == "" || sourceID == targetID {
		return Speaker{}, fmt.Errorf("source_id and target_id must be distinct non-empty speaker IDs")
	}
	src, ok := m.speakers[sourceID]
	if !ok {
		return Speaker{}, ErrNotFound
	}
	dst, ok := m.speakers[targetID]
	if !ok {
		return Speaker{}, ErrNotFound
	}

	for i := range m.segments {
		if m.segments[i].SpeakerID == sourceID {
			m.segments[i].SpeakerID = targetID
		}
	}
	for i := range m.speakerEmbeddings {
		if m.speakerEmbeddings[i].speakerID == sourceID {
			m.speakerEmbeddings[i].speakerID = targetID
		}
	}
	if src.speaker.FirstSeenAtUTC.Before(dst.speaker.FirstSeenAtUTC) {
		dst.speaker.FirstSeenAtUTC = src.speaker.FirstSeenAtUTC
	}
	if src.speaker.LastSeenAtUTC.After(dst.speaker.LastSeenAtUTC) {
		dst.speaker.LastSeenAtUTC = src.speaker.LastSeenAtUTC
	}
	dst.speaker.Notes = mergeSpeakerNotes(dst.speaker.Notes, src.speaker.Notes)
	if strings.TrimSpace(dst.speaker.LinkedEntityNorm) == "" && strings.TrimSpace(src.speaker.LinkedEntityNorm) != "" {
		dst.speaker.LinkedEntityNorm = src.speaker.LinkedEntityNorm
	}
	dstLabel := FormatSpeakerLabel(dst.speaker.DisplayName, dst.speaker.SeqNum)
	for i := range m.watchlistRules {
		if nextIDs, changed := rewriteSpeakerIDsOnMerge(m.watchlistRules[i].SpeakerIDs, sourceID, targetID); changed {
			m.watchlistRules[i].SpeakerIDs = nextIDs
		}
	}
	for i := range m.watchlistHits {
		if m.watchlistHits[i].SpeakerID == sourceID {
			m.watchlistHits[i].SpeakerID = targetID
			if m.watchlistHits[i].MatchKind == "speaker" && dstLabel != "" {
				m.watchlistHits[i].MatchedTerm = dstLabel
			}
		}
	}
	delete(m.speakers, sourceID)
	m.recomputeSpeakerCentroidLocked(targetID)
	return m.hydrateSpeakerLocked(dst), nil
}

func (m *MemStore) DeleteSpeaker(_ context.Context, id string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	if _, ok := m.speakers[id]; !ok {
		return ErrNotFound
	}
	m.deleteSpeakerLocked(id)
	return nil
}

func (m *MemStore) DeleteSpeakers(_ context.Context, ids []string) (int64, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	cleaned := cleanSpeakerIDs(ids)
	var deleted int64
	for _, id := range cleaned {
		if _, ok := m.speakers[id]; !ok {
			continue
		}
		m.deleteSpeakerLocked(id)
		deleted++
	}
	return deleted, nil
}

func (m *MemStore) deleteSpeakerLocked(id string) {
	delete(m.speakers, id)
	kept := m.speakerEmbeddings[:0]
	for _, emb := range m.speakerEmbeddings {
		if emb.speakerID != id {
			kept = append(kept, emb)
		}
	}
	m.speakerEmbeddings = kept
	for i := range m.segments {
		if m.segments[i].SpeakerID == id {
			m.segments[i].SpeakerID = ""
			m.segments[i].SpeakerName = ""
			m.segments[i].SpeakerConfidence = 0
		}
	}
	drop := map[string]struct{}{id: {}}
	for i := range m.watchlistRules {
		if nextIDs, changed := removeSpeakerIDs(m.watchlistRules[i].SpeakerIDs, drop); changed {
			m.watchlistRules[i].SpeakerIDs = nextIDs
		}
	}
	for i := range m.watchlistHits {
		if m.watchlistHits[i].SpeakerID == id {
			m.watchlistHits[i].SpeakerID = ""
		}
	}
}

func (m *MemStore) ListSpeakerDuplicates(_ context.Context, minSimilarity float64, limit int) ([]SpeakerDuplicatePair, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()
	minSimilarity, limit = normalizeDuplicateParams(minSimilarity, limit)

	ids := make([]string, 0, len(m.speakers))
	for id := range m.speakers {
		ids = append(ids, id)
	}
	sort.Strings(ids)

	pairs := make([]SpeakerDuplicatePair, 0)
	for i := 0; i < len(ids); i++ {
		aRec := m.speakers[ids[i]]
		if len(aRec.centroid) == 0 {
			continue
		}
		for j := i + 1; j < len(ids); j++ {
			bRec := m.speakers[ids[j]]
			if len(bRec.centroid) != len(aRec.centroid) || bRec.speaker.EmbeddingModel != aRec.speaker.EmbeddingModel {
				continue
			}
			sim := cosineSimilarity(aRec.centroid, bRec.centroid)
			if sim >= minSimilarity {
				pairs = append(pairs, SpeakerDuplicatePair{
					SpeakerA:   m.hydrateSpeakerLocked(aRec),
					SpeakerB:   m.hydrateSpeakerLocked(bRec),
					Similarity: math.Round(sim*1000) / 1000,
				})
			}
		}
	}
	sort.Slice(pairs, func(i, j int) bool {
		return pairs[i].Similarity > pairs[j].Similarity
	})
	if len(pairs) > limit {
		pairs = pairs[:limit]
	}
	return pairs, nil
}

func (m *MemStore) ConsolidateSpeakers(_ context.Context, opts ConsolidateSpeakersOptions) (ConsolidateSpeakersResult, error) {
	started := time.Now()
	minSim, mergeDupes, pruneBelow, _ := normalizeConsolidateOptions(opts)

	m.mu.Lock()
	defer m.mu.Unlock()

	nodes := make([]consolidationNode, 0, len(m.speakers))
	for _, spRec := range m.speakers {
		sp := spRec.speaker
		nodes = append(nodes, consolidationNode{
			id:               sp.ID,
			seqNum:           sp.SeqNum,
			displayName:      sp.DisplayName,
			notes:            sp.Notes,
			linkedEntityNorm: sp.LinkedEntityNorm,
			verified:         sp.Verified,
			model:            sp.EmbeddingModel,
			dim:              len(spRec.centroid),
			sampleCount:      sp.SampleCount,
			totalSpeechSec:   sp.TotalSpeechSec,
			firstSeenAtUTC:   sp.FirstSeenAtUTC,
			lastSeenAtUTC:    sp.LastSeenAtUTC,
			centroid:         spRec.centroid,
		})
	}

	plan := planSpeakerConsolidation(nodes, opts)
	totalBefore := len(nodes)
	totalAfter := totalBefore - len(plan.merges) - len(plan.pruneIDs)
	if totalAfter < 0 {
		totalAfter = 0
	}

	res := ConsolidateSpeakersResult{
		DryRun:              opts.DryRun,
		MinSimilarity:       minSim,
		MergeDuplicates:     mergeDupes,
		PruneBelowSpeechSec: pruneBelow,
		TotalSpeakersBefore: totalBefore,
		TotalSpeakersAfter:  totalAfter,
		ClustersMerged:      plan.clustersMerged,
		SpeakersMerged:      len(plan.merges),
		SpeakersPruned:      len(plan.pruneIDs),
		PreviewClusters:     plan.previewClusters,
	}

	if opts.DryRun || (len(plan.merges) == 0 && len(plan.pruneIDs) == 0) {
		res.DurationMs = time.Since(started).Milliseconds()
		return res, nil
	}

	if len(plan.merges) > 0 {
		srcToDst := make(map[string]consolidationMerge, len(plan.merges))
		for _, mg := range plan.merges {
			srcToDst[mg.sourceID] = mg
		}

		for i := range m.segments {
			if mg, ok := srcToDst[m.segments[i].SpeakerID]; ok {
				m.segments[i].SpeakerID = mg.targetID
				res.SegmentsReassigned++
			}
		}
		for i := range m.speakerEmbeddings {
			if mg, ok := srcToDst[m.speakerEmbeddings[i].speakerID]; ok {
				m.speakerEmbeddings[i].speakerID = mg.targetID
			}
		}
		for i := range m.watchlistRules {
			ids := m.watchlistRules[i].SpeakerIDs
			if len(ids) == 0 {
				continue
			}
			changed := false
			replaced := make([]string, 0, len(ids))
			for _, id := range ids {
				if mg, ok := srcToDst[strings.TrimSpace(id)]; ok {
					replaced = append(replaced, mg.targetID)
					changed = true
				} else if strings.TrimSpace(id) != "" {
					replaced = append(replaced, strings.TrimSpace(id))
				}
			}
			if changed {
				m.watchlistRules[i].SpeakerIDs = cleanSpeakerIDs(replaced)
			}
		}
		for i := range m.watchlistHits {
			if mg, ok := srcToDst[m.watchlistHits[i].SpeakerID]; ok {
				m.watchlistHits[i].SpeakerID = mg.targetID
				if m.watchlistHits[i].MatchKind == "speaker" && mg.targetLabel != "" {
					m.watchlistHits[i].MatchedTerm = mg.targetLabel
				}
			}
		}
		for _, upd := range plan.targetUpdates {
			dst, ok := m.speakers[upd.id]
			if !ok {
				continue
			}
			if upd.firstSeenAtUTC.Before(dst.speaker.FirstSeenAtUTC) {
				dst.speaker.FirstSeenAtUTC = upd.firstSeenAtUTC
			}
			if upd.lastSeenAtUTC.After(dst.speaker.LastSeenAtUTC) {
				dst.speaker.LastSeenAtUTC = upd.lastSeenAtUTC
			}
			dst.speaker.Notes = upd.notes
			dst.speaker.LinkedEntityNorm = upd.linkedEntityNorm
		}
		for _, mg := range plan.merges {
			delete(m.speakers, mg.sourceID)
		}
		for _, upd := range plan.targetUpdates {
			m.recomputeSpeakerCentroidLocked(upd.id)
		}
	}

	for _, id := range plan.pruneIDs {
		if _, ok := m.speakers[id]; ok {
			m.deleteSpeakerLocked(id)
		}
	}

	res.DurationMs = time.Since(started).Milliseconds()
	return res, nil
}

func (m *MemStore) ReassignSegmentsSpeaker(_ context.Context, segmentIDs []int64, speakerID string) ([]string, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	speakerID = strings.TrimSpace(speakerID)
	if speakerID != "" {
		if _, ok := m.speakers[speakerID]; !ok {
			return nil, ErrNotFound
		}
	}
	idSet := make(map[int64]struct{}, len(segmentIDs))
	for _, id := range segmentIDs {
		idSet[id] = struct{}{}
	}
	seenChunks := make(map[string]struct{})
	var affectedChunks []string
	for i := range m.segments {
		if _, ok := idSet[m.segments[i].ID]; ok {
			m.segments[i].SpeakerID = speakerID
			if speakerID == "" {
				m.segments[i].SpeakerName = ""
				m.segments[i].SpeakerConfidence = 0
			} else {
				m.segments[i].SpeakerConfidence = 1.0
			}
			if cid := m.segments[i].ChunkID; cid != "" {
				if _, dup := seenChunks[cid]; !dup {
					seenChunks[cid] = struct{}{}
					affectedChunks = append(affectedChunks, cid)
				}
			}
		}
	}
	return affectedChunks, nil
}

func (m *MemStore) SpeakerStats(_ context.Context) (SpeakerStats, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()
	stats := SpeakerStats{VectorReady: true}
	for _, sp := range m.speakers {
		stats.TotalSpeakers++
		if sp.speaker.DisplayName != "" {
			stats.NamedSpeakers++
		} else {
			stats.UnnamedSpeakers++
		}
	}
	for _, rec := range m.chunks {
		if rec.chunk.DeletedAtUTC != nil || rec.chunk.TranscriptStatus != "done" {
			continue
		}
		switch rec.speakerStatus {
		case "done":
			stats.DiarizedChunks++
		case "pending", "processing":
			stats.PendingChunks++
		case "failed":
			stats.FailedChunks++
		default:
			if m.chunkHasSegmentsLocked(rec.chunk.ID) {
				stats.EligibleChunks++
			}
		}
	}
	return stats, nil
}
