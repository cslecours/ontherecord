package web

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/cslecours/ontherecord/internal/store"
)

func TestWorkerSearchTranscriptAndSettingsFlow(t *testing.T) {
	srv, backend, st, stagingDir := setupTestServer(t)
	srv.cfg.Worker.Token = "secret-worker-token"

	t1 := time.Date(2026, 6, 10, 11, 0, 0, 0, time.UTC)
	t2 := time.Date(2026, 6, 10, 11, 15, 0, 0, time.UTC)
	seedChunk(t, backend, st, stagingDir, "chunk-1", "morning", "Morning Show", t1, 15*time.Minute, []byte("chunk1"))
	seedChunk(t, backend, st, stagingDir, "chunk-2", "morning", "Morning Show", t2, 15*time.Minute, []byte("chunk2"))

	// 1. Save glossary via Settings API
	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodPut, "/api/settings/glossary", strings.NewReader(`{"glossary":["François Legault","Centre Bell"]}`))
	srv.Handler().ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("PUT glossary expected 200, got %d: %s", rec.Code, rec.Body.String())
	}

	// 2. Unauthorized worker claim -> 401
	rec = httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodPost, "/api/worker/claim", strings.NewReader(`{"worker_id":"w1"}`))
	srv.Handler().ServeHTTP(rec, req)
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("unauthorized claim expected 401, got %d", rec.Code)
	}

	// 3. Authorized worker claim -> gets newest chunk (chunk-2) + prev_chunk (chunk-1) + glossary
	rec = httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodPost, "/api/worker/claim", strings.NewReader(`{"worker_id":"w1","lease_minutes":30}`))
	req.Header.Set("Authorization", "Bearer secret-worker-token")
	srv.Handler().ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("authorized claim expected 200, got %d: %s", rec.Code, rec.Body.String())
	}
	var claimed store.ClaimedJob
	if err := json.Unmarshal(rec.Body.Bytes(), &claimed); err != nil {
		t.Fatal(err)
	}
	if claimed.Chunk.ID != "chunk-2" {
		t.Fatalf("expected newest chunk-2 claimed first, got %s", claimed.Chunk.ID)
	}
	if claimed.PrevChunk == nil || claimed.PrevChunk.ID != "chunk-1" {
		t.Fatalf("expected prev_chunk chunk-1 for boundary overlap, got %+v", claimed.PrevChunk)
	}
	if len(claimed.Glossary) != 2 {
		t.Fatalf("expected 2 glossary terms, got %+v", claimed.Glossary)
	}

	// 3b. Heartbeat with live progress and stage
	rec = httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodPost, "/api/worker/chunks/chunk-2/heartbeat", strings.NewReader(`{"worker_id":"w1","extend_minutes":30,"progress_pct":45.5,"stage":"transcribing 5/11"}`))
	req.Header.Set("Authorization", "Bearer secret-worker-token")
	srv.Handler().ServeHTTP(rec, req)
	if rec.Code != http.StatusNoContent {
		t.Fatalf("heartbeat expected 204, got %d: %s", rec.Code, rec.Body.String())
	}

	// Verify active job telemetry appears in /api/jobs
	rec = httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodGet, "/api/jobs", nil)
	srv.Handler().ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("GET /api/jobs expected 200, got %d: %s", rec.Code, rec.Body.String())
	}
	var jResp jobsResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &jResp); err != nil {
		t.Fatal(err)
	}
	if len(jResp.Active) != 1 || jResp.Active[0].Stage != "transcribing 5/11" || jResp.Active[0].ProgressPct != 45.5 {
		t.Fatalf("unexpected active jobs: %+v", jResp.Active)
	}

	// 4. Submit transcript segments with wall_sec
	payload := `{"worker_id":"w1","wall_sec":360,"segments":[{"start_sec":12.5,"end_sec":18.0,"text":"Entrevue avec François Legault au Centre Bell ce matin."}]}`
	rec = httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodPost, "/api/worker/chunks/chunk-2/transcript", bytes.NewBufferString(payload))
	req.Header.Set("Authorization", "Bearer secret-worker-token")
	srv.Handler().ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("submit transcript expected 200, got %d: %s", rec.Code, rec.Body.String())
	}

	// 4b. Verify speed/ETA metrics in /api/jobs after completion
	rec = httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodGet, "/api/jobs?status=done", nil)
	srv.Handler().ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("GET /api/jobs?status=done expected 200, got %d", rec.Code)
	}
	var doneResp jobsResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &doneResp); err != nil {
		t.Fatal(err)
	}
	if doneResp.Summary.AvgSpeedRT < 2.4 || doneResp.Summary.ETASec <= 0 || len(doneResp.Jobs) != 1 || doneResp.Jobs[0].SegmentsCount != 1 {
		t.Fatalf("unexpected jobs metrics: summary=%+v jobs=%+v", doneResp.Summary, doneResp.Jobs)
	}

	// 5. Accent-insensitive person search ("Francois Legault" matches "François Legault")
	rec = httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodGet, "/api/search?q=Francois+Legault", nil)
	srv.Handler().ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("search expected 200, got %d: %s", rec.Code, rec.Body.String())
	}
	var sResp searchResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &sResp); err != nil {
		t.Fatal(err)
	}
	if sResp.Count != 1 || !strings.Contains(sResp.Hits[0].Headline, "<mark>François</mark>") {
		t.Fatalf("unexpected search hits: %+v", sResp)
	}

	// 6. Transcript timeline lookup for synced player
	rec = httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodGet, "/api/transcript?station=station-alpha&date=2026-06-10", nil)
	srv.Handler().ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("transcript expected 200, got %d: %s", rec.Code, rec.Body.String())
	}
	var tResp transcriptResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &tResp); err != nil {
		t.Fatal(err)
	}
	if len(tResp.Segments) != 1 || tResp.Segments[0].ChunkID != "chunk-2" {
		t.Fatalf("unexpected transcript segments: %+v", tResp.Segments)
	}

	// 7. Export YAML settings
	rec = httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodGet, "/api/settings/export.yaml", nil)
	srv.Handler().ServeHTTP(rec, req)
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), "Centre Bell") {
		t.Fatalf("export YAML failed: code=%d body=%s", rec.Code, rec.Body.String())
	}
}
