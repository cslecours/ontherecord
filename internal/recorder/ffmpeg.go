package recorder

import (
	"bytes"
	"context"
	"fmt"
	"log/slog"
	"os"
	"os/exec"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/cslecours/ontherecord/internal/config"
)

// tailBuffer keeps the last N bytes written (used for capturing recent ffmpeg stderr).
type tailBuffer struct {
	mu  sync.Mutex
	max int
	buf []byte
}

func newTailBuffer(max int) *tailBuffer {
	return &tailBuffer{max: max}
}

func (t *tailBuffer) Write(p []byte) (int, error) {
	t.mu.Lock()
	defer t.mu.Unlock()
	t.buf = append(t.buf, p...)
	if len(t.buf) > t.max {
		t.buf = append([]byte(nil), t.buf[len(t.buf)-t.max:]...)
	}
	return len(p), nil
}

func (t *tailBuffer) String() string {
	t.mu.Lock()
	defer t.mu.Unlock()
	return strings.TrimSpace(string(t.buf))
}

// FormatFFmpegHeaders formats HTTP headers into the CRLF-delimited string expected by ffmpeg -headers.
func FormatFFmpegHeaders(headers map[string]string) string {
	if len(headers) == 0 {
		return ""
	}
	keys := make([]string, 0, len(headers))
	for k := range headers {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	var hb strings.Builder
	for _, k := range keys {
		hb.WriteString(k)
		hb.WriteString(": ")
		hb.WriteString(headers[k])
		hb.WriteString("\r\n")
	}
	return hb.String()
}

func buildFFmpegArgs(cfg *config.Config, st config.Station, inputURL, stationStagingDir string) []string {
	bitrate := cfg.EffectiveBitrateKbps(st)
	channels := cfg.EffectiveChannels(st)
	chunkSec := cfg.Encoding.ChunkMinutes * 60
	outPattern := filepath.Join(stationStagingDir, "%Y%m%dT%H%M%SZ.part.ogg")

	args := []string{
		"-hide_banner",
		"-loglevel", "warning",
		"-nostdin",
	}

	if cfg.Encoding.UserAgent != "" {
		args = append(args, "-user_agent", cfg.Encoding.UserAgent)
	}
	if hdr := FormatFFmpegHeaders(st.Headers); hdr != "" {
		args = append(args, "-headers", hdr)
	}

	// Never pass -reconnect_streamed to HLS (.m3u8) inputs: when a CDN serves a
	// playlist with Transfer-Encoding: chunked (no Content-Length), FFmpeg's HTTP
	// layer mistakes end-of-playlist EOF for a dropped stream, re-fetching and
	// appending the playlist ~15x so cur_seq_no jumps thousands of segments ahead
	// of the live edge and stalls after the initial 3 segments.
	if looksLikeHLS(inputURL) || looksLikeHLS(st.StreamURL) {
		args = append(args,
			"-reconnect", "1",
			"-reconnect_on_network_error", "1",
			"-reconnect_delay_max", "30",
		)
	} else {
		args = append(args,
			"-reconnect", "1",
			"-reconnect_streamed", "1",
			"-reconnect_delay_max", "30",
		)
	}

	args = append(args,
		"-rw_timeout", "30000000",
		"-i", inputURL,
		"-map", "0:a:0",
		"-vn",
		"-c:a", cfg.Encoding.Codec,
		"-b:a", fmt.Sprintf("%dk", bitrate),
		"-ac", strconv.Itoa(channels),
		"-vbr", "on",
		"-application", "audio",
		"-f", "segment",
		"-segment_format", "ogg",
		"-segment_format_options", "page_duration=2000000:flush_packets=1",
		"-segment_time", strconv.Itoa(chunkSec),
		"-reset_timestamps", "1",
		"-strftime", "1",
		outPattern,
	)
	return args
}

func startFFmpegProcess(ctx context.Context, cfg *config.Config, st config.Station, stationStagingDir string, log *slog.Logger) (*exec.Cmd, *tailBuffer, error) {
	if err := os.MkdirAll(stationStagingDir, 0o755); err != nil {
		return nil, nil, fmt.Errorf("create station staging dir: %w", err)
	}
	inputURL := resolveStreamInput(ctx, cfg, st, log)
	args := buildFFmpegArgs(cfg, st, inputURL, stationStagingDir)
	cmd := exec.Command(cfg.Encoding.FFmpegPath, args...)
	// Force TZ=UTC so ffmpeg's -strftime filenames are always exact UTC timestamps.
	cmd.Env = append(os.Environ(), "TZ=UTC")

	stderrTail := newTailBuffer(4096)
	cmd.Stderr = stderrTail

	if err := cmd.Start(); err != nil {
		return nil, stderrTail, fmt.Errorf("start ffmpeg: %w", err)
	}
	return cmd, stderrTail, nil
}

// stopFFmpegGracefully sends SIGINT so ffmpeg flushes Ogg Opus headers cleanly,
// escalating to SIGKILL if it does not exit within grace.
func stopFFmpegGracefully(cmd *exec.Cmd, waitCh <-chan error, grace time.Duration) error {
	if cmd == nil || cmd.Process == nil {
		return nil
	}
	_ = cmd.Process.Signal(syscall.SIGINT)
	select {
	case err := <-waitCh:
		return err
	case <-time.After(grace):
		_ = cmd.Process.Kill()
		return <-waitCh
	}
}

// probeDurationSec uses ffprobe to measure exact audio duration in seconds.
func probeDurationSec(ctx context.Context, ffprobePath, filePath string) (float64, error) {
	pCtx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()

	cmd := exec.CommandContext(pCtx, ffprobePath,
		"-v", "error",
		"-show_entries", "format=duration",
		"-of", "default=noprint_wrappers=1:nokey=1",
		filePath,
	)
	var out bytes.Buffer
	cmd.Stdout = &out
	if err := cmd.Run(); err != nil {
		return 0, err
	}
	raw := strings.TrimSpace(out.String())
	if raw == "" || raw == "N/A" {
		return 0, fmt.Errorf("ffprobe returned %q", raw)
	}
	return strconv.ParseFloat(raw, 64)
}
