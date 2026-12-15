package web

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/cslecours/ontherecord/internal/config"
	"github.com/cslecours/ontherecord/internal/storage"
	"github.com/cslecours/ontherecord/internal/store"
)

func TestShowsCatalogAndDetailAPI(t *testing.T) {
	ctx := context.Background()
	st := store.NewMemStore()
	loc, err := time.LoadLocation("America/Toronto")
	if err != nil {
		t.Fatalf("load tz: %v", err)
	}

	cfg := &config.Config{
		Timezone: "America/Toronto",
		Location: loc,
		Storage:  config.StorageConfig{Path: t.TempDir(), StagingPath: t.TempDir()},
		Stations: []config.Station{
			{
				ID:            "station-alpha",
				Name:          "Alpha News FM",
				RecordingMode: config.RecordingModeScheduled,
				Shows: []config.Show{
					{ID: "morning", Name: "Morning Show", Days: []string{"mon", "tue", "wed", "thu", "fri"}, Start: "06:00", End: "09:00"},
					{ID: "midday", Name: "Midday Update", Days: []string{"mon", "tue", "wed", "thu", "fri"}, Start: "12:00", End: "14:00"},
				},
			},
			{
				ID:            "station-beta",
				Name:          "Beta Public Radio",
				RecordingMode: config.RecordingModeAll,
			},
		},
	}

	// Mark "Morning Show" as currently live on station-alpha.
	_ = st.UpsertStationState(ctx, store.StationState{
		StationID:       "station-alpha",
		Status:          "recording",
		CurrentShowName: "Morning Show",
	})

	// Day 1 episode of "Morning Show": two contiguous 10-min chunks -> 1 episode.
	d1Start := time.Date(2026, 12, 10, 11, 0, 0, 0, time.UTC) // 06:00 EST
	_ = st.InsertChunk(ctx, store.AudioChunk{
		ID:               "c1",
		StationID:        "station-alpha",
		ShowID:           "morning",
		ShowName:         "Morning Show",
		ObjectKey:        "station-alpha/c1.opus",
		StartedAtUTC:     d1Start,
		EndedAtUTC:       d1Start.Add(10 * time.Minute),
		DurationSec:      600,
		SizeBytes:        1000,
		TranscriptStatus: "done",
	})
	_ = st.InsertChunk(ctx, store.AudioChunk{
		ID:               "c2",
		StationID:        "station-alpha",
		ShowID:           "morning",
		ShowName:         "Morning Show",
		ObjectKey:        "station-alpha/c2.opus",
		StartedAtUTC:     d1Start.Add(10 * time.Minute),
		EndedAtUTC:       d1Start.Add(20 * time.Minute),
		DurationSec:      600,
		SizeBytes:        1200,
		TranscriptStatus: "pending",
	})
	_ = st.SaveTranscript(ctx, "c1", "w1", 2.0, []store.TranscriptSegment{
		{
			ChunkID:      "c1",
			StationID:    "station-alpha",
			ShowID:       "morning",
			ShowName:     "Morning Show",
			StartedAtUTC: d1Start.Add(5 * time.Second),
			EndedAtUTC:   d1Start.Add(12 * time.Second),
			Text:         "Good morning everyone, welcome to the morning show.",
		},
	})

	// Day 2 episode of "Morning Show": 24 hours later -> separate episode.
	d2Start := d1Start.Add(24 * time.Hour)
	_ = st.InsertChunk(ctx, store.AudioChunk{
		ID:               "c3",
		StationID:        "station-alpha",
		ShowID:           "morning",
		ShowName:         "Morning Show",
		ObjectKey:        "station-alpha/c3.opus",
		StartedAtUTC:     d2Start,
		EndedAtUTC:       d2Start.Add(15 * time.Minute),
		DurationSec:      900,
		SizeBytes:        1500,
		TranscriptStatus: "done",
	})
	_ = st.SaveTranscript(ctx, "c3", "w1", 1.5, []store.TranscriptSegment{
		{
			ChunkID:      "c3",
			StationID:    "station-alpha",
			ShowID:       "morning",
			ShowName:     "Morning Show",
			StartedAtUTC: d2Start.Add(2 * time.Second),
			EndedAtUTC:   d2Start.Add(8 * time.Second),
			Text:         "Friday morning, we are covering public transit updates.",
		},
	})

	// Unscheduled continuous chunks on "station-beta" crossing local midnight -> split into 2 daily episodes.
	u1 := time.Date(2026, 12, 11, 4, 50, 0, 0, time.UTC) // 23:50 EST on Dec 10
	u2 := time.Date(2026, 12, 11, 5, 0, 0, 0, time.UTC)  // 00:00 EST on Dec 11
	_ = st.InsertChunk(ctx, store.AudioChunk{
		ID:           "u1",
		StationID:    "station-beta",
		ObjectKey:    "station-beta/u1.opus",
		StartedAtUTC: u1,
		EndedAtUTC:   u1.Add(10 * time.Minute),
		DurationSec:  600,
		SizeBytes:    500,
	})
	_ = st.InsertChunk(ctx, store.AudioChunk{
		ID:           "u2",
		StationID:    "station-beta",
		ObjectKey:    "station-beta/u2.opus",
		StartedAtUTC: u2,
		EndedAtUTC:   u2.Add(10 * time.Minute),
		DurationSec:  600,
		SizeBytes:    500,
	})

	backend, err := storage.NewLocalFS(cfg.Storage.Path, cfg.Storage.StagingPath)
	if err != nil {
		t.Fatalf("new localfs: %v", err)
	}
	srv, err := NewServer(cfg, st, backend, nil)
	if err != nil {
		t.Fatalf("new server: %v", err)
	}

	// 1. Test GET /api/shows catalog
	rec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/shows", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("GET /api/shows status=%d body=%s", rec.Code, rec.Body.String())
	}
	var catalog showsCatalogResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &catalog); err != nil {
		t.Fatalf("decode catalog: %v", err)
	}
	if len(catalog.Stations) != 2 {
		t.Fatalf("expected 2 stations, got %d", len(catalog.Stations))
	}
	alpha := catalog.Stations[0]
	if alpha.ID != "station-alpha" || len(alpha.Shows) != 2 {
		t.Fatalf("unexpected station-alpha row: %+v", alpha)
	}
	morning := alpha.Shows[0]
	if morning.ShowID != "morning" || !morning.IsLive || morning.EpisodeCount != 2 {
		t.Fatalf("expected live morning with 2 episodes, got %+v", morning)
	}
	if morning.TotalDurationSec != 2100 {
		t.Fatalf("expected total duration 2100s, got %.0f", morning.TotalDurationSec)
	}
	// Configured show with 0 episodes should still appear.
	if alpha.Shows[1].ShowID != "midday" || alpha.Shows[1].EpisodeCount != 0 {
		t.Fatalf("expected midday with 0 episodes, got %+v", alpha.Shows[1])
	}
	// Unscheduled station should have 1 synthetic show with 2 daily episodes.
	beta := catalog.Stations[1]
	if len(beta.Shows) != 1 || beta.Shows[0].ShowKey != unscheduledShowKey || beta.Shows[0].EpisodeCount != 2 {
		t.Fatalf("expected station-beta unscheduled with 2 daily episodes, got %+v", beta.Shows)
	}
	if len(catalog.RecentEpisodes) != 4 {
		t.Fatalf("expected 4 recent episodes, got %d", len(catalog.RecentEpisodes))
	}

	// 2. Test GET /api/shows/station-alpha/morning detail
	rec2 := httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec2, httptest.NewRequest(http.MethodGet, "/api/shows/station-alpha/morning", nil))
	if rec2.Code != http.StatusOK {
		t.Fatalf("GET /api/shows/station-alpha/morning status=%d body=%s", rec2.Code, rec2.Body.String())
	}
	var detail showDetailResponse
	if err := json.Unmarshal(rec2.Body.Bytes(), &detail); err != nil {
		t.Fatalf("decode detail: %v", err)
	}
	if detail.TotalEpisodes != 2 || len(detail.Episodes) != 2 {
		t.Fatalf("expected 2 episodes, got total=%d len=%d", detail.TotalEpisodes, len(detail.Episodes))
	}
	// Newest episode first, numbered 2 then 1.
	if detail.Episodes[0].EpisodeNumber != 2 || detail.Episodes[0].TranscriptStatus != "done" {
		t.Fatalf("unexpected newest episode: %+v", detail.Episodes[0])
	}
	if detail.Episodes[0].PreviewText == "" {
		t.Fatalf("expected transcript preview text on newest episode")
	}
	if detail.Episodes[1].EpisodeNumber != 1 || detail.Episodes[1].ChunkCount != 2 || detail.Episodes[1].TranscriptStatus != "partial" {
		t.Fatalf("unexpected older episode: %+v", detail.Episodes[1])
	}

	// 3. Unknown show returns 404.
	rec3 := httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec3, httptest.NewRequest(http.MethodGet, "/api/shows/station-alpha/does-not-exist", nil))
	if rec3.Code != http.StatusNotFound {
		t.Fatalf("expected 404 for unknown show, got %d", rec3.Code)
	}
}
