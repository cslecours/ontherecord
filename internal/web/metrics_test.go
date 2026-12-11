package web

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/cslecours/ontherecord/internal/store"
)

func TestWorkerPingPresenceAndMetricsEndpoint(t *testing.T) {
	srv, backend, st, stagingDir := setupTestServer(t)
	srv.cfg.Worker.Token = "secret-worker-token"
	srv.SetBuildInfo(BuildInfo{
		Version:   "v0.4.0",
		Commit:    "abc1234",
		Role:      "web",
		StartedAt: time.Now().UTC().Add(-2 * time.Minute),
	})

	now := time.Now().UTC()
	seedChunk(t, backend, st, stagingDir, "chunk-m1", "morning", "Morning Show", now.Add(-30*time.Minute), 15*time.Minute, []byte("audio-bytes"))
	_ = st.UpsertStationState(context.Background(), store.StationState{
		StationID:      "station-alpha",
		Status:         "recording",
		ReconnectCount: 3,
		LastChunkAtUTC: &now,
		UpdatedAtUTC:   now,
	})

	// 1. Unauthorized ping -> 401
	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodPost, "/api/worker/ping", strings.NewReader(`{"worker_id":"nas-igpu","state":"idle"}`))
	srv.Handler().ServeHTTP(rec, req)
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("unauthorized ping expected 401, got %d", rec.Code)
	}

	// 2. Authorized ping with full worker metadata -> 204
	rec = httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodPost, "/api/worker/ping", strings.NewReader(`{
		"worker_id": "nas-igpu",
		"backend": "openvino",
		"model_id": "OpenVINO/whisper-large-v3-turbo-int8-ov",
		"device": "GPU",
		"state": "load_throttled",
		"state_detail": "load 3.40 > 2.50",
		"host_load": 3.40,
		"drain_only": false
	}`))
	req.Header.Set("Authorization", "Bearer secret-worker-token")
	srv.Handler().ServeHTTP(rec, req)
	if rec.Code != http.StatusNoContent {
		t.Fatalf("authorized ping expected 204, got %d: %s", rec.Code, rec.Body.String())
	}

	// 3. Verify worker appears in GET /api/jobs
	rec = httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodGet, "/api/jobs", nil)
	srv.Handler().ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("GET /api/jobs expected 200, got %d", rec.Code)
	}
	var jResp jobsResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &jResp); err != nil {
		t.Fatal(err)
	}
	if len(jResp.Workers) != 1 {
		t.Fatalf("expected 1 worker in /api/jobs, got %+v", jResp.Workers)
	}
	w := jResp.Workers[0]
	if w.WorkerID != "nas-igpu" || w.Backend != "openvino" || w.State != "load_throttled" || !w.Online || w.HostLoad != 3.4 {
		t.Fatalf("unexpected worker payload: %+v", w)
	}

	// 4. Verify GET /metrics exposes valid Prometheus text metrics
	rec = httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodGet, "/metrics", nil)
	srv.Handler().ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("GET /metrics expected 200, got %d", rec.Code)
	}
	ct := rec.Header().Get("Content-Type")
	if !strings.HasPrefix(ct, "text/plain; version=0.0.4") {
		t.Fatalf("unexpected metrics Content-Type: %q", ct)
	}
	body := rec.Body.String()
	expectedSnippets := []string{
		`ontherecord_build_info{version="v0.4.0",commit="abc1234",role="web"} 1`,
		`ontherecord_db_up 1`,
		`ontherecord_chunks_total{state="active"} 1`,
		`ontherecord_station_status{station="station-alpha",status="recording"} 1`,
		`ontherecord_station_reconnects_total{station="station-alpha"} 3`,
		`ontherecord_transcription_chunks{status="pending"} 1`,
		`ontherecord_worker_online{worker_id="nas-igpu",backend="openvino",device="GPU",state="load_throttled"} 1`,
		`ontherecord_worker_host_load{worker_id="nas-igpu"} 3.4`,
	}
	for _, want := range expectedSnippets {
		if !strings.Contains(body, want) {
			t.Errorf("expected /metrics to contain %q\nfull output:\n%s", want, body)
		}
	}

	// 5. Stopped worker marks online=0
	rec = httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodPost, "/api/worker/ping", strings.NewReader(`{"worker_id":"nas-igpu","state":"stopped"}`))
	req.Header.Set("Authorization", "Bearer secret-worker-token")
	srv.Handler().ServeHTTP(rec, req)
	if rec.Code != http.StatusNoContent {
		t.Fatalf("stop ping expected 204, got %d", rec.Code)
	}
	rec = httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodGet, "/metrics", nil)
	srv.Handler().ServeHTTP(rec, req)
	if !strings.Contains(rec.Body.String(), `ontherecord_worker_online{worker_id="nas-igpu",backend="openvino",device="GPU",state="stopped"} 0`) {
		t.Fatalf("expected stopped worker online=0 in metrics:\n%s", rec.Body.String())
	}
}
