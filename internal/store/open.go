package store

import (
	"context"
	"fmt"

	"github.com/cslecours/ontherecord/internal/config"
)

// Open initializes either SQLiteStore or PostgresStore based on cfg.Driver.
func Open(ctx context.Context, cfg config.DatabaseConfig) (Store, error) {
	switch cfg.Driver {
	case "postgres":
		return OpenPostgres(ctx, cfg.DSN)
	case "sqlite", "":
		return OpenSQLite(cfg.Path)
	default:
		return nil, fmt.Errorf("unsupported database driver %q", cfg.Driver)
	}
}

// ImportSQLite copies all audio_chunks and station_state rows from a legacy SQLite
// database into dst (e.g. PostgreSQL 17). Idempotent via ON CONFLICT DO NOTHING.
func ImportSQLite(ctx context.Context, sqlitePath string, dst Store) (chunksImported int, statesImported int, err error) {
	src, err := OpenSQLite(sqlitePath)
	if err != nil {
		return 0, 0, fmt.Errorf("open source sqlite %q: %w", sqlitePath, err)
	}
	defer src.Close()

	offset := 0
	const page = 500
	for {
		batch, err := src.ListChunks(ctx, ChunkFilter{IncludeDeleted: true, Limit: page, Offset: offset})
		if err != nil {
			return chunksImported, statesImported, fmt.Errorf("read sqlite chunks: %w", err)
		}
		if len(batch) == 0 {
			break
		}
		for _, c := range batch {
			if err := dst.InsertChunk(ctx, c); err != nil {
				return chunksImported, statesImported, fmt.Errorf("insert chunk %s: %w", c.ID, err)
			}
			chunksImported++
		}
		if len(batch) < page {
			break
		}
		offset += page
	}

	states, err := src.ListStationStates(ctx)
	if err != nil {
		return chunksImported, statesImported, fmt.Errorf("read sqlite station states: %w", err)
	}
	for _, st := range states {
		if err := dst.UpsertStationState(ctx, st); err != nil {
			return chunksImported, statesImported, fmt.Errorf("upsert station state %s: %w", st.StationID, err)
		}
		statesImported++
	}
	return chunksImported, statesImported, nil
}
