package web

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/cslecours/ontherecord/internal/config"
	"github.com/cslecours/ontherecord/internal/storage"
	"github.com/cslecours/ontherecord/internal/store"
)

func TestSavedClipsCRUDAndAudioAndFIFOPinning(t *testing.T) {
	srv, backend, st, stagingDir := setupTestServer(t)
	srv.renderClip = func(_ context.Context, _ string, _, _ float64, format, outPath string) error {
		return os.WriteFile(outPath, []byte("CLIP-"+format), 0o644)
	}

	t1 := time.Date(2026, 6, 10, 11, 0, 0, 0, time.UTC)
	t2 := time.Date(2026, 6, 10, 11, 15, 0, 0, time.UTC)
	seedChunk(t, backend, st, stagingDir, "chunk-1", "morning", "Morning Show", t1, 15*time.Minute, bytes.Repeat([]byte("a"), 1000))
	seedChunk(t, backend, st, stagingDir, "chunk-2", "morning", "Morning Show", t2, 15*time.Minute, bytes.Repeat([]byte("b"), 1000))

	if err := st.SaveTranscript(context.Background(), "chunk-1", "w1", 1.0, []store.TranscriptSegment{
		{StartedAtUTC: t1.Add(10 * time.Second), EndedAtUTC: t1.Add(20 * time.Second), Text: "Bonjour tout le monde."},
		{StartedAtUTC: t1.Add(25 * time.Second), EndedAtUTC: t1.Add(40 * time.Second), Text: "Hydro-Québec annonce un nouveau projet."},
	}); err != nil {
		t.Fatal(err)
	}

	// 1. Create saved clip (omitting show and excerpt to test auto-capture)
	createBody := `{
		"station_id": "station-alpha",
		"started_at_utc": "2026-06-10T11:00:20Z",
		"ended_at_utc": "2026-06-10T11:00:45Z",
		"title": "Annonce Hydro",
		"notes": "À vérifier",
		"tags": ["Énergie", "hydro", "HYDRO"]
	}`
	rec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/api/clips", strings.NewReader(createBody)))
	if rec.Code != http.StatusCreated {
		t.Fatalf("POST /api/clips expected 201, got %d: %s", rec.Code, rec.Body.String())
	}

	var created clipDetailResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &created); err != nil {
		t.Fatal(err)
	}
	if created.Clip.ID == "" {
		t.Fatalf("expected non-empty clip id")
	}
	if created.Clip.ShowName != "Morning Show" {
		t.Fatalf("expected auto-captured show name 'Morning Show', got %q", created.Clip.ShowName)
	}
	if !strings.Contains(created.Clip.TranscriptExcerpt, "Hydro-Québec") {
		t.Fatalf("expected auto-captured transcript excerpt, got %q", created.Clip.TranscriptExcerpt)
	}
	if len(created.Clip.Tags) != 2 {
		t.Fatalf("expected deduplicated tags (len 2), got %v", created.Clip.Tags)
	}

	// 2. FIFO retention must pin chunk-1 (overlapping saved clip) and only prune chunk-2
	sweeper := storage.NewRetentionSweeper(backend, st, 500, 100, time.Hour, nil, nil)
	res, err := sweeper.SweepOnce(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if res.DeletedCount != 1 {
		t.Fatalf("expected 1 unpinned chunk deleted, got %d", res.DeletedCount)
	}
	c1, _ := st.GetChunk(context.Background(), "chunk-1")
	c2, _ := st.GetChunk(context.Background(), "chunk-2")
	if c1.DeletedAtUTC != nil {
		t.Fatalf("expected chunk-1 to remain pinned by saved clip")
	}
	if c2.DeletedAtUTC == nil {
		t.Fatalf("expected unpinned chunk-2 to be deleted")
	}

	// 3. List clips with tag & query filters
	rec = httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/clips?tag=energie&q=annonce", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("GET /api/clips expected 200, got %d", rec.Code)
	}
	var list clipsListResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &list); err != nil {
		t.Fatal(err)
	}
	if list.Count != 1 || list.Clips[0].ID != created.Clip.ID {
		t.Fatalf("unexpected filtered clips list: %+v", list)
	}

	// 4. Inline audio vs download audio + gzip bypass
	reqInline := httptest.NewRequest(http.MethodGet, "/api/clips/"+created.Clip.ID+"/audio?format=ogg", nil)
	reqInline.Header.Set("Accept-Encoding", "gzip")
	rec = httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec, reqInline)
	if rec.Code != http.StatusOK || rec.Body.String() != "CLIP-ogg" {
		t.Fatalf("inline clip audio failed: %d %q", rec.Code, rec.Body.String())
	}
	if rec.Header().Get("Content-Encoding") != "" {
		t.Fatalf("expected audio endpoint to bypass gzip, got %q", rec.Header().Get("Content-Encoding"))
	}
	if rec.Header().Get("Content-Disposition") != "" {
		t.Fatalf("expected no Content-Disposition on inline audio, got %q", rec.Header().Get("Content-Disposition"))
	}

	rec = httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/clips/"+created.Clip.ID+"/audio?format=mp3&download=1", nil))
	if rec.Code != http.StatusOK || rec.Body.String() != "CLIP-mp3" {
		t.Fatalf("download clip audio failed: %d %q", rec.Code, rec.Body.String())
	}
	if !strings.Contains(rec.Header().Get("Content-Disposition"), "attachment;") {
		t.Fatalf("expected attachment Content-Disposition, got %q", rec.Header().Get("Content-Disposition"))
	}

	// 5. Update clip
	rec = httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec, httptest.NewRequest(http.MethodPut, "/api/clips/"+created.Clip.ID, strings.NewReader(`{"title":"Updated Title","notes":"Verified","tags":["verified"]}`)))
	if rec.Code != http.StatusOK {
		t.Fatalf("PUT /api/clips/{id} expected 200, got %d: %s", rec.Code, rec.Body.String())
	}
	var updated clipDetailResponse
	_ = json.Unmarshal(rec.Body.Bytes(), &updated)
	if updated.Clip.Title != "Updated Title" || len(updated.Clip.Tags) != 1 {
		t.Fatalf("unexpected updated clip: %+v", updated.Clip)
	}

	// 6. Delete clip -> chunk-1 becomes eligible for FIFO pruning
	rec = httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec, httptest.NewRequest(http.MethodDelete, "/api/clips/"+created.Clip.ID, nil))
	if rec.Code != http.StatusNoContent {
		t.Fatalf("DELETE /api/clips/{id} expected 204, got %d", rec.Code)
	}
	res2, err := sweeper.SweepOnce(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if res2.DeletedCount != 1 {
		t.Fatalf("expected unpinned chunk-1 to be deleted after clip removal, got %d", res2.DeletedCount)
	}
}

func TestTranscriptExportFormats(t *testing.T) {
	srv, backend, st, stagingDir := setupTestServer(t)

	// 2026-06-10 11:00 UTC = 07:00 EDT in America/Toronto
	t1 := time.Date(2026, 6, 10, 11, 0, 0, 0, time.UTC)
	seedChunk(t, backend, st, stagingDir, "chunk-exp", "morning", "Morning Show", t1, 15*time.Minute, []byte("abc"))
	if err := st.SaveTranscript(context.Background(), "chunk-exp", "w1", 1.0, []store.TranscriptSegment{
		{StartedAtUTC: t1.Add(5 * time.Second), EndedAtUTC: t1.Add(9*time.Second + 500*time.Millisecond), Text: "First sentence."},
		{StartedAtUTC: t1.Add(12 * time.Second), EndedAtUTC: t1.Add(16 * time.Second), Text: "Second sentence."},
	}); err != nil {
		t.Fatal(err)
	}

	// 1. TXT full day
	rec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/transcript/export?station=station-alpha&date=2026-06-10&format=txt", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("txt export failed: %d", rec.Code)
	}
	if !strings.Contains(rec.Body.String(), "--- Morning Show (07:00) ---") || !strings.Contains(rec.Body.String(), "[07:00:05] First sentence.") {
		t.Fatalf("unexpected txt export:\n%s", rec.Body.String())
	}

	// 2. MD full day
	rec = httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/transcript/export?station=station-alpha&date=2026-06-10&format=md", nil))
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), "## Morning Show (07:00)") {
		t.Fatalf("unexpected md export (%d):\n%s", rec.Code, rec.Body.String())
	}

	// 3. SRT trim window (anchor at t1+2s => First sentence starts at 00:00:03,000)
	rec = httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/transcript/export?station=station-alpha&start=2026-06-10T11:00:02Z&end=2026-06-10T11:00:20Z&format=srt", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("srt export failed: %d", rec.Code)
	}
	if !strings.Contains(rec.Body.String(), "00:00:03,000 --> 00:00:07,500") {
		t.Fatalf("unexpected srt timing:\n%s", rec.Body.String())
	}

	// 4. VTT trim window
	rec = httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/transcript/export?station=station-alpha&start=2026-06-10T11:00:02Z&end=2026-06-10T11:00:20Z&format=vtt", nil))
	if rec.Code != http.StatusOK || !strings.HasPrefix(rec.Body.String(), "WEBVTT\n\n") || !strings.Contains(rec.Body.String(), "00:00:03.000 --> 00:00:07.500") {
		t.Fatalf("unexpected vtt export:\n%s", rec.Body.String())
	}
}

func TestRichSearchTotalContextAndBuckets(t *testing.T) {
	srv, backend, st, stagingDir := setupTestServer(t)

	t1 := time.Date(2026, 6, 10, 11, 0, 0, 0, time.UTC) // 07:00 EDT
	t2 := time.Date(2026, 6, 10, 12, 0, 0, 0, time.UTC) // 08:00 EDT
	seedChunk(t, backend, st, stagingDir, "ch-a", "morning", "Morning Show", t1, 15*time.Minute, []byte("a"))
	seedChunk(t, backend, st, stagingDir, "ch-b", "midday", "Midday Show", t2, 15*time.Minute, []byte("b"))

	if err := st.SaveTranscript(context.Background(), "ch-a", "w1", 1.0, []store.TranscriptSegment{
		{StartedAtUTC: t1.Add(10 * time.Second), EndedAtUTC: t1.Add(15 * time.Second), Text: "Intro context before."},
		{StartedAtUTC: t1.Add(16 * time.Second), EndedAtUTC: t1.Add(22 * time.Second), Text: "Le transport collectif à Montréal."},
		{StartedAtUTC: t1.Add(23 * time.Second), EndedAtUTC: t1.Add(29 * time.Second), Text: "Followup context after."},
		// Far away (> 5 min): should NOT be attached as next context for first match, nor prev for next match.
		{StartedAtUTC: t1.Add(10 * time.Minute), EndedAtUTC: t1.Add(10*time.Minute + 5*time.Second), Text: "Un autre segment sur le transport."},
	}); err != nil {
		t.Fatal(err)
	}
	if err := st.SaveTranscript(context.Background(), "ch-b", "w1", 1.0, []store.TranscriptSegment{
		{StartedAtUTC: t2.Add(5 * time.Second), EndedAtUTC: t2.Add(10 * time.Second), Text: "Débat sur le transport régional."},
	}); err != nil {
		t.Fatal(err)
	}

	// Single-day query with limit=1 => Total must still be 3, hourly buckets must have 2 hours.
	rec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/search?q=transport&from=2026-06-10&to=2026-06-10&limit=1", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("search failed: %d %s", rec.Code, rec.Body.String())
	}
	var resp searchResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
		t.Fatal(err)
	}
	if resp.Total != 3 || resp.Count != 1 {
		t.Fatalf("expected total=3 count=1, got total=%d count=%d", resp.Total, resp.Count)
	}
	if resp.BucketInterval != "hour" || len(resp.Timeline) != 2 {
		t.Fatalf("expected 2 hourly buckets, got interval=%q len=%d", resp.BucketInterval, len(resp.Timeline))
	}

	// Show filter + ±1 context verification
	rec = httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/search?q=transport&show=morning", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("show-filtered search failed: %d", rec.Code)
	}
	var showResp searchResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &showResp); err != nil {
		t.Fatal(err)
	}
	if showResp.Total != 2 || len(showResp.Hits) != 2 {
		t.Fatalf("expected 2 hits for morning show, got %d", showResp.Total)
	}
	// Hits sorted DESC by StartedAtUTC: index 1 is the 11:00:16 hit with both prev & next context.
	hitWithCtx := showResp.Hits[1]
	if hitWithCtx.PrevSegment == nil || hitWithCtx.PrevSegment.Text != "Intro context before." {
		t.Fatalf("expected prev context, got %+v", hitWithCtx.PrevSegment)
	}
	if hitWithCtx.NextSegment == nil || hitWithCtx.NextSegment.Text != "Followup context after." {
		t.Fatalf("expected next context, got %+v", hitWithCtx.NextSegment)
	}
	// Index 0 (11:10:00) is >5m after 11:00:23, so prev should be nil.
	if showResp.Hits[0].PrevSegment != nil {
		t.Fatalf("expected no prev context across >5m gap, got %+v", showResp.Hits[0].PrevSegment)
	}
}

func TestLiveHubFanOutAndIdleShutdown(t *testing.T) {
	srv, _, _, _ := setupTestServer(t)
	srv.liveHub.idleGrace = 40 * time.Millisecond
	srv.liveHub.maxStreams = 1

	var starts atomic.Int32
	pr, pw := io.Pipe()
	srv.liveHub.starter = func(ctx context.Context, _ config.Station) (io.ReadCloser, error) {
		starts.Add(1)
		go func() {
			<-ctx.Done()
			_ = pr.Close()
		}()
		return pr, nil
	}

	// Push initial frame once subscribed
	ctx1, cancel1 := context.WithCancel(context.Background())
	req1 := httptest.NewRequest(http.MethodGet, "/api/live/station-alpha", nil).WithContext(ctx1)
	req1.Header.Set("Accept-Encoding", "gzip")
	rec1 := httptest.NewRecorder()
	done1 := make(chan struct{})
	go func() {
		defer close(done1)
		srv.Handler().ServeHTTP(rec1, req1)
	}()

	// Wait for first subscriber to start the relay
	deadline := time.Now().Add(2 * time.Second)
	for starts.Load() == 0 && time.Now().Before(deadline) {
		time.Sleep(5 * time.Millisecond)
	}
	if starts.Load() != 1 {
		t.Fatalf("expected 1 upstream start, got %d", starts.Load())
	}

	_, _ = pw.Write([]byte("FRAME1"))
	time.Sleep(15 * time.Millisecond)

	// Second subscriber attaches to the SAME relay and receives the burst + live frames.
	ctx2, cancel2 := context.WithCancel(context.Background())
	req2 := httptest.NewRequest(http.MethodGet, "/api/live/station-alpha", nil).WithContext(ctx2)
	rec2 := httptest.NewRecorder()
	done2 := make(chan struct{})
	go func() {
		defer close(done2)
		srv.Handler().ServeHTTP(rec2, req2)
	}()
	time.Sleep(20 * time.Millisecond)
	_, _ = pw.Write([]byte("FRAME2"))
	time.Sleep(20 * time.Millisecond)

	cancel1()
	cancel2()
	<-done1
	<-done2

	if starts.Load() != 1 {
		t.Fatalf("expected shared relay (1 upstream start), got %d", starts.Load())
	}
	if rec1.Header().Get("Content-Type") != "audio/mpeg" {
		t.Fatalf("expected audio/mpeg, got %q", rec1.Header().Get("Content-Type"))
	}
	if rec1.Header().Get("X-Accel-Buffering") != "no" {
		t.Fatalf("expected X-Accel-Buffering: no, got %q", rec1.Header().Get("X-Accel-Buffering"))
	}
	if rec1.Header().Get("Content-Encoding") != "" {
		t.Fatalf("expected live stream to bypass gzip, got %q", rec1.Header().Get("Content-Encoding"))
	}
	if !strings.Contains(rec1.Body.String(), "FRAME1") || !strings.Contains(rec1.Body.String(), "FRAME2") {
		t.Fatalf("sub1 missing frames: %q", rec1.Body.String())
	}
	if !strings.Contains(rec2.Body.String(), "FRAME1") || !strings.Contains(rec2.Body.String(), "FRAME2") {
		t.Fatalf("sub2 missing burst/live frames: %q", rec2.Body.String())
	}

	// Wait for idle grace to stop the relay and drop activeCount to 0.
	deadline = time.Now().Add(2 * time.Second)
	for srv.liveHub.activeCount() > 0 && time.Now().Before(deadline) {
		time.Sleep(10 * time.Millisecond)
	}
	if srv.liveHub.activeCount() != 0 {
		t.Fatalf("expected idle relay to shut down, active=%d", srv.liveHub.activeCount())
	}
	_ = pw.Close()
}
