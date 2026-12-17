package web

import (
	"bytes"
	"context"
	"encoding/json"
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
	t0 := time.Date(2026, 12, 16, 8, 0, 0, 0, time.UTC)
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
