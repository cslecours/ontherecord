package store

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"sort"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/cslecours/ontherecord/internal/config"
)

func (p *PostgresStore) ensureSpeakerHNSWIndex(dim int) {
	if !p.vectorReady || dim <= 0 || dim > 2000 {
		return
	}
	if _, loaded := p.speakerHnswDims.LoadOrStore(dim, true); loaded {
		return
	}
	go func() {
		idxCtx, cancel := context.WithTimeout(context.Background(), 10*time.Minute)
		defer cancel()

		indexes := []struct {
			name string
			ddl  string
		}{
			{
				name: fmt.Sprintf("idx_speaker_embeddings_hnsw_%d", dim),
				ddl: fmt.Sprintf(
					`CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_speaker_embeddings_hnsw_%[1]d ON speaker_embeddings USING hnsw ((embedding::vector(%[1]d)) vector_cosine_ops) WHERE embedding_dim = %[1]d AND embedding IS NOT NULL`,
					dim,
				),
			},
			{
				name: fmt.Sprintf("idx_speakers_centroid_hnsw_%d", dim),
				ddl: fmt.Sprintf(
					`CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_speakers_centroid_hnsw_%[1]d ON speakers USING hnsw ((centroid::vector(%[1]d)) vector_cosine_ops) WHERE embedding_dim = %[1]d AND centroid IS NOT NULL`,
					dim,
				),
			},
		}

		for _, idx := range indexes {
			var valid bool
			if err := p.pool.QueryRow(idxCtx, `
				SELECT EXISTS (
					SELECT 1
					FROM pg_class c
					JOIN pg_index i ON i.indexrelid = c.oid
					WHERE c.relname = $1
					  AND pg_table_is_visible(c.oid)
					  AND i.indisvalid
				)
			`, idx.name).Scan(&valid); err != nil {
				p.speakerHnswDims.Delete(dim)
				return
			}
			if valid {
				continue
			}
			if _, err := p.pool.Exec(idxCtx, idx.ddl); err != nil {
				p.speakerHnswDims.Delete(dim)
				return
			}
		}
	}()
}

func (p *PostgresStore) MarkChunkSpeakerPending(ctx context.Context, chunkID string) error {
	_, err := p.pool.Exec(ctx, `
		UPDATE audio_chunks
		SET speaker_status = 'pending',
		    speaker_claimed_by = '',
		    speaker_lease_expires_at_utc = NULL,
		    speaker_attempts = 0,
		    speaker_error = ''
		WHERE id = $1
		  AND transcript_status = 'done'
		  AND deleted_at_utc IS NULL
	`, chunkID)
	return err
}

func (p *PostgresStore) QueueSpeakerBackfill(ctx context.Context, stationID string) (int64, error) {
	var (
		query string
		args  []any
	)
	if strings.TrimSpace(stationID) != "" {
		query = `
			UPDATE audio_chunks c
			SET speaker_status = 'pending',
			    speaker_claimed_by = '',
			    speaker_lease_expires_at_utc = NULL,
			    speaker_attempts = 0,
			    speaker_error = ''
			WHERE c.deleted_at_utc IS NULL
			  AND c.transcript_status = 'done'
			  AND c.speaker_status IN ('none', 'failed')
			  AND c.station_id = $1
			  AND EXISTS (SELECT 1 FROM transcript_segments s WHERE s.chunk_id = c.id)
		`
		args = []any{strings.TrimSpace(stationID)}
	} else {
		query = `
			UPDATE audio_chunks c
			SET speaker_status = 'pending',
			    speaker_claimed_by = '',
			    speaker_lease_expires_at_utc = NULL,
			    speaker_attempts = 0,
			    speaker_error = ''
			WHERE c.deleted_at_utc IS NULL
			  AND c.transcript_status = 'done'
			  AND c.speaker_status IN ('none', 'failed')
			  AND EXISTS (SELECT 1 FROM transcript_segments s WHERE s.chunk_id = c.id)
		`
	}
	tag, err := p.pool.Exec(ctx, query, args...)
	if err != nil {
		return 0, err
	}
	return tag.RowsAffected(), nil
}

func (p *PostgresStore) ClaimNextSpeakerJob(ctx context.Context, workerID string, lease time.Duration) (*ClaimedSpeakerJob, error) {
	if lease <= 0 {
		lease = 20 * time.Minute
	}
	now := time.Now().UTC()
	leaseExp := now.Add(lease)

	tx, err := p.pool.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	// Reclaim any expired speaker leases first.
	_, _ = tx.Exec(ctx, `
		UPDATE audio_chunks
		SET speaker_status = 'pending',
		    speaker_claimed_by = '',
		    speaker_lease_expires_at_utc = NULL
		WHERE speaker_status = 'processing'
		  AND speaker_lease_expires_at_utc IS NOT NULL
		  AND speaker_lease_expires_at_utc < $1
	`, now)

	var c AudioChunk
	err = tx.QueryRow(ctx, `
		SELECT id, station_id, show_id, show_name, object_key, storage_backend,
		       started_at_utc, ended_at_utc, duration_sec, size_bytes, sha256,
		       is_partial, transcript_status, deleted_at_utc
		FROM audio_chunks
		WHERE deleted_at_utc IS NULL
		  AND transcript_status = 'done'
		  AND speaker_status = 'pending'
		  AND EXISTS (SELECT 1 FROM transcript_segments s WHERE s.chunk_id = audio_chunks.id)
		ORDER BY started_at_utc DESC
		LIMIT 1
		FOR UPDATE SKIP LOCKED
	`).Scan(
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
		SET speaker_status = 'processing',
		    speaker_claimed_by = $1,
		    speaker_lease_expires_at_utc = $2,
		    speaker_attempts = speaker_attempts + 1,
		    speaker_error = ''
		WHERE id = $3
	`, workerID, leaseExp, c.ID); err != nil {
		return nil, err
	}

	rows, err := tx.Query(ctx, `
		SELECT id, started_at_utc, ended_at_utc
		FROM transcript_segments
		WHERE chunk_id = $1
		ORDER BY started_at_utc ASC, id ASC
	`, c.ID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	segs := make([]SpeakerJobSegment, 0)
	for rows.Next() {
		var id int64
		var sUTC, eUTC time.Time
		if err := rows.Scan(&id, &sUTC, &eUTC); err != nil {
			return nil, err
		}
		startSec := sUTC.Sub(c.StartedAtUTC).Seconds()
		endSec := eUTC.Sub(c.StartedAtUTC).Seconds()
		if startSec < 0 {
			startSec = 0
		}
		if endSec < startSec {
			endSec = startSec
		}
		segs = append(segs, SpeakerJobSegment{
			ID:       id,
			StartSec: math.Round(startSec*100) / 100,
			EndSec:   math.Round(endSec*100) / 100,
		})
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}

	if err := tx.Commit(ctx); err != nil {
		return nil, err
	}
	return &ClaimedSpeakerJob{Chunk: c, Segments: segs}, nil
}

func (p *PostgresStore) FailSpeakerJob(ctx context.Context, chunkID, workerID, errMsg string, retryable bool) error {
	workerID = strings.TrimSpace(workerID)
	_, err := p.pool.Exec(ctx, `
		UPDATE audio_chunks
		SET speaker_status = CASE WHEN $1 AND speaker_attempts < 3 THEN 'pending' ELSE 'failed' END,
		    speaker_claimed_by = CASE WHEN $1 AND speaker_attempts < 3 THEN '' ELSE $2 END,
		    speaker_lease_expires_at_utc = NULL,
		    speaker_error = $3
		WHERE id = $4
		  AND speaker_status = 'processing'
		  AND ($2 = '' OR speaker_claimed_by = '' OR speaker_claimed_by = $2)
	`, retryable, workerID, strings.TrimSpace(errMsg), chunkID)
	return err
}

func (p *PostgresStore) recomputeSpeakerCentroidTx(ctx context.Context, tx pgx.Tx, speakerID string) error {
	return p.recomputeSpeakerCentroidWithSeenTx(ctx, tx, speakerID, nil, nil)
}

func (p *PostgresStore) recomputeSpeakerCentroidWithSeenTx(
	ctx context.Context,
	tx pgx.Tx,
	speakerID string,
	seenStart, seenEnd *time.Time,
) error {
	rows, err := tx.Query(ctx, `
		SELECT embedding::text, speech_sec
		FROM speaker_embeddings
		WHERE speaker_id = $1 AND embedding IS NOT NULL
		ORDER BY created_at_utc DESC
		LIMIT 50
	`, speakerID)
	if err != nil {
		return err
	}
	defer rows.Close()

	var vecs [][]float32
	var weights []float64
	for rows.Next() {
		var vecText string
		var speechSec float64
		if err := rows.Scan(&vecText, &speechSec); err != nil {
			return err
		}
		if v := parseVectorText(vecText); len(v) > 0 {
			vecs = append(vecs, v)
			if speechSec <= 0 {
				speechSec = 1
			}
			weights = append(weights, speechSec)
		}
	}
	if err := rows.Err(); err != nil {
		return err
	}
	centroid := weightedAverageEmbeddings(vecs, weights)
	if len(centroid) > 0 && p.vectorReady {
		_, err = tx.Exec(ctx, `
			UPDATE speakers
			SET centroid = $1::vector,
			    embedding_dim = $2,
			    sample_count = agg.cnt,
			    total_speech_sec = agg.speech,
			    first_seen_at_utc = COALESCE(LEAST(first_seen_at_utc, $4::timestamptz), first_seen_at_utc),
			    last_seen_at_utc = COALESCE(GREATEST(last_seen_at_utc, $5::timestamptz), last_seen_at_utc),
			    updated_at_utc = NOW()
			FROM (
				SELECT COUNT(*)::INTEGER AS cnt,
				       COALESCE(SUM(speech_sec), 0) AS speech
				FROM speaker_embeddings
				WHERE speaker_id = $3
			) agg
			WHERE id = $3
		`, formatVector(centroid), len(centroid), speakerID, seenStart, seenEnd)
		return err
	}
	_, err = tx.Exec(ctx, `
		UPDATE speakers
		SET sample_count = agg.cnt,
		    total_speech_sec = agg.speech,
		    first_seen_at_utc = COALESCE(LEAST(first_seen_at_utc, $2::timestamptz), first_seen_at_utc),
		    last_seen_at_utc = COALESCE(GREATEST(last_seen_at_utc, $3::timestamptz), last_seen_at_utc),
		    updated_at_utc = NOW()
		FROM (
			SELECT COUNT(*)::INTEGER AS cnt,
			       COALESCE(SUM(speech_sec), 0) AS speech
			FROM speaker_embeddings
			WHERE speaker_id = $1
		) agg
		WHERE id = $1
	`, speakerID, seenStart, seenEnd)
	return err
}

func (p *PostgresStore) SaveChunkSpeakers(
	ctx context.Context,
	chunkID, workerID, model string,
	speakers []LocalSpeakerInput,
	assignments []SegmentSpeakerAssignment,
	cfg config.SpeakersConfig,
) (int, error) {
	if !p.vectorReady {
		return 0, fmt.Errorf("pgvector extension is not installed in PostgreSQL")
	}
	chunk, err := p.GetChunk(ctx, chunkID)
	if err != nil {
		return 0, err
	}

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

	tx, err := p.pool.Begin(ctx)
	if err != nil {
		return 0, err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	// Idempotent re-run: remove previous exemplars for this chunk and clear prior segment speaker links.
	var affectedSpeakers []string
	prevRows, err := tx.Query(ctx, `SELECT DISTINCT speaker_id FROM speaker_embeddings WHERE chunk_id = $1`, chunkID)
	if err != nil {
		return 0, err
	}
	for prevRows.Next() {
		var sid string
		if err := prevRows.Scan(&sid); err == nil && sid != "" {
			affectedSpeakers = append(affectedSpeakers, sid)
		}
	}
	prevRows.Close()

	if _, err := tx.Exec(ctx, `DELETE FROM speaker_embeddings WHERE chunk_id = $1`, chunkID); err != nil {
		return 0, err
	}
	if _, err := tx.Exec(ctx, `UPDATE transcript_segments SET speaker_id = NULL, speaker_confidence = 0 WHERE chunk_id = $1`, chunkID); err != nil {
		return 0, err
	}

	// Fetch speakers active in immediately adjacent chunks on the same station (±5 min around boundaries).
	adjacentSpeakers := make(map[string]struct{})
	if adjacentBoost > 0 && chunk.StationID != "" {
		adjStart := chunk.StartedAtUTC.UTC().Add(-5 * time.Minute)
		adjEnd := chunk.EndedAtUTC.UTC().Add(5 * time.Minute)
		adjRows, err := tx.Query(ctx, `
			SELECT DISTINCT se.speaker_id
			FROM audio_chunks ac
			JOIN speaker_embeddings se ON se.chunk_id = ac.id
			WHERE ac.station_id = $1
			  AND ac.id <> $2
			  AND ac.deleted_at_utc IS NULL
			  AND ac.ended_at_utc >= $3
			  AND ac.started_at_utc <= $4
			  AND se.embedding_model = $5
		`, chunk.StationID, chunkID, adjStart, adjEnd, model)
		if err != nil {
			return 0, fmt.Errorf("lookup adjacent chunk speakers: %w", err)
		}
		for adjRows.Next() {
			var sid string
			if err := adjRows.Scan(&sid); err == nil && sid != "" {
				adjacentSpeakers[sid] = struct{}{}
			}
		}
		adjRows.Close()
		if err := adjRows.Err(); err != nil {
			return 0, fmt.Errorf("scan adjacent chunk speakers: %w", err)
		}
	}

	adjIDs := make([]string, 0, len(adjacentSpeakers))
	for sid := range adjacentSpeakers {
		adjIDs = append(adjIDs, sid)
	}
	sort.Strings(adjIDs)

	type resolvedLocal struct {
		speakerID  string
		confidence float64
	}
	resolved := make(map[string]resolvedLocal, len(speakers))
	usedSpeakers := make(map[string]struct{})
	touchedSpeakers := make(map[string]struct{})
	matchedSeen := make(map[string]bool)
	for _, sid := range affectedSpeakers {
		touchedSpeakers[sid] = struct{}{}
	}
	dim := 0

	for _, ls := range speakers {
		localID := strings.TrimSpace(ls.LocalID)
		if localID == "" {
			continue
		}
		normVec := normalizeEmbedding(ls.Embedding)
		if len(normVec) == 0 {
			continue
		}
		if dim == 0 {
			dim = len(normVec)
		}
		vecStr := formatVector(normVec)

		// Query top nearest exemplars, speaker centroids, and adjacent-chunk speakers using
		// HNSW-eligible vector(dim) expressions when dim <= 2000 so matching scales cleanly
		// past tens of thousands of speakers.
		var (
			candRows pgx.Rows
			candErr  error
		)
		vecDim := len(normVec)
		if vecDim > 0 && vecDim <= 2000 {
			candSQL := fmt.Sprintf(`
				WITH top_exemplars AS (
					SELECT speaker_id,
					       (1.0 - ((embedding::vector(%[1]d)) <=> $1::vector(%[1]d))) AS sim
					FROM speaker_embeddings
					WHERE embedding_dim = %[1]d
					  AND embedding IS NOT NULL
					  AND embedding_model = $2
					ORDER BY (embedding::vector(%[1]d)) <=> $1::vector(%[1]d) ASC
					LIMIT 64
				),
				top_centroids AS (
					SELECT id AS speaker_id,
					       (1.0 - ((centroid::vector(%[1]d)) <=> $1::vector(%[1]d))) AS sim
					FROM speakers
					WHERE embedding_dim = %[1]d
					  AND centroid IS NOT NULL
					  AND embedding_model = $2
					ORDER BY (centroid::vector(%[1]d)) <=> $1::vector(%[1]d) ASC
					LIMIT 16
				),
				adj_exemplars AS (
					SELECT speaker_id,
					       MAX(1.0 - ((embedding::vector(%[1]d)) <=> $1::vector(%[1]d))) AS sim
					FROM speaker_embeddings
					WHERE speaker_id = ANY($4::text[])
					  AND embedding_dim = %[1]d
					  AND embedding IS NOT NULL
					  AND embedding_model = $2
					GROUP BY speaker_id
				),
				combined AS (
					SELECT speaker_id, sim FROM top_exemplars
					UNION ALL
					SELECT speaker_id, sim FROM top_centroids
					UNION ALL
					SELECT speaker_id, sim FROM adj_exemplars
				)
				SELECT c.speaker_id,
				       MAX(c.sim) AS max_sim,
				       CASE WHEN $3 <> '' THEN EXISTS (
				           SELECT 1 FROM speaker_embeddings s2
				           WHERE s2.speaker_id = c.speaker_id AND s2.show_id = $3
				       ) ELSE FALSE END AS same_show
				FROM combined c
				GROUP BY c.speaker_id
				ORDER BY max_sim DESC
				LIMIT 12
			`, vecDim)
			candRows, candErr = tx.Query(ctx, candSQL, vecStr, model, chunk.ShowID, adjIDs)
		} else {
			candRows, candErr = tx.Query(ctx, `
				SELECT se.speaker_id,
				       MAX(1.0 - (se.embedding <=> $1::vector)) AS max_sim,
				       BOOL_OR(se.show_id <> '' AND se.show_id = $4) AS same_show
				FROM speaker_embeddings se
				WHERE se.embedding_model = $2
				  AND se.embedding_dim = $3
				  AND se.embedding IS NOT NULL
				GROUP BY se.speaker_id
				ORDER BY max_sim DESC
				LIMIT 12
			`, vecStr, model, vecDim, chunk.ShowID)
		}
		if candErr != nil {
			return 0, fmt.Errorf("match speaker embeddings: %w", candErr)
		}
		bestID := ""
		bestScore := 0.0
		for candRows.Next() {
			var sid string
			var sim float64
			var sameShow bool
			if err := candRows.Scan(&sid, &sim, &sameShow); err != nil {
				candRows.Close()
				return 0, err
			}
			_, alreadyUsed := usedSpeakers[sid]
			bonus := 0.0
			if !alreadyUsed {
				if sameShow && chunk.ShowID != "" && showBoost > bonus {
					bonus = showBoost
				}
				if _, isAdj := adjacentSpeakers[sid]; isAdj && adjacentBoost > bonus {
					bonus = adjacentBoost
				}
			}
			// Already-used speakers in the same chunk receive no contextual boost so borderline
			// different voices don't collide, while genuine intra-chunk over-splits whose raw
			// similarity clears threshold still coalesce instead of minting duplicate profiles.
			score := math.Min(1.0, sim+bonus)
			if score > bestScore {
				bestScore = score
				bestID = sid
			}
		}
		candRows.Close()

		var matchedID string
		var confidence float64
		if bestID != "" && bestScore >= threshold {
			matchedID = bestID
			confidence = math.Round(bestScore*1000) / 1000
			matchedSeen[matchedID] = true
			touchedSpeakers[matchedID] = struct{}{}
		} else if ls.SpeechSec >= minEnroll {
			matchedID = newSpeakerID()
			confidence = 1.0
			if _, err := tx.Exec(ctx, `
				INSERT INTO speakers (
					id, display_name, notes, verified, embedding_model, embedding_dim,
					sample_count, total_speech_sec, first_seen_at_utc, last_seen_at_utc, centroid
				) VALUES ($1, '', '', FALSE, $2, $3, 1, $4, $5, $6, $7::vector)
			`, matchedID, model, len(normVec), ls.SpeechSec, chunk.StartedAtUTC.UTC(), chunk.EndedAtUTC.UTC(), vecStr); err != nil {
				return 0, fmt.Errorf("create speaker: %w", err)
			}
		} else {
			// Too short to enroll as a brand-new speaker profile and didn't match an existing one.
			continue
		}

		if _, err := tx.Exec(ctx, `
			INSERT INTO speaker_embeddings (
				speaker_id, chunk_id, station_id, show_id, speech_sec, embedding_model, embedding_dim, embedding
			) VALUES ($1, $2, $3, $4, $5, $6, $7, $8::vector)
		`, matchedID, chunkID, chunk.StationID, chunk.ShowID, ls.SpeechSec, model, len(normVec), vecStr); err != nil {
			return 0, fmt.Errorf("insert speaker exemplar: %w", err)
		}

		usedSpeakers[matchedID] = struct{}{}
		resolved[localID] = resolvedLocal{speakerID: matchedID, confidence: confidence}
	}

	// Batch-update all segment speaker links in a single round-trip before acquiring
	// row locks on shared speaker profiles.
	segOrder := make([]int64, 0, len(assignments))
	segResolved := make(map[int64]resolvedLocal, len(assignments))
	for _, a := range assignments {
		res, ok := resolved[strings.TrimSpace(a.LocalSpeaker)]
		if !ok || res.speakerID == "" || a.SegmentID <= 0 {
			continue
		}
		if _, seen := segResolved[a.SegmentID]; !seen {
			segOrder = append(segOrder, a.SegmentID)
		}
		segResolved[a.SegmentID] = res
	}
	assignedCount := 0
	if len(segOrder) > 0 {
		segIDs := make([]int64, len(segOrder))
		spkIDs := make([]string, len(segOrder))
		confs := make([]float64, len(segOrder))
		for i, segID := range segOrder {
			res := segResolved[segID]
			segIDs[i] = segID
			spkIDs[i] = res.speakerID
			confs[i] = res.confidence
		}
		tag, err := tx.Exec(ctx, `
			UPDATE transcript_segments ts
			SET speaker_id = v.speaker_id,
			    speaker_confidence = v.confidence
			FROM unnest($1::bigint[], $2::text[], $3::double precision[]) AS v(seg_id, speaker_id, confidence)
			WHERE ts.id = v.seg_id
			  AND ts.chunk_id = $4
		`, segIDs, spkIDs, confs, chunkID)
		if err != nil {
			return 0, err
		}
		assignedCount = int(tag.RowsAffected())
	}

	// Update touched speaker centroids and seen timestamps in deterministic sorted ID order
	// to prevent lock-order deadlocks when parallel diarizers share frequent hosts.
	touchedIDs := make([]string, 0, len(touchedSpeakers))
	for sid := range touchedSpeakers {
		touchedIDs = append(touchedIDs, sid)
	}
	sort.Strings(touchedIDs)
	chunkStart := chunk.StartedAtUTC.UTC()
	chunkEnd := chunk.EndedAtUTC.UTC()
	for _, sid := range touchedIDs {
		var seenStart, seenEnd *time.Time
		if matchedSeen[sid] {
			seenStart = &chunkStart
			seenEnd = &chunkEnd
		}
		if err := p.recomputeSpeakerCentroidWithSeenTx(ctx, tx, sid, seenStart, seenEnd); err != nil {
			return 0, fmt.Errorf("recompute centroid for %s: %w", sid, err)
		}
	}

	if _, err := tx.Exec(ctx, `
		UPDATE audio_chunks
		SET speaker_status = 'done',
		    speaker_claimed_by = $1,
		    speaker_lease_expires_at_utc = NULL,
		    speaker_error = ''
		WHERE id = $2
	`, workerID, chunkID); err != nil {
		return 0, err
	}

	if err := tx.Commit(ctx); err != nil {
		return 0, err
	}
	if dim > 0 {
		p.ensureSpeakerHNSWIndex(dim)
	}
	return assignedCount, nil
}

func (p *PostgresStore) ListSpeakers(ctx context.Context, f SpeakerFilter) ([]Speaker, int, error) {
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

	var wheres []string
	var args []any
	argN := 1

	if q := strings.TrimSpace(f.Query); q != "" {
		wheres = append(wheres, fmt.Sprintf(`(lower(immutable_unaccent(sp.display_name)) LIKE '%%' || lower(immutable_unaccent($%d)) || '%%' OR ('speaker #' || sp.seq_num::text) LIKE '%%' || lower($%d) || '%%')`, argN, argN))
		args = append(args, q)
		argN++
	}
	switch strings.ToLower(strings.TrimSpace(f.Named)) {
	case "named":
		wheres = append(wheres, `sp.display_name <> ''`)
	case "unnamed":
		wheres = append(wheres, `sp.display_name = ''`)
	}
	if st := strings.TrimSpace(f.StationID); st != "" {
		wheres = append(wheres, fmt.Sprintf(`EXISTS (SELECT 1 FROM speaker_embeddings se WHERE se.speaker_id = sp.id AND se.station_id = $%d)`, argN))
		args = append(args, st)
		argN++
	}
	if sh := strings.TrimSpace(f.ShowID); sh != "" {
		wheres = append(wheres, fmt.Sprintf(`EXISTS (SELECT 1 FROM speaker_embeddings se WHERE se.speaker_id = sp.id AND se.show_id = $%d)`, argN))
		args = append(args, sh)
		argN++
	}
	if f.MinSpeechSec > 0 {
		wheres = append(wheres, fmt.Sprintf(`sp.total_speech_sec >= $%d`, argN))
		args = append(args, f.MinSpeechSec)
		argN++
	}

	whereSQL := ""
	if len(wheres) > 0 {
		whereSQL = "WHERE " + strings.Join(wheres, " AND ")
	}

	orderSQL := "sp.last_seen_at_utc DESC, sp.seq_num DESC"
	pageOrderSQL := "p.last_seen_at_utc DESC, p.seq_num DESC"
	switch strings.ToLower(strings.TrimSpace(f.Sort)) {
	case "speech":
		orderSQL = "sp.total_speech_sec DESC, sp.last_seen_at_utc DESC"
		pageOrderSQL = "p.total_speech_sec DESC, p.last_seen_at_utc DESC"
	case "name":
		orderSQL = "CASE WHEN sp.display_name = '' THEN 1 ELSE 0 END ASC, lower(sp.display_name) ASC, sp.seq_num ASC"
		pageOrderSQL = "CASE WHEN p.display_name = '' THEN 1 ELSE 0 END ASC, lower(p.display_name) ASC, p.seq_num ASC"
	}

	query := fmt.Sprintf(`
		WITH page AS (
			SELECT sp.id, sp.seq_num, sp.display_name, sp.notes, sp.linked_entity_norm, sp.verified,
			       sp.embedding_model, sp.embedding_dim, sp.sample_count, sp.total_speech_sec,
			       sp.first_seen_at_utc, sp.last_seen_at_utc,
			       COUNT(*) OVER()::INTEGER AS total_count
			FROM speakers sp
			%s
			ORDER BY %s
			LIMIT $%d OFFSET $%d
		)
		SELECT p.id, p.seq_num, p.display_name, p.notes, p.linked_entity_norm, p.verified,
		       p.embedding_model, p.embedding_dim, p.sample_count, p.total_speech_sec,
		       p.first_seen_at_utc, p.last_seen_at_utc, p.total_count,
		       COALESCE((SELECT COUNT(DISTINCT se.chunk_id) FROM speaker_embeddings se WHERE se.speaker_id = p.id), 0)::INTEGER AS chunk_count,
		       COALESCE((SELECT ARRAY_AGG(DISTINCT se.station_id) FROM speaker_embeddings se WHERE se.speaker_id = p.id), ARRAY[]::text[]) AS stations,
		       COALESCE((
		           SELECT ARRAY_AGG(show_name) FROM (
		               SELECT ts.show_name
		               FROM transcript_segments ts
		               WHERE ts.speaker_id = p.id AND ts.show_name <> ''
		               GROUP BY ts.show_name
		               ORDER BY COUNT(*) DESC
		               LIMIT 3
		           ) sub
		       ), ARRAY[]::text[]) AS top_shows
		FROM page p
		ORDER BY %s
	`, whereSQL, orderSQL, argN, argN+1, pageOrderSQL)

	args = append(args, limit, offset)
	rows, err := p.pool.Query(ctx, query, args...)
	if err != nil {
		return nil, 0, err
	}
	defer rows.Close()

	out := make([]Speaker, 0)
	total := 0
	for rows.Next() {
		var sp Speaker
		var rowTotal int
		if err := rows.Scan(
			&sp.ID, &sp.SeqNum, &sp.DisplayName, &sp.Notes, &sp.LinkedEntityNorm, &sp.Verified,
			&sp.EmbeddingModel, &sp.EmbeddingDim, &sp.SampleCount, &sp.TotalSpeechSec,
			&sp.FirstSeenAtUTC, &sp.LastSeenAtUTC,
			&rowTotal, &sp.ChunkCount, &sp.Stations, &sp.TopShows,
		); err != nil {
			return nil, 0, err
		}
		sp.Label = FormatSpeakerLabel(sp.DisplayName, sp.SeqNum)
		if rowTotal > total {
			total = rowTotal
		}
		out = append(out, sp)
	}
	return out, total, rows.Err()
}

func (p *PostgresStore) GetSpeaker(ctx context.Context, id string) (SpeakerDetail, error) {
	var sp Speaker
	err := p.pool.QueryRow(ctx, `
		SELECT sp.id, sp.seq_num, sp.display_name, sp.notes, sp.linked_entity_norm, sp.verified,
		       sp.embedding_model, sp.embedding_dim, sp.sample_count, sp.total_speech_sec,
		       sp.first_seen_at_utc, sp.last_seen_at_utc,
		       COALESCE((SELECT COUNT(DISTINCT se.chunk_id) FROM speaker_embeddings se WHERE se.speaker_id = sp.id), 0)::INTEGER,
		       COALESCE((SELECT ARRAY_AGG(DISTINCT se.station_id) FROM speaker_embeddings se WHERE se.speaker_id = sp.id), ARRAY[]::text[]),
		       COALESCE((
		           SELECT ARRAY_AGG(show_name) FROM (
		               SELECT ts.show_name
		               FROM transcript_segments ts
		               WHERE ts.speaker_id = sp.id AND ts.show_name <> ''
		               GROUP BY ts.show_name
		               ORDER BY COUNT(*) DESC
		               LIMIT 5
		           ) sub
		       ), ARRAY[]::text[])
		FROM speakers sp
		WHERE sp.id = $1
	`, id).Scan(
		&sp.ID, &sp.SeqNum, &sp.DisplayName, &sp.Notes, &sp.LinkedEntityNorm, &sp.Verified,
		&sp.EmbeddingModel, &sp.EmbeddingDim, &sp.SampleCount, &sp.TotalSpeechSec,
		&sp.FirstSeenAtUTC, &sp.LastSeenAtUTC,
		&sp.ChunkCount, &sp.Stations, &sp.TopShows,
	)
	if errors.Is(err, pgx.ErrNoRows) {
		return SpeakerDetail{}, ErrNotFound
	}
	if err != nil {
		return SpeakerDetail{}, err
	}
	sp.Label = FormatSpeakerLabel(sp.DisplayName, sp.SeqNum)

	detail := SpeakerDetail{
		Speaker:        sp,
		Similar:        make([]SimilarSpeaker, 0),
		RecentSegments: make([]TranscriptSegment, 0),
		ShowBreakdown:  make([]SpeakerShowStat, 0),
	}

	if p.vectorReady && sp.EmbeddingDim > 0 {
		var centroidText string
		_ = p.pool.QueryRow(ctx, `SELECT COALESCE(centroid::text, '') FROM speakers WHERE id = $1`, id).Scan(&centroidText)
		if centroidText != "" {
			var (
				simRows pgx.Rows
				simErr  error
			)
			if sp.EmbeddingDim <= 2000 {
				simSQL := fmt.Sprintf(`
					SELECT other.id, other.seq_num, other.display_name, other.notes, other.verified,
					       other.embedding_model, other.embedding_dim, other.sample_count, other.total_speech_sec,
					       other.first_seen_at_utc, other.last_seen_at_utc,
					       (1.0 - ((other.centroid::vector(%d)) <=> $2::vector(%d))) AS similarity
					FROM speakers other
					WHERE other.id <> $1
					  AND other.centroid IS NOT NULL
					  AND other.embedding_dim = %d
					  AND other.embedding_model = $3
					ORDER BY (other.centroid::vector(%d)) <=> $2::vector(%d) ASC
					LIMIT 8
				`, sp.EmbeddingDim, sp.EmbeddingDim, sp.EmbeddingDim, sp.EmbeddingDim, sp.EmbeddingDim)
				simRows, simErr = p.pool.Query(ctx, simSQL, id, centroidText, sp.EmbeddingModel)
			} else {
				simRows, simErr = p.pool.Query(ctx, `
					SELECT other.id, other.seq_num, other.display_name, other.notes, other.verified,
					       other.embedding_model, other.embedding_dim, other.sample_count, other.total_speech_sec,
					       other.first_seen_at_utc, other.last_seen_at_utc,
					       (1.0 - (other.centroid <=> $2::vector)) AS similarity
					FROM speakers other
					WHERE other.id <> $1
					  AND other.centroid IS NOT NULL
					  AND other.embedding_model = $3
					  AND other.embedding_dim = $4
					ORDER BY other.centroid <=> $2::vector ASC
					LIMIT 8
				`, id, centroidText, sp.EmbeddingModel, sp.EmbeddingDim)
			}
			if simErr == nil {
				defer simRows.Close()
				for simRows.Next() {
					var cand Speaker
					var sim float64
					if err := simRows.Scan(
						&cand.ID, &cand.SeqNum, &cand.DisplayName, &cand.Notes, &cand.Verified,
						&cand.EmbeddingModel, &cand.EmbeddingDim, &cand.SampleCount, &cand.TotalSpeechSec,
						&cand.FirstSeenAtUTC, &cand.LastSeenAtUTC, &sim,
					); err == nil && sim >= 0.40 {
						cand.Label = FormatSpeakerLabel(cand.DisplayName, cand.SeqNum)
						detail.Similar = append(detail.Similar, SimilarSpeaker{
							Speaker:    cand,
							Similarity: math.Round(sim*1000) / 1000,
						})
					}
				}
			}
		}
	}

	segRows, err := p.pool.Query(ctx, `
		SELECT id, chunk_id, station_id, show_id, show_name, started_at_utc, ended_at_utc, text, avg_logprob, speaker_confidence
		FROM transcript_segments
		WHERE speaker_id = $1
		ORDER BY started_at_utc DESC
		LIMIT 15
	`, id)
	if err == nil {
		defer segRows.Close()
		for segRows.Next() {
			var seg TranscriptSegment
			if err := segRows.Scan(
				&seg.ID, &seg.ChunkID, &seg.StationID, &seg.ShowID, &seg.ShowName,
				&seg.StartedAtUTC, &seg.EndedAtUTC, &seg.Text, &seg.AvgLogProb, &seg.SpeakerConfidence,
			); err == nil {
				seg.SpeakerID = sp.ID
				seg.SpeakerName = sp.Label
				detail.RecentSegments = append(detail.RecentSegments, seg)
			}
		}
	}

	showRows, err := p.pool.Query(ctx, `
		SELECT station_id, show_id, show_name,
		       COALESCE(SUM(GREATEST(0, EXTRACT(EPOCH FROM (ended_at_utc - started_at_utc)))), 0) AS speech_sec,
		       COUNT(*)::INTEGER AS seg_count
		FROM transcript_segments
		WHERE speaker_id = $1
		GROUP BY station_id, show_id, show_name
		ORDER BY speech_sec DESC, seg_count DESC
		LIMIT 10
	`, id)
	if err == nil {
		defer showRows.Close()
		for showRows.Next() {
			var st SpeakerShowStat
			if err := showRows.Scan(&st.StationID, &st.ShowID, &st.ShowName, &st.SpeechSec, &st.SegmentCount); err == nil {
				st.SpeechSec = math.Round(st.SpeechSec*10) / 10
				detail.ShowBreakdown = append(detail.ShowBreakdown, st)
			}
		}
	}

	aliases, _ := p.ListSearchAliases(ctx)
	if entityNorms := ResolveSpeakerEntityNorms(sp, aliases); len(entityNorms) > 0 {
		ms := &SpeakerMentionSummary{
			EntityNorm:     entityNorms[0],
			EntityText:     sp.DisplayName,
			RecentMentions: make([]TranscriptEntity, 0),
		}
		var latestText string
		if err := p.pool.QueryRow(ctx, `
			SELECT COUNT(*)::BIGINT,
			       COUNT(*) FILTER (WHERE started_at_utc >= NOW() - INTERVAL '30 days')::BIGINT,
			       COALESCE((ARRAY_AGG(entity_text ORDER BY started_at_utc DESC, id DESC))[1], '')
			FROM transcript_entities
			WHERE entity_norm = ANY($1::text[])
			  AND entity_type = 'PERSON'
		`, entityNorms).Scan(&ms.TotalMentions, &ms.Mentions30d, &latestText); err == nil {
			if latestText != "" {
				ms.EntityText = latestText
			}
		}
		if ms.TotalMentions > 0 {
			mRows, err := p.pool.Query(ctx, `
				SELECT id, chunk_id, segment_id, station_id, show_id, show_name,
				       started_at_utc, ended_at_utc, entity_text, entity_norm, entity_type, source, snippet
				FROM transcript_entities
				WHERE entity_norm = ANY($1::text[])
				  AND entity_type = 'PERSON'
				ORDER BY started_at_utc DESC, id DESC
				LIMIT 12
			`, entityNorms)
			if err == nil {
				defer mRows.Close()
				for mRows.Next() {
					var e TranscriptEntity
					if err := mRows.Scan(
						&e.ID, &e.ChunkID, &e.SegmentID, &e.StationID, &e.ShowID, &e.ShowName,
						&e.StartedAtUTC, &e.EndedAtUTC, &e.EntityText, &e.EntityNorm, &e.EntityType, &e.Source, &e.Snippet,
					); err == nil {
						ms.RecentMentions = append(ms.RecentMentions, e)
					}
				}
			}
		}
		detail.Mentions = ms
	}

	return detail, nil
}

func (p *PostgresStore) UpdateSpeaker(ctx context.Context, id, displayName, notes string, verified *bool, linkedEntityNorm *string) (Speaker, error) {
	name := strings.TrimSpace(displayName)
	notes = strings.TrimSpace(notes)
	var ver bool
	if verified != nil {
		ver = *verified
	} else {
		ver = name != ""
	}

	tx, err := p.pool.Begin(ctx)
	if err != nil {
		return Speaker{}, err
	}
	defer tx.Rollback(ctx)

	var sp Speaker
	if linkedEntityNorm != nil {
		norm := NormalizeEntityLink(*linkedEntityNorm)
		err = tx.QueryRow(ctx, `
			UPDATE speakers
			SET display_name = $1,
			    notes = $2,
			    verified = $3,
			    linked_entity_norm = $4,
			    updated_at_utc = NOW()
			WHERE id = $5
			RETURNING id, seq_num, display_name, notes, linked_entity_norm, verified,
			          embedding_model, embedding_dim, sample_count, total_speech_sec,
			          first_seen_at_utc, last_seen_at_utc
		`, name, notes, ver, norm, id).Scan(
			&sp.ID, &sp.SeqNum, &sp.DisplayName, &sp.Notes, &sp.LinkedEntityNorm, &sp.Verified,
			&sp.EmbeddingModel, &sp.EmbeddingDim, &sp.SampleCount, &sp.TotalSpeechSec,
			&sp.FirstSeenAtUTC, &sp.LastSeenAtUTC,
		)
	} else {
		err = tx.QueryRow(ctx, `
			UPDATE speakers
			SET display_name = $1,
			    notes = $2,
			    verified = $3,
			    updated_at_utc = NOW()
			WHERE id = $4
			RETURNING id, seq_num, display_name, notes, linked_entity_norm, verified,
			          embedding_model, embedding_dim, sample_count, total_speech_sec,
			          first_seen_at_utc, last_seen_at_utc
		`, name, notes, ver, id).Scan(
			&sp.ID, &sp.SeqNum, &sp.DisplayName, &sp.Notes, &sp.LinkedEntityNorm, &sp.Verified,
			&sp.EmbeddingModel, &sp.EmbeddingDim, &sp.SampleCount, &sp.TotalSpeechSec,
			&sp.FirstSeenAtUTC, &sp.LastSeenAtUTC,
		)
	}
	if errors.Is(err, pgx.ErrNoRows) {
		return Speaker{}, ErrNotFound
	}
	if err != nil {
		return Speaker{}, err
	}
	sp.Label = FormatSpeakerLabel(sp.DisplayName, sp.SeqNum)
	if _, err := tx.Exec(ctx, `
		UPDATE watchlist_hits
		SET matched_term = $1
		WHERE match_kind = 'speaker' AND speaker_id = $2
	`, sp.Label, sp.ID); err != nil {
		return Speaker{}, err
	}
	if err := tx.Commit(ctx); err != nil {
		return Speaker{}, err
	}
	return sp, nil
}

func (p *PostgresStore) MergeSpeakers(ctx context.Context, sourceID, targetID string) (Speaker, error) {
	sourceID = strings.TrimSpace(sourceID)
	targetID = strings.TrimSpace(targetID)
	if sourceID == "" || targetID == "" || sourceID == targetID {
		return Speaker{}, fmt.Errorf("source_id and target_id must be distinct non-empty speaker IDs")
	}

	tx, err := p.pool.Begin(ctx)
	if err != nil {
		return Speaker{}, err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	var srcFirst, srcLast time.Time
	var srcNotes, srcLinked string
	err = tx.QueryRow(ctx, `SELECT first_seen_at_utc, last_seen_at_utc, notes, linked_entity_norm FROM speakers WHERE id = $1`, sourceID).Scan(&srcFirst, &srcLast, &srcNotes, &srcLinked)
	if errors.Is(err, pgx.ErrNoRows) {
		return Speaker{}, ErrNotFound
	}
	if err != nil {
		return Speaker{}, err
	}

	var dstDisplayName, dstNotes, dstLinked string
	var dstSeqNum int64
	err = tx.QueryRow(ctx, `SELECT display_name, seq_num, notes, linked_entity_norm FROM speakers WHERE id = $1`, targetID).Scan(&dstDisplayName, &dstSeqNum, &dstNotes, &dstLinked)
	if errors.Is(err, pgx.ErrNoRows) {
		return Speaker{}, ErrNotFound
	}
	if err != nil {
		return Speaker{}, err
	}
	dstLabel := FormatSpeakerLabel(dstDisplayName, dstSeqNum)
	mergedNotes := mergeSpeakerNotes(dstNotes, srcNotes)
	mergedLinked := strings.TrimSpace(dstLinked)
	if mergedLinked == "" {
		mergedLinked = strings.TrimSpace(srcLinked)
	}

	if _, err := tx.Exec(ctx, `UPDATE transcript_segments SET speaker_id = $1 WHERE speaker_id = $2`, targetID, sourceID); err != nil {
		return Speaker{}, err
	}
	if _, err := tx.Exec(ctx, `UPDATE speaker_embeddings SET speaker_id = $1 WHERE speaker_id = $2`, targetID, sourceID); err != nil {
		return Speaker{}, err
	}
	if err := rewriteWatchlistOnSpeakerMergeTx(ctx, tx, sourceID, targetID, dstLabel); err != nil {
		return Speaker{}, err
	}
	if _, err := tx.Exec(ctx, `
		UPDATE speakers
		SET first_seen_at_utc = LEAST(first_seen_at_utc, $1),
		    last_seen_at_utc = GREATEST(last_seen_at_utc, $2),
		    notes = $3,
		    linked_entity_norm = $4,
		    updated_at_utc = NOW()
		WHERE id = $5
	`, srcFirst.UTC(), srcLast.UTC(), mergedNotes, mergedLinked, targetID); err != nil {
		return Speaker{}, err
	}
	if _, err := tx.Exec(ctx, `DELETE FROM speakers WHERE id = $1`, sourceID); err != nil {
		return Speaker{}, err
	}
	if err := p.recomputeSpeakerCentroidTx(ctx, tx, targetID); err != nil {
		return Speaker{}, err
	}

	var sp Speaker
	if err := tx.QueryRow(ctx, `
		SELECT id, seq_num, display_name, notes, linked_entity_norm, verified,
		       embedding_model, embedding_dim, sample_count, total_speech_sec,
		       first_seen_at_utc, last_seen_at_utc
		FROM speakers WHERE id = $1
	`, targetID).Scan(
		&sp.ID, &sp.SeqNum, &sp.DisplayName, &sp.Notes, &sp.LinkedEntityNorm, &sp.Verified,
		&sp.EmbeddingModel, &sp.EmbeddingDim, &sp.SampleCount, &sp.TotalSpeechSec,
		&sp.FirstSeenAtUTC, &sp.LastSeenAtUTC,
	); err != nil {
		return Speaker{}, err
	}
	if err := tx.Commit(ctx); err != nil {
		return Speaker{}, err
	}
	sp.Label = FormatSpeakerLabel(sp.DisplayName, sp.SeqNum)
	return sp, nil
}

func rewriteWatchlistOnSpeakerMergeTx(ctx context.Context, tx pgx.Tx, sourceID, targetID, targetLabel string) error {
	if _, err := tx.Exec(ctx, `
		UPDATE watchlist_hits
		SET speaker_id = $1,
		    matched_term = CASE WHEN match_kind = 'speaker' AND $2 <> '' THEN $2 ELSE matched_term END
		WHERE speaker_id = $3
	`, targetID, targetLabel, sourceID); err != nil {
		return err
	}

	rows, err := tx.Query(ctx, `SELECT id, speaker_ids_json FROM watchlist_rules WHERE speaker_ids_json <> '[]'::jsonb`)
	if err != nil {
		return err
	}
	type ruleUpdate struct {
		id  string
		raw string
	}
	var updates []ruleUpdate
	for rows.Next() {
		var ruleID string
		var rawJSON []byte
		if err := rows.Scan(&ruleID, &rawJSON); err != nil {
			rows.Close()
			return err
		}
		var ids []string
		_ = json.Unmarshal(rawJSON, &ids)
		nextIDs, changed := rewriteSpeakerIDsOnMerge(ids, sourceID, targetID)
		if !changed {
			continue
		}
		encoded, _ := json.Marshal(nextIDs)
		if len(encoded) == 0 || string(encoded) == "null" {
			encoded = []byte("[]")
		}
		updates = append(updates, ruleUpdate{id: ruleID, raw: string(encoded)})
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return err
	}
	for _, u := range updates {
		if _, err := tx.Exec(ctx, `
			UPDATE watchlist_rules
			SET speaker_ids_json = $1::jsonb, updated_at_utc = NOW()
			WHERE id = $2
		`, u.raw, u.id); err != nil {
			return err
		}
	}
	return nil
}

func cleanupWatchlistOnSpeakersDeleteTx(ctx context.Context, tx pgx.Tx, deletedIDs []string) error {
	if len(deletedIDs) == 0 {
		return nil
	}
	if _, err := tx.Exec(ctx, `
		UPDATE watchlist_hits
		SET speaker_id = ''
		WHERE speaker_id = ANY($1::text[])
	`, deletedIDs); err != nil {
		return err
	}

	drop := make(map[string]struct{}, len(deletedIDs))
	for _, id := range deletedIDs {
		drop[id] = struct{}{}
	}
	rows, err := tx.Query(ctx, `SELECT id, speaker_ids_json FROM watchlist_rules WHERE speaker_ids_json <> '[]'::jsonb`)
	if err != nil {
		return err
	}
	type ruleUpdate struct {
		id  string
		raw string
	}
	var updates []ruleUpdate
	for rows.Next() {
		var ruleID string
		var rawJSON []byte
		if err := rows.Scan(&ruleID, &rawJSON); err != nil {
			rows.Close()
			return err
		}
		var ids []string
		_ = json.Unmarshal(rawJSON, &ids)
		nextIDs, changed := removeSpeakerIDs(ids, drop)
		if !changed {
			continue
		}
		encoded, _ := json.Marshal(nextIDs)
		if len(encoded) == 0 || string(encoded) == "null" {
			encoded = []byte("[]")
		}
		updates = append(updates, ruleUpdate{id: ruleID, raw: string(encoded)})
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return err
	}
	for _, u := range updates {
		if _, err := tx.Exec(ctx, `
			UPDATE watchlist_rules
			SET speaker_ids_json = $1::jsonb, updated_at_utc = NOW()
			WHERE id = $2
		`, u.raw, u.id); err != nil {
			return err
		}
	}
	return nil
}

func (p *PostgresStore) DeleteSpeaker(ctx context.Context, id string) error {
	id = strings.TrimSpace(id)
	tx, err := p.pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	tag, err := tx.Exec(ctx, `DELETE FROM speakers WHERE id = $1`, id)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return ErrNotFound
	}
	if err := cleanupWatchlistOnSpeakersDeleteTx(ctx, tx, []string{id}); err != nil {
		return err
	}
	return tx.Commit(ctx)
}

func (p *PostgresStore) DeleteSpeakers(ctx context.Context, ids []string) (int64, error) {
	cleaned := cleanSpeakerIDs(ids)
	if len(cleaned) == 0 {
		return 0, nil
	}
	tx, err := p.pool.Begin(ctx)
	if err != nil {
		return 0, err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	tag, err := tx.Exec(ctx, `DELETE FROM speakers WHERE id = ANY($1::text[])`, cleaned)
	if err != nil {
		return 0, err
	}
	if tag.RowsAffected() > 0 {
		if err := cleanupWatchlistOnSpeakersDeleteTx(ctx, tx, cleaned); err != nil {
			return 0, err
		}
	}
	if err := tx.Commit(ctx); err != nil {
		return 0, err
	}
	return tag.RowsAffected(), nil
}

func (p *PostgresStore) ListSpeakerDuplicates(ctx context.Context, minSimilarity float64, limit int) ([]SpeakerDuplicatePair, error) {
	if !p.vectorReady {
		return []SpeakerDuplicatePair{}, nil
	}
	minSimilarity, limit = normalizeDuplicateParams(minSimilarity, limit)

	// Scan all speaker centroids in a single pass and use parallel 128-bit SimHash
	// pre-filtering + bounded min-heaps in Go so duplicate discovery scales cleanly
	// past 30,000+ speakers without Postgres parallel hash-join /dev/shm exhaustion.
	rows, err := p.pool.Query(ctx, `
		SELECT id, embedding_model, embedding_dim, centroid::text
		FROM speakers
		WHERE centroid IS NOT NULL AND embedding_dim > 0
	`)
	if err != nil {
		return nil, err
	}
	vecs := make([]dupScanVec, 0, 256)
	for rows.Next() {
		var id, model, vecText string
		var dim int
		if err := rows.Scan(&id, &model, &dim, &vecText); err != nil {
			rows.Close()
			return nil, err
		}
		if v := normalizeEmbedding(parseVectorText(vecText)); len(v) > 0 {
			vecs = append(vecs, dupScanVec{id: id, model: model, dim: len(v), vec: v})
		}
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return nil, err
	}
	rows.Close()

	rawPairs := findDuplicateSpeakerPairs(vecs, minSimilarity, limit)
	if len(rawPairs) == 0 {
		return []SpeakerDuplicatePair{}, nil
	}

	// Hydrate only the speakers that appear in the top duplicate pairs.
	needIDs := make([]string, 0, len(rawPairs)*2)
	seenID := make(map[string]struct{}, len(rawPairs)*2)
	for _, rp := range rawPairs {
		if _, ok := seenID[rp.aID]; !ok {
			seenID[rp.aID] = struct{}{}
			needIDs = append(needIDs, rp.aID)
		}
		if _, ok := seenID[rp.bID]; !ok {
			seenID[rp.bID] = struct{}{}
			needIDs = append(needIDs, rp.bID)
		}
	}

	spRows, err := p.pool.Query(ctx, `
		SELECT sp.id, sp.seq_num, sp.display_name, sp.notes, sp.verified,
		       sp.embedding_model, sp.embedding_dim, sp.sample_count, sp.total_speech_sec,
		       sp.first_seen_at_utc, sp.last_seen_at_utc,
		       COALESCE((SELECT COUNT(DISTINCT se.chunk_id) FROM speaker_embeddings se WHERE se.speaker_id = sp.id), 0)::INTEGER,
		       COALESCE((SELECT ARRAY_AGG(DISTINCT se.station_id) FROM speaker_embeddings se WHERE se.speaker_id = sp.id), ARRAY[]::text[]),
		       COALESCE((
		           SELECT ARRAY_AGG(show_name) FROM (
		               SELECT ts.show_name FROM transcript_segments ts
		               WHERE ts.speaker_id = sp.id AND ts.show_name <> ''
		               GROUP BY ts.show_name ORDER BY COUNT(*) DESC LIMIT 3
		           ) sub
		       ), ARRAY[]::text[])
		FROM speakers sp
		WHERE sp.id = ANY($1::text[])
	`, needIDs)
	if err != nil {
		return nil, err
	}
	defer spRows.Close()

	byID := make(map[string]Speaker, len(needIDs))
	for spRows.Next() {
		var sp Speaker
		if err := spRows.Scan(
			&sp.ID, &sp.SeqNum, &sp.DisplayName, &sp.Notes, &sp.Verified,
			&sp.EmbeddingModel, &sp.EmbeddingDim, &sp.SampleCount, &sp.TotalSpeechSec,
			&sp.FirstSeenAtUTC, &sp.LastSeenAtUTC,
			&sp.ChunkCount, &sp.Stations, &sp.TopShows,
		); err != nil {
			return nil, err
		}
		sp.Label = FormatSpeakerLabel(sp.DisplayName, sp.SeqNum)
		byID[sp.ID] = sp
	}
	if err := spRows.Err(); err != nil {
		return nil, err
	}

	out := make([]SpeakerDuplicatePair, 0, len(rawPairs))
	for _, rp := range rawPairs {
		a, okA := byID[rp.aID]
		b, okB := byID[rp.bID]
		if !okA || !okB {
			continue
		}
		out = append(out, SpeakerDuplicatePair{
			SpeakerA:   a,
			SpeakerB:   b,
			Similarity: rp.sim,
		})
	}
	return out, nil
}

func rewriteWatchlistRulesBulkTx(ctx context.Context, tx pgx.Tx, srcToDst map[string]string) error {
	if len(srcToDst) == 0 {
		return nil
	}
	rows, err := tx.Query(ctx, `SELECT id, speaker_ids_json FROM watchlist_rules WHERE speaker_ids_json <> '[]'::jsonb`)
	if err != nil {
		return err
	}
	type ruleUpdate struct {
		id  string
		raw string
	}
	var updates []ruleUpdate
	for rows.Next() {
		var ruleID string
		var rawJSON []byte
		if err := rows.Scan(&ruleID, &rawJSON); err != nil {
			rows.Close()
			return err
		}
		var ids []string
		_ = json.Unmarshal(rawJSON, &ids)
		changed := false
		replaced := make([]string, 0, len(ids))
		for _, id := range ids {
			trimmed := strings.TrimSpace(id)
			if dst, ok := srcToDst[trimmed]; ok {
				replaced = append(replaced, dst)
				changed = true
			} else if trimmed != "" {
				replaced = append(replaced, trimmed)
			}
		}
		if !changed {
			continue
		}
		cleaned := cleanSpeakerIDs(replaced)
		if cleaned == nil {
			cleaned = []string{}
		}
		encoded, _ := json.Marshal(cleaned)
		if len(encoded) == 0 || string(encoded) == "null" {
			encoded = []byte("[]")
		}
		updates = append(updates, ruleUpdate{id: ruleID, raw: string(encoded)})
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return err
	}
	for _, u := range updates {
		if _, err := tx.Exec(ctx, `
			UPDATE watchlist_rules
			SET speaker_ids_json = $1::jsonb, updated_at_utc = NOW()
			WHERE id = $2
		`, u.raw, u.id); err != nil {
			return err
		}
	}
	return nil
}

func (p *PostgresStore) ConsolidateSpeakers(ctx context.Context, opts ConsolidateSpeakersOptions) (ConsolidateSpeakersResult, error) {
	started := time.Now()
	minSim, mergeDupes, pruneBelow, _ := normalizeConsolidateOptions(opts)
	if !p.vectorReady {
		mergeDupes = false
	}
	effectiveOpts := opts
	effectiveOpts.MinSimilarity = minSim
	effectiveOpts.MergeDuplicates = &mergeDupes
	effectiveOpts.PruneBelowSpeechSec = pruneBelow

	query := `
		SELECT id, seq_num, display_name, notes, linked_entity_norm, verified,
		       embedding_model, embedding_dim, sample_count, total_speech_sec,
		       first_seen_at_utc, last_seen_at_utc, ''::text
		FROM speakers
	`
	if p.vectorReady {
		query = `
			SELECT id, seq_num, display_name, notes, linked_entity_norm, verified,
			       embedding_model, embedding_dim, sample_count, total_speech_sec,
			       first_seen_at_utc, last_seen_at_utc, COALESCE(centroid::text, '')
			FROM speakers
		`
	}

	rows, err := p.pool.Query(ctx, query)
	if err != nil {
		return ConsolidateSpeakersResult{}, err
	}
	nodes := make([]consolidationNode, 0, 256)
	for rows.Next() {
		var n consolidationNode
		var centroidTxt string
		if err := rows.Scan(
			&n.id, &n.seqNum, &n.displayName, &n.notes, &n.linkedEntityNorm, &n.verified,
			&n.model, &n.dim, &n.sampleCount, &n.totalSpeechSec,
			&n.firstSeenAtUTC, &n.lastSeenAtUTC, &centroidTxt,
		); err != nil {
			rows.Close()
			return ConsolidateSpeakersResult{}, err
		}
		if centroidTxt != "" {
			if v := parseVectorText(centroidTxt); len(v) > 0 {
				n.centroid = v
				n.dim = len(v)
			}
		}
		nodes = append(nodes, n)
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return ConsolidateSpeakersResult{}, err
	}
	rows.Close()

	plan := planSpeakerConsolidation(nodes, effectiveOpts)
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

	tx, err := p.pool.Begin(ctx)
	if err != nil {
		return ConsolidateSpeakersResult{}, err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	if len(plan.merges) > 0 {
		srcIDs := make([]string, len(plan.merges))
		dstIDs := make([]string, len(plan.merges))
		dstLabels := make([]string, len(plan.merges))
		srcToDst := make(map[string]string, len(plan.merges))
		for i, m := range plan.merges {
			srcIDs[i] = m.sourceID
			dstIDs[i] = m.targetID
			dstLabels[i] = m.targetLabel
			srcToDst[m.sourceID] = m.targetID
		}

		segTag, err := tx.Exec(ctx, `
			UPDATE transcript_segments ts
			SET speaker_id = m.dst_id
			FROM unnest($1::text[], $2::text[]) AS m(src_id, dst_id)
			WHERE ts.speaker_id = m.src_id
		`, srcIDs, dstIDs)
		if err != nil {
			return ConsolidateSpeakersResult{}, fmt.Errorf("bulk reassign transcript segments: %w", err)
		}
		res.SegmentsReassigned = segTag.RowsAffected()

		if _, err := tx.Exec(ctx, `
			UPDATE speaker_embeddings se
			SET speaker_id = m.dst_id
			FROM unnest($1::text[], $2::text[]) AS m(src_id, dst_id)
			WHERE se.speaker_id = m.src_id
		`, srcIDs, dstIDs); err != nil {
			return ConsolidateSpeakersResult{}, fmt.Errorf("bulk reassign speaker embeddings: %w", err)
		}

		if _, err := tx.Exec(ctx, `
			UPDATE watchlist_hits wh
			SET speaker_id = m.dst_id,
			    matched_term = CASE WHEN wh.match_kind = 'speaker' AND m.dst_label <> '' THEN m.dst_label ELSE wh.matched_term END
			FROM unnest($1::text[], $2::text[], $3::text[]) AS m(src_id, dst_id, dst_label)
			WHERE wh.speaker_id = m.src_id
		`, srcIDs, dstIDs, dstLabels); err != nil {
			return ConsolidateSpeakersResult{}, fmt.Errorf("bulk rewrite watchlist hits: %w", err)
		}

		if err := rewriteWatchlistRulesBulkTx(ctx, tx, srcToDst); err != nil {
			return ConsolidateSpeakersResult{}, fmt.Errorf("bulk rewrite watchlist rules: %w", err)
		}

		if len(plan.targetUpdates) > 0 {
			updIDs := make([]string, len(plan.targetUpdates))
			updFirsts := make([]time.Time, len(plan.targetUpdates))
			updLasts := make([]time.Time, len(plan.targetUpdates))
			updNotes := make([]string, len(plan.targetUpdates))
			updLinked := make([]string, len(plan.targetUpdates))
			updCentroids := make([]string, len(plan.targetUpdates))
			updDims := make([]int32, len(plan.targetUpdates))
			for i, u := range plan.targetUpdates {
				updIDs[i] = u.id
				updFirsts[i] = u.firstSeenAtUTC.UTC()
				updLasts[i] = u.lastSeenAtUTC.UTC()
				updNotes[i] = u.notes
				updLinked[i] = u.linkedEntityNorm
				if len(u.centroid) > 0 {
					updCentroids[i] = formatVector(u.centroid)
					updDims[i] = int32(u.dim)
				}
			}
			if p.vectorReady {
				if _, err := tx.Exec(ctx, `
					UPDATE speakers sp
					SET first_seen_at_utc = LEAST(sp.first_seen_at_utc, m.min_first),
					    last_seen_at_utc = GREATEST(sp.last_seen_at_utc, m.max_last),
					    notes = m.merged_notes,
					    linked_entity_norm = m.merged_linked,
					    centroid = CASE WHEN m.centroid_txt <> '' THEN m.centroid_txt::vector ELSE sp.centroid END,
					    embedding_dim = CASE WHEN m.emb_dim > 0 THEN m.emb_dim ELSE sp.embedding_dim END,
					    sample_count = COALESCE(agg.cnt, sp.sample_count),
					    total_speech_sec = COALESCE(agg.speech, sp.total_speech_sec),
					    updated_at_utc = NOW()
					FROM unnest($1::text[], $2::timestamptz[], $3::timestamptz[], $4::text[], $5::text[], $6::text[], $7::integer[])
					     AS m(dst_id, min_first, max_last, merged_notes, merged_linked, centroid_txt, emb_dim)
					LEFT JOIN (
						SELECT speaker_id,
						       COUNT(*)::INTEGER AS cnt,
						       COALESCE(SUM(speech_sec), 0) AS speech
						FROM speaker_embeddings
						WHERE speaker_id = ANY($1::text[])
						GROUP BY speaker_id
					) agg ON agg.speaker_id = m.dst_id
					WHERE sp.id = m.dst_id
				`, updIDs, updFirsts, updLasts, updNotes, updLinked, updCentroids, updDims); err != nil {
					return ConsolidateSpeakersResult{}, fmt.Errorf("bulk update target speakers: %w", err)
				}
			}
		}

		if _, err := tx.Exec(ctx, `DELETE FROM speakers WHERE id = ANY($1::text[])`, srcIDs); err != nil {
			return ConsolidateSpeakersResult{}, fmt.Errorf("bulk delete merged source speakers: %w", err)
		}
	}

	if len(plan.pruneIDs) > 0 {
		if _, err := tx.Exec(ctx, `
			UPDATE transcript_segments
			SET speaker_id = NULL, speaker_confidence = 0
			WHERE speaker_id = ANY($1::text[])
		`, plan.pruneIDs); err != nil {
			return ConsolidateSpeakersResult{}, fmt.Errorf("clear pruned speaker segments: %w", err)
		}
		if _, err := tx.Exec(ctx, `DELETE FROM speakers WHERE id = ANY($1::text[])`, plan.pruneIDs); err != nil {
			return ConsolidateSpeakersResult{}, fmt.Errorf("delete pruned speakers: %w", err)
		}
		if err := cleanupWatchlistOnSpeakersDeleteTx(ctx, tx, plan.pruneIDs); err != nil {
			return ConsolidateSpeakersResult{}, fmt.Errorf("cleanup pruned watchlist refs: %w", err)
		}
	}

	if err := tx.Commit(ctx); err != nil {
		return ConsolidateSpeakersResult{}, err
	}

	res.DurationMs = time.Since(started).Milliseconds()
	return res, nil
}

func mergeSpeakerNotes(targetNotes, sourceNotes string) string {
	t := strings.TrimSpace(targetNotes)
	s := strings.TrimSpace(sourceNotes)
	if s == "" {
		return t
	}
	if t == "" {
		return s
	}
	if t == s || strings.Contains(t, s) {
		return t
	}
	return t + "\n" + s
}

func cleanSpeakerIDs(ids []string) []string {
	seen := make(map[string]struct{}, len(ids))
	out := make([]string, 0, len(ids))
	for _, raw := range ids {
		id := strings.TrimSpace(raw)
		if id == "" {
			continue
		}
		if _, dup := seen[id]; dup {
			continue
		}
		seen[id] = struct{}{}
		out = append(out, id)
	}
	return out
}

func normalizeDuplicateParams(minSimilarity float64, limit int) (float64, int) {
	if minSimilarity <= 0 {
		minSimilarity = 0.65
	}
	if minSimilarity < 0.40 {
		minSimilarity = 0.40
	}
	if minSimilarity > 0.99 {
		minSimilarity = 0.99
	}
	if limit <= 0 {
		limit = 25
	}
	if limit > 100 {
		limit = 100
	}
	return minSimilarity, limit
}

func (p *PostgresStore) ReassignSegmentsSpeaker(ctx context.Context, segmentIDs []int64, speakerID string) ([]string, error) {
	if len(segmentIDs) == 0 {
		return nil, nil
	}
	speakerID = strings.TrimSpace(speakerID)
	var (
		rows pgx.Rows
		err  error
	)
	if speakerID == "" {
		rows, err = p.pool.Query(ctx, `
			UPDATE transcript_segments
			SET speaker_id = NULL, speaker_confidence = 0
			WHERE id = ANY($1::bigint[])
			RETURNING chunk_id
		`, segmentIDs)
	} else {
		var exists bool
		if err := p.pool.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM speakers WHERE id = $1)`, speakerID).Scan(&exists); err != nil {
			return nil, err
		}
		if !exists {
			return nil, ErrNotFound
		}
		rows, err = p.pool.Query(ctx, `
			UPDATE transcript_segments
			SET speaker_id = $1, speaker_confidence = 1.0
			WHERE id = ANY($2::bigint[])
			RETURNING chunk_id
		`, speakerID, segmentIDs)
	}
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	seen := make(map[string]struct{})
	var chunkIDs []string
	for rows.Next() {
		var cid string
		if err := rows.Scan(&cid); err != nil {
			return nil, err
		}
		if _, dup := seen[cid]; !dup && cid != "" {
			seen[cid] = struct{}{}
			chunkIDs = append(chunkIDs, cid)
		}
	}
	return chunkIDs, rows.Err()
}

func (p *PostgresStore) SpeakerStats(ctx context.Context) (SpeakerStats, error) {
	stats := SpeakerStats{VectorReady: p.vectorReady}
	_ = p.pool.QueryRow(ctx, `
		SELECT COUNT(*),
		       COUNT(*) FILTER (WHERE display_name <> ''),
		       COUNT(*) FILTER (WHERE display_name = '')
		FROM speakers
	`).Scan(&stats.TotalSpeakers, &stats.NamedSpeakers, &stats.UnnamedSpeakers)

	_ = p.pool.QueryRow(ctx, `
		SELECT COUNT(*) FILTER (WHERE speaker_status = 'done'),
		       COUNT(*) FILTER (WHERE speaker_status IN ('pending', 'processing')),
		       COUNT(*) FILTER (WHERE speaker_status = 'none' AND EXISTS (SELECT 1 FROM transcript_segments s WHERE s.chunk_id = audio_chunks.id)),
		       COUNT(*) FILTER (WHERE speaker_status = 'failed')
		FROM audio_chunks
		WHERE deleted_at_utc IS NULL AND transcript_status = 'done'
	`).Scan(&stats.DiarizedChunks, &stats.PendingChunks, &stats.EligibleChunks, &stats.FailedChunks)

	return stats, nil
}
