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
	seedChunk(t, backend, st, stagingDir, "m3-chunk-1", "morning", "Matinale", t1, 15*time.Minute, []byte("audio-1"))
	seedChunk(t, backend, st, stagingDir, "m3-chunk-2", "morning", "Matinale", t2, 15*time.Minute, []byte("audio-2"))

	// 1. Configure Search Aliases via Settings API
	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodPut, "/api/settings/aliases", strings.NewReader(`{
		"aliases": [
			{"canonical": "Hydro-Québec", "entity_type": "ORG", "aliases": ["HQ", "Hydro"]},
			{"canonical": "François Legault", "entity_type": "PERSON", "aliases": ["Legault"]}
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
				"id": "hydro-watch",
				"name": "Hydro-Québec",
				"terms": ["Hydro-Québec"],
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
			{"start_sec": 30, "end_sec": 42, "text": "François Legault et Mark Carney commentent les tarifs chez HQ aujourd'hui."}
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
			{"start_sec": 15, "end_sec": 25, "text": "Encore une réaction d'Hydro-Québec et de M. Legault sur le réseau."}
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

	// 5. Search using alias "HQ" -> expands to "Hydro-Québec" and matches both chunks
	rec = httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodGet, "/api/search?q=HQ", nil)
	srv.Handler().ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("GET /api/search?q=HQ expected 200, got %d: %s", rec.Code, rec.Body.String())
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
	foundHydro := false
	foundLegault := false
	for _, e := range mResp.Entities {
		if e.EntityNorm == "hydro-quebec" && e.EntityType == "ORG" && e.MentionCount == 2 {
			foundHydro = true
		}
		if e.EntityNorm == "francois legault" && e.EntityType == "PERSON" && e.MentionCount == 2 {
			foundLegault = true
		}
	}
	if !foundHydro || !foundLegault {
		t.Fatalf("expected Hydro-Québec (2) and François Legault (2), got %+v", mResp.Entities)
	}

	// 7. GET /api/mentions/occurrences -> drill-down for hydro-quebec
	rec = httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodGet, "/api/mentions/occurrences?entity=hydro-quebec&date=2026-06-10&days=1", nil)
	srv.Handler().ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("GET /api/mentions/occurrences expected 200, got %d: %s", rec.Code, rec.Body.String())
	}
	var oResp occurrencesResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &oResp); err != nil {
		t.Fatal(err)
	}
	if oResp.Count != 2 {
		t.Fatalf("expected 2 occurrences for hydro-quebec, got %+v", oResp)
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
	if !strings.Contains(exportedYAML, "Hydro-Québec") || !strings.Contains(exportedYAML, "hydro-watch") {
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
