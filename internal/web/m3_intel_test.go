package web

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/cslecours/ontherecord/internal/alerts"
	"github.com/cslecours/ontherecord/internal/config"
	"github.com/cslecours/ontherecord/internal/embed"
	"github.com/cslecours/ontherecord/internal/store"
)

type spyMailSender struct {
	mu       sync.Mutex
	subjects []string
	bodies   []string
}

func (s *spyMailSender) Send(_ context.Context, subject, body string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.subjects = append(s.subjects, subject)
	s.bodies = append(s.bodies, body)
	return nil
}

func TestMilestone3AliasesWatchlistAlertsAndMentions(t *testing.T) {
	srv, backend, st, stagingDir := setupTestServer(t)
	srv.cfg.Worker.Token = "m3-worker-token"
	srv.cfg.Server.PublicURL = "https://ontherecord.example.lan"

	mailSpy := &spyMailSender{}
	alertMgr := alerts.NewManager(config.AlertsConfig{Enabled: true}, st, mailSpy, nil)
	srv.SetAlertManager(alertMgr)
	srv.SetWatchlistAlertMaxAge(0)

	// 2026-06-10 12:00 UTC = 08:00 EDT
	t1 := time.Date(2026, 6, 10, 12, 0, 0, 0, time.UTC)
	t2 := time.Date(2026, 6, 10, 12, 15, 0, 0, time.UTC)
	seedChunk(t, backend, st, stagingDir, "m3-chunk-1", "morning", "Morning Show", t1, 15*time.Minute, []byte("audio-1"))
	seedChunk(t, backend, st, stagingDir, "m3-chunk-2", "morning", "Morning Show", t2, 15*time.Minute, []byte("audio-2"))

	// 1. Configure Search Aliases via Settings API
	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodPut, "/api/settings/aliases", strings.NewReader(`{
		"aliases": [
			{"canonical": "Acme-Grid", "entity_type": "ORG", "aliases": ["AG", "Acme"]},
			{"canonical": "Zoë Patel", "entity_type": "PERSON", "aliases": ["Patel"]}
		]
	}`))
	srv.Handler().ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("PUT /api/settings/aliases expected 200, got %d: %s", rec.Code, rec.Body.String())
	}

	// 2. Configure Watchlist Rules via Settings API
	rec = httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodPut, "/api/settings/watchlist", strings.NewReader(`{
		"watchlist": [
			{
				"id": "acme-watch",
				"name": "Acme-Grid",
				"terms": ["Acme-Grid"],
				"enabled": true,
				"email_enabled": true,
				"cooldown_minutes": 60
			}
		]
	}`))
	srv.Handler().ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("PUT /api/settings/watchlist expected 200, got %d: %s", rec.Code, rec.Body.String())
	}

	// 3. Submit transcript for chunk 1 -> triggers entity extraction + watchlist hit + SMTPS email with deep link
	payload1 := `{
		"worker_id": "w1",
		"wall_sec": 90,
		"segments": [
			{"start_sec": 30, "end_sec": 42, "text": "Zoë Patel and Alex Rivera comment on rates at AG today."}
		]
	}`
	rec = httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodPost, "/api/worker/chunks/m3-chunk-1/transcript", bytes.NewBufferString(payload1))
	req.Header.Set("Authorization", "Bearer m3-worker-token")
	srv.Handler().ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("submit chunk 1 expected 200, got %d: %s", rec.Code, rec.Body.String())
	}

	if len(mailSpy.subjects) != 1 {
		t.Fatalf("expected 1 watchlist alert email, got %d", len(mailSpy.subjects))
	}
	if !strings.Contains(mailSpy.bodies[0], "https://ontherecord.example.lan/listen?") {
		t.Fatalf("expected deep link in alert email body, got:\n%s", mailSpy.bodies[0])
	}

	// 4. Submit transcript for chunk 2 within cooldown -> logs hit, suppresses duplicate email
	payload2 := `{
		"worker_id": "w1",
		"wall_sec": 85,
		"segments": [
			{"start_sec": 15, "end_sec": 25, "text": "Another response from Acme-Grid and Ms. Patel on the network."}
		]
	}`
	rec = httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodPost, "/api/worker/chunks/m3-chunk-2/transcript", bytes.NewBufferString(payload2))
	req.Header.Set("Authorization", "Bearer m3-worker-token")
	srv.Handler().ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("submit chunk 2 expected 200, got %d: %s", rec.Code, rec.Body.String())
	}
	if len(mailSpy.subjects) != 1 {
		t.Fatalf("expected cooldown to suppress duplicate email, got %d emails", len(mailSpy.subjects))
	}

	// 5. Search using alias "AG" -> expands to "Acme-Grid" and matches both chunks
	rec = httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodGet, "/api/search?q=AG", nil)
	srv.Handler().ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("GET /api/search?q=AG expected 200, got %d: %s", rec.Code, rec.Body.String())
	}
	var sResp searchResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &sResp); err != nil {
		t.Fatal(err)
	}
	if sResp.Count != 2 || len(sResp.ExpandedTerms) == 0 {
		t.Fatalf("expected 2 alias-expanded hits + expanded_terms, got %+v", sResp)
	}

	// 6. GET /api/mentions -> returns canonicalized entities + 2 watchlist hits
	rec = httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodGet, "/api/mentions?date=2026-06-10&days=1", nil)
	srv.Handler().ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("GET /api/mentions expected 200, got %d: %s", rec.Code, rec.Body.String())
	}
	var mResp mentionsResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &mResp); err != nil {
		t.Fatal(err)
	}
	if len(mResp.WatchlistHits) != 2 {
		t.Fatalf("expected 2 watchlist hits, got %+v", mResp.WatchlistHits)
	}
	foundAcme := false
	foundPatel := false
	for _, e := range mResp.Entities {
		if e.EntityNorm == "acme-grid" && e.EntityType == "ORG" && e.MentionCount == 2 {
			foundAcme = true
		}
		if e.EntityNorm == "zoe patel" && e.EntityType == "PERSON" && e.MentionCount == 2 {
			foundPatel = true
		}
	}
	if !foundAcme || !foundPatel {
		t.Fatalf("expected Acme-Grid (2) and Zoë Patel (2), got %+v", mResp.Entities)
	}

	// 7. GET /api/mentions/occurrences -> drill-down for acme-grid
	rec = httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodGet, "/api/mentions/occurrences?entity=acme-grid&date=2026-06-10&days=1", nil)
	srv.Handler().ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("GET /api/mentions/occurrences expected 200, got %d: %s", rec.Code, rec.Body.String())
	}
	var oResp occurrencesResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &oResp); err != nil {
		t.Fatal(err)
	}
	if oResp.Count != 2 {
		t.Fatalf("expected 2 occurrences for acme-grid, got %+v", oResp)
	}

	// 8. POST /api/mentions/reindex (all chunks, days=0)
	rec = httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodPost, "/api/mentions/reindex", strings.NewReader(`{"days":0}`))
	srv.Handler().ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("POST /api/mentions/reindex expected 200, got %d: %s", rec.Code, rec.Body.String())
	}
	if !strings.Contains(rec.Body.String(), `"chunks_processed":2`) {
		t.Fatalf("unexpected reindex response: %s", rec.Body.String())
	}

	// 9. YAML export & import round-trip preserves aliases & watchlist
	rec = httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodGet, "/api/settings/export.yaml", nil)
	srv.Handler().ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("export YAML expected 200, got %d", rec.Code)
	}
	exportedYAML := rec.Body.String()
	if !strings.Contains(exportedYAML, "Acme-Grid") || !strings.Contains(exportedYAML, "acme-watch") {
		t.Fatalf("expected exported YAML to contain aliases and watchlist, got:\n%s", exportedYAML)
	}

	rec = httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodPost, "/api/settings/import", strings.NewReader(exportedYAML))
	srv.Handler().ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("import YAML expected 200, got %d: %s", rec.Code, rec.Body.String())
	}
	if !strings.Contains(rec.Body.String(), `"aliases":2`) || !strings.Contains(rec.Body.String(), `"watchlist":1`) {
		t.Fatalf("unexpected import response: %s", rec.Body.String())
	}
}

func TestSemanticAndSpeakerWatchlists(t *testing.T) {
	srv, st := newSpeakerTestServer(t)
	ctx := context.Background()

	spy := &spyMailSender{}
	alertMgr := alerts.NewManager(config.AlertsConfig{Enabled: true}, st, spy, nil)
	srv.SetAlertManager(alertMgr)

	embCfg := config.EmbeddingsConfig{
		Enabled:       true,
		APIURL:        "http://127.0.0.1:11434/v1/embeddings",
		Model:         "bge-m3",
		WindowSeconds: 60,
		StrideSeconds: 45,
		BatchSize:     8,
	}
	ew := embed.NewWorkerWithClient(embCfg, st, fakeEmbedder{model: "bge-m3"}, nil)
	srv.SetEmbedWorker(ew)

	// Step 1: Enroll a known speaker on chunk-seed so we have a speaker ID to watch.
	t0 := time.Now().UTC().Add(-45 * time.Minute).Truncate(time.Minute)
	seedChunk := store.AudioChunk{
		ID: "wl-seed", StationID: "radio-1", ShowID: "morning", ShowName: "Morning Show",
		ObjectKey: "radio-1/2026/12/16/wl-seed.ogg", StartedAtUTC: t0, EndedAtUTC: t0.Add(15 * time.Minute),
		DurationSec: 900, TranscriptStatus: "pending",
	}
	targetChunk := store.AudioChunk{
		ID: "wl-target", StationID: "radio-1", ShowID: "morning", ShowName: "Morning Show",
		ObjectKey: "radio-1/2026/12/16/wl-target.ogg", StartedAtUTC: t0.Add(15 * time.Minute), EndedAtUTC: t0.Add(30 * time.Minute),
		DurationSec: 900, TranscriptStatus: "pending",
	}
	for _, c := range []store.AudioChunk{seedChunk, targetChunk} {
		if err := st.InsertChunk(ctx, c); err != nil {
			t.Fatalf("insert chunk %s: %v", c.ID, err)
		}
	}

	rec := doJSON(t, srv, "POST", "/api/worker/chunks/wl-seed/transcript", map[string]any{
		"worker_id": "tx-1",
		"segments": []map[string]any{
			{"start_sec": 0.0, "end_sec": 8.0, "text": "Good morning everyone, quick studio check."},
		},
	}, "test-tok")
	if rec.Code != http.StatusOK {
		t.Fatalf("seed transcript: %d %s", rec.Code, rec.Body.String())
	}
	rec = doJSON(t, srv, "POST", "/api/worker/speakers/claim", map[string]any{"worker_id": "d-1"}, "test-tok")
	var seedJob store.ClaimedSpeakerJob
	_ = json.NewDecoder(rec.Body).Decode(&seedJob)
	rec = doJSON(t, srv, "POST", "/api/worker/chunks/wl-seed/speakers", map[string]any{
		"worker_id":       "d-1",
		"embedding_model": "wespeaker_resnet34",
		"speakers":        []map[string]any{{"local_id": "SPK_0", "speech_sec": 8.0, "embedding": []float32{1, 0, 0, 0}}},
		"assignments":     []map[string]any{{"segment_id": seedJob.Segments[0].ID, "local_speaker": "SPK_0"}},
	}, "test-tok")
	if rec.Code != http.StatusOK {
		t.Fatalf("seed speakers: %d %s", rec.Code, rec.Body.String())
	}
	seedSegs, _ := st.ListChunkTranscriptSegments(ctx, "wl-seed")
	mayorID := seedSegs[0].SpeakerID
	rec = doJSON(t, srv, "PUT", "/api/speakers/"+mayorID, map[string]any{
		"display_name": "Mayor Alex",
		"notes":        "City Hall",
	}, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("rename mayor: %d %s", rec.Code, rec.Body.String())
	}

	// Step 2: Save 3 watchlist rules (keyword, voice-only, semantic-only) via PUT /api/settings/watchlist.
	rec = doJSON(t, srv, "PUT", "/api/settings/watchlist", map[string]any{
		"watchlist": []map[string]any{
			{
				"id": "kw-rule", "name": "Power Grid", "terms": []string{"blackout"},
				"enabled": true, "email_enabled": true, "cooldown_minutes": 30,
			},
			{
				"id": "voice-rule", "name": "Mayor On Air", "speaker_ids": []string{mayorID},
				"enabled": true, "email_enabled": true, "cooldown_minutes": 30,
			},
			{
				"id": "sem-rule", "name": "Housing Debate", "semantic_query": "housing rent affordability",
				"semantic_threshold": 0.65, "enabled": true, "email_enabled": true, "cooldown_minutes": 30,
			},
		},
	}, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("save watchlist v2: %d %s", rec.Code, rec.Body.String())
	}

	// Verify semantic embedding was computed and persisted on save.
	rules, _ := st.ListWatchlistRules(ctx)
	if len(rules) != 3 {
		t.Fatalf("expected 3 rules, got %d", len(rules))
	}
	if len(rules[2].SemanticEmbedding) != 3 || rules[2].SemanticModel != "bge-m3" {
		t.Fatalf("expected semantic rule embedded with bge-m3, got model=%q vec=%v", rules[2].SemanticModel, rules[2].SemanticEmbedding)
	}

	// Step 3: Transcribe target chunk (triggers keyword "blackout", contains "rent" for semantic later).
	rec = doJSON(t, srv, "POST", "/api/worker/chunks/wl-target/transcript", map[string]any{
		"worker_id": "tx-1",
		"segments": []map[string]any{
			{"start_sec": 0.0, "end_sec": 10.0, "text": "Residents are worried about rising rent prices and a sudden blackout downtown."},
		},
	}, "test-tok")
	if rec.Code != http.StatusOK {
		t.Fatalf("target transcript: %d %s", rec.Code, rec.Body.String())
	}

	// Step 4: Diarize target chunk with Mayor Alex's voiceprint -> triggers speaker watchlist without wiping keyword hit.
	rec = doJSON(t, srv, "POST", "/api/worker/speakers/claim", map[string]any{"worker_id": "d-1"}, "test-tok")
	var targetJob store.ClaimedSpeakerJob
	_ = json.NewDecoder(rec.Body).Decode(&targetJob)
	rec = doJSON(t, srv, "POST", "/api/worker/chunks/wl-target/speakers", map[string]any{
		"worker_id":       "d-1",
		"embedding_model": "wespeaker_resnet34",
		"speakers":        []map[string]any{{"local_id": "SPK_M", "speech_sec": 10.0, "embedding": []float32{0.99, 0.05, 0, 0}}},
		"assignments":     []map[string]any{{"segment_id": targetJob.Segments[0].ID, "local_speaker": "SPK_M"}},
	}, "test-tok")
	if rec.Code != http.StatusOK {
		t.Fatalf("target speakers: %d %s", rec.Code, rec.Body.String())
	}

	// Step 5: Embed chunks -> triggers semantic watchlist for "Housing Debate" on wl-target without wiping term/speaker hits.
	if n := ew.ProcessBatch(ctx, 10); n != 2 {
		t.Fatalf("expected 2 chunks embedded, got %d", n)
	}

	// Verify all 3 hit kinds coexist on wl-target and filter cleanly via /api/watchlist/hits?kind=...
	for _, kind := range []string{"term", "speaker", "semantic"} {
		rec = doJSON(t, srv, "GET", "/api/watchlist/hits?days=30&kind="+kind, nil, "")
		if rec.Code != http.StatusOK {
			t.Fatalf("hits kind=%s: %d %s", kind, rec.Code, rec.Body.String())
		}
		var hr watchlistHitsResponse
		_ = json.NewDecoder(rec.Body).Decode(&hr)
		if hr.Count != 1 {
			t.Fatalf("expected 1 %s hit, got %d: %+v", kind, hr.Count, hr.Hits)
		}
		if hr.Hits[0].MatchKind != kind {
			t.Fatalf("expected match_kind=%q, got %q", kind, hr.Hits[0].MatchKind)
		}
		if kind == "speaker" && (hr.Hits[0].SpeakerID != mayorID || hr.Hits[0].MatchedTerm != "Mayor Alex") {
			t.Fatalf("unexpected speaker hit payload: %+v", hr.Hits[0])
		}
		if kind == "semantic" && hr.Hits[0].MatchScore < 0.99 {
			t.Fatalf("expected semantic score ~1.0, got %+v", hr.Hits[0])
		}
	}

	// Verify all 3 emails fired with descriptive match labels.
	spy.mu.Lock()
	bodyJoined := strings.Join(spy.bodies, "\n---\n")
	mailCount := len(spy.subjects)
	spy.mu.Unlock()
	if mailCount != 3 {
		t.Fatalf("expected 3 alert emails (keyword + speaker + semantic), got %d:\n%s", mailCount, bodyJoined)
	}
	if !strings.Contains(bodyJoined, "voice detected: Mayor Alex") {
		t.Fatalf("expected voice email description, got:\n%s", bodyJoined)
	}
	if !strings.Contains(bodyJoined, "semantic match 100%") {
		t.Fatalf("expected semantic email description, got:\n%s", bodyJoined)
	}
}

func TestWatchlistV2LifecycleBackfillReassignAndKindFiltering(t *testing.T) {
	srv, st := newSpeakerTestServer(t)
	ctx := context.Background()

	spy := &spyMailSender{}
	alertMgr := alerts.NewManager(config.AlertsConfig{Enabled: true}, st, spy, nil)
	srv.SetAlertManager(alertMgr)

	embCfg := config.EmbeddingsConfig{
		Enabled:       true,
		APIURL:        "http://127.0.0.1:11434/v1/embeddings",
		Model:         "bge-m3",
		WindowSeconds: 60,
		StrideSeconds: 45,
		BatchSize:     8,
	}
	ew := embed.NewWorkerWithClient(embCfg, st, fakeEmbedder{model: "bge-m3"}, nil)
	srv.SetEmbedWorker(ew)

	now := time.Now().UTC().Truncate(time.Minute)
	freshT := now.Add(-30 * time.Minute)
	oldT := now.Add(-72 * time.Hour)

	for _, c := range []store.AudioChunk{
		{
			ID: "lc-spk1", StationID: "radio-1", ShowID: "morning", ShowName: "Morning Show",
			ObjectKey: "radio-1/lc-spk1.ogg", StartedAtUTC: freshT.Add(-30 * time.Minute), EndedAtUTC: freshT.Add(-15 * time.Minute),
			DurationSec: 900, TranscriptStatus: "pending",
		},
		{
			ID: "lc-spk2", StationID: "radio-1", ShowID: "morning", ShowName: "Morning Show",
			ObjectKey: "radio-1/lc-spk2.ogg", StartedAtUTC: freshT.Add(-15 * time.Minute), EndedAtUTC: freshT,
			DurationSec: 900, TranscriptStatus: "pending",
		},
		{
			ID: "lc-reassign", StationID: "radio-1", ShowID: "morning", ShowName: "Morning Show",
			ObjectKey: "radio-1/lc-reassign.ogg", StartedAtUTC: freshT, EndedAtUTC: freshT.Add(15 * time.Minute),
			DurationSec: 900, TranscriptStatus: "pending",
		},
		{
			ID: "lc-old", StationID: "radio-1", ShowID: "morning", ShowName: "Morning Show",
			ObjectKey: "radio-1/lc-old.ogg", StartedAtUTC: oldT, EndedAtUTC: oldT.Add(15 * time.Minute),
			DurationSec: 900, TranscriptStatus: "pending",
		},
	} {
		if err := st.InsertChunk(ctx, c); err != nil {
			t.Fatalf("insert %s: %v", c.ID, err)
		}
	}

	// Enroll two distinct speakers: spkA (will merge into spkB) and spkB.
	for _, item := range []struct {
		chunkID string
		vec     []float32
		text    string
	}{
		{"lc-spk1", []float32{1, 0, 0, 0}, "Speaker A speaking cleanly on the morning broadcast."},
		{"lc-spk2", []float32{0, 1, 0, 0}, "Speaker B speaking cleanly on the morning broadcast."},
		{"lc-reassign", []float32{0, 0, 1, 0}, "Someone talking about municipal transit projects today."},
	} {
		rec := doJSON(t, srv, "POST", "/api/worker/chunks/"+item.chunkID+"/transcript", map[string]any{
			"worker_id": "tx-1",
			"segments":  []map[string]any{{"start_sec": 0.0, "end_sec": 9.0, "text": item.text}},
		}, "test-tok")
		if rec.Code != http.StatusOK {
			t.Fatalf("tx %s: %d %s", item.chunkID, rec.Code, rec.Body.String())
		}
		rec = doJSON(t, srv, "POST", "/api/worker/speakers/claim", map[string]any{"worker_id": "d-1"}, "test-tok")
		var job store.ClaimedSpeakerJob
		_ = json.NewDecoder(rec.Body).Decode(&job)
		rec = doJSON(t, srv, "POST", "/api/worker/chunks/"+item.chunkID+"/speakers", map[string]any{
			"worker_id": "d-1", "embedding_model": "wespeaker",
			"speakers":    []map[string]any{{"local_id": "L0", "speech_sec": 9.0, "embedding": item.vec}},
			"assignments": []map[string]any{{"segment_id": job.Segments[0].ID, "local_speaker": "L0"}},
		}, "test-tok")
		if rec.Code != http.StatusOK {
			t.Fatalf("diarize %s: %d %s", item.chunkID, rec.Code, rec.Body.String())
		}
	}

	segsA, _ := st.ListChunkTranscriptSegments(ctx, "lc-spk1")
	segsB, _ := st.ListChunkTranscriptSegments(ctx, "lc-spk2")
	segsR, _ := st.ListChunkTranscriptSegments(ctx, "lc-reassign")
	spkA := segsA[0].SpeakerID
	spkB := segsB[0].SpeakerID
	if spkA == "" || spkB == "" || spkA == spkB {
		t.Fatalf("expected two distinct speakers, got %q and %q", spkA, spkB)
	}
	doJSON(t, srv, "PUT", "/api/speakers/"+spkA, map[string]any{"display_name": "Guest Duplicate"}, "")
	doJSON(t, srv, "PUT", "/api/speakers/"+spkB, map[string]any{"display_name": "Minister Claire"}, "")

	// Configure a multi-trigger rule tracking spkA + keyword "transit" + semantic "housing rent".
	rec := doJSON(t, srv, "PUT", "/api/settings/watchlist", map[string]any{
		"watchlist": []map[string]any{
			{
				"id": "combo-rule", "name": "Combo Watch",
				"terms":              []string{"blackout"},
				"speaker_ids":        []string{spkA},
				"semantic_query":     "housing rent affordability",
				"semantic_threshold": 0.65,
				"enabled":            true,
				"email_enabled":      true,
				"cooldown_minutes":   60,
			},
		},
	}, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("save combo rule: %d %s", rec.Code, rec.Body.String())
	}

	// 1. Historical backfill (>24h old) persists hits (notified=false) without sending email or consuming cooldown.
	rec = doJSON(t, srv, "POST", "/api/worker/chunks/lc-old/transcript", map[string]any{
		"worker_id": "tx-1",
		"segments":  []map[string]any{{"start_sec": 0.0, "end_sec": 10.0, "text": "Old blackout and rising rent prices last week."}},
	}, "test-tok")
	if rec.Code != http.StatusOK {
		t.Fatalf("old tx: %d %s", rec.Code, rec.Body.String())
	}
	rec = doJSON(t, srv, "POST", "/api/worker/speakers/claim", map[string]any{"worker_id": "d-1"}, "test-tok")
	var oldJob store.ClaimedSpeakerJob
	_ = json.NewDecoder(rec.Body).Decode(&oldJob)
	rec = doJSON(t, srv, "POST", "/api/worker/chunks/lc-old/speakers", map[string]any{
		"worker_id": "d-1", "embedding_model": "wespeaker",
		"speakers":    []map[string]any{{"local_id": "L0", "speech_sec": 10.0, "embedding": []float32{0.99, 0.01, 0, 0}}},
		"assignments": []map[string]any{{"segment_id": oldJob.Segments[0].ID, "local_speaker": "L0"}},
	}, "test-tok")
	if rec.Code != http.StatusOK {
		t.Fatalf("old diarize: %d %s", rec.Code, rec.Body.String())
	}
	ew.ProcessBatch(ctx, 10)

	spy.mu.Lock()
	oldEmails := len(spy.subjects)
	spy.mu.Unlock()
	if oldEmails != 0 {
		t.Fatalf("expected 0 emails for historical >24h backfill chunk, got %d", oldEmails)
	}
	oldHits, _ := st.ListWatchlistHits(ctx, store.WatchlistHitFilter{Limit: 20})
	if len(oldHits) < 3 {
		t.Fatalf("expected historical chunk to still persist term+speaker+semantic hits, got %+v", oldHits)
	}
	for _, h := range oldHits {
		if h.Notified {
			t.Fatalf("expected historical hit notified=false, got %+v", h)
		}
	}

	// 2. Manual speaker reassignment triggers speaker watchlist evaluation and sends real-time email for fresh chunk.
	rec = doJSON(t, srv, "PUT", "/api/segments/speaker", map[string]any{
		"segment_ids": []int64{segsR[0].ID},
		"speaker_id":  spkA,
	}, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("reassign to spkA: %d %s", rec.Code, rec.Body.String())
	}
	if !strings.Contains(rec.Body.String(), `"watchlist_hits":1`) {
		t.Fatalf("expected watchlist_hits=1 on reassign, got %s", rec.Body.String())
	}
	spy.mu.Lock()
	afterReassignEmails := len(spy.subjects)
	spy.mu.Unlock()
	if afterReassignEmails != 1 {
		t.Fatalf("expected 1 fresh speaker alert email after reassign, got %d", afterReassignEmails)
	}

	// 3. Merging spkA -> spkB rewrites watchlist_rules.speaker_ids AND watchlist_hits.speaker_id/matched_term.
	rec = doJSON(t, srv, "POST", "/api/speakers/"+spkA+"/merge", map[string]any{"target_id": spkB}, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("merge spkA->spkB: %d %s", rec.Code, rec.Body.String())
	}
	rulesAfterMerge, _ := st.ListWatchlistRules(ctx)
	if len(rulesAfterMerge) != 1 || len(rulesAfterMerge[0].SpeakerIDs) != 1 || rulesAfterMerge[0].SpeakerIDs[0] != spkB {
		t.Fatalf("expected rule speaker_ids rewritten to [%s], got %+v", spkB, rulesAfterMerge)
	}
	hitsAfterMerge, _ := st.ListWatchlistHits(ctx, store.WatchlistHitFilter{MatchKind: "speaker", Limit: 20})
	if len(hitsAfterMerge) == 0 {
		t.Fatal("expected speaker hits to remain after merge")
	}
	for _, h := range hitsAfterMerge {
		if h.SpeakerID != spkB || h.MatchedTerm != "Minister Claire" {
			t.Fatalf("expected speaker hit rewritten to %s/Minister Claire, got %+v", spkB, h)
		}
	}

	// 3b. Renaming spkB updates watchlist_hits.matched_term for speaker hits.
	rec = doJSON(t, srv, "PUT", "/api/speakers/"+spkB, map[string]any{"display_name": "Premier Claire"}, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("rename spkB: %d %s", rec.Code, rec.Body.String())
	}
	hitsAfterRename, _ := st.ListWatchlistHits(ctx, store.WatchlistHitFilter{MatchKind: "speaker", Limit: 20})
	for _, h := range hitsAfterRename {
		if h.SpeakerID != spkB || h.MatchedTerm != "Premier Claire" {
			t.Fatalf("expected speaker hit matched_term updated on rename to Premier Claire, got %+v", h)
		}
	}

	// 4. Reassigning lc-reassign segment away from spkB clears its speaker watchlist hit.
	rec = doJSON(t, srv, "PUT", "/api/segments/speaker", map[string]any{
		"segment_ids": []int64{segsR[0].ID},
		"speaker_id":  "",
	}, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("unassign segment: %d %s", rec.Code, rec.Body.String())
	}
	if !strings.Contains(rec.Body.String(), `"watchlist_hits":0`) {
		t.Fatalf("expected watchlist_hits=0 after unassign, got %s", rec.Body.String())
	}

	// 5. Deleting spkB removes it from watchlist_rules.speaker_ids and clears watchlist_hits.speaker_id.
	rec = doJSON(t, srv, "DELETE", "/api/speakers/"+spkB, nil, "")
	if rec.Code != http.StatusNoContent {
		t.Fatalf("delete spkB: %d %s", rec.Code, rec.Body.String())
	}
	rulesAfterDel, _ := st.ListWatchlistRules(ctx)
	if len(rulesAfterDel[0].SpeakerIDs) != 0 {
		t.Fatalf("expected deleted speaker removed from rule, got %+v", rulesAfterDel[0].SpeakerIDs)
	}
	hitsAfterDel, _ := st.ListWatchlistHits(ctx, store.WatchlistHitFilter{MatchKind: "speaker", Limit: 20})
	for _, h := range hitsAfterDel {
		if h.SpeakerID != "" {
			t.Fatalf("expected deleted speaker_id cleared on historical hit, got %+v", h)
		}
	}

	// 6. Changing semantic_query when embeddings are disabled clears stale semantic_model.
	srv.SetEmbedWorker(nil)
	rec = doJSON(t, srv, "PUT", "/api/settings/watchlist", map[string]any{
		"watchlist": []map[string]any{
			{
				"id": "combo-rule", "name": "Combo Watch",
				"semantic_query":     "new topic query",
				"semantic_model":     "bge-m3",
				"semantic_threshold": 0.60,
				"enabled":            true,
				"email_enabled":      true,
				"cooldown_minutes":   60,
			},
		},
	}, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("update semantic query while embedder disabled: %d %s", rec.Code, rec.Body.String())
	}
	rulesAfterEdit, _ := st.ListWatchlistRules(ctx)
	if rulesAfterEdit[0].SemanticModel != "" || len(rulesAfterEdit[0].SemanticEmbedding) != 0 {
		t.Fatalf("expected semantic_model & embedding cleared on query change without embedder, got model=%q len=%d",
			rulesAfterEdit[0].SemanticModel, len(rulesAfterEdit[0].SemanticEmbedding))
	}

	// 7. Disabling all speaker/semantic rules clears stale hits on re-evaluation.
	srv.SetEmbedWorker(ew)
	rec = doJSON(t, srv, "PUT", "/api/settings/watchlist", map[string]any{
		"watchlist": []map[string]any{
			{
				"id": "combo-rule", "name": "Combo Watch",
				"terms":          []string{"blackout"},
				"semantic_query": "housing rent affordability",
				"enabled":        false,
			},
		},
	}, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("disable rule: %d %s", rec.Code, rec.Body.String())
	}
	srv.processChunkSpeakerWatchlist(ctx, "lc-old")
	oldChunk, _ := st.GetChunk(ctx, "lc-old")
	srv.processChunkSemanticWatchlist(ctx, oldChunk, []store.TranscriptWindow{{ChunkID: "lc-old", Text: "rent", Embedding: []float32{0, 1, 0}}})
	remSpeaker, _ := st.ListWatchlistHits(ctx, store.WatchlistHitFilter{MatchKind: "speaker", Limit: 20})
	remSemantic, _ := st.ListWatchlistHits(ctx, store.WatchlistHitFilter{MatchKind: "semantic", Limit: 20})
	if len(remSpeaker) != 0 || len(remSemantic) != 0 {
		t.Fatalf("expected stale speaker/semantic hits cleared when rules disabled, got speaker=%d semantic=%d", len(remSpeaker), len(remSemantic))
	}

	// 8. Invalid ?kind= returns 400 on both /api/watchlist/hits and /api/mentions, and /api/watchlist/hits supports date=.
	rec = doJSON(t, srv, "GET", "/api/watchlist/hits?kind=voice", nil, "")
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 for invalid kind on /api/watchlist/hits, got %d", rec.Code)
	}
	rec = doJSON(t, srv, "GET", "/api/mentions?kind=voice", nil, "")
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 for invalid kind on /api/mentions, got %d", rec.Code)
	}
	oldDateStr := oldT.In(srv.cfg.Location).Format("2006-01-02")
	rec = doJSON(t, srv, "GET", "/api/watchlist/hits?date="+oldDateStr+"&days=1&kind=term", nil, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("date-scoped /api/watchlist/hits: %d %s", rec.Code, rec.Body.String())
	}
	var dateHR watchlistHitsResponse
	_ = json.NewDecoder(rec.Body).Decode(&dateHR)
	if dateHR.Count != 1 || dateHR.Hits[0].ChunkID != "lc-old" {
		t.Fatalf("expected 1 date-scoped term hit on lc-old, got %+v", dateHR)
	}
}

type failingEmbedder struct {
	model string
}

func (f failingEmbedder) Model() string { return f.model }
func (f failingEmbedder) Embed(_ context.Context, _ []string) ([][]float32, error) {
	return nil, context.DeadlineExceeded
}
func (f failingEmbedder) EmbedOne(_ context.Context, _ string) ([]float32, error) {
	return nil, context.DeadlineExceeded
}

func TestSemanticWatchlistLazyReembedFailureSkipsStaleModel(t *testing.T) {
	srv, st := newSpeakerTestServer(t)
	ctx := context.Background()

	// Seed a rule embedded with old-model (same dimension 3 as new-model windows).
	if err := st.ReplaceWatchlistRules(ctx, []store.WatchlistRule{
		{
			ID:                "stale-rule",
			Name:              "Transit",
			SemanticQuery:     "public transit",
			SemanticThreshold: 0.60,
			SemanticModel:     "old-model",
			SemanticEmbedding: []float32{1, 0, 0},
			Enabled:           true,
		},
	}); err != nil {
		t.Fatalf("seed rule: %v", err)
	}

	now := time.Now().UTC().Truncate(time.Minute)
	chunk := store.AudioChunk{
		ID: "c-stale", StationID: "radio-1", ShowID: "morning", ShowName: "Morning Show",
		ObjectKey: "radio-1/c-stale.ogg", StartedAtUTC: now.Add(-15 * time.Minute), EndedAtUTC: now,
		DurationSec: 900, TranscriptStatus: "done",
	}
	if err := st.InsertChunk(ctx, chunk); err != nil {
		t.Fatalf("insert chunk: %v", err)
	}

	// Embed worker uses new-model, and EmbedQuery transiently fails.
	embCfg := config.EmbeddingsConfig{
		Enabled:       true,
		APIURL:        "http://127.0.0.1:11434/v1/embeddings",
		Model:         "new-model",
		WindowSeconds: 60,
		StrideSeconds: 45,
		BatchSize:     8,
	}
	ew := embed.NewWorkerWithClient(embCfg, st, failingEmbedder{model: "new-model"}, nil)
	srv.SetEmbedWorker(ew)

	srv.processChunkSemanticWatchlist(ctx, chunk, []store.TranscriptWindow{
		{
			ID:             1,
			ChunkID:        "c-stale",
			StationID:      "radio-1",
			StartedAtUTC:   chunk.StartedAtUTC,
			EndedAtUTC:     chunk.StartedAtUTC.Add(30 * time.Second),
			Text:           "Some unrelated text whose vector happens to align in new-model space.",
			EmbeddingModel: "new-model",
			Embedding:      []float32{1, 0, 0},
		},
	})

	hits, err := st.ListWatchlistHits(ctx, store.WatchlistHitFilter{MatchKind: "semantic", Limit: 10})
	if err != nil {
		t.Fatalf("list hits: %v", err)
	}
	if len(hits) != 0 {
		t.Fatalf("expected 0 semantic hits when lazy re-embed fails for stale model, got %+v", hits)
	}
}

func TestListSpeakersLimitUpTo500(t *testing.T) {
	srv, st := newSpeakerTestServer(t)
	ctx := context.Background()

	// Enroll 65 orthogonal speakers via SaveChunkSpeakers (exceeds default 50, exercises limit=500 path used by /settings).
	now := time.Now().UTC().Truncate(time.Minute)
	chunk := store.AudioChunk{
		ID: "c-many-spk", StationID: "radio-1", ShowID: "morning", ShowName: "Morning Show",
		ObjectKey: "radio-1/c-many-spk.ogg", StartedAtUTC: now.Add(-15 * time.Minute), EndedAtUTC: now,
		DurationSec: 900, TranscriptStatus: "done",
	}
	if err := st.InsertChunk(ctx, chunk); err != nil {
		t.Fatalf("insert chunk: %v", err)
	}
	const count = 65
	segs := make([]store.TranscriptSegment, count)
	localSpks := make([]store.LocalSpeakerInput, count)
	for i := 0; i < count; i++ {
		segs[i] = store.TranscriptSegment{
			ChunkID:      chunk.ID,
			StationID:    chunk.StationID,
			ShowName:     chunk.ShowName,
			StartedAtUTC: chunk.StartedAtUTC.Add(time.Duration(i*10) * time.Second),
			EndedAtUTC:   chunk.StartedAtUTC.Add(time.Duration(i*10+5) * time.Second),
			Text:         fmt.Sprintf("Segment %d", i),
		}
		vec := make([]float32, count)
		vec[i] = 1
		localSpks[i] = store.LocalSpeakerInput{
			LocalID:   fmt.Sprintf("L%d", i),
			SpeechSec: 5.0,
			Embedding: vec,
		}
	}
	if err := st.SaveTranscript(ctx, chunk.ID, "tx-1", 1.0, segs); err != nil {
		t.Fatalf("save transcript: %v", err)
	}
	savedSegs, _ := st.ListChunkTranscriptSegments(ctx, chunk.ID)
	assignments := make([]store.SegmentSpeakerAssignment, count)
	for i := 0; i < count; i++ {
		assignments[i] = store.SegmentSpeakerAssignment{
			SegmentID:    savedSegs[i].ID,
			LocalSpeaker: fmt.Sprintf("L%d", i),
		}
	}
	if _, err := st.SaveChunkSpeakers(ctx, chunk.ID, "d-1", "wespeaker", localSpks, assignments, srv.cfg.Speakers); err != nil {
		t.Fatalf("save chunk speakers: %v", err)
	}
	allSpks, _, err := st.ListSpeakers(ctx, store.SpeakerFilter{Limit: 500})
	if err != nil {
		t.Fatalf("list all speakers: %v", err)
	}
	for i, sp := range allSpks {
		if _, err := st.UpdateSpeaker(ctx, sp.ID, fmt.Sprintf("Voice %03d", i), "", nil, nil); err != nil {
			t.Fatalf("name speaker %d: %v", i, err)
		}
	}

	rec := doJSON(t, srv, "GET", "/api/speakers?named=named&limit=500", nil, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("GET /api/speakers?limit=500: %d %s", rec.Code, rec.Body.String())
	}
	var resp struct {
		Speakers []store.Speaker `json:"speakers"`
		Total    int             `json:"total"`
	}
	if err := json.NewDecoder(rec.Body).Decode(&resp); err != nil {
		t.Fatalf("decode: %v", err)
	}
	if resp.Total != 65 || len(resp.Speakers) != 65 {
		t.Fatalf("expected 65 speakers with limit=500, got total=%d len=%d", resp.Total, len(resp.Speakers))
	}
}
