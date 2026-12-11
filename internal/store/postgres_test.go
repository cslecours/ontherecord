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
			transcription_workers,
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

func TestPostgresIntegrationLeasesRetriesRetentionAndWorkers(t *testing.T) {
	ps := openTestPostgres(t)
	ctx := context.Background()

	en, tr := true, true
	if err := ps.ReplaceStations(ctx, []config.Station{{
		ID:                 "station-alpha",
		Name:               "Alpha Radio",
		StreamURL:          "https://stream.example.invalid/alpha.aac",
		Enabled:            &en,
		RecordingMode:      config.RecordingModeAll,
		Transcribe:         &tr,
		TranscribePriority: 10,
	}}); err != nil {
		t.Fatalf("ReplaceStations: %v", err)
	}

	// Seed two chunks on consecutive local dates in America/Toronto.
	loc, err := time.LoadLocation("America/Toronto")
	if err != nil {
		t.Fatal(err)
	}
	day1 := time.Date(2026, 6, 10, 12, 0, 0, 0, time.UTC)
	day2 := time.Date(2026, 6, 11, 12, 0, 0, 0, time.UTC)
	for _, c := range []AudioChunk{
		{
			ID: "pg-old", StationID: "station-alpha", ShowID: "s1", ShowName: "Show 1",
			ObjectKey: "stations/station-alpha/2026/06/10/20260610T120000Z.ogg", StorageBackend: "local",
			StartedAtUTC: day1, EndedAtUTC: day1.Add(15 * time.Minute), DurationSec: 900, SizeBytes: 2048, SHA256: "h1",
		},
		{
			ID: "pg-new", StationID: "station-alpha", ShowID: "s2", ShowName: "Show 2",
			ObjectKey: "stations/station-alpha/2026/06/11/20260611T120000Z.ogg", StorageBackend: "local",
			StartedAtUTC: day2, EndedAtUTC: day2.Add(15 * time.Minute), DurationSec: 900, SizeBytes: 4096, SHA256: "h2",
		},
	} {
		if err := ps.InsertChunk(ctx, c); err != nil {
			t.Fatalf("InsertChunk %s: %v", c.ID, err)
		}
	}

	// 1. Claim newest chunk, test heartbeat ownership, then expire lease & reclaim.
	job, err := ps.ClaimNextTranscriptionJob(ctx, "worker-a", 10*time.Minute, "<|fr|>")
	if err != nil || job == nil || job.Chunk.ID != "pg-new" {
		t.Fatalf("expected pg-new claimed first, got job=%+v err=%v", job, err)
	}
	if err := ps.HeartbeatTranscriptionJob(ctx, "pg-new", "wrong-worker", 10*time.Minute, 25, "bad"); err != ErrNotFound {
		t.Fatalf("expected ErrNotFound for wrong worker heartbeat, got %v", err)
	}
	if err := ps.HeartbeatTranscriptionJob(ctx, "pg-new", "worker-a", 10*time.Minute, 55.5, "transcribing 5/9"); err != nil {
		t.Fatalf("valid HeartbeatTranscriptionJob failed: %v", err)
	}

	// Expire lease in DB so worker-b can reclaim pg-new.
	if _, err := ps.pool.Exec(ctx, `UPDATE audio_chunks SET lease_expires_at_utc = NOW() - INTERVAL '1 minute' WHERE id = 'pg-new'`); err != nil {
		t.Fatalf("expire lease: %v", err)
	}
	reclaimed, err := ps.ClaimNextTranscriptionJob(ctx, "worker-b", 10*time.Minute, "<|fr|>")
	if err != nil || reclaimed == nil || reclaimed.Chunk.ID != "pg-new" {
		t.Fatalf("expected worker-b to reclaim pg-new, got job=%+v err=%v", reclaimed, err)
	}

	// 2. Retryable failure cycles back to pending until attempt 3, then marks failed.
	if err := ps.FailTranscriptionJob(ctx, "pg-new", "worker-b", "transient gpu reset", true); err != nil {
		t.Fatalf("FailTranscriptionJob attempt 2: %v", err)
	}
	// Attempt 3 claim -> fail -> terminal failed.
	attempt3, err := ps.ClaimNextTranscriptionJob(ctx, "worker-b", 10*time.Minute, "<|fr|>")
	if err != nil || attempt3 == nil || attempt3.Chunk.ID != "pg-new" {
		t.Fatalf("expected attempt 3 claim for pg-new, got job=%+v err=%v", attempt3, err)
	}
	if err := ps.FailTranscriptionJob(ctx, "pg-new", "worker-b", "still failing", true); err != nil {
		t.Fatalf("FailTranscriptionJob attempt 3: %v", err)
	}
	failedChunk, err := ps.GetChunk(ctx, "pg-new")
	if err != nil || failedChunk.TranscriptStatus != "failed" {
		t.Fatalf("expected pg-new failed after 3 attempts, got %+v err=%v", failedChunk, err)
	}

	// RetryFailedTranscriptionJobs resets failed chunk back to pending.
	requeued, err := ps.RetryFailedTranscriptionJobs(ctx)
	if err != nil || requeued != 1 {
		t.Fatalf("expected 1 failed job requeued, got %d err=%v", requeued, err)
	}
	resetChunk, err := ps.GetChunk(ctx, "pg-new")
	if err != nil || resetChunk.TranscriptStatus != "pending" {
		t.Fatalf("expected pg-new pending after retry-failed, got %+v err=%v", resetChunk, err)
	}

	// 3. FIFO retention, StorageStats & ListAvailableDates
	oldest, err := ps.OldestActiveChunks(ctx, 5)
	if err != nil || len(oldest) != 2 || oldest[0].ID != "pg-old" {
		t.Fatalf("OldestActiveChunks: %+v err=%v", oldest, err)
	}
	dates, err := ps.ListAvailableDates(ctx, "station-alpha", loc)
	if err != nil || len(dates) != 2 {
		t.Fatalf("ListAvailableDates: %+v err=%v", dates, err)
	}
	if err := ps.MarkChunkDeleted(ctx, "pg-old", time.Now().UTC()); err != nil {
		t.Fatalf("MarkChunkDeleted: %v", err)
	}
	stats, err := ps.StorageStats(ctx)
	if err != nil || stats.ActiveChunks != 1 || stats.DeletedChunks != 1 || stats.TotalBytes != 4096 {
		t.Fatalf("StorageStats after FIFO delete: %+v err=%v", stats, err)
	}

	// 4. Worker presence upsert, completion counter, and online status
	now := time.Now().UTC()
	if err := ps.UpsertWorkerPresence(ctx, WorkerNode{
		WorkerID:      "nas-igpu",
		Backend:       "openvino",
		ModelID:       "OpenVINO/whisper-large-v3-turbo-int8-ov",
		Device:        "GPU",
		State:         "working",
		StateDetail:   "transcribing 2/6",
		CurrentChunkID: "pg-new",
		HostLoad:      1.85,
		LastSeenAtUTC: now,
	}, 0); err != nil {
		t.Fatalf("UpsertWorkerPresence initial: %v", err)
	}
	if err := ps.UpsertWorkerPresence(ctx, WorkerNode{
		WorkerID:      "nas-igpu",
		State:         "idle",
		HostLoad:      -1, // preserve prior load
		LastSpeedRT:   3.2,
		LastSeenAtUTC: now,
	}, 1); err != nil {
		t.Fatalf("UpsertWorkerPresence completion: %v", err)
	}
	workers, err := ps.ListWorkers(ctx)
	if err != nil || len(workers) != 1 {
		t.Fatalf("ListWorkers: %+v err=%v", workers, err)
	}
	wk := workers[0]
	if !wk.Online || wk.Backend != "openvino" || wk.ChunksCompleted != 1 || wk.HostLoad != 1.85 || wk.LastSpeedRT != 3.2 || wk.CurrentChunkID != "" {
		t.Fatalf("unexpected worker presence state: %+v", wk)
	}
}
