package store

import (
	"context"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/cslecours/ontherecord/internal/config"
)

func openTestPostgres(t *testing.T) *PostgresStore {
	t.Helper()
	dsn := strings.TrimSpace(os.Getenv("TEST_POSTGRES_DSN"))
	if dsn == "" {
		t.Skip("TEST_POSTGRES_DSN not set; skipping PostgreSQL integration test")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()

	ps, err := OpenPostgres(ctx, dsn)
	if err != nil {
		t.Fatalf("OpenPostgres: %v", err)
	}
	t.Cleanup(func() { _ = ps.Close() })

	// Reset tables cleanly between test runs while keeping migrations intact.
	_, err = ps.pool.Exec(ctx, `
		TRUNCATE TABLE
			watchlist_hits,
			watchlist_rules,
			transcript_entities,
			transcript_segments,
			search_aliases,
			audio_chunks,
			app_stations,
			glossary_terms,
			station_state,
			alert_state
		RESTART IDENTITY CASCADE
	`)
	if err != nil {
		t.Fatalf("truncate test tables: %v", err)
	}
	return ps
}

func TestPostgresIntegrationLifecycleAndM3Intel(t *testing.T) {
	ps := openTestPostgres(t)
	ctx := context.Background()

	// 1. Stations + LISTEN/NOTIFY
	en := true
	tr := true
	stations := []config.Station{{
		ID:                 "station-alpha",
		Name:               "Alpha Radio",
		StreamURL:          "https://stream.example.invalid/alpha.aac",
		Enabled:            &en,
		RecordingMode:      config.RecordingModeAll,
		Transcribe:         &tr,
		TranscribePriority: 10,
	}}

	notifyCh := make(chan struct{}, 2)
	watchCtx, cancelWatch := context.WithCancel(ctx)
	defer cancelWatch()
	go func() {
		_ = ps.WatchStationChanges(watchCtx, func() {
			select {
			case notifyCh <- struct{}{}:
			default:
			}
		})
	}()
	time.Sleep(150 * time.Millisecond)

	if err := ps.ReplaceStations(ctx, stations); err != nil {
		t.Fatalf("ReplaceStations: %v", err)
	}
	select {
	case <-notifyCh:
	case <-time.After(3 * time.Second):
		t.Fatalf("expected LISTEN/NOTIFY notification on ReplaceStations")
	}

	// 2. Chunks + SKIP LOCKED claim + SaveTranscript
	t1 := time.Date(2026, 6, 10, 12, 0, 0, 0, time.UTC)
	if err := ps.InsertChunk(ctx, AudioChunk{
		ID:             "pg-chunk-1",
		StationID:      "station-alpha",
		ShowID:         "morning",
		ShowName:       "Matinale",
		ObjectKey:      "stations/station-alpha/2026/06/10/20260610T120000Z.ogg",
		StorageBackend: "local",
		StartedAtUTC:   t1,
		EndedAtUTC:     t1.Add(15 * time.Minute),
		DurationSec:    900,
		SizeBytes:      1024,
		SHA256:         "abc",
	}); err != nil {
		t.Fatalf("InsertChunk: %v", err)
	}

	job, err := ps.ClaimNextTranscriptionJob(ctx, "pg-worker-1", 10*time.Minute, "<|fr|>")
	if err != nil || job == nil || job.Chunk.ID != "pg-chunk-1" {
		t.Fatalf("ClaimNextTranscriptionJob: job=%+v err=%v", job, err)
	}
	secondClaim, err := ps.ClaimNextTranscriptionJob(ctx, "pg-worker-2", 10*time.Minute, "<|fr|>")
	if err != nil || secondClaim != nil {
		t.Fatalf("expected SKIP LOCKED to return nil for second worker, got job=%+v err=%v", secondClaim, err)
	}

	if err := ps.SaveTranscript(ctx, "pg-chunk-1", "pg-worker-1", 120, []TranscriptSegment{
		{
			StartedAtUTC: t1.Add(10 * time.Second),
			EndedAtUTC:   t1.Add(18 * time.Second),
			Text:         "Entrevue avec François Legault au sujet d'Hydro-Québec et du PQ.",
		},
	}); err != nil {
		t.Fatalf("SaveTranscript: %v", err)
	}

	// 3. Accent-insensitive + alias-expanded search
	hits, err := ps.SearchTranscripts(ctx, SearchFilter{
		Query:           "HQ",
		ExpandedQueries: []string{"HQ", "Hydro-Québec", "Hydro"},
		Limit:           20,
	})
	if err != nil || len(hits) != 1 {
		t.Fatalf("alias-expanded SearchTranscripts: len=%d err=%v hits=%+v", len(hits), err, hits)
	}

	// 4. Search Aliases + Watchlist Rules + Watchlist Hits
	if err := ps.ReplaceSearchAliases(ctx, []SearchAlias{{
		Canonical:  "Hydro-Québec",
		EntityType: "ORG",
		Aliases:    []string{"HQ", "Hydro"},
	}}); err != nil {
		t.Fatalf("ReplaceSearchAliases: %v", err)
	}
	gotAliases, err := ps.ListSearchAliases(ctx)
	if err != nil || len(gotAliases) != 1 || gotAliases[0].Canonical != "Hydro-Québec" {
		t.Fatalf("ListSearchAliases: %+v err=%v", gotAliases, err)
	}

	if err := ps.ReplaceWatchlistRules(ctx, []WatchlistRule{{
		ID:              "hydro-watch",
		Name:            "Hydro-Québec",
		Terms:           []string{"Hydro-Québec"},
		Enabled:         true,
		EmailEnabled:    true,
		CooldownMinutes: 30,
	}}); err != nil {
		t.Fatalf("ReplaceWatchlistRules: %v", err)
	}
	if err := ps.ReplaceChunkWatchlistHits(ctx, "pg-chunk-1", []WatchlistHit{{
		RuleID:       "hydro-watch",
		RuleName:     "Hydro-Québec",
		MatchedTerm:  "Hydro-Québec",
		StationID:    "station-alpha",
		ShowID:       "morning",
		ShowName:     "Matinale",
		StartedAtUTC: t1.Add(10 * time.Second),
		EndedAtUTC:   t1.Add(18 * time.Second),
		Snippet:      "Entrevue avec François Legault au sujet d'Hydro-Québec.",
		Notified:     true,
	}}); err != nil {
		t.Fatalf("ReplaceChunkWatchlistHits: %v", err)
	}
	gotHits, err := ps.ListWatchlistHits(ctx, WatchlistHitFilter{Limit: 10})
	if err != nil || len(gotHits) != 1 || !gotHits[0].Notified {
		t.Fatalf("ListWatchlistHits: %+v err=%v", gotHits, err)
	}

	// 5. Transcript Entities + Mention Summaries + Occurrences
	if err := ps.ReplaceChunkEntities(ctx, "pg-chunk-1", []TranscriptEntity{
		{
			StationID:    "station-alpha",
			ShowID:       "morning",
			ShowName:     "Matinale",
			StartedAtUTC: t1.Add(10 * time.Second),
			EndedAtUTC:   t1.Add(18 * time.Second),
			EntityText:   "François Legault",
			EntityNorm:   "francois legault",
			EntityType:   "PERSON",
			Source:       "glossary",
			Snippet:      "Entrevue avec François Legault au sujet d'Hydro-Québec.",
		},
		{
			StationID:    "station-alpha",
			ShowID:       "morning",
			ShowName:     "Matinale",
			StartedAtUTC: t1.Add(10 * time.Second),
			EndedAtUTC:   t1.Add(18 * time.Second),
			EntityText:   "Hydro-Québec",
			EntityNorm:   "hydro-quebec",
			EntityType:   "ORG",
			Source:       "alias",
			Snippet:      "Entrevue avec François Legault au sujet d'Hydro-Québec.",
		},
	}); err != nil {
		t.Fatalf("ReplaceChunkEntities: %v", err)
	}

	from := t1.Add(-time.Hour)
	to := t1.Add(time.Hour)
	summaries, err := ps.ListMentionSummaries(ctx, MentionFilter{FromUTC: &from, ToUTC: &to, Limit: 10})
	if err != nil || len(summaries) != 2 {
		t.Fatalf("ListMentionSummaries: len=%d err=%v summaries=%+v", len(summaries), err, summaries)
	}
	occ, err := ps.ListEntityOccurrences(ctx, OccurrenceFilter{EntityNorm: "francois legault", FromUTC: &from, ToUTC: &to})
	if err != nil || len(occ) != 1 || occ[0].EntityText != "François Legault" {
		t.Fatalf("ListEntityOccurrences: %+v err=%v", occ, err)
	}
}
