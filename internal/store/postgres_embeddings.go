package store

import (
	"context"
	"errors"
	"fmt"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

func formatVector(v []float32) string {
	var b strings.Builder
	b.Grow(len(v)*10 + 2)
	b.WriteByte('[')
	for i, x := range v {
		if i > 0 {
			b.WriteByte(',')
		}
		b.WriteString(strconv.FormatFloat(float64(x), 'g', 7, 32))
	}
	b.WriteByte(']')
	return b.String()
}

func (p *PostgresStore) ensureVectorExtension(ctx context.Context, conn *pgxpool.Conn) bool {
	var available bool
	if err := conn.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM pg_available_extensions WHERE name = 'vector')`).Scan(&available); err != nil || !available {
		return false
	}
	if _, err := conn.Exec(ctx, `CREATE EXTENSION IF NOT EXISTS vector`); err != nil {
		return false
	}
	if _, err := conn.Exec(ctx, `ALTER TABLE transcript_windows ADD COLUMN IF NOT EXISTS embedding vector`); err != nil {
		return false
	}
	_, _ = conn.Exec(ctx, `ALTER TABLE speakers ADD COLUMN IF NOT EXISTS centroid vector`)
	_, _ = conn.Exec(ctx, `ALTER TABLE speaker_embeddings ADD COLUMN IF NOT EXISTS embedding vector`)
	_, _ = conn.Exec(ctx, `ALTER TABLE watchlist_rules ADD COLUMN IF NOT EXISTS semantic_embedding vector`)
	return true
}

func (p *PostgresStore) ensureVectorHNSWIndex(ctx context.Context, dim int) {
	if !p.vectorReady || dim <= 0 || dim > 2000 {
		return
	}
	if _, loaded := p.hnswDims.LoadOrStore(dim, true); loaded {
		return
	}
	ddl := fmt.Sprintf(
		`CREATE INDEX IF NOT EXISTS idx_transcript_windows_hnsw_%d ON transcript_windows USING hnsw ((embedding::vector(%d)) vector_cosine_ops) WHERE embedding_dim = %d AND embedding IS NOT NULL`,
		dim, dim, dim,
	)
	if _, err := p.pool.Exec(ctx, ddl); err != nil {
		p.hnswDims.Delete(dim)
	}
}

func (p *PostgresStore) HasVectorSupport(_ context.Context) bool {
	return p.vectorReady
}

func (p *PostgresStore) ReplaceChunkWindows(ctx context.Context, chunkID string, windows []TranscriptWindow) error {
	if !p.vectorReady {
		return fmt.Errorf("pgvector extension is not installed in PostgreSQL (use pgvector/pgvector:pg18)")
	}
	tx, err := p.pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	if _, err := tx.Exec(ctx, `DELETE FROM transcript_windows WHERE chunk_id = $1`, chunkID); err != nil {
		return fmt.Errorf("clear chunk windows: %w", err)
	}

	dim := 0
	for _, w := range windows {
		if len(w.Embedding) == 0 {
			continue
		}
		d := w.EmbeddingDim
		if d <= 0 {
			d = len(w.Embedding)
		}
		if dim == 0 {
			dim = d
		}
		if _, err := tx.Exec(ctx, `
			INSERT INTO transcript_windows (
				chunk_id, station_id, show_id, show_name,
				started_at_utc, ended_at_utc, first_segment_id, last_segment_id,
				text, embedding_model, embedding_dim, embedding
			) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::vector)
		`,
			chunkID, w.StationID, w.ShowID, w.ShowName,
			w.StartedAtUTC.UTC(), w.EndedAtUTC.UTC(), w.FirstSegmentID, w.LastSegmentID,
			w.Text, w.EmbeddingModel, d, formatVector(w.Embedding),
		); err != nil {
			return fmt.Errorf("insert transcript window: %w", err)
		}
	}

	if err := tx.Commit(ctx); err != nil {
		return err
	}
	if dim > 0 {
		p.ensureVectorHNSWIndex(ctx, dim)
	}
	return nil
}

func (p *PostgresStore) ListChunksNeedingEmbeddings(ctx context.Context, model string, limit int) ([]AudioChunk, error) {
	if !p.vectorReady {
		return nil, nil
	}
	if limit <= 0 || limit > 200 {
		limit = 20
	}
	rows, err := p.pool.Query(ctx, `
		SELECT c.id, c.station_id, c.show_id, c.show_name, c.object_key, c.storage_backend,
		       c.started_at_utc, c.ended_at_utc, c.duration_sec, c.size_bytes, c.sha256,
		       c.is_partial, c.transcript_status, c.deleted_at_utc
		FROM audio_chunks c
		WHERE c.transcript_status = 'done'
		  AND EXISTS (SELECT 1 FROM transcript_segments s WHERE s.chunk_id = c.id)
		  AND NOT EXISTS (
		      SELECT 1 FROM transcript_windows w
		      WHERE w.chunk_id = c.id AND w.embedding_model = $1 AND w.embedding IS NOT NULL
		  )
		ORDER BY c.started_at_utc DESC
		LIMIT $2
	`, model, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var out []AudioChunk
	for rows.Next() {
		var c AudioChunk
		if err := rows.Scan(
			&c.ID, &c.StationID, &c.ShowID, &c.ShowName, &c.ObjectKey, &c.StorageBackend,
			&c.StartedAtUTC, &c.EndedAtUTC, &c.DurationSec, &c.SizeBytes, &c.SHA256,
			&c.IsPartial, &c.TranscriptStatus, &c.DeletedAtUTC,
		); err != nil {
			return nil, err
		}
		out = append(out, c)
	}
	return out, rows.Err()
}

func (p *PostgresStore) ClaimNextEmbedJob(ctx context.Context, workerID, model string, lease time.Duration) (*AudioChunk, error) {
	if !p.vectorReady {
		return nil, nil
	}
	if lease <= 0 {
		lease = 5 * time.Minute
	}
	now := time.Now().UTC()
	leaseExp := now.Add(lease)
	model = strings.TrimSpace(model)

	tx, err := p.pool.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	// Reclaim expired embed leases.
	_, _ = tx.Exec(ctx, `
		UPDATE audio_chunks
		SET embed_status = 'pending',
		    embed_claimed_by = '',
		    embed_lease_expires_at_utc = NULL
		WHERE embed_status = 'processing'
		  AND embed_lease_expires_at_utc IS NOT NULL
		  AND embed_lease_expires_at_utc < $1
	`, now)

	var c AudioChunk
	err = tx.QueryRow(ctx, `
		SELECT c.id, c.station_id, c.show_id, c.show_name, c.object_key, c.storage_backend,
		       c.started_at_utc, c.ended_at_utc, c.duration_sec, c.size_bytes, c.sha256,
		       c.is_partial, c.transcript_status, c.deleted_at_utc
		FROM audio_chunks c
		WHERE c.deleted_at_utc IS NULL
		  AND c.transcript_status = 'done'
		  AND EXISTS (SELECT 1 FROM transcript_segments s WHERE s.chunk_id = c.id)
		  AND (
		      c.embed_status IN ('pending', 'none')
		      OR (c.embed_status = 'done' AND $1 <> '' AND c.embed_model <> $1)
		  )
		ORDER BY c.started_at_utc DESC
		LIMIT 1
		FOR UPDATE SKIP LOCKED
	`, model).Scan(
		&c.ID, &c.StationID, &c.ShowID, &c.ShowName, &c.ObjectKey, &c.StorageBackend,
		&c.StartedAtUTC, &c.EndedAtUTC, &c.DurationSec, &c.SizeBytes, &c.SHA256,
		&c.IsPartial, &c.TranscriptStatus, &c.DeletedAtUTC,
	)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}

	if _, err := tx.Exec(ctx, `
		UPDATE audio_chunks
		SET embed_status = 'processing',
		    embed_claimed_by = $1,
		    embed_lease_expires_at_utc = $2,
		    embed_attempts = embed_attempts + 1,
		    embed_error = ''
		WHERE id = $3
	`, workerID, leaseExp, c.ID); err != nil {
		return nil, err
	}
	if err := tx.Commit(ctx); err != nil {
		return nil, err
	}
	return &c, nil
}

func (p *PostgresStore) CompleteEmbedJob(ctx context.Context, chunkID, workerID, model string, windows []TranscriptWindow) error {
	if !p.vectorReady {
		return fmt.Errorf("pgvector extension is not installed in PostgreSQL (use pgvector/pgvector:pg18)")
	}
	tx, err := p.pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	if _, err := tx.Exec(ctx, `DELETE FROM transcript_windows WHERE chunk_id = $1`, chunkID); err != nil {
		return fmt.Errorf("clear chunk windows: %w", err)
	}

	dim := 0
	for _, w := range windows {
		if len(w.Embedding) == 0 {
			continue
		}
		d := w.EmbeddingDim
		if d <= 0 {
			d = len(w.Embedding)
		}
		if dim == 0 {
			dim = d
		}
		if _, err := tx.Exec(ctx, `
			INSERT INTO transcript_windows (
				chunk_id, station_id, show_id, show_name,
				started_at_utc, ended_at_utc, first_segment_id, last_segment_id,
				text, embedding_model, embedding_dim, embedding
			) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::vector)
		`,
			chunkID, w.StationID, w.ShowID, w.ShowName,
			w.StartedAtUTC.UTC(), w.EndedAtUTC.UTC(), w.FirstSegmentID, w.LastSegmentID,
			w.Text, w.EmbeddingModel, d, formatVector(w.Embedding),
		); err != nil {
			return fmt.Errorf("insert transcript window: %w", err)
		}
	}

	if _, err := tx.Exec(ctx, `
		UPDATE audio_chunks
		SET embed_status = 'done',
		    embed_claimed_by = $1,
		    embed_lease_expires_at_utc = NULL,
		    embed_error = '',
		    embed_model = $2
		WHERE id = $3
	`, workerID, strings.TrimSpace(model), chunkID); err != nil {
		return fmt.Errorf("mark embed done: %w", err)
	}

	if err := tx.Commit(ctx); err != nil {
		return err
	}
	if dim > 0 {
		p.ensureVectorHNSWIndex(ctx, dim)
	}
	return nil
}

func (p *PostgresStore) FailEmbedJob(ctx context.Context, chunkID, workerID, errMsg string, retryable bool) error {
	status := "failed"
	if retryable {
		var attempts int
		_ = p.pool.QueryRow(ctx, `SELECT embed_attempts FROM audio_chunks WHERE id = $1`, chunkID).Scan(&attempts)
		if attempts < 3 {
			status = "pending"
		}
	}
	_, err := p.pool.Exec(ctx, `
		UPDATE audio_chunks
		SET embed_status = $1,
		    embed_claimed_by = CASE WHEN $1 = 'pending' THEN '' ELSE $2 END,
		    embed_lease_expires_at_utc = NULL,
		    embed_error = $3
		WHERE id = $4
	`, status, workerID, strings.TrimSpace(errMsg), chunkID)
	return err
}

func (p *PostgresStore) RetryEmbedJob(ctx context.Context, chunkID string) error {
	tag, err := p.pool.Exec(ctx, `
		UPDATE audio_chunks
		SET embed_status = 'pending',
		    embed_claimed_by = '',
		    embed_lease_expires_at_utc = NULL,
		    embed_attempts = 0,
		    embed_error = ''
		WHERE id = $1
		  AND deleted_at_utc IS NULL
		  AND transcript_status = 'done'
	`, chunkID)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return ErrNotFound
	}
	return nil
}

func (p *PostgresStore) RetryFailedEmbedJobs(ctx context.Context) (int64, error) {
	tag, err := p.pool.Exec(ctx, `
		UPDATE audio_chunks
		SET embed_status = 'pending',
		    embed_claimed_by = '',
		    embed_lease_expires_at_utc = NULL,
		    embed_attempts = 0,
		    embed_error = ''
		WHERE deleted_at_utc IS NULL
		  AND transcript_status = 'done'
		  AND embed_status = 'failed'
	`)
	if err != nil {
		return 0, err
	}
	return tag.RowsAffected(), nil
}

func (p *PostgresStore) EmbeddingStats(ctx context.Context, model string) (EmbeddingStats, error) {
	stats := EmbeddingStats{
		VectorReady: p.vectorReady,
		Model:       model,
	}
	if !p.vectorReady {
		return stats, nil
	}
	err := p.pool.QueryRow(ctx, `
		SELECT
			(SELECT COUNT(*) FROM transcript_windows WHERE ($1 = '' OR embedding_model = $1) AND embedding IS NOT NULL),
			(SELECT COUNT(DISTINCT chunk_id) FROM transcript_windows WHERE ($1 = '' OR embedding_model = $1) AND embedding IS NOT NULL),
			(SELECT COUNT(*) FROM audio_chunks c
			 WHERE c.deleted_at_utc IS NULL
			   AND c.transcript_status = 'done'
			   AND EXISTS (SELECT 1 FROM transcript_segments s WHERE s.chunk_id = c.id)
			   AND (
			       c.embed_status IN ('pending', 'none')
			       OR (c.embed_status = 'done' AND $1 <> '' AND c.embed_model <> $1)
			   )),
			(SELECT COUNT(*) FROM audio_chunks c
			 WHERE c.deleted_at_utc IS NULL
			   AND c.transcript_status = 'done'
			   AND c.embed_status = 'processing'),
			(SELECT COUNT(*) FROM audio_chunks c
			 WHERE c.deleted_at_utc IS NULL
			   AND c.transcript_status = 'done'
			   AND c.embed_status = 'failed')
	`, model).Scan(
		&stats.TotalWindows,
		&stats.EmbeddedChunks,
		&stats.PendingChunks,
		&stats.ProcessingChunks,
		&stats.FailedChunks,
	)
	if err != nil {
		return stats, err
	}
	return stats, nil
}

func (p *PostgresStore) SearchSemanticWindows(ctx context.Context, filter SemanticSearchFilter) ([]SemanticHit, error) {
	if !p.vectorReady || len(filter.Embedding) == 0 {
		return nil, nil
	}
	limit := filter.Limit
	if limit <= 0 || limit > 200 {
		limit = 50
	}
	dim := len(filter.Embedding)
	vecLiteral := formatVector(filter.Embedding)

	distExpr := "embedding <=> $1::vector"
	if dim <= 2000 {
		distExpr = fmt.Sprintf("(embedding::vector(%d)) <=> ($1::vector(%d))", dim, dim)
	}

	args := []any{vecLiteral, dim}
	conds := []string{
		"embedding IS NOT NULL",
		"embedding_dim = $2",
	}
	nextArg := 3

	if filter.Model != "" {
		conds = append(conds, fmt.Sprintf("embedding_model = $%d", nextArg))
		args = append(args, filter.Model)
		nextArg++
	}
	if filter.StationID != "" {
		conds = append(conds, fmt.Sprintf("station_id = $%d", nextArg))
		args = append(args, filter.StationID)
		nextArg++
	}
	if filter.ShowID != "" {
		conds = append(conds, fmt.Sprintf("show_id = $%d", nextArg))
		args = append(args, filter.ShowID)
		nextArg++
	}
	if filter.SpeakerID != "" {
		conds = append(conds, fmt.Sprintf(`EXISTS (
			SELECT 1 FROM transcript_segments s
			WHERE s.chunk_id = transcript_windows.chunk_id
			  AND s.speaker_id = $%d
			  AND (
			      CASE
			          WHEN transcript_windows.first_segment_id > 0
			           AND transcript_windows.last_segment_id >= transcript_windows.first_segment_id
			          THEN s.id BETWEEN transcript_windows.first_segment_id AND transcript_windows.last_segment_id
			          ELSE s.started_at_utc < transcript_windows.ended_at_utc AND s.ended_at_utc > transcript_windows.started_at_utc
			      END
			  )
		)`, nextArg))
		args = append(args, filter.SpeakerID)
		nextArg++
	}
	if filter.FromUTC != nil {
		conds = append(conds, fmt.Sprintf("ended_at_utc >= $%d", nextArg))
		args = append(args, filter.FromUTC.UTC())
		nextArg++
	}
	if filter.ToUTC != nil {
		conds = append(conds, fmt.Sprintf("started_at_utc < $%d", nextArg))
		args = append(args, filter.ToUTC.UTC())
		nextArg++
	}

	args = append(args, limit)
	limitArg := nextArg
	nextArg++

	args = append(args, filter.SpeakerID)
	speakerAttrArg := nextArg

	query := fmt.Sprintf(`
		WITH matched AS (
			SELECT id, chunk_id, station_id, show_id, show_name,
			       started_at_utc, ended_at_utc, first_segment_id, last_segment_id,
			       text, embedding_model, embedding_dim,
			       GREATEST(0.0, 1.0 - (%s)) AS similarity
			FROM transcript_windows
			WHERE %s
			ORDER BY %s ASC
			LIMIT $%d
		)
		SELECT m.id, m.chunk_id, m.station_id, m.show_id, m.show_name,
		       m.started_at_utc, m.ended_at_utc, m.first_segment_id, m.last_segment_id,
		       m.text, m.embedding_model, m.embedding_dim, m.similarity,
		       COALESCE(sp.speaker_id, ''),
		       COALESCE(sp.speaker_name, '')
		FROM matched m
		LEFT JOIN LATERAL (
			SELECT s.speaker_id,
			       COALESCE(
			           NULLIF(k.display_name, ''),
			           CASE WHEN k.seq_num > 0 THEN 'Speaker #' || k.seq_num::text ELSE '' END,
			           ''
			       ) AS speaker_name
			FROM transcript_segments s
			LEFT JOIN speakers k ON k.id = s.speaker_id
			WHERE s.chunk_id = m.chunk_id
			  AND s.speaker_id <> ''
			  AND ($%d = '' OR s.speaker_id = $%d)
			  AND (
			      CASE
			          WHEN m.first_segment_id > 0 AND m.last_segment_id >= m.first_segment_id
			          THEN s.id BETWEEN m.first_segment_id AND m.last_segment_id
			          ELSE s.started_at_utc < m.ended_at_utc AND s.ended_at_utc > m.started_at_utc
			      END
			  )
			GROUP BY s.speaker_id, k.display_name, k.seq_num
			ORDER BY SUM(GREATEST(0, EXTRACT(EPOCH FROM (s.ended_at_utc - s.started_at_utc)))) DESC, COUNT(*) DESC
			LIMIT 1
		) sp ON TRUE
		ORDER BY m.similarity DESC, m.started_at_utc DESC
	`, distExpr, strings.Join(conds, " AND "), distExpr, limitArg, speakerAttrArg, speakerAttrArg)

	hasSelectiveFilter := filter.SpeakerID != "" || filter.StationID != "" || filter.ShowID != "" || filter.FromUTC != nil || filter.ToUTC != nil
	var (
		rows pgx.Rows
		err  error
	)
	if hasSelectiveFilter {
		tx, txErr := p.pool.BeginTx(ctx, pgx.TxOptions{AccessMode: pgx.ReadOnly})
		if txErr != nil {
			return nil, txErr
		}
		defer func() { _ = tx.Rollback(ctx) }()

		// Enable pgvector >=0.8 HNSW iterative scan so selective post-filters (such as
		// speaker_id) keep scanning instead of exhausting ef_search and returning 0 rows.
		_, _ = tx.Exec(ctx, "SAVEPOINT sp_hnsw_iter")
		if _, iterErr := tx.Exec(ctx, "SET LOCAL hnsw.iterative_scan = relaxed_order"); iterErr != nil {
			_, _ = tx.Exec(ctx, "ROLLBACK TO SAVEPOINT sp_hnsw_iter")
		} else {
			_, _ = tx.Exec(ctx, "RELEASE SAVEPOINT sp_hnsw_iter")
		}

		rows, err = tx.Query(ctx, query, args...)
	} else {
		rows, err = p.pool.Query(ctx, query, args...)
	}
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var out []SemanticHit
	for rows.Next() {
		var h SemanticHit
		if err := rows.Scan(
			&h.ID, &h.ChunkID, &h.StationID, &h.ShowID, &h.ShowName,
			&h.StartedAtUTC, &h.EndedAtUTC, &h.FirstSegmentID, &h.LastSegmentID,
			&h.Text, &h.EmbeddingModel, &h.EmbeddingDim, &h.Similarity,
			&h.SpeakerID, &h.SpeakerName,
		); err != nil {
			return nil, err
		}
		if filter.MinSimilarity > 0 && h.Similarity < filter.MinSimilarity {
			continue
		}
		out = append(out, h)
	}
	return out, rows.Err()
}

func (p *PostgresStore) FindRelatedWindows(ctx context.Context, filter RelatedFilter) ([]SemanticHit, error) {
	if !p.vectorReady || filter.StationID == "" || filter.AtUTC.IsZero() {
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

	// Find the anchor window covering AtUTC (or nearest within ±5 minutes on the same station).
	var (
		anchorID    int64
		anchorDim   int
		anchorModel string
		anchorVec   string
	)
	atUTC := filter.AtUTC.UTC()
	err := p.pool.QueryRow(ctx, `
		SELECT id, embedding_dim, embedding_model, embedding::text
		FROM transcript_windows
		WHERE station_id = $1
		  AND ($2 = '' OR embedding_model = $2)
		  AND embedding IS NOT NULL
		  AND started_at_utc <= $3
		  AND ended_at_utc >= $4
		ORDER BY
		  CASE WHEN started_at_utc <= $5 AND ended_at_utc >= $5 THEN 0 ELSE 1 END ASC,
		  ABS(EXTRACT(EPOCH FROM (started_at_utc - $5))) ASC
		LIMIT 1
	`, filter.StationID, filter.Model, atUTC.Add(5*time.Minute), atUTC.Add(-5*time.Minute), atUTC).Scan(
		&anchorID, &anchorDim, &anchorModel, &anchorVec,
	)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}

	distExpr := "embedding <=> $1::vector"
	if anchorDim > 0 && anchorDim <= 2000 {
		distExpr = fmt.Sprintf("(embedding::vector(%d)) <=> ($1::vector(%d))", anchorDim, anchorDim)
	}

	args := []any{anchorVec, anchorDim, anchorModel, anchorID, filter.StationID}
	conds := []string{
		"embedding IS NOT NULL",
		"embedding_dim = $2",
		"embedding_model = $3",
		"id <> $4",
	}
	nextArg := 6

	if filter.ExcludeSameStation {
		conds = append(conds, "station_id <> $5")
	} else {
		conds = append(conds, fmt.Sprintf("(station_id <> $5 OR started_at_utc < $%d OR started_at_utc > $%d)", nextArg, nextArg+1))
		args = append(args, atUTC.Add(-excludeWithin), atUTC.Add(excludeWithin))
		nextArg += 2
	}

	args = append(args, limit)
	limitArg := nextArg

	query := fmt.Sprintf(`
		SELECT id, chunk_id, station_id, show_id, show_name,
		       started_at_utc, ended_at_utc, first_segment_id, last_segment_id,
		       text, embedding_model, embedding_dim,
		       GREATEST(0.0, 1.0 - (%s)) AS similarity
		FROM transcript_windows
		WHERE %s
		ORDER BY %s ASC
		LIMIT $%d
	`, distExpr, strings.Join(conds, " AND "), distExpr, limitArg)

	rows, err := p.pool.Query(ctx, query, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var out []SemanticHit
	for rows.Next() {
		var h SemanticHit
		if err := rows.Scan(
			&h.ID, &h.ChunkID, &h.StationID, &h.ShowID, &h.ShowName,
			&h.StartedAtUTC, &h.EndedAtUTC, &h.FirstSegmentID, &h.LastSegmentID,
			&h.Text, &h.EmbeddingModel, &h.EmbeddingDim, &h.Similarity,
		); err != nil {
			return nil, err
		}
		if filter.MinSimilarity > 0 && h.Similarity < filter.MinSimilarity {
			continue
		}
		out = append(out, h)
	}
	return out, rows.Err()
}

func (p *PostgresStore) ListEmbeddedWindows(ctx context.Context, model string, fromUTC, toUTC time.Time, stationID string, limit int) ([]TranscriptWindow, error) {
	if !p.vectorReady {
		return nil, nil
	}
	if limit <= 0 {
		limit = 8000
	} else if limit > 20000 {
		limit = 20000
	}
	conds := []string{
		"embedding IS NOT NULL",
		"started_at_utc >= $1",
		"started_at_utc < $2",
	}
	args := []any{fromUTC.UTC(), toUTC.UTC()}
	nextArg := 3

	if m := strings.TrimSpace(model); m != "" {
		conds = append(conds, fmt.Sprintf("embedding_model = $%d", nextArg))
		args = append(args, m)
		nextArg++
	}
	if st := strings.TrimSpace(stationID); st != "" {
		conds = append(conds, fmt.Sprintf("station_id = $%d", nextArg))
		args = append(args, st)
		nextArg++
	}
	whereClause := strings.Join(conds, " AND ")

	var total int64
	if err := p.pool.QueryRow(ctx, "SELECT COUNT(*) FROM transcript_windows WHERE "+whereClause, args...).Scan(&total); err != nil {
		return nil, err
	}
	if total == 0 {
		return nil, nil
	}

	var (
		query     string
		queryArgs []any
	)
	if total <= int64(limit) {
		queryArgs = append(append([]any(nil), args...), limit)
		query = fmt.Sprintf(`
			SELECT id, chunk_id, station_id, show_id, show_name,
			       started_at_utc, ended_at_utc, first_segment_id, last_segment_id,
			       text, embedding_model, embedding_dim, embedding::text
			FROM transcript_windows
			WHERE %s
			ORDER BY started_at_utc ASC, id ASC
			LIMIT $%d
		`, whereClause, nextArg)
	} else {
		limitArg := nextArg
		totalArg := nextArg + 1
		queryArgs = append(append([]any(nil), args...), int64(limit), total)
		query = fmt.Sprintf(`
			WITH ranked AS (
				SELECT id, chunk_id, station_id, show_id, show_name,
				       started_at_utc, ended_at_utc, first_segment_id, last_segment_id,
				       text, embedding_model, embedding_dim, embedding::text AS vec_text,
				       ROW_NUMBER() OVER (PARTITION BY station_id ORDER BY started_at_utc ASC, id ASC) AS rn,
				       COUNT(*) OVER (PARTITION BY station_id) AS st_total
				FROM transcript_windows
				WHERE %s
			),
			sampled AS (
				SELECT *,
				       GREATEST(1::bigint, (st_total * $%d::bigint) / $%d::bigint) AS st_limit
				FROM ranked
			)
			SELECT id, chunk_id, station_id, show_id, show_name,
			       started_at_utc, ended_at_utc, first_segment_id, last_segment_id,
			       text, embedding_model, embedding_dim, vec_text
			FROM sampled
			WHERE st_limit >= st_total
			   OR rn = 1
			   OR (((rn - 1) * st_limit) / st_total) > (((rn - 2) * st_limit) / st_total)
			ORDER BY started_at_utc ASC, id ASC
			LIMIT $%d
		`, whereClause, limitArg, totalArg, limitArg)
	}

	rows, err := p.pool.Query(ctx, query, queryArgs...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var out []TranscriptWindow
	for rows.Next() {
		var w TranscriptWindow
		var vecText string
		if err := rows.Scan(
			&w.ID, &w.ChunkID, &w.StationID, &w.ShowID, &w.ShowName,
			&w.StartedAtUTC, &w.EndedAtUTC, &w.FirstSegmentID, &w.LastSegmentID,
			&w.Text, &w.EmbeddingModel, &w.EmbeddingDim, &vecText,
		); err != nil {
			return nil, err
		}
		w.Embedding = parseVectorText(vecText)
		if len(w.Embedding) == 0 {
			continue
		}
		out = append(out, w)
	}
	return out, rows.Err()
}
