package web

import (
	"context"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"os/exec"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/cslecours/ontherecord/internal/config"
	"github.com/cslecours/ontherecord/internal/recorder"
)

const (
	defaultMaxLiveStreams = 6
	defaultLiveIdleGrace  = 5 * time.Second
	liveBurstMaxBytes     = 64 * 1024
	liveReadChunkBytes    = 4 * 1024
	liveSubQueueDepth     = 32
)

var (
	errLiveCapacity = errors.New("maximum concurrent live streams reached")
	errLiveClosed   = errors.New("live hub is closed")
)

type liveStreamStarter func(ctx context.Context, st config.Station) (io.ReadCloser, error)

// LiveHub multiplexes real-time audio relays so multiple listeners on the same
// station share a single audio-only FFmpeg process that auto-stops when idle.
type LiveHub struct {
	cfg        *config.Config
	log        *slog.Logger
	maxStreams int
	idleGrace  time.Duration
	starter    liveStreamStarter

	mu      sync.Mutex
	closed  bool
	streams map[string]*liveRelay
}

func newLiveHub(cfg *config.Config, log *slog.Logger) *LiveHub {
	if log == nil {
		log = slog.Default()
	}
	h := &LiveHub{
		cfg:        cfg,
		log:        log,
		maxStreams: defaultMaxLiveStreams,
		idleGrace:  defaultLiveIdleGrace,
		streams:    make(map[string]*liveRelay),
	}
	h.starter = h.defaultStartStream
	return h
}

func (h *LiveHub) Close() {
	h.mu.Lock()
	h.closed = true
	relays := make([]*liveRelay, 0, len(h.streams))
	for _, r := range h.streams {
		relays = append(relays, r)
	}
	h.streams = make(map[string]*liveRelay)
	h.mu.Unlock()

	for _, r := range relays {
		r.stop()
	}
}

func (h *LiveHub) activeCount() int {
	h.mu.Lock()
	defer h.mu.Unlock()
	return len(h.streams)
}

func (h *LiveHub) subscribe(st config.Station) (burst []byte, ch <-chan []byte, unsubscribe func(), err error) {
	h.mu.Lock()
	if h.closed {
		h.mu.Unlock()
		return nil, nil, nil, errLiveClosed
	}

	if existing, ok := h.streams[st.ID]; ok {
		if existing.streamURL == st.StreamURL {
			if b, subCh, unsub, attached := existing.attach(); attached {
				h.mu.Unlock()
				return b, subCh, unsub, nil
			}
		} else {
			// Station stream URL changed in Settings; retire stale relay.
			delete(h.streams, st.ID)
			go existing.stop()
		}
	}

	if len(h.streams) >= h.maxStreams {
		h.mu.Unlock()
		return nil, nil, nil, errLiveCapacity
	}

	ctx, cancel := context.WithCancel(context.Background())
	relay := &liveRelay{
		hub:       h,
		stationID: st.ID,
		streamURL: st.StreamURL,
		cancel:    cancel,
		subs:      make(map[chan []byte]struct{}),
	}
	burst, subCh, unsub, _ := relay.attach()
	h.streams[st.ID] = relay
	h.mu.Unlock()

	rc, startErr := h.starter(ctx, st)
	if startErr != nil {
		unsub()
		relay.stop()
		h.removeRelay(st.ID, relay)
		return nil, nil, nil, startErr
	}

	go relay.run(ctx, rc)
	return burst, subCh, unsub, nil
}

func (h *LiveHub) removeRelay(stationID string, target *liveRelay) {
	h.mu.Lock()
	if h.streams[stationID] == target {
		delete(h.streams, stationID)
	}
	h.mu.Unlock()
}

func (h *LiveHub) defaultStartStream(ctx context.Context, st config.Station) (io.ReadCloser, error) {
	inputURL := recorder.ResolveStreamInput(ctx, h.cfg, st, h.log)
	args := buildLiveFFmpegArgs(h.cfg, st, inputURL)

	cmd := exec.CommandContext(ctx, h.cfg.Encoding.FFmpegPath, args...)
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		return nil, fmt.Errorf("create ffmpeg stdout pipe: %w", err)
	}
	if err := cmd.Start(); err != nil {
		return nil, fmt.Errorf("start live ffmpeg: %w", err)
	}
	h.log.Info("started live audio relay", "station", st.ID)
	return &cmdReadCloser{
		ReadCloser: stdout,
		cmd:        cmd,
		stationID:  st.ID,
		log:        h.log,
	}, nil
}

func buildLiveFFmpegArgs(cfg *config.Config, st config.Station, inputURL string) []string {
	args := []string{
		"-hide_banner",
		"-loglevel", "error",
		"-nostdin",
		"-threads", "1",
	}
	if cfg.Encoding.UserAgent != "" {
		args = append(args, "-user_agent", cfg.Encoding.UserAgent)
	}
	if hdr := recorder.FormatFFmpegHeaders(st.Headers); hdr != "" {
		args = append(args, "-headers", hdr)
	}
	if recorder.LooksLikeHLS(inputURL) || recorder.LooksLikeHLS(st.StreamURL) {
		args = append(args,
			"-reconnect", "1",
			"-reconnect_on_network_error", "1",
			"-reconnect_delay_max", "15",
		)
	} else {
		args = append(args,
			"-reconnect", "1",
			"-reconnect_streamed", "1",
			"-reconnect_delay_max", "15",
		)
	}
	args = append(args,
		"-rw_timeout", "30000000",
		"-i", inputURL,
		"-map", "0:a:0",
		"-vn", "-sn", "-dn",
		"-c:a", "libmp3lame",
		"-b:a", "96k",
		"-ac", "2",
		"-f", "mp3",
		"-write_xing", "0",
		"-flush_packets", "1",
		"pipe:1",
	)
	return args
}

type cmdReadCloser struct {
	io.ReadCloser
	cmd       *exec.Cmd
	stationID string
	log       *slog.Logger
	once      sync.Once
}

func (c *cmdReadCloser) Close() error {
	var err error
	c.once.Do(func() {
		err = c.ReadCloser.Close()
		if c.cmd.Process != nil {
			_ = c.cmd.Process.Signal(syscall.SIGINT)
		}
		done := make(chan error, 1)
		go func() { done <- c.cmd.Wait() }()
		select {
		case <-done:
		case <-time.After(2 * time.Second):
			if c.cmd.Process != nil {
				_ = c.cmd.Process.Kill()
			}
			<-done
		}
		if c.log != nil {
			c.log.Info("stopped live audio relay", "station", c.stationID)
		}
	})
	return err
}

type liveRelay struct {
	hub       *LiveHub
	stationID string
	streamURL string
	cancel    context.CancelFunc

	mu        sync.Mutex
	subs      map[chan []byte]struct{}
	burst     []byte
	idleTimer *time.Timer
	done      bool
}

func (r *liveRelay) attach() ([]byte, <-chan []byte, func(), bool) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.done {
		return nil, nil, nil, false
	}
	if r.idleTimer != nil {
		r.idleTimer.Stop()
		r.idleTimer = nil
	}
	ch := make(chan []byte, liveSubQueueDepth)
	r.subs[ch] = struct{}{}
	burstCopy := append([]byte(nil), r.burst...)

	var once sync.Once
	unsub := func() {
		once.Do(func() {
			r.detach(ch)
		})
	}
	return burstCopy, ch, unsub, true
}

func (r *liveRelay) detach(ch chan []byte) {
	r.mu.Lock()
	defer r.mu.Unlock()
	delete(r.subs, ch)
	if len(r.subs) == 0 && !r.done && r.idleTimer == nil {
		r.idleTimer = time.AfterFunc(r.hub.idleGrace, func() {
			r.mu.Lock()
			stillEmpty := len(r.subs) == 0 && !r.done
			r.idleTimer = nil
			r.mu.Unlock()
			if stillEmpty {
				r.stop()
			}
		})
	}
}

func (r *liveRelay) stop() {
	r.mu.Lock()
	if r.idleTimer != nil {
		r.idleTimer.Stop()
		r.idleTimer = nil
	}
	r.mu.Unlock()
	r.cancel()
}

func (r *liveRelay) run(ctx context.Context, rc io.ReadCloser) {
	defer func() {
		_ = rc.Close()
		r.mu.Lock()
		r.done = true
		if r.idleTimer != nil {
			r.idleTimer.Stop()
			r.idleTimer = nil
		}
		for ch := range r.subs {
			close(ch)
			delete(r.subs, ch)
		}
		r.mu.Unlock()
		r.hub.removeRelay(r.stationID, r)
	}()

	// Ensure rc unblocks immediately when context is cancelled.
	go func() {
		<-ctx.Done()
		_ = rc.Close()
	}()

	buf := make([]byte, liveReadChunkBytes)
	for {
		n, err := rc.Read(buf)
		if n > 0 {
			chunk := make([]byte, n)
			copy(chunk, buf[:n])
			r.broadcast(chunk)
		}
		if err != nil {
			return
		}
	}
}

func (r *liveRelay) broadcast(chunk []byte) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.done {
		return
	}
	r.burst = append(r.burst, chunk...)
	if len(r.burst) > liveBurstMaxBytes {
		r.burst = append([]byte(nil), r.burst[len(r.burst)-liveBurstMaxBytes:]...)
	}
	for ch := range r.subs {
		select {
		case ch <- chunk:
		default:
			// Slow consumer: drop frame rather than stalling other live listeners.
		}
	}
}

func (s *Server) handleAPILive(w http.ResponseWriter, r *http.Request) {
	stationID := strings.TrimSpace(r.PathValue("station"))
	st, ok := s.findStation(r, stationID)
	if !ok {
		http.Error(w, "unknown station", http.StatusNotFound)
		return
	}
	if strings.TrimSpace(st.StreamURL) == "" {
		http.Error(w, "station has no configured stream_url", http.StatusBadRequest)
		return
	}

	burst, ch, unsub, err := s.liveHub.subscribe(st)
	if err != nil {
		if errors.Is(err, errLiveCapacity) {
			http.Error(w, "too many active live streams; try again shortly", http.StatusTooManyRequests)
			return
		}
		s.log.Error("failed to start live relay", "station", st.ID, "err", err)
		http.Error(w, "failed to open live stream", http.StatusBadGateway)
		return
	}
	defer unsub()

	w.Header().Set("Content-Type", "audio/mpeg")
	w.Header().Set("Cache-Control", "no-store, no-cache, must-revalidate")
	w.Header().Set("Pragma", "no-cache")
	w.Header().Set("X-Accel-Buffering", "no")
	w.WriteHeader(http.StatusOK)

	rc := http.NewResponseController(w)
	if len(burst) > 0 {
		if _, err := w.Write(burst); err != nil {
			return
		}
		_ = rc.Flush()
	}

	ctx := r.Context()
	for {
		select {
		case <-ctx.Done():
			return
		case chunk, open := <-ch:
			if !open {
				return
			}
			if _, err := w.Write(chunk); err != nil {
				return
			}
			_ = rc.Flush()
		}
	}
}
