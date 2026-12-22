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
	"github.com/cslecours/ontherecord/internal/embed"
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
			AdjacentChunkBoost: 0.06,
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

func TestUnifiedPeopleGraphAndSemanticSpeakerFilter(t *testing.T) {
	srv, st := newSpeakerTestServer(t)
	ctx := context.Background()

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

	// Seed a glossary term so Éric Girard is extracted reliably as a PERSON mention.
	_ = st.ReplaceGlossary(ctx, []string{"Éric Girard"})

	t0 := time.Date(2026, 12, 16, 8, 0, 0, 0, time.UTC)
	c1 := store.AudioChunk{
		ID: "pg-c1", StationID: "radio-1", ShowID: "morning", ShowName: "Morning Show",
		ObjectKey: "radio-1/2026/12/16/pg-c1.ogg", StartedAtUTC: t0, EndedAtUTC: t0.Add(15 * time.Minute),
		DurationSec: 900, TranscriptStatus: "pending",
	}
	c2 := store.AudioChunk{
		ID: "pg-c2", StationID: "radio-1", ShowID: "noon", ShowName: "Noon Update",
		ObjectKey: "radio-1/2026/12/16/pg-c2.ogg", StartedAtUTC: t0.Add(4 * time.Hour), EndedAtUTC: t0.Add(4*time.Hour + 15*time.Minute),
		DurationSec: 900, TranscriptStatus: "pending",
	}
	for _, c := range []store.AudioChunk{c1, c2} {
		if err := st.InsertChunk(ctx, c); err != nil {
			t.Fatalf("insert chunk %s: %v", c.ID, err)
		}
	}

	// Chunk 1: Speaker A talks about metro (transit vector), Speaker B talks about Éric Girard.
	rec := doJSON(t, srv, "POST", "/api/worker/chunks/pg-c1/transcript", map[string]any{
		"worker_id": "tx-1",
		"segments": []map[string]any{
			{"start_sec": 0.0, "end_sec": 12.0, "text": "The metro expansion plan needs urgent transit funding."},
			{"start_sec": 15.0, "end_sec": 25.0, "text": "Earlier today Éric Girard commented on the provincial budget."},
		},
	}, "test-tok")
	if rec.Code != http.StatusOK {
		t.Fatalf("submit c1 transcript: %d %s", rec.Code, rec.Body.String())
	}

	// Chunk 2: Speaker B talks about subway delays (also transit vector) and mentions Éric Girard again.
	rec = doJSON(t, srv, "POST", "/api/worker/chunks/pg-c2/transcript", map[string]any{
		"worker_id": "tx-1",
		"segments": []map[string]any{
			{"start_sec": 0.0, "end_sec": 10.0, "text": "Subway delays continued while Éric Girard answered questions."},
		},
	}, "test-tok")
	if rec.Code != http.StatusOK {
		t.Fatalf("submit c2 transcript: %d %s", rec.Code, rec.Body.String())
	}

	// Diarize both chunks: Speaker A = [1,0,0,0] on c1 seg 0; Speaker B = [0,1,0,0] on c1 seg 1 & c2 seg 0.
	rec = doJSON(t, srv, "POST", "/api/worker/speakers/claim", map[string]any{"worker_id": "d-1"}, "test-tok")
	var job1 store.ClaimedSpeakerJob
	_ = json.NewDecoder(rec.Body).Decode(&job1)
	if job1.Chunk.ID != "pg-c2" {
		// Claim orders by started_at DESC, so pg-c2 is claimed first.
		t.Fatalf("expected pg-c2 first, got %s", job1.Chunk.ID)
	}
	rec = doJSON(t, srv, "POST", "/api/worker/chunks/pg-c2/speakers", map[string]any{
		"worker_id":       "d-1",
		"embedding_model": "wespeaker_resnet34",
		"speakers":        []map[string]any{{"local_id": "SPK_B", "speech_sec": 10.0, "embedding": []float32{0, 1, 0, 0}}},
		"assignments":     []map[string]any{{"segment_id": job1.Segments[0].ID, "local_speaker": "SPK_B"}},
	}, "test-tok")
	if rec.Code != http.StatusOK {
		t.Fatalf("submit c2 speakers: %d %s", rec.Code, rec.Body.String())
	}

	rec = doJSON(t, srv, "POST", "/api/worker/speakers/claim", map[string]any{"worker_id": "d-1"}, "test-tok")
	var job2 store.ClaimedSpeakerJob
	_ = json.NewDecoder(rec.Body).Decode(&job2)
	rec = doJSON(t, srv, "POST", "/api/worker/chunks/pg-c1/speakers", map[string]any{
		"worker_id":       "d-1",
		"embedding_model": "wespeaker_resnet34",
		"speakers": []map[string]any{
			{"local_id": "SPK_A", "speech_sec": 12.0, "embedding": []float32{1, 0, 0, 0}},
			{"local_id": "SPK_B", "speech_sec": 10.0, "embedding": []float32{0, 1, 0, 0}},
		},
		"assignments": []map[string]any{
			{"segment_id": job2.Segments[0].ID, "local_speaker": "SPK_A"},
			{"segment_id": job2.Segments[1].ID, "local_speaker": "SPK_B"},
		},
	}, "test-tok")
	if rec.Code != http.StatusOK {
		t.Fatalf("submit c1 speakers: %d %s", rec.Code, rec.Body.String())
	}

	segs1, _ := st.ListChunkTranscriptSegments(ctx, "pg-c1")
	spkA := segs1[0].SpeakerID
	spkB := segs1[1].SpeakerID
	if spkA == "" || spkB == "" || spkA == spkB {
		t.Fatalf("expected 2 distinct speakers, got spkA=%q spkB=%q", spkA, spkB)
	}

	// Name Speaker A "Éric Girard" -> should auto-link to PERSON mentions of "eric girard".
	rec = doJSON(t, srv, "PUT", "/api/speakers/"+spkA, map[string]any{
		"display_name": "Éric Girard",
		"notes":        "Finance minister",
	}, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("name spkA: %d %s", rec.Code, rec.Body.String())
	}

	// Check GET /api/speakers/{spkA}: should include show_breakdown + 2 linked mentions.
	rec = doJSON(t, srv, "GET", "/api/speakers/"+spkA, nil, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("get spkA detail: %d %s", rec.Code, rec.Body.String())
	}
	var detail store.SpeakerDetail
	_ = json.NewDecoder(rec.Body).Decode(&detail)
	if len(detail.ShowBreakdown) != 1 || detail.ShowBreakdown[0].ShowName != "Morning Show" {
		t.Fatalf("expected 1 show breakdown for Morning Show, got %+v", detail.ShowBreakdown)
	}
	if detail.Mentions == nil || detail.Mentions.TotalMentions != 2 || len(detail.Mentions.RecentMentions) != 2 {
		t.Fatalf("expected 2 linked mentions for Éric Girard, got %+v", detail.Mentions)
	}

	// Check GET /api/mentions: "Éric Girard" PERSON row should link back to spkA.
	rec = doJSON(t, srv, "GET", "/api/mentions?date=2026-12-16&days=1", nil, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("get mentions: %d %s", rec.Code, rec.Body.String())
	}
	var mResp mentionsResponse
	_ = json.NewDecoder(rec.Body).Decode(&mResp)
	foundLink := false
	for _, ent := range mResp.Entities {
		if ent.EntityNorm == "eric girard" {
			if ent.LinkedSpeakerID != spkA || ent.LinkedSpeakerLabel != "Éric Girard" {
				t.Fatalf("expected linked_speaker_id=%s label=Éric Girard, got id=%q label=%q", spkA, ent.LinkedSpeakerID, ent.LinkedSpeakerLabel)
			}
			foundLink = true
		}
	}
	if !foundLink {
		t.Fatalf("expected entity 'eric girard' in mentions response: %+v", mResp.Entities)
	}

	// Explicit linked_entity_norm override on spkB should persist even across subsequent PUTs that omit it.
	rec = doJSON(t, srv, "PUT", "/api/speakers/"+spkB, map[string]any{
		"display_name":       "Minister Guest",
		"notes":              "Panelist",
		"linked_entity_norm": "Éric Girard",
	}, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("update spkB link: %d %s", rec.Code, rec.Body.String())
	}
	var spkBUpdated store.Speaker
	_ = json.NewDecoder(rec.Body).Decode(&spkBUpdated)
	if spkBUpdated.LinkedEntityNorm != "eric girard" {
		t.Fatalf("expected normalized linked_entity_norm 'eric girard', got %q", spkBUpdated.LinkedEntityNorm)
	}
	// Subsequent PUT omitting linked_entity_norm must preserve it.
	rec = doJSON(t, srv, "PUT", "/api/speakers/"+spkB, map[string]any{
		"display_name": "Minister Guest",
		"notes":        "Updated notes",
	}, "")
	_ = json.NewDecoder(rec.Body).Decode(&spkBUpdated)
	if spkBUpdated.LinkedEntityNorm != "eric girard" {
		t.Fatalf("expected linked_entity_norm preserved, got %q", spkBUpdated.LinkedEntityNorm)
	}

	// Embed both chunks and verify semantic & hybrid search respect speaker=<id>.
	if n := ew.ProcessBatch(ctx, 10); n != 2 {
		t.Fatalf("expected 2 chunks embedded, got %d", n)
	}

	// Semantic search for "transit" filtered to spkA should return only pg-c1 with speaker attribution.
	rec = doJSON(t, srv, "GET", "/api/search?q=transit&mode=semantic&speaker="+spkA, nil, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("semantic speaker search: %d %s", rec.Code, rec.Body.String())
	}
	var semResp searchResponse
	_ = json.NewDecoder(rec.Body).Decode(&semResp)
	if len(semResp.Hits) != 1 || semResp.Hits[0].ChunkID != "pg-c1" {
		t.Fatalf("expected only pg-c1 for semantic search filtered to spkA, got %+v", semResp.Hits)
	}
	if semResp.Hits[0].SpeakerID != spkA || semResp.Hits[0].SpeakerName != "Éric Girard" {
		t.Fatalf("expected semantic hit attributed to spkA/Éric Girard, got id=%q name=%q", semResp.Hits[0].SpeakerID, semResp.Hits[0].SpeakerName)
	}

	// Unfiltered semantic search should also attach dominant speaker attribution.
	rec = doJSON(t, srv, "GET", "/api/search?q=transit&mode=semantic", nil, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("unfiltered semantic search: %d %s", rec.Code, rec.Body.String())
	}
	var semAllResp searchResponse
	_ = json.NewDecoder(rec.Body).Decode(&semAllResp)
	if len(semAllResp.Hits) == 0 {
		t.Fatalf("expected unfiltered semantic hits, got none")
	}
	for _, h := range semAllResp.Hits {
		if h.SpeakerID == "" || h.SpeakerName == "" {
			t.Fatalf("expected dominant speaker attribution on semantic hit %+v", h)
		}
	}

	// Hybrid search for "transit" filtered to spkA should also only return pg-c1.
	rec = doJSON(t, srv, "GET", "/api/search?q=transit&mode=hybrid&speaker="+spkA, nil, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("hybrid speaker search: %d %s", rec.Code, rec.Body.String())
	}
	var hybResp searchResponse
	_ = json.NewDecoder(rec.Body).Decode(&hybResp)
	if len(hybResp.Hits) != 1 || hybResp.Hits[0].ChunkID != "pg-c1" {
		t.Fatalf("expected only pg-c1 for hybrid search filtered to spkA, got %+v", hybResp.Hits)
	}

	// Bidirectional alias matching + PERSON-only consistency:
	// Configure an alias rule mapping "E. Girard" <-> "Éric Girard", insert a historical
	// PERSON mention under the alias norm and an ORG mention sharing the canonical norm.
	if err := st.ReplaceSearchAliases(ctx, []store.SearchAlias{
		{Canonical: "Éric Girard", EntityType: "PERSON", Aliases: []string{"E. Girard"}},
	}); err != nil {
		t.Fatalf("seed aliases: %v", err)
	}
	if err := st.ReplaceChunkEntities(ctx, "pg-c2", []store.TranscriptEntity{
		{
			ChunkID:      "pg-c2",
			SegmentID:    segs1[0].ID,
			StationID:    "radio-1",
			ShowID:       "noon",
			ShowName:     "Noon Update",
			StartedAtUTC: t0.Add(4 * time.Hour),
			EndedAtUTC:   t0.Add(4*time.Hour + 10*time.Second),
			EntityText:   "E. Girard",
			EntityNorm:   "e. girard",
			EntityType:   "PERSON",
			Source:       "heuristic",
			Snippet:      "E. Girard spoke about transit.",
		},
		{
			ChunkID:      "pg-c2",
			SegmentID:    segs1[0].ID,
			StationID:    "radio-1",
			ShowID:       "noon",
			ShowName:     "Noon Update",
			StartedAtUTC: t0.Add(4*time.Hour + 2*time.Second),
			EndedAtUTC:   t0.Add(4*time.Hour + 12*time.Second),
			EntityText:   "Éric Girard",
			EntityNorm:   "eric girard",
			EntityType:   "ORG",
			Source:       "heuristic",
			Snippet:      "ORG collision should be ignored for speaker profile.",
		},
	}); err != nil {
		t.Fatalf("replace pg-c2 entities: %v", err)
	}

	// Speaker A ("Éric Girard") should match both pg-c1 ("eric girard" PERSON) and pg-c2 ("e. girard" PERSON),
	// while excluding the ORG entity with norm "eric girard".
	rec = doJSON(t, srv, "GET", "/api/speakers/"+spkA, nil, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("get spkA with alias: %d %s", rec.Code, rec.Body.String())
	}
	var aliasDetail store.SpeakerDetail
	_ = json.NewDecoder(rec.Body).Decode(&aliasDetail)
	if aliasDetail.Mentions == nil || aliasDetail.Mentions.TotalMentions != 2 {
		t.Fatalf("expected 2 PERSON mentions (canonical + alias, excluding ORG), got %+v", aliasDetail.Mentions)
	}
	for _, occ := range aliasDetail.Mentions.RecentMentions {
		if occ.EntityType != "PERSON" {
			t.Fatalf("expected only PERSON mentions in speaker detail, got %+v", occ)
		}
	}

	// Explicit unlink (linked_entity_norm: "-") must opt spkA out of auto-matching on both
	// /api/speakers/{id} and /api/mentions, while clearing spkB's explicit link too.
	_ = doJSON(t, srv, "PUT", "/api/speakers/"+spkB, map[string]any{
		"display_name":       "Minister Guest",
		"linked_entity_norm": "",
	}, "")
	rec = doJSON(t, srv, "PUT", "/api/speakers/"+spkA, map[string]any{
		"display_name":       "Éric Girard",
		"notes":              "Finance minister",
		"linked_entity_norm": store.EntityLinkDisabled,
	}, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("unlink spkA: %d %s", rec.Code, rec.Body.String())
	}
	var spkAUnlinked store.Speaker
	_ = json.NewDecoder(rec.Body).Decode(&spkAUnlinked)
	if spkAUnlinked.LinkedEntityNorm != store.EntityLinkDisabled {
		t.Fatalf("expected linked_entity_norm=%q, got %q", store.EntityLinkDisabled, spkAUnlinked.LinkedEntityNorm)
	}

	rec = doJSON(t, srv, "GET", "/api/speakers/"+spkA, nil, "")
	var unlinkedDetail store.SpeakerDetail
	_ = json.NewDecoder(rec.Body).Decode(&unlinkedDetail)
	if unlinkedDetail.Mentions != nil {
		t.Fatalf("expected nil mentions when speaker is explicitly unlinked, got %+v", unlinkedDetail.Mentions)
	}

	rec = doJSON(t, srv, "GET", "/api/mentions?date=2026-12-16&days=1", nil, "")
	var unlinkedMentions mentionsResponse
	_ = json.NewDecoder(rec.Body).Decode(&unlinkedMentions)
	for _, ent := range unlinkedMentions.Entities {
		if (ent.EntityNorm == "eric girard" || ent.EntityNorm == "e. girard") && ent.LinkedSpeakerID == spkA {
			t.Fatalf("expected unlinked speaker spkA not linked on mention %+v", ent)
		}
	}

	// Resetting linked_entity_norm to "" restores auto-matching.
	rec = doJSON(t, srv, "PUT", "/api/speakers/"+spkA, map[string]any{
		"display_name":       "Éric Girard",
		"notes":              "Finance minister",
		"linked_entity_norm": "",
	}, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("re-enable auto link spkA: %d %s", rec.Code, rec.Body.String())
	}
	rec = doJSON(t, srv, "GET", "/api/speakers/"+spkA, nil, "")
	var restoredDetail store.SpeakerDetail
	_ = json.NewDecoder(rec.Body).Decode(&restoredDetail)
	if restoredDetail.Mentions == nil || restoredDetail.Mentions.TotalMentions != 2 {
		t.Fatalf("expected 2 mentions after resetting to Auto, got %+v", restoredDetail.Mentions)
	}
}

func TestSpeakersAdjacentChunkContinuity(t *testing.T) {
	srv, st := newSpeakerTestServer(t)
	ctx := context.Background()

	t0 := time.Date(2026, 12, 17, 12, 0, 0, 0, time.UTC)
	chunks := []store.AudioChunk{
		{
			ID: "adj-c1", StationID: "radio-1", ShowID: "", ShowName: "",
			ObjectKey: "radio-1/2026/12/17/adj-c1.ogg", StartedAtUTC: t0, EndedAtUTC: t0.Add(15 * time.Minute),
			DurationSec: 900, TranscriptStatus: "pending",
		},
		{
			ID: "adj-c2", StationID: "radio-1", ShowID: "", ShowName: "",
			ObjectKey: "radio-1/2026/12/17/adj-c2.ogg", StartedAtUTC: t0.Add(15 * time.Minute), EndedAtUTC: t0.Add(30 * time.Minute),
			DurationSec: 900, TranscriptStatus: "pending",
		},
		{
			ID: "adj-c3", StationID: "radio-1", ShowID: "", ShowName: "",
			ObjectKey: "radio-1/2026/12/17/adj-c3.ogg", StartedAtUTC: t0.Add(4 * time.Hour), EndedAtUTC: t0.Add(4*time.Hour + 15*time.Minute),
			DurationSec: 900, TranscriptStatus: "pending",
		},
		{
			ID: "adj-show-1", StationID: "radio-1", ShowID: "morning", ShowName: "Morning Show",
			ObjectKey: "radio-1/2026/12/17/adj-show-1.ogg", StartedAtUTC: t0.Add(6 * time.Hour), EndedAtUTC: t0.Add(6*time.Hour + 15*time.Minute),
			DurationSec: 900, TranscriptStatus: "pending",
		},
		{
			ID: "adj-show-2", StationID: "radio-1", ShowID: "morning", ShowName: "Morning Show",
			ObjectKey: "radio-1/2026/12/17/adj-show-2.ogg", StartedAtUTC: t0.Add(6*time.Hour + 15*time.Minute), EndedAtUTC: t0.Add(6*time.Hour + 30*time.Minute),
			DurationSec: 900, TranscriptStatus: "pending",
		},
	}
	for _, c := range chunks {
		if err := st.InsertChunk(ctx, c); err != nil {
			t.Fatalf("insert %s: %v", c.ID, err)
		}
		rec := doJSON(t, srv, "POST", "/api/worker/chunks/"+c.ID+"/transcript", map[string]any{
			"worker_id": "tx-1",
			"segments": []map[string]any{
				{"start_sec": 0.0, "end_sec": 10.0, "text": "Broadcast segment for " + c.ID},
			},
		}, "test-tok")
		if rec.Code != http.StatusOK {
			t.Fatalf("transcript %s: %d %s", c.ID, rec.Code, rec.Body.String())
		}
	}

	submit := func(chunkID string, vec []float32) string {
		t.Helper()
		segs, err := st.ListChunkTranscriptSegments(ctx, chunkID)
		if err != nil || len(segs) != 1 {
			t.Fatalf("list segments %s: %v len=%d", chunkID, err, len(segs))
		}
		rec := doJSON(t, srv, "POST", "/api/worker/chunks/"+chunkID+"/speakers", map[string]any{
			"worker_id":       "d-1",
			"embedding_model": "wespeaker_resnet34",
			"speakers": []map[string]any{
				{"local_id": "SPK_0", "speech_sec": 10.0, "embedding": vec},
			},
			"assignments": []map[string]any{
				{"segment_id": segs[0].ID, "local_speaker": "SPK_0"},
			},
		}, "test-tok")
		if rec.Code != http.StatusOK {
			t.Fatalf("submit speakers %s: %d %s", chunkID, rec.Code, rec.Body.String())
		}
		updated, _ := st.ListChunkTranscriptSegments(ctx, chunkID)
		return updated[0].SpeakerID
	}

	// 1. Enroll speaker A on adj-c1 (no show_id).
	spk1 := submit("adj-c1", []float32{1, 0, 0, 0})
	if spk1 == "" {
		t.Fatalf("expected speaker enrolled on adj-c1")
	}

	// 2. Immediately adjacent adj-c2 has cosine=0.68 with spk1 (<0.72 base, >=0.72 with +0.06 adjacent boost).
	spk2 := submit("adj-c2", []float32{0.68, 0.7332, 0, 0})
	if spk2 != spk1 {
		t.Fatalf("expected adjacent chunk adj-c2 (cos=0.68) to match %s, got %s", spk1, spk2)
	}

	// 3. Non-adjacent adj-c3 (4 hours later) with cosine=0.67 to spk1 must NOT auto-match.
	spk3 := submit("adj-c3", []float32{0.67, 0, 0.7423, 0})
	if spk3 == "" || spk3 == spk1 {
		t.Fatalf("expected non-adjacent chunk adj-c3 (cos=0.67) to enroll new speaker, got %s (spk1=%s)", spk3, spk1)
	}

	// 4. Same show + adjacent chunk must supersede (max=0.06), NOT stack to +0.10:
	// cosine=0.64 + 0.06 = 0.70 < 0.72 -> should remain distinct.
	spkShow1 := submit("adj-show-1", []float32{0, 0, 0, 1})
	spkShow2 := submit("adj-show-2", []float32{0, 0.7684, 0, 0.64})
	if spkShow2 == "" || spkShow2 == spkShow1 {
		t.Fatalf("expected adjacent+show boosts not to stack (cos=0.64 < 0.72-0.06), got %s (spkShow1=%s)", spkShow2, spkShow1)
	}
}

func TestSpeakersIntraChunkOverSplitCoalesces(t *testing.T) {
	srv, st := newSpeakerTestServer(t)
	ctx := context.Background()

	t0 := time.Date(2026, 12, 18, 9, 0, 0, 0, time.UTC)
	c := store.AudioChunk{
		ID: "oversplit-1", StationID: "radio-1", ShowID: "morning", ShowName: "Morning Show",
		ObjectKey: "radio-1/2026/12/18/oversplit-1.ogg", StartedAtUTC: t0, EndedAtUTC: t0.Add(15 * time.Minute),
		DurationSec: 900, TranscriptStatus: "pending",
	}
	if err := st.InsertChunk(ctx, c); err != nil {
		t.Fatalf("insert chunk: %v", err)
	}
	rec := doJSON(t, srv, "POST", "/api/worker/chunks/oversplit-1/transcript", map[string]any{
		"worker_id": "tx-1",
		"segments": []map[string]any{
			{"start_sec": 0.0, "end_sec": 12.0, "text": "Host speaking cleanly."},
			{"start_sec": 13.0, "end_sec": 24.0, "text": "Same host over intro music."},
			{"start_sec": 25.0, "end_sec": 36.0, "text": "Different voice near threshold with boost only."},
		},
	}, "test-tok")
	if rec.Code != http.StatusOK {
		t.Fatalf("submit transcript: %d %s", rec.Code, rec.Body.String())
	}
	segs, _ := st.ListChunkTranscriptSegments(ctx, "oversplit-1")

	// SPK_0 = [1,0,0,0] enrolls as speaker A.
	// SPK_1 = [0.85, 0.5268, 0, 0] has raw cosine=0.85 >= 0.72 with SPK_0 -> should coalesce into A!
	// SPK_2 = [0.70, 0, 0.7141, 0] has raw cosine=0.70 < 0.72 -> already-used speaker gets NO show boost,
	// so SPK_2 remains a distinct speaker B!
	rec = doJSON(t, srv, "POST", "/api/worker/chunks/oversplit-1/speakers", map[string]any{
		"worker_id":       "d-1",
		"embedding_model": "wespeaker_resnet34",
		"speakers": []map[string]any{
			{"local_id": "SPK_0", "speech_sec": 12.0, "embedding": []float32{1, 0, 0, 0}},
			{"local_id": "SPK_1", "speech_sec": 11.0, "embedding": []float32{0.85, 0.5268, 0, 0}},
			{"local_id": "SPK_2", "speech_sec": 11.0, "embedding": []float32{0.70, 0, 0.7141, 0}},
		},
		"assignments": []map[string]any{
			{"segment_id": segs[0].ID, "local_speaker": "SPK_0"},
			{"segment_id": segs[1].ID, "local_speaker": "SPK_1"},
			{"segment_id": segs[2].ID, "local_speaker": "SPK_2"},
		},
	}, "test-tok")
	if rec.Code != http.StatusOK {
		t.Fatalf("submit speakers: %d %s", rec.Code, rec.Body.String())
	}

	updated, _ := st.ListChunkTranscriptSegments(ctx, "oversplit-1")
	if updated[0].SpeakerID == "" || updated[0].SpeakerID != updated[1].SpeakerID {
		t.Fatalf("expected SPK_1 over-split to coalesce into SPK_0 (%q), got %q", updated[0].SpeakerID, updated[1].SpeakerID)
	}
	if updated[2].SpeakerID == "" || updated[2].SpeakerID == updated[0].SpeakerID {
		t.Fatalf("expected SPK_2 (raw cos 0.70 < 0.72 without boost) to stay distinct from %q, got %q", updated[0].SpeakerID, updated[2].SpeakerID)
	}
}

func TestSpeakersConsolidateDryRunExecuteAndPrune(t *testing.T) {
	srv, st := newSpeakerTestServer(t)
	ctx := context.Background()

	t0 := time.Date(2026, 12, 19, 10, 0, 0, 0, time.UTC)
	chunk := store.AudioChunk{
		ID: "cons-1", StationID: "radio-1", ShowID: "morning", ShowName: "Morning Show",
		ObjectKey: "radio-1/2026/12/19/cons-1.ogg", StartedAtUTC: t0, EndedAtUTC: t0.Add(15 * time.Minute),
		DurationSec: 900, TranscriptStatus: "pending",
	}
	if err := st.InsertChunk(ctx, chunk); err != nil {
		t.Fatalf("insert chunk: %v", err)
	}
	rec := doJSON(t, srv, "POST", "/api/worker/chunks/cons-1/transcript", map[string]any{
		"worker_id": "tx-1",
		"segments": []map[string]any{
			{"start_sec": 0.0, "end_sec": 30.0, "text": "Host primary voice."},
			{"start_sec": 31.0, "end_sec": 50.0, "text": "Host slightly different mic."},
			{"start_sec": 51.0, "end_sec": 54.0, "text": "Tiny commercial voiceover."},
		},
	}, "test-tok")
	if rec.Code != http.StatusOK {
		t.Fatalf("submit transcript: %d %s", rec.Code, rec.Body.String())
	}
	segs, _ := st.ListChunkTranscriptSegments(ctx, "cons-1")

	// Use cosine=0.70 (<0.72 auto-match so SPK_1 enrolls separately), plus a 3s orthogonal noise speaker.
	rec = doJSON(t, srv, "POST", "/api/worker/chunks/cons-1/speakers", map[string]any{
		"worker_id":       "d-1",
		"embedding_model": "wespeaker_resnet34",
		"speakers": []map[string]any{
			{"local_id": "SPK_0", "speech_sec": 30.0, "embedding": []float32{1, 0, 0, 0}},
			{"local_id": "SPK_1", "speech_sec": 19.0, "embedding": []float32{0.70, 0.7141, 0, 0}},
			{"local_id": "SPK_2", "speech_sec": 3.0, "embedding": []float32{0, 0, 1, 0}},
		},
		"assignments": []map[string]any{
			{"segment_id": segs[0].ID, "local_speaker": "SPK_0"},
			{"segment_id": segs[1].ID, "local_speaker": "SPK_1"},
			{"segment_id": segs[2].ID, "local_speaker": "SPK_2"},
		},
	}, "test-tok")
	if rec.Code != http.StatusOK {
		t.Fatalf("submit speakers: %d %s", rec.Code, rec.Body.String())
	}

	segsAfter, _ := st.ListChunkTranscriptSegments(ctx, "cons-1")
	hostID := segsAfter[0].SpeakerID
	dupID := segsAfter[1].SpeakerID
	noiseID := segsAfter[2].SpeakerID
	if hostID == "" || dupID == "" || noiseID == "" || hostID == dupID {
		t.Fatalf("expected 3 distinct speakers initially, got %q %q %q", hostID, dupID, noiseID)
	}

	// Name hostID so consolidation merges dupID into hostID.
	rec = doJSON(t, srv, "PUT", "/api/speakers/"+hostID, map[string]any{
		"display_name": "Marie Tremblay",
		"notes":        "Anchor",
	}, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("rename host: %d %s", rec.Code, rec.Body.String())
	}

	// 1. Dry-run preview at 0.68 similarity + prune < 5s.
	rec = doJSON(t, srv, "POST", "/api/speakers/consolidate", map[string]any{
		"min_similarity":         0.68,
		"prune_below_speech_sec": 5.0,
		"dry_run":                true,
	}, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("consolidate dry_run: %d %s", rec.Code, rec.Body.String())
	}
	var dryRes store.ConsolidateSpeakersResult
	if err := json.NewDecoder(rec.Body).Decode(&dryRes); err != nil {
		t.Fatalf("decode dry_run: %v", err)
	}
	if !dryRes.DryRun || dryRes.TotalSpeakersBefore != 3 || dryRes.TotalSpeakersAfter != 1 || dryRes.SpeakersMerged != 1 || dryRes.SpeakersPruned != 1 {
		t.Fatalf("unexpected dry_run result: %+v", dryRes)
	}
	if len(dryRes.PreviewClusters) != 1 || dryRes.PreviewClusters[0].Target.ID != hostID {
		t.Fatalf("unexpected preview clusters: %+v", dryRes.PreviewClusters)
	}

	// Verify DB was untouched by dry_run.
	stats, _ := st.SpeakerStats(ctx)
	if stats.TotalSpeakers != 3 {
		t.Fatalf("expected 3 speakers after dry_run, got %d", stats.TotalSpeakers)
	}

	// 2. Execute consolidation.
	rec = doJSON(t, srv, "POST", "/api/speakers/consolidate", map[string]any{
		"min_similarity":         0.68,
		"prune_below_speech_sec": 5.0,
		"dry_run":                false,
	}, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("consolidate execute: %d %s", rec.Code, rec.Body.String())
	}
	var execRes store.ConsolidateSpeakersResult
	if err := json.NewDecoder(rec.Body).Decode(&execRes); err != nil {
		t.Fatalf("decode execute: %v", err)
	}
	if execRes.DryRun || execRes.TotalSpeakersAfter != 1 || execRes.SpeakersMerged != 1 || execRes.SpeakersPruned != 1 || execRes.SegmentsReassigned != 1 {
		t.Fatalf("unexpected execute result: %+v", execRes)
	}

	stats, _ = st.SpeakerStats(ctx)
	if stats.TotalSpeakers != 1 {
		t.Fatalf("expected 1 speaker remaining after consolidation, got %d", stats.TotalSpeakers)
	}
	finalSegs, _ := st.ListChunkTranscriptSegments(ctx, "cons-1")
	if finalSegs[0].SpeakerID != hostID || finalSegs[1].SpeakerID != hostID || finalSegs[2].SpeakerID != "" {
		t.Fatalf("expected segs 0&1 -> %s and seg 2 cleared, got %+v", hostID, finalSegs)
	}
}

func TestSpeakersFailDoesNotClobberDoneOrOtherWorkerLease(t *testing.T) {
	srv, st := newSpeakerTestServer(t)
	ctx := context.Background()

	t0 := time.Date(2026, 12, 20, 10, 0, 0, 0, time.UTC)
	chunk := store.AudioChunk{
		ID: "fail-guard-1", StationID: "radio-1", ShowID: "morning", ShowName: "Morning Show",
		ObjectKey: "radio-1/2026/12/20/fail-guard-1.ogg", StartedAtUTC: t0, EndedAtUTC: t0.Add(15 * time.Minute),
		DurationSec: 900, TranscriptStatus: "pending",
	}
	if err := st.InsertChunk(ctx, chunk); err != nil {
		t.Fatalf("insert chunk: %v", err)
	}
	rec := doJSON(t, srv, "POST", "/api/worker/chunks/fail-guard-1/transcript", map[string]any{
		"worker_id": "tx-1",
		"segments": []map[string]any{
			{"start_sec": 0.0, "end_sec": 12.0, "text": "Morning broadcast intro."},
		},
	}, "test-tok")
	if rec.Code != http.StatusOK {
		t.Fatalf("submit transcript: %d %s", rec.Code, rec.Body.String())
	}

	// 1. Worker diar-1 claims the chunk.
	rec = doJSON(t, srv, "POST", "/api/worker/speakers/claim", map[string]any{"worker_id": "diar-1"}, "test-tok")
	if rec.Code != http.StatusOK {
		t.Fatalf("claim: %d %s", rec.Code, rec.Body.String())
	}
	var job store.ClaimedSpeakerJob
	if err := json.NewDecoder(rec.Body).Decode(&job); err != nil {
		t.Fatalf("decode job: %v", err)
	}

	// 2. A different worker (diar-2) calling /speakers/fail must NOT disturb diar-1's active lease.
	rec = doJSON(t, srv, "POST", "/api/worker/chunks/fail-guard-1/speakers/fail", map[string]any{
		"worker_id": "diar-2",
		"error":     "stale timeout",
		"retryable": true,
	}, "test-tok")
	if rec.Code != http.StatusNoContent {
		t.Fatalf("stale fail: %d %s", rec.Code, rec.Body.String())
	}
	// Queue should still have nothing claimable because diar-1 still holds the lease.
	rec = doJSON(t, srv, "POST", "/api/worker/speakers/claim", map[string]any{"worker_id": "diar-3"}, "test-tok")
	if rec.Code != http.StatusNoContent {
		t.Fatalf("expected 204 while diar-1 owns lease, got %d %s", rec.Code, rec.Body.String())
	}

	// 3. Owning worker (diar-1) reports retryable failure -> requeued to pending and claimable again.
	rec = doJSON(t, srv, "POST", "/api/worker/chunks/fail-guard-1/speakers/fail", map[string]any{
		"worker_id": "diar-1",
		"error":     "transient error",
		"retryable": true,
	}, "test-tok")
	if rec.Code != http.StatusNoContent {
		t.Fatalf("owner fail: %d %s", rec.Code, rec.Body.String())
	}
	rec = doJSON(t, srv, "POST", "/api/worker/speakers/claim", map[string]any{"worker_id": "diar-3"}, "test-tok")
	if rec.Code != http.StatusOK {
		t.Fatalf("re-claim after owner fail: %d %s", rec.Code, rec.Body.String())
	}

	// 4. diar-3 completes diarization -> status is 'done'.
	rec = doJSON(t, srv, "POST", "/api/worker/chunks/fail-guard-1/speakers", map[string]any{
		"worker_id":       "diar-3",
		"embedding_model": "wespeaker_resnet34",
		"speakers":        []map[string]any{{"local_id": "SPK_0", "speech_sec": 12.0, "embedding": []float32{1, 0, 0, 0}}},
		"assignments":     []map[string]any{{"segment_id": job.Segments[0].ID, "local_speaker": "SPK_0"}},
	}, "test-tok")
	if rec.Code != http.StatusOK {
		t.Fatalf("submit speakers: %d %s", rec.Code, rec.Body.String())
	}

	// 5. Late /speakers/fail from diar-3 (e.g. after client read timeout) must NOT overwrite 'done' back to 'pending'.
	rec = doJSON(t, srv, "POST", "/api/worker/chunks/fail-guard-1/speakers/fail", map[string]any{
		"worker_id": "diar-3",
		"error":     "read timed out",
		"retryable": true,
	}, "test-tok")
	if rec.Code != http.StatusNoContent {
		t.Fatalf("late fail: %d %s", rec.Code, rec.Body.String())
	}
	stats, _ := st.SpeakerStats(ctx)
	if stats.DiarizedChunks != 1 || stats.PendingChunks != 0 || stats.FailedChunks != 0 {
		t.Fatalf("expected chunk to remain done after late fail, got stats=%+v", stats)
	}
}
