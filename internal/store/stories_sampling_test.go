package store

import (
	"context"
	"fmt"
	"testing"
	"time"
)

func TestListEmbeddedWindowsUniformSamplingCoversFullDay(t *testing.T) {
	ctx := context.Background()
	st := NewMemStore()
	dayStart := time.Date(2026, 12, 16, 0, 0, 0, 0, time.UTC)
	dayEnd := dayStart.Add(24 * time.Hour)

	// Populate 2 stations with 24 hourly windows each (48 total), then request limit=12.
	// Without uniform sampling, LIMIT 12 ordered ASC would drop everything after 05:00.
	for _, station := range []string{"station-a", "station-b"} {
		for h := 0; h < 24; h++ {
			ts := dayStart.Add(time.Duration(h) * time.Hour)
			chunkID := fmt.Sprintf("%s-h%02d", station, h)
			if err := st.InsertChunk(ctx, AudioChunk{
				ID:             chunkID,
				StationID:      station,
				ObjectKey:      chunkID + ".ogg",
				StorageBackend: "local",
				StartedAtUTC:   ts,
				EndedAtUTC:     ts.Add(15 * time.Minute),
				DurationSec:    900,
			}); err != nil {
				t.Fatal(err)
			}
			if err := st.ReplaceChunkWindows(ctx, chunkID, []TranscriptWindow{
				{
					ChunkID:        chunkID,
					StationID:      station,
					StartedAtUTC:   ts,
					EndedAtUTC:     ts.Add(time.Minute),
					Text:           fmt.Sprintf("%s hour %d", station, h),
					EmbeddingModel: "bge-m3",
					EmbeddingDim:   3,
					Embedding:      []float32{1, 0, 0},
				},
			}); err != nil {
				t.Fatal(err)
			}
		}
	}

	got, err := st.ListEmbeddedWindows(ctx, "bge-m3", dayStart, dayEnd, "", 12)
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != 12 {
		t.Fatalf("expected 12 sampled windows, got %d", len(got))
	}

	counts := map[string]int{}
	maxHour := map[string]int{}
	for _, w := range got {
		counts[w.StationID]++
		if h := w.StartedAtUTC.Hour(); h > maxHour[w.StationID] {
			maxHour[w.StationID] = h
		}
	}
	for _, station := range []string{"station-a", "station-b"} {
		if counts[station] != 6 {
			t.Errorf("expected 6 windows for %s, got %d", station, counts[station])
		}
		if maxHour[station] < 18 {
			t.Errorf("expected %s sampled windows to reach evening (>=18:00), got max hour %d", station, maxHour[station])
		}
	}
}

func TestListEntitiesInRangeUniformSamplingCoversFullDay(t *testing.T) {
	ctx := context.Background()
	st := NewMemStore()
	dayStart := time.Date(2026, 12, 16, 0, 0, 0, 0, time.UTC)
	dayEnd := dayStart.Add(24 * time.Hour)

	for _, station := range []string{"station-a", "station-b"} {
		for h := 0; h < 24; h++ {
			ts := dayStart.Add(time.Duration(h) * time.Hour)
			chunkID := fmt.Sprintf("ent-%s-h%02d", station, h)
			if err := st.ReplaceChunkEntities(ctx, chunkID, []TranscriptEntity{
				{
					ChunkID:      chunkID,
					StationID:    station,
					StartedAtUTC: ts,
					EndedAtUTC:   ts.Add(10 * time.Second),
					EntityText:   "Transit Authority",
					EntityNorm:   "transit authority",
					EntityType:   "ORG",
					Source:       "heuristic",
				},
			}); err != nil {
				t.Fatal(err)
			}
		}
	}

	got, err := st.ListEntitiesInRange(ctx, dayStart, dayEnd, "", 10)
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != 10 {
		t.Fatalf("expected 10 sampled entities, got %d", len(got))
	}
	counts := map[string]int{}
	maxHour := map[string]int{}
	for _, e := range got {
		counts[e.StationID]++
		if h := e.StartedAtUTC.Hour(); h > maxHour[e.StationID] {
			maxHour[e.StationID] = h
		}
	}
	for _, station := range []string{"station-a", "station-b"} {
		if counts[station] != 5 {
			t.Errorf("expected 5 entities for %s, got %d", station, counts[station])
		}
		if maxHour[station] < 18 {
			t.Errorf("expected %s sampled entities to reach evening (>=18:00), got max hour %d", station, maxHour[station])
		}
	}
}
