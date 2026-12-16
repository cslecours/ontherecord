package web

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/cslecours/ontherecord/internal/config"
	"github.com/cslecours/ontherecord/internal/storage"
	"github.com/cslecours/ontherecord/internal/store"
)

func newSpeakerTestServer(t *testing.T) (*Server, *store.MemStore) {
	t.Helper()
	st := store.NewMemStore()
	loc, _ := time.LoadLocation("UTC")
	cfg := &config.Config{
		Timezone: "UTC",
		Location: loc,
		Worker:   config.WorkerConfig{Token: "test-tok"},
		Speakers: config.SpeakersConfig{
			AutoMatchThreshold: 0.72,
			ShowBoost:          0.04,
			MinEnrollSpeechSec: 2.0,
		},
		Stations: []config.Station{
			{ID: "radio-1", Name: "Radio One", StreamURL: "https://example.invalid/r1.aac"},
		},
	}
	backend, err := storage.NewLocalFS(t.TempDir(), t.TempDir())
	if err != nil {
		t.Fatalf("new localfs: %v", err)
	}
	srv, err := NewServer(cfg, st, backend, nil)
	if err != nil {
		t.Fatalf("new server: %v", err)
	}
	return srv, st
}

func doJSON(t *testing.T, srv *Server, method, path string, body any, bearer string) *httptest.ResponseRecorder {
	t.Helper()
	var buf bytes.Buffer
	if body != nil {
		if err := json.NewEncoder(&buf).Encode(body); err != nil {
			t.Fatalf("encode json: %v", err)
		}
	}
	req := httptest.NewRequest(method, path, &buf)
	req.Header.Set("Content-Type", "application/json")
	if bearer != "" {
		req.Header.Set("Authorization", "Bearer "+bearer)
	}
	rec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec, req)
	return rec
}

func TestSpeakersEndToEndPipeline(t *testing.T) {
	srv, st := newSpeakerTestServer(t)
	ctx := context.Background()

	t0 := time.Date(2026, 12, 14, 12, 0, 0, 0, time.UTC)
	c1 := store.AudioChunk{
		ID: "chunk-1", StationID: "radio-1", ShowID: "morning", ShowName: "Morning Show",
		ObjectKey: "radio-1/2026/12/14/chunk-1.ogg", StartedAtUTC: t0, EndedAtUTC: t0.Add(15 * time.Minute),
		DurationSec: 900, TranscriptStatus: "pending",
	}
	c2 := store.AudioChunk{
		ID: "chunk-2", StationID: "radio-1", ShowID: "morning", ShowName: "Morning Show",
		ObjectKey: "radio-1/2026/12/14/chunk-2.ogg", StartedAtUTC: t0.Add(15 * time.Minute), EndedAtUTC: t0.Add(30 * time.Minute),
		DurationSec: 900, TranscriptStatus: "pending",
	}
	if err := st.InsertChunk(ctx, c1); err != nil {
		t.Fatalf("insert c1: %v", err)
	}
	if err := st.InsertChunk(ctx, c2); err != nil {
		t.Fatalf("insert c2: %v", err)
	}

	// 1. Transcriber submits c1 -> automatically queued for speaker diarization.
	rec := doJSON(t, srv, "POST", "/api/worker/chunks/chunk-1/transcript", map[string]any{
		"worker_id": "tx-1",
		"wall_sec":  12.5,
		"segments": []map[string]any{
			{"start_sec": 0.0, "end_sec": 6.0, "text": "Bonjour tout le monde, bienvenue à l'émission."},
			{"start_sec": 6.5, "end_sec": 12.0, "text": "Merci de m'accueillir pour parler du budget."},
			{"start_sec": 12.2, "end_sec": 13.0, "text": "Oui."},
		},
	}, "test-tok")
	if rec.Code != http.StatusOK {
		t.Fatalf("submit transcript c1: status=%d body=%s", rec.Code, rec.Body.String())
	}

	// 2. Diarizer claims c1.
	rec = doJSON(t, srv, "POST", "/api/worker/speakers/claim", map[string]any{
		"worker_id": "diarizer-1",
	}, "test-tok")
	if rec.Code != http.StatusOK {
		t.Fatalf("claim speakers c1: status=%d body=%s", rec.Code, rec.Body.String())
	}
	var job1 store.ClaimedSpeakerJob
	if err := json.NewDecoder(rec.Body).Decode(&job1); err != nil {
		t.Fatalf("decode job1: %v", err)
	}
	if job1.Chunk.ID != "chunk-1" || len(job1.Segments) != 3 {
		t.Fatalf("unexpected job1: chunk=%s segs=%d", job1.Chunk.ID, len(job1.Segments))
	}

	// 3. Diarizer submits 2 real speakers + 1 sub-threshold blip (0.8s, should NOT enroll).
	rec = doJSON(t, srv, "POST", "/api/worker/chunks/chunk-1/speakers", map[string]any{
		"worker_id":       "diarizer-1",
		"wall_sec":        3.4,
		"embedding_model": "wespeaker_resnet34",
		"speakers": []map[string]any{
			{"local_id": "SPK_0", "speech_sec": 6.0, "embedding": []float32{1, 0, 0, 0}},
			{"local_id": "SPK_1", "speech_sec": 5.5, "embedding": []float32{0, 1, 0, 0}},
			{"local_id": "SPK_2", "speech_sec": 0.8, "embedding": []float32{0, 0, 1, 0}},
		},
		"assignments": []map[string]any{
			{"segment_id": job1.Segments[0].ID, "local_speaker": "SPK_0"},
			{"segment_id": job1.Segments[1].ID, "local_speaker": "SPK_1"},
			{"segment_id": job1.Segments[2].ID, "local_speaker": "SPK_2"},
		},
	}, "test-tok")
	if rec.Code != http.StatusOK {
		t.Fatalf("submit speakers c1: status=%d body=%s", rec.Code, rec.Body.String())
	}

	// List speakers: should have 2 unnamed speakers (SPK_2 skipped because < 2.0s).
	rec = doJSON(t, srv, "GET", "/api/speakers", nil, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("list speakers: status=%d", rec.Code)
	}
	var listResp struct {
		Total    int             `json:"total"`
		Speakers []store.Speaker `json:"speakers"`
	}
	if err := json.NewDecoder(rec.Body).Decode(&listResp); err != nil {
		t.Fatalf("decode list: %v", err)
	}
	if listResp.Total != 2 {
		t.Fatalf("expected 2 speakers, got %d", listResp.Total)
	}

	// Rename SPK_0 (identify via chunk transcript segments).
	segs1, _ := st.ListTranscriptSegments(ctx, "radio-1", t0.Add(-time.Minute), t0.Add(time.Hour))
	hostID := segs1[0].SpeakerID
	guestID := segs1[1].SpeakerID
	if hostID == "" || guestID == "" || hostID == guestID {
		t.Fatalf("expected 2 distinct speakers on c1 segments, got host=%q guest=%q", hostID, guestID)
	}
	if segs1[2].SpeakerID != "" {
		t.Fatalf("expected short blip segment to remain unassigned, got %q", segs1[2].SpeakerID)
	}

	rec = doJSON(t, srv, "PUT", "/api/speakers/"+hostID, map[string]any{
		"display_name": "Sam Taylor",
		"notes":        "Morning host",
	}, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("rename host: status=%d body=%s", rec.Code, rec.Body.String())
	}

	// 4. Transcribe & diarize c2: SPK_A matches host (near [1,0,0,0]), SPK_B is a slightly shifted host duplicate -> test merge!
	rec = doJSON(t, srv, "POST", "/api/worker/chunks/chunk-2/transcript", map[string]any{
		"worker_id": "tx-1",
		"segments": []map[string]any{
			{"start_sec": 0.0, "end_sec": 5.0, "text": "Nous poursuivons l'entrevue sur le transport."},
			{"start_sec": 5.5, "end_sec": 10.0, "text": "Un autre point important sur le métro."},
		},
	}, "test-tok")
	if rec.Code != http.StatusOK {
		t.Fatalf("submit transcript c2: %d", rec.Code)
	}
	rec = doJSON(t, srv, "POST", "/api/worker/speakers/claim", map[string]any{"worker_id": "diarizer-1"}, "test-tok")
	var job2 store.ClaimedSpeakerJob
	_ = json.NewDecoder(rec.Body).Decode(&job2)

	rec = doJSON(t, srv, "POST", "/api/worker/chunks/chunk-2/speakers", map[string]any{
		"worker_id":       "diarizer-1",
		"embedding_model": "wespeaker_resnet34",
		"speakers": []map[string]any{
			{"local_id": "SPK_A", "speech_sec": 5.0, "embedding": []float32{0.96, 0.25, 0, 0}}, // high cosine with host [1,0,0,0]
			{"local_id": "SPK_B", "speech_sec": 4.5, "embedding": []float32{0.50, 0, 0.86, 0}}, // distinct new voice
		},
		"assignments": []map[string]any{
			{"segment_id": job2.Segments[0].ID, "local_speaker": "SPK_A"},
			{"segment_id": job2.Segments[1].ID, "local_speaker": "SPK_B"},
		},
	}, "test-tok")
	if rec.Code != http.StatusOK {
		t.Fatalf("submit speakers c2: status=%d body=%s", rec.Code, rec.Body.String())
	}

	// Verify SPK_A auto-matched to hostID ("Sam Taylor")!
	segs2, _ := st.ListTranscriptSegments(ctx, "radio-1", t0.Add(14*time.Minute), t0.Add(31*time.Minute))
	if len(segs2) != 2 || segs2[0].SpeakerID != hostID || segs2[0].SpeakerName != "Sam Taylor" {
		t.Fatalf("expected c2 seg 0 to match host %s, got %+v", hostID, segs2)
	}
	dupID := segs2[1].SpeakerID
	if dupID == "" || dupID == hostID || dupID == guestID {
		t.Fatalf("expected new speaker for SPK_B, got %q", dupID)
	}

	// 5. Search by speaker (empty query = browse all appearances).
	rec = doJSON(t, srv, "GET", "/api/search?speaker="+hostID, nil, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("search by speaker: status=%d body=%s", rec.Code, rec.Body.String())
	}
	var searchResp searchResponse
	_ = json.NewDecoder(rec.Body).Decode(&searchResp)
	if searchResp.Total != 2 {
		t.Fatalf("expected 2 segments for host across c1+c2, got %d", searchResp.Total)
	}

	// 6. GetSpeaker detail should include similar speaker suggestion (dupID has 0.50 cosine with host).
	rec = doJSON(t, srv, "GET", "/api/speakers/"+hostID, nil, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("get speaker detail: status=%d", rec.Code)
	}
	var detail store.SpeakerDetail
	_ = json.NewDecoder(rec.Body).Decode(&detail)
	if len(detail.RecentSegments) != 2 {
		t.Fatalf("expected 2 recent segments, got %d", len(detail.RecentSegments))
	}

	// 7. Merge dupID into hostID.
	rec = doJSON(t, srv, "POST", "/api/speakers/"+dupID+"/merge", map[string]any{
		"target_id": hostID,
	}, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("merge speakers: status=%d body=%s", rec.Code, rec.Body.String())
	}
	rec = doJSON(t, srv, "GET", "/api/search?speaker="+hostID, nil, "")
	var afterMerge searchResponse
	_ = json.NewDecoder(rec.Body).Decode(&afterMerge)
	if afterMerge.Total != 3 {
		t.Fatalf("expected 3 segments for host after merge, got %d", afterMerge.Total)
	}

	// 8. Reassign segment to guestID.
	rec = doJSON(t, srv, "PUT", "/api/segments/speaker", map[string]any{
		"segment_ids": []int64{job2.Segments[1].ID},
		"speaker_id":  guestID,
	}, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("reassign segment: status=%d body=%s", rec.Code, rec.Body.String())
	}

	// 9. Stats & delete.
	rec = doJSON(t, srv, "GET", "/api/speakers/stats", nil, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("speaker stats: status=%d", rec.Code)
	}
	rec = doJSON(t, srv, "DELETE", "/api/speakers/"+guestID, nil, "")
	if rec.Code != http.StatusNoContent {
		t.Fatalf("delete speaker: status=%d", rec.Code)
	}
}

func TestSpeakersDuplicatesMinSpeechMergeNotesAndBulkDelete(t *testing.T) {
	srv, st := newSpeakerTestServer(t)
	ctx := context.Background()

	t0 := time.Date(2026, 12, 15, 10, 0, 0, 0, time.UTC)
	chunk := store.AudioChunk{
		ID: "chunk-dup", StationID: "radio-1", ShowID: "news", ShowName: "News Hour",
		ObjectKey: "radio-1/2026/12/15/chunk-dup.ogg", StartedAtUTC: t0, EndedAtUTC: t0.Add(15 * time.Minute),
		DurationSec: 900, TranscriptStatus: "pending",
	}
	if err := st.InsertChunk(ctx, chunk); err != nil {
		t.Fatalf("insert chunk: %v", err)
	}

	rec := doJSON(t, srv, "POST", "/api/worker/chunks/chunk-dup/transcript", map[string]any{
		"worker_id": "tx-1",
		"segments": []map[string]any{
			{"start_sec": 0.0, "end_sec": 20.0, "text": "Long host intro about municipal transit."},
			{"start_sec": 21.0, "end_sec": 26.0, "text": "Short caller question about snow removal."},
			{"start_sec": 27.0, "end_sec": 45.0, "text": "Host follow-up with slightly different mic."},
		},
	}, "test-tok")
	if rec.Code != http.StatusOK {
		t.Fatalf("submit transcript: %d %s", rec.Code, rec.Body.String())
	}
	rec = doJSON(t, srv, "POST", "/api/worker/speakers/claim", map[string]any{"worker_id": "diarizer-1"}, "test-tok")
	var job store.ClaimedSpeakerJob
	_ = json.NewDecoder(rec.Body).Decode(&job)

	// SPK_0 (20s) and SPK_2 (18s) have cosine ~0.68 (below 0.72 auto-match, above 0.65 duplicate review).
	// SPK_1 (5s) is orthogonal and shorter.
	rec = doJSON(t, srv, "POST", "/api/worker/chunks/chunk-dup/speakers", map[string]any{
		"worker_id":       "diarizer-1",
		"embedding_model": "wespeaker_resnet34",
		"speakers": []map[string]any{
			{"local_id": "SPK_0", "speech_sec": 20.0, "embedding": []float32{1, 0, 0, 0}},
			{"local_id": "SPK_1", "speech_sec": 5.0, "embedding": []float32{0, 1, 0, 0}},
			{"local_id": "SPK_2", "speech_sec": 18.0, "embedding": []float32{0.68, 0, 0.7332, 0}},
		},
		"assignments": []map[string]any{
			{"segment_id": job.Segments[0].ID, "local_speaker": "SPK_0"},
			{"segment_id": job.Segments[1].ID, "local_speaker": "SPK_1"},
			{"segment_id": job.Segments[2].ID, "local_speaker": "SPK_2"},
		},
	}, "test-tok")
	if rec.Code != http.StatusOK {
		t.Fatalf("submit speakers: %d %s", rec.Code, rec.Body.String())
	}

	// 1. min_speech_sec filter should exclude the 5s speaker.
	rec = doJSON(t, srv, "GET", "/api/speakers?min_speech_sec=15", nil, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("list min_speech_sec: %d", rec.Code)
	}
	var filtered struct {
		Total    int             `json:"total"`
		Speakers []store.Speaker `json:"speakers"`
	}
	_ = json.NewDecoder(rec.Body).Decode(&filtered)
	if filtered.Total != 2 {
		t.Fatalf("expected 2 speakers with >=15s speech, got %d", filtered.Total)
	}

	// 2. Duplicates endpoint should return the SPK_0 / SPK_2 pair at 0.65 threshold.
	rec = doJSON(t, srv, "GET", "/api/speakers/duplicates?min_similarity=0.65", nil, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("list duplicates: %d %s", rec.Code, rec.Body.String())
	}
	var dupResp struct {
		Count int                          `json:"count"`
		Pairs []store.SpeakerDuplicatePair `json:"pairs"`
	}
	_ = json.NewDecoder(rec.Body).Decode(&dupResp)
	if dupResp.Count != 1 {
		t.Fatalf("expected 1 duplicate pair, got %d", dupResp.Count)
	}
	aID := dupResp.Pairs[0].SpeakerA.ID
	bID := dupResp.Pairs[0].SpeakerB.ID

	// 3. Merge preserves notes from both speakers.
	_ = doJSON(t, srv, "PUT", "/api/speakers/"+aID, map[string]any{
		"display_name": "Alex Rivera",
		"notes":        "Morning host",
	}, "")
	_ = doJSON(t, srv, "PUT", "/api/speakers/"+bID, map[string]any{
		"display_name": "",
		"notes":        "Studio B mic",
	}, "")
	rec = doJSON(t, srv, "POST", "/api/speakers/"+bID+"/merge", map[string]any{
		"target_id": aID,
	}, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("merge: %d %s", rec.Code, rec.Body.String())
	}
	var merged store.Speaker
	_ = json.NewDecoder(rec.Body).Decode(&merged)
	if merged.Notes != "Morning host\nStudio B mic" {
		t.Fatalf("expected merged notes to preserve both, got %q", merged.Notes)
	}

	// 4. Bulk delete remaining speakers.
	rec = doJSON(t, srv, "GET", "/api/speakers", nil, "")
	var remaining struct {
		Speakers []store.Speaker `json:"speakers"`
	}
	_ = json.NewDecoder(rec.Body).Decode(&remaining)
	ids := make([]string, 0, len(remaining.Speakers))
	for _, sp := range remaining.Speakers {
		ids = append(ids, sp.ID)
	}
	rec = doJSON(t, srv, "POST", "/api/speakers/bulk-delete", map[string]any{"ids": ids}, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("bulk delete: %d %s", rec.Code, rec.Body.String())
	}
	var bulkResp struct {
		Deleted int64 `json:"deleted"`
	}
	_ = json.NewDecoder(rec.Body).Decode(&bulkResp)
	if bulkResp.Deleted != int64(len(ids)) {
		t.Fatalf("expected %d deleted, got %d", len(ids), bulkResp.Deleted)
	}
}
