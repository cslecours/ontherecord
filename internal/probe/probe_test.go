package probe

import (
	"bytes"
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func TestProbeIcecastStreamAndSample(t *testing.T) {
	chunk := bytes.Repeat([]byte("A"), 4000) // ~32 kbps if sent every ~1000ms, or faster here
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "audio/mpeg")
		w.Header().Set("Icy-Br", "128")
		w.Header().Set("Icy-Name", "Example Talk Radio")
		w.WriteHeader(http.StatusOK)
		flusher, _ := w.(http.Flusher)
		for i := 0; i < 40; i++ {
			select {
			case <-r.Context().Done():
				return
			default:
			}
			_, _ = w.Write(chunk)
			if flusher != nil {
				flusher.Flush()
			}
			time.Sleep(25 * time.Millisecond)
		}
	}))
	defer srv.Close()

	sampleDir := t.TempDir()
	opts := DefaultOptions()
	opts.Duration = 400 * time.Millisecond
	opts.StallTimeout = 500 * time.Millisecond
	opts.LogInterval = 0
	opts.SaveSample = 200 * time.Millisecond
	opts.SampleDir = sampleDir

	var logBuf bytes.Buffer
	reports := Run(context.Background(), []Target{{ID: "station-alpha", URL: srv.URL}}, opts, &logBuf)
	if len(reports) != 1 {
		t.Fatalf("expected 1 report, got %d", len(reports))
	}
	r := reports[0]
	if !r.Passed {
		t.Fatalf("expected PASS, got %s (firstError=%s)", r.Verdict, r.FirstError)
	}
	if r.Protocol != "icecast" {
		t.Errorf("expected protocol=icecast, got %q", r.Protocol)
	}
	if r.DeclaredBitrateKbps != 128 {
		t.Errorf("expected declared bitrate 128, got %d", r.DeclaredBitrateKbps)
	}
	if r.StationHeader != "Example Talk Radio" {
		t.Errorf("unexpected station header %q", r.StationHeader)
	}
	if r.TotalBytes == 0 {
		t.Errorf("expected non-zero bytes")
	}
	if r.SamplePath == "" || r.SampleBytes == 0 {
		t.Errorf("expected saved audio sample, got path=%q bytes=%d", r.SamplePath, r.SampleBytes)
	}
	if !strings.HasSuffix(r.SamplePath, ".mp3") {
		t.Errorf("expected .mp3 sample extension, got %q", r.SamplePath)
	}
}

func TestProbeDetectsKickAndRecovers(t *testing.T) {
	var hits atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		n := hits.Add(1)
		if n == 2 {
			// Simulate CDN kicking client with 403 once before allowing reconnect.
			http.Error(w, "session expired", http.StatusForbidden)
			return
		}
		w.Header().Set("Content-Type", "audio/aac")
		w.WriteHeader(http.StatusOK)
		flusher, _ := w.(http.Flusher)
		limit := 3
		if n >= 3 {
			limit = 50
		}
		for i := 0; i < limit; i++ {
			select {
			case <-r.Context().Done():
				return
			default:
			}
			_, _ = w.Write(bytes.Repeat([]byte("B"), 2048))
			if flusher != nil {
				flusher.Flush()
			}
			time.Sleep(25 * time.Millisecond)
		}
	}))
	defer srv.Close()

	opts := DefaultOptions()
	opts.Duration = 600 * time.Millisecond
	opts.StallTimeout = 500 * time.Millisecond
	opts.ReconnectDelay = 30 * time.Millisecond
	opts.MaxReconnect = 100 * time.Millisecond
	opts.LogInterval = 0
	opts.MinUptimePct = 10.0

	var logBuf bytes.Buffer
	reports := Run(context.Background(), []Target{{ID: "station-kick", URL: srv.URL}}, opts, &logBuf)
	r := reports[0]
	if len(r.Drops) < 2 {
		t.Fatalf("expected at least 2 drops (EOF + 403 kick), got %d: %+v", len(r.Drops), r.Drops)
	}
	saw403 := false
	for _, d := range r.Drops {
		if d.HTTPStatus == http.StatusForbidden {
			saw403 = true
		}
	}
	if !saw403 {
		t.Errorf("expected a 403 HTTPStatus in drops, got %+v", r.Drops)
	}
	lastDrop := r.Drops[len(r.Drops)-1]
	if !lastDrop.Recovered {
		t.Errorf("expected final drop to recover, got %+v", lastDrop)
	}
}

func TestProbeDetectsSilentStall(t *testing.T) {
	var hits atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		n := hits.Add(1)
		w.Header().Set("Content-Type", "audio/mpeg")
		w.WriteHeader(http.StatusOK)
		flusher, _ := w.(http.Flusher)
		_, _ = w.Write(bytes.Repeat([]byte("C"), 1024))
		if flusher != nil {
			flusher.Flush()
		}
		if n == 1 {
			// Hang silently until client aborts.
			<-r.Context().Done()
			return
		}
		for i := 0; i < 30; i++ {
			select {
			case <-r.Context().Done():
				return
			default:
			}
			_, _ = w.Write(bytes.Repeat([]byte("C"), 1024))
			if flusher != nil {
				flusher.Flush()
			}
			time.Sleep(25 * time.Millisecond)
		}
	}))
	defer srv.Close()

	opts := DefaultOptions()
	opts.Duration = 650 * time.Millisecond
	opts.StallTimeout = 150 * time.Millisecond
	opts.ReconnectDelay = 30 * time.Millisecond
	opts.LogInterval = 0
	opts.MinUptimePct = 10.0

	var logBuf bytes.Buffer
	reports := Run(context.Background(), []Target{{ID: "station-stall", URL: srv.URL}}, opts, &logBuf)
	r := reports[0]
	if len(r.Drops) == 0 {
		t.Fatalf("expected silent stall drop, got 0 drops")
	}
	if !strings.Contains(r.Drops[0].Reason, "silent stall") {
		t.Errorf("expected silent stall reason, got %q", r.Drops[0].Reason)
	}
}

func TestProbeHLSMasterAndLiveSegments(t *testing.T) {
	var seq atomic.Int64
	seq.Store(100)

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.URL.Path == "/master.m3u8":
			w.Header().Set("Content-Type", "application/vnd.apple.mpegurl")
			fmt.Fprintln(w, "#EXTM3U")
			fmt.Fprintln(w, `#EXT-X-STREAM-INF:BANDWIDTH=64000,CODECS="mp4a.40.2"`)
			fmt.Fprintln(w, "audio_64k.m3u8")
			fmt.Fprintln(w, `#EXT-X-STREAM-INF:BANDWIDTH=128000,CODECS="mp4a.40.2"`)
			fmt.Fprintln(w, "audio_128k.m3u8")
		case r.URL.Path == "/audio_128k.m3u8":
			cur := seq.Add(1)
			w.Header().Set("Content-Type", "application/vnd.apple.mpegurl")
			fmt.Fprintln(w, "#EXTM3U")
			fmt.Fprintln(w, "#EXT-X-VERSION:7")
			fmt.Fprintln(w, "#EXT-X-TARGETDURATION:1")
			fmt.Fprintf(w, "#EXT-X-MEDIA-SEQUENCE:%d\n", cur)
			fmt.Fprintln(w, `#EXT-X-MAP:URI="init.mp4"`)
			fmt.Fprintln(w, "#EXTINF:1.0,")
			fmt.Fprintf(w, "seg_%d.m4s\n", cur)
			fmt.Fprintln(w, "#EXTINF:1.0,")
			fmt.Fprintf(w, "seg_%d.m4s\n", cur+1)
		case r.URL.Path == "/init.mp4":
			w.Header().Set("Content-Type", "audio/mp4")
			_, _ = w.Write([]byte("FTYP_INIT"))
		case strings.HasPrefix(r.URL.Path, "/seg_"):
			w.Header().Set("Content-Type", "audio/mp4")
			_, _ = w.Write(bytes.Repeat([]byte("M"), 16000))
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	opts := DefaultOptions()
	opts.Duration = 400 * time.Millisecond
	opts.StallTimeout = 3 * time.Second
	opts.LogInterval = 0

	var logBuf bytes.Buffer
	reports := Run(context.Background(), []Target{{ID: "station-hls", URL: srv.URL + "/master.m3u8"}}, opts, &logBuf)
	r := reports[0]
	if !r.Passed {
		t.Fatalf("expected HLS PASS, got %s (firstError=%s)", r.Verdict, r.FirstError)
	}
	if r.Protocol != "hls" {
		t.Errorf("expected protocol=hls, got %q", r.Protocol)
	}
	if r.DeclaredBitrateKbps != 128 {
		t.Errorf("expected highest variant 128 kbps, got %d", r.DeclaredBitrateKbps)
	}
	if r.Codecs != "mp4a.40.2" {
		t.Errorf("expected codecs mp4a.40.2, got %q", r.Codecs)
	}
	if r.SegmentsFetched < 2 {
		t.Errorf("expected at least 2 HLS segments fetched, got %d", r.SegmentsFetched)
	}
}

func TestProbeUnwrapsPLSPlaylist(t *testing.T) {
	var srvURL string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/listen.pls" {
			w.Header().Set("Content-Type", "audio/x-scpls")
			fmt.Fprintf(w, "[playlist]\nNumberOfEntries=1\nFile1=%s/live.aac\n", srvURL)
			return
		}
		w.Header().Set("Content-Type", "audio/aac")
		w.Header().Set("Icy-Br", "96")
		flusher, _ := w.(http.Flusher)
		for i := 0; i < 20; i++ {
			select {
			case <-r.Context().Done():
				return
			default:
			}
			_, _ = w.Write(bytes.Repeat([]byte("D"), 1024))
			if flusher != nil {
				flusher.Flush()
			}
			time.Sleep(20 * time.Millisecond)
		}
	}))
	defer srv.Close()
	srvURL = srv.URL

	opts := DefaultOptions()
	opts.Duration = 250 * time.Millisecond
	opts.LogInterval = 0

	var logBuf bytes.Buffer
	reports := Run(context.Background(), []Target{{ID: "station-pls", URL: srv.URL + "/listen.pls"}}, opts, &logBuf)
	if !reports[0].Passed {
		t.Fatalf("expected PASS after unwrapping .pls, got %s", reports[0].Verdict)
	}
	if reports[0].DeclaredBitrateKbps != 96 {
		t.Errorf("expected 96 kbps after unwrap, got %d", reports[0].DeclaredBitrateKbps)
	}
}

func TestLoadTargetsFilePlainAndJSON(t *testing.T) {
	dir := t.TempDir()

	plainPath := filepath.Join(dir, "streams.txt")
	plain := "# Comment line\n\nstation-a=https://stream.example.invalid/a.m3u8\nstation-b=https://stream.example.invalid/b.aac\n"
	if err := os.WriteFile(plainPath, []byte(plain), 0o644); err != nil {
		t.Fatal(err)
	}
	targets, err := LoadTargetsFile(plainPath)
	if err != nil || len(targets) != 2 {
		t.Fatalf("plain LoadTargetsFile failed: targets=%v err=%v", targets, err)
	}

	jsonPath := filepath.Join(dir, "streams.json")
	js := `[{"id":"station-c","url":"https://stream.example.invalid/c.m3u8","headers":{"Referer":"https://example.invalid"}}]`
	if err := os.WriteFile(jsonPath, []byte(js), 0o644); err != nil {
		t.Fatal(err)
	}
	targets, err = LoadTargetsFile(jsonPath)
	if err != nil || len(targets) != 1 || targets[0].Headers["Referer"] != "https://example.invalid" {
		t.Fatalf("JSON LoadTargetsFile failed: targets=%v err=%v", targets, err)
	}
}
