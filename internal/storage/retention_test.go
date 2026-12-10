package storage

import (
	"bytes"
	"context"
	"fmt"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/cslecours/ontherecord/internal/store"
)

func TestLocalFSAndRetentionFIFO(t *testing.T) {
	ctx := context.Background()
	tmp := t.TempDir()
	audioDir := filepath.Join(tmp, "audio")
	stagingDir := filepath.Join(audioDir, ".tmp")

	backend, err := NewLocalFS(audioDir, stagingDir)
	if err != nil {
		t.Fatalf("NewLocalFS: %v", err)
	}
	st, err := store.OpenSQLite(filepath.Join(tmp, "test.db"))
	if err != nil {
		t.Fatalf("OpenSQLite: %v", err)
	}
	defer st.Close()

	// Write 5 chunks of 1000 bytes each (5000 bytes total).
	baseTime := time.Date(2026, 3, 10, 10, 0, 0, 0, time.UTC)
	for i := 0; i < 5; i++ {
		src := filepath.Join(stagingDir, fmt.Sprintf("chunk-%d.part.ogg", i))
		if err := os.WriteFile(src, bytes.Repeat([]byte{byte('a' + i)}, 1000), 0o644); err != nil {
			t.Fatal(err)
		}
		started := baseTime.Add(time.Duration(i*15) * time.Minute)
		key := backend.ObjectKey("station-a", started, "ogg")
		size, sum, err := backend.PutFromFile(ctx, key, src)
		if err != nil {
			t.Fatalf("PutFromFile: %v", err)
		}
		if err := st.InsertChunk(ctx, store.AudioChunk{
			ID:             fmt.Sprintf("id-%d", i),
			StationID:      "station-a",
			ShowID:         "morning",
			ShowName:       "Morning",
			ObjectKey:      key,
			StorageBackend: backend.Name(),
			StartedAtUTC:   started,
			EndedAtUTC:     started.Add(15 * time.Minute),
			DurationSec:    900,
			SizeBytes:      size,
			SHA256:         sum,
		}); err != nil {
			t.Fatalf("InsertChunk: %v", err)
		}
	}

	// Soft cap 4500 bytes, low watermark 2500 bytes -> should delete oldest 3 chunks (id-0, id-1, id-2), leaving 2000 bytes.
	sweeper := NewRetentionSweeper(backend, st, 4500, 2500, time.Hour, nil, nil)
	res, err := sweeper.SweepOnce(ctx)
	if err != nil {
		t.Fatalf("SweepOnce: %v", err)
	}
	if res.DeletedCount != 3 || res.FreedBytes != 3000 || res.FinalBytes != 2000 {
		t.Fatalf("unexpected sweep result: %+v", res)
	}

	// Verify oldest 3 are marked deleted in DB (metadata preserved!) and newest 2 remain active.
	active, err := st.ListChunks(ctx, store.ChunkFilter{Limit: 10})
	if err != nil {
		t.Fatal(err)
	}
	if len(active) != 2 || active[0].ID != "id-4" || active[1].ID != "id-3" {
		t.Fatalf("unexpected active chunks: %+v", active)
	}
	all, err := st.ListChunks(ctx, store.ChunkFilter{IncludeDeleted: true, Limit: 10})
	if err != nil || len(all) != 5 {
		t.Fatalf("expected all 5 metadata rows preserved, got %d (err=%v)", len(all), err)
	}
}
