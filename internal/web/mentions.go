package web

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/cslecours/ontherecord/internal/intel"
	"github.com/cslecours/ontherecord/internal/store"
)

type mentionsSummaryStats struct {
	TotalMentions      int64 `json:"total_mentions"`
	UniqueEntities     int   `json:"unique_entities"`
	PersonCount        int   `json:"person_count"`
	OrgCount           int   `json:"org_count"`
	WatchlistHitsCount int   `json:"watchlist_hits_count"`
}

type mentionsResponse struct {
	Timezone      string                `json:"timezone"`
	Date          string                `json:"date"`
	Days          int                   `json:"days"`
	WindowFromUTC time.Time             `json:"window_from_utc"`
	WindowToUTC   time.Time             `json:"window_to_utc"`
	Summary       mentionsSummaryStats  `json:"summary"`
	Entities      []store.EntitySummary `json:"entities"`
	WatchlistHits []store.WatchlistHit  `json:"watchlist_hits"`
}

type occurrencesResponse struct {
	Timezone    string                   `json:"timezone"`
	EntityNorm  string                   `json:"entity_norm"`
	Count       int                      `json:"count"`
	Occurrences []store.TranscriptEntity `json:"occurrences"`
}

type watchlistHitsResponse struct {
	Timezone string               `json:"timezone"`
	Count    int                  `json:"count"`
	Hits     []store.WatchlistHit `json:"hits"`
}

func (s *Server) parseMentionWindow(r *http.Request) (dateStr string, days int, fromUTC, toUTC time.Time, err error) {
	return s.parseMentionWindowClamped(r, 90)
}

func (s *Server) parseMentionWindowClamped(r *http.Request, maxDays int) (dateStr string, days int, fromUTC, toUTC time.Time, err error) {
	q := r.URL.Query()
	dateStr = strings.TrimSpace(q.Get("date"))
	var dayLocal time.Time
	if dateStr == "" {
		now := time.Now().In(s.cfg.Location)
		dayLocal = time.Date(now.Year(), now.Month(), now.Day(), 0, 0, 0, 0, s.cfg.Location)
		dateStr = dayLocal.Format("2006-01-02")
	} else {
		parsed, parseErr := time.ParseInLocation("2006-01-02", dateStr, s.cfg.Location)
		if parseErr != nil {
			return "", 0, time.Time{}, time.Time{}, parseErr
		}
		dayLocal = parsed
	}

	days = 1
	if raw := strings.TrimSpace(q.Get("days")); raw != "" {
		if n, convErr := strconv.Atoi(raw); convErr == nil && n >= 1 {
			capDays := 90
			if maxDays > 0 && maxDays < capDays {
				capDays = maxDays
			}
			if n > capDays {
				n = capDays
			}
			days = n
		}
	}

	toUTC = dayLocal.AddDate(0, 0, 1).UTC()
	fromUTC = dayLocal.AddDate(0, 0, -(days - 1)).UTC()
	return dateStr, days, fromUTC, toUTC, nil
}

func parseMatchKindFilter(raw string) (string, bool) {
	k := strings.ToLower(strings.TrimSpace(raw))
	switch k {
	case "", "term", "speaker", "semantic":
		return k, true
	default:
		return "", false
	}
}

func (s *Server) handleAPIMentions(w http.ResponseWriter, r *http.Request) {
	dateStr, days, fromUTC, toUTC, err := s.parseMentionWindow(r)
	if err != nil {
		http.Error(w, "invalid date (expected YYYY-MM-DD)", http.StatusBadRequest)
		return
	}

	q := r.URL.Query()
	stationID := strings.TrimSpace(q.Get("station"))
	entityType := strings.ToUpper(strings.TrimSpace(q.Get("type")))
	if entityType != "" && entityType != "PERSON" && entityType != "ORG" {
		http.Error(w, "invalid type (expected PERSON or ORG)", http.StatusBadRequest)
		return
	}
	matchKind, ok := parseMatchKindFilter(q.Get("kind"))
	if !ok {
		http.Error(w, "invalid kind (expected term, speaker, or semantic)", http.StatusBadRequest)
		return
	}

	limit := 50
	if raw := strings.TrimSpace(q.Get("limit")); raw != "" {
		if n, convErr := strconv.Atoi(raw); convErr == nil && n > 0 && n <= 200 {
			limit = n
		}
	}

	entities, err := s.store.ListMentionSummaries(r.Context(), store.MentionFilter{
		StationID:  stationID,
		EntityType: entityType,
		FromUTC:    &fromUTC,
		ToUTC:      &toUTC,
		Limit:      limit,
	})
	if err != nil {
		http.Error(w, "failed to load mentions: "+err.Error(), http.StatusInternalServerError)
		return
	}
	if entities == nil {
		entities = []store.EntitySummary{}
	}

	hits, err := s.store.ListWatchlistHits(r.Context(), store.WatchlistHitFilter{
		StationID: stationID,
		MatchKind: matchKind,
		FromUTC:   &fromUTC,
		ToUTC:     &toUTC,
		Limit:     100,
	})
	if err != nil {
		http.Error(w, "failed to load watchlist hits: "+err.Error(), http.StatusInternalServerError)
		return
	}
	if hits == nil {
		hits = []store.WatchlistHit{}
	}

	summary := mentionsSummaryStats{
		UniqueEntities:     len(entities),
		WatchlistHitsCount: len(hits),
	}
	for _, e := range entities {
		summary.TotalMentions += e.MentionCount
		switch e.EntityType {
		case "PERSON":
			summary.PersonCount++
		case "ORG":
			summary.OrgCount++
		}
	}

	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(mentionsResponse{
		Timezone:      s.cfg.Timezone,
		Date:          dateStr,
		Days:          days,
		WindowFromUTC: fromUTC,
		WindowToUTC:   toUTC,
		Summary:       summary,
		Entities:      entities,
		WatchlistHits: hits,
	})
}

func (s *Server) handleAPIMentionOccurrences(w http.ResponseWriter, r *http.Request) {
	dateStr, _, fromUTC, toUTC, err := s.parseMentionWindow(r)
	if err != nil {
		http.Error(w, "invalid date (expected YYYY-MM-DD)", http.StatusBadRequest)
		return
	}
	_ = dateStr

	q := r.URL.Query()
	entityNorm := strings.TrimSpace(q.Get("entity"))
	if entityNorm == "" {
		http.Error(w, "entity parameter is required", http.StatusBadRequest)
		return
	}
	entityType := strings.ToUpper(strings.TrimSpace(q.Get("type")))
	stationID := strings.TrimSpace(q.Get("station"))
	limit := 50
	if raw := strings.TrimSpace(q.Get("limit")); raw != "" {
		if n, convErr := strconv.Atoi(raw); convErr == nil && n > 0 && n <= 200 {
			limit = n
		}
	}

	occ, err := s.store.ListEntityOccurrences(r.Context(), store.OccurrenceFilter{
		EntityNorm: entityNorm,
		EntityType: entityType,
		StationID:  stationID,
		FromUTC:    &fromUTC,
		ToUTC:      &toUTC,
		Limit:      limit,
	})
	if err != nil {
		http.Error(w, "failed to load occurrences: "+err.Error(), http.StatusInternalServerError)
		return
	}
	if occ == nil {
		occ = []store.TranscriptEntity{}
	}

	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(occurrencesResponse{
		Timezone:    s.cfg.Timezone,
		EntityNorm:  intel.FoldLower(entityNorm),
		Count:       len(occ),
		Occurrences: occ,
	})
}

func (s *Server) handleAPIWatchlistHits(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	matchKind, ok := parseMatchKindFilter(q.Get("kind"))
	if !ok {
		http.Error(w, "invalid kind (expected term, speaker, or semantic)", http.StatusBadRequest)
		return
	}
	limit := 50
	if raw := strings.TrimSpace(q.Get("limit")); raw != "" {
		if n, err := strconv.Atoi(raw); err == nil && n > 0 && n <= 200 {
			limit = n
		}
	}

	var fromUTC time.Time
	var toUTC *time.Time
	if strings.TrimSpace(q.Get("date")) != "" {
		var endUTC time.Time
		var err error
		_, _, fromUTC, endUTC, err = s.parseMentionWindow(r)
		if err != nil {
			http.Error(w, "invalid date (expected YYYY-MM-DD)", http.StatusBadRequest)
			return
		}
		toUTC = &endUTC
	} else {
		days := 7
		if raw := strings.TrimSpace(q.Get("days")); raw != "" {
			if n, err := strconv.Atoi(raw); err == nil && n >= 1 && n <= 90 {
				days = n
			}
		}
		fromUTC = time.Now().UTC().AddDate(0, 0, -days)
	}

	hits, err := s.store.ListWatchlistHits(r.Context(), store.WatchlistHitFilter{
		RuleID:    strings.TrimSpace(q.Get("rule_id")),
		StationID: strings.TrimSpace(q.Get("station")),
		MatchKind: matchKind,
		FromUTC:   &fromUTC,
		ToUTC:     toUTC,
		Limit:     limit,
	})
	if err != nil {
		http.Error(w, "failed to load watchlist hits: "+err.Error(), http.StatusInternalServerError)
		return
	}
	if hits == nil {
		hits = []store.WatchlistHit{}
	}

	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(watchlistHitsResponse{
		Timezone: s.cfg.Timezone,
		Count:    len(hits),
		Hits:     hits,
	})
}

func (s *Server) handleAPIMentionsReindex(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Days int `json:"days"`
	}
	body.Days = 7
	if r.Body != nil {
		_ = json.NewDecoder(io.LimitReader(r.Body, 16*1024)).Decode(&body)
	}
	if body.Days < 0 || body.Days > 365 {
		body.Days = 7
	}

	chunksProcessed, entitiesExtracted, err := s.reindexEntities(r.Context(), body.Days)
	if err != nil {
		http.Error(w, "reindex failed: "+err.Error(), http.StatusInternalServerError)
		return
	}

	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(map[string]any{
		"status":             "ok",
		"days":               body.Days,
		"chunks_processed":   chunksProcessed,
		"entities_extracted": entitiesExtracted,
	})
}

// BackfillRecentEntitiesIfEmpty performs a non-blocking startup backfill of the last
// `days` days when transcript_entities is empty while transcribed chunks already exist.
func (s *Server) BackfillRecentEntitiesIfEmpty(ctx context.Context, days int) {
	if days <= 0 {
		days = 7
	}
	count, err := s.store.CountTranscriptEntities(ctx)
	if err != nil || count > 0 {
		return
	}
	chunks, entities, err := s.reindexEntities(ctx, days)
	if err != nil {
		s.log.Warn("startup entity backfill failed", "err", err)
		return
	}
	if chunks > 0 {
		s.log.Info("completed startup entity backfill", "days", days, "chunks", chunks, "entities", entities)
	}
}

func (s *Server) reindexEntities(ctx context.Context, days int) (int, int, error) {
	var fromUTC *time.Time
	if days > 0 {
		t := time.Now().UTC().AddDate(0, 0, -days)
		fromUTC = &t
	}

	glossary, err := s.store.ListGlossary(ctx)
	if err != nil {
		return 0, 0, err
	}
	aliases, err := s.store.ListSearchAliases(ctx)
	if err != nil {
		return 0, 0, err
	}
	chunks, err := s.store.ListTranscribedChunks(ctx, fromUTC, 2000)
	if err != nil {
		return 0, 0, err
	}
	if s.storiesCache != nil && len(chunks) > 0 {
		defer s.storiesCache.invalidate()
	}

	totalEntities := 0
	for _, c := range chunks {
		if ctx.Err() != nil {
			return 0, totalEntities, ctx.Err()
		}
		segs, segErr := s.store.ListChunkTranscriptSegments(ctx, c.ID)
		if segErr != nil {
			return 0, totalEntities, segErr
		}
		extracted := intel.ExtractEntities(segs, glossary, aliases, nil)
		if repErr := s.store.ReplaceChunkEntities(ctx, c.ID, extracted); repErr != nil {
			return 0, totalEntities, repErr
		}
		totalEntities += len(extracted)
	}
	return len(chunks), totalEntities, nil
}

// processChunkIntelligence runs entity extraction and watchlist evaluation right after
// a transcription worker submits a chunk's segments. Errors are logged rather than
// failing the worker submission so transcription throughput is never blocked.
func (s *Server) processChunkIntelligence(ctx context.Context, chunk store.AudioChunk, workerEntities []intel.WorkerEntity) (int, int) {
	segs, err := s.store.ListChunkTranscriptSegments(ctx, chunk.ID)
	if err != nil {
		s.log.Warn("intel: failed to reload chunk segments", "chunk_id", chunk.ID, "err", err)
		return 0, 0
	}
	if len(segs) == 0 {
		return 0, 0
	}

	glossary, _ := s.store.ListGlossary(ctx)
	aliases, _ := s.store.ListSearchAliases(ctx)
	rules, _ := s.store.ListWatchlistRules(ctx)

	entities := intel.ExtractEntities(segs, glossary, aliases, workerEntities)
	if err := s.store.ReplaceChunkEntities(ctx, chunk.ID, entities); err != nil {
		s.log.Warn("intel: failed to persist transcript entities", "chunk_id", chunk.ID, "err", err)
	} else if s.storiesCache != nil {
		s.storiesCache.invalidate()
	}

	ruleMatches := intel.EvaluateWatchlist(chunk, segs, rules, aliases)
	hitCount := s.dispatchAndSaveWatchlistMatches(ctx, chunk, "term", ruleMatches)
	return len(entities), hitCount
}

func (s *Server) resolveStationName(ctx context.Context, stationID string) string {
	if stations, sErr := s.store.ListStations(ctx); sErr == nil {
		for _, st := range stations {
			if st.ID == stationID && st.Name != "" {
				return st.Name
			}
		}
	}
	for _, st := range s.cfg.Stations {
		if st.ID == stationID && st.Name != "" {
			return st.Name
		}
	}
	return stationID
}

func (s *Server) dispatchAndSaveWatchlistMatches(
	ctx context.Context,
	chunk store.AudioChunk,
	matchKind string,
	ruleMatches []intel.WatchlistRuleMatch,
) int {
	if len(ruleMatches) == 0 {
		if err := s.store.ReplaceChunkWatchlistHitsByKind(ctx, chunk.ID, matchKind, nil); err != nil {
			s.log.Warn("intel: failed to clear stale watchlist hits", "chunk_id", chunk.ID, "kind", matchKind, "err", err)
		}
		return 0
	}

	chunkRefTime := chunk.EndedAtUTC
	if chunkRefTime.IsZero() {
		chunkRefTime = chunk.StartedAtUTC
	}
	alertEligible := s.alertMgr != nil &&
		(s.watchlistAlertMaxAge <= 0 || chunkRefTime.IsZero() || time.Since(chunkRefTime) <= s.watchlistAlertMaxAge)
	if !alertEligible && s.alertMgr != nil && !chunkRefTime.IsZero() {
		s.log.Debug("intel: skipping real-time watchlist alert for historical chunk",
			"chunk_id", chunk.ID,
			"kind", matchKind,
			"ended_at_utc", chunkRefTime.UTC().Format(time.RFC3339),
		)
	}

	stationName := s.resolveStationName(ctx, chunk.StationID)
	var allHits []store.WatchlistHit
	for _, rm := range ruleMatches {
		notified := false
		if alertEligible {
			notified = s.alertMgr.NotifyWatchlistHits(
				ctx,
				rm.Rule,
				chunk.StationID,
				stationName,
				rm.Hits,
				s.cfg.Server.PublicURL,
				s.cfg.Location,
			)
		}
		for _, h := range rm.Hits {
			h.Notified = notified
			allHits = append(allHits, h)
		}
	}

	if err := s.store.ReplaceChunkWatchlistHitsByKind(ctx, chunk.ID, matchKind, allHits); err != nil {
		s.log.Warn("intel: failed to persist watchlist hits", "chunk_id", chunk.ID, "kind", matchKind, "err", err)
	}
	return len(allHits)
}

// processChunkSpeakerWatchlist evaluates speaker-aware watchlist rules right after
// diarization assigns speakers to a chunk's segments.
func (s *Server) processChunkSpeakerWatchlist(ctx context.Context, chunkID string) int {
	rules, err := s.store.ListWatchlistRules(ctx)
	if err != nil {
		return 0
	}
	hasSpeakerRule := false
	for _, r := range rules {
		if r.Enabled && len(r.SpeakerIDs) > 0 {
			hasSpeakerRule = true
			break
		}
	}
	if !hasSpeakerRule {
		if err := s.store.ReplaceChunkWatchlistHitsByKind(ctx, chunkID, "speaker", nil); err != nil {
			s.log.Warn("intel: failed to clear stale speaker watchlist hits", "chunk_id", chunkID, "err", err)
		}
		return 0
	}

	chunk, err := s.store.GetChunk(ctx, chunkID)
	if err != nil {
		s.log.Warn("intel: failed to load chunk for speaker watchlist", "chunk_id", chunkID, "err", err)
		return 0
	}
	segs, err := s.store.ListChunkTranscriptSegments(ctx, chunkID)
	if err != nil || len(segs) == 0 {
		return 0
	}

	matches := intel.EvaluateSpeakerWatchlist(chunk, segs, rules, s.cfg.Speakers.MinEnrollSpeechSec)
	return s.dispatchAndSaveWatchlistMatches(ctx, chunk, "speaker", matches)
}

// processChunkSemanticWatchlist evaluates semantic concept watchlist rules right after
// embed.Worker embeds a chunk's transcript windows. Lazily embeds any rule missing an
// embedding for the active model.
func (s *Server) processChunkSemanticWatchlist(ctx context.Context, chunk store.AudioChunk, windows []store.TranscriptWindow) {
	if s.storiesCache != nil {
		s.storiesCache.invalidate()
	}
	if len(windows) == 0 || s.embedder == nil || !s.embedder.Enabled() {
		return
	}
	rules, err := s.store.ListWatchlistRules(ctx)
	if err != nil {
		return
	}

	activeModel := strings.TrimSpace(s.embedder.Model())
	hasSemanticRule := false
	for i := range rules {
		if !rules[i].Enabled || strings.TrimSpace(rules[i].SemanticQuery) == "" {
			continue
		}
		hasSemanticRule = true
		if len(rules[i].SemanticEmbedding) == 0 || (activeModel != "" && rules[i].SemanticModel != activeModel) {
			vec, embErr := s.embedder.EmbedQuery(ctx, rules[i].SemanticQuery)
			if embErr != nil {
				s.log.Warn("intel: lazy semantic watchlist embedding failed", "rule_id", rules[i].ID, "err", embErr)
				// Clear in-memory stale vector so EvaluateSemanticWatchlist never
				// compares an old model's embedding against windows from activeModel.
				rules[i].SemanticEmbedding = nil
				continue
			}
			rules[i].SemanticEmbedding = vec
			rules[i].SemanticModel = activeModel
			if updErr := s.store.UpdateWatchlistRuleEmbedding(ctx, rules[i].ID, activeModel, vec); updErr != nil {
				s.log.Warn("intel: failed to persist lazy semantic watchlist embedding", "rule_id", rules[i].ID, "err", updErr)
			}
		}
	}
	if !hasSemanticRule {
		if err := s.store.ReplaceChunkWatchlistHitsByKind(ctx, chunk.ID, "semantic", nil); err != nil {
			s.log.Warn("intel: failed to clear stale semantic watchlist hits", "chunk_id", chunk.ID, "err", err)
		}
		return
	}

	matches := intel.EvaluateSemanticWatchlist(chunk, windows, rules)
	hits := s.dispatchAndSaveWatchlistMatches(ctx, chunk, "semantic", matches)
	if hits > 0 {
		s.log.Info("semantic watchlist matched chunk", "chunk_id", chunk.ID, "station", chunk.StationID, "hits", hits)
	}
}
