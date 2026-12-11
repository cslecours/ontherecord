package recorder

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/cslecours/ontherecord/internal/config"
)

func TestResolveStreamInputSkips403Variant(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/master.m3u8":
			w.Header().Set("Content-Type", "application/vnd.apple.mpegurl")
			fmt.Fprintln(w, "#EXTM3U")
			fmt.Fprintln(w, `#EXT-X-STREAM-INF:BANDWIDTH=48000,CODECS="mp4a.40.2"`)
			fmt.Fprintln(w, "v48/list.m3u8")
			fmt.Fprintln(w, `#EXT-X-STREAM-INF:BANDWIDTH=96000,CODECS="mp4a.40.2"`)
			fmt.Fprintln(w, "v96-broken/list.m3u8")
			fmt.Fprintln(w, `#EXT-X-STREAM-INF:BANDWIDTH=128000,CODECS="mp4a.40.2"`)
			fmt.Fprintln(w, "v128-ok/list.m3u8")
		case "/v96-broken/list.m3u8":
			fmt.Fprintln(w, "#EXTM3U")
			fmt.Fprintln(w, "#EXTINF:6.0,")
			fmt.Fprintln(w, "seg1.aac")
		case "/v96-broken/seg1.aac":
			http.Error(w, "forbidden", http.StatusForbidden)
		case "/v128-ok/list.m3u8":
			fmt.Fprintln(w, "#EXTM3U")
			fmt.Fprintln(w, "#EXTINF:6.0,")
			fmt.Fprintln(w, "seg1.aac")
		case "/v128-ok/seg1.aac":
			w.Header().Set("Content-Type", "audio/aac")
			_, _ = w.Write([]byte("AUDIO_OK"))
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	cfg, err := config.Parse([]byte(`
timezone: "America/Toronto"
database:
  host: "127.0.0.1"
encoding:
  bitrate_kbps: 32
stations:
  - id: "station-hls"
    stream_url: "` + srv.URL + `/master.m3u8"
`))
	if err != nil {
		t.Fatal(err)
	}

	resolved := resolveStreamInput(context.Background(), cfg, cfg.Stations[0], nil)
	want := srv.URL + "/v128-ok/list.m3u8"
	if resolved != want {
		t.Fatalf("expected %q, got %q", want, resolved)
	}
}

func TestResolveStreamInputIgnoresNonHLS(t *testing.T) {
	cfg, err := config.Parse([]byte(`
timezone: "America/Toronto"
database:
  host: "127.0.0.1"
stations:
  - id: "station-aac"
    stream_url: "https://stream.example.invalid/live.aac"
`))
	if err != nil {
		t.Fatal(err)
	}
	resolved := resolveStreamInput(context.Background(), cfg, cfg.Stations[0], nil)
	if !strings.EqualFold(resolved, cfg.Stations[0].StreamURL) {
		t.Fatalf("expected non-HLS URL unchanged, got %q", resolved)
	}
}
