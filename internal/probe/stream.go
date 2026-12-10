package probe

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"
)

const (
	maxPlaylistBytes = 2 * 1024 * 1024 // 2 MiB guard for playlist responses
	readBufSize      = 32 * 1024
)

type streamError struct {
	Reason     string
	HTTPStatus int
	Err        error
}

func (e *streamError) Error() string {
	if e.HTTPStatus > 0 {
		return fmt.Sprintf("%s (HTTP %d)", e.Reason, e.HTTPStatus)
	}
	if e.Err != nil {
		return fmt.Sprintf("%s: %v", e.Reason, e.Err)
	}
	return e.Reason
}

func (e *streamError) Unwrap() error { return e.Err }

type sampleRecorder struct {
	mu       sync.Mutex
	enabled  bool
	limit    time.Duration
	started  time.Time
	done     bool
	path     string
	file     *os.File
	written  int64
	dir      string
	targetID string
}

func newSampleRecorder(dir, targetID string, limit time.Duration) *sampleRecorder {
	return &sampleRecorder{
		enabled:  limit > 0,
		limit:    limit,
		dir:      dir,
		targetID: targetID,
	}
}

func (s *sampleRecorder) Write(p []byte, ext string) {
	if !s.enabled || len(p) == 0 {
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.done {
		return
	}
	if s.file == nil {
		if err := os.MkdirAll(s.dir, 0o755); err != nil {
			s.done = true
			return
		}
		if ext == "" {
			ext = ".bin"
		}
		if !strings.HasPrefix(ext, ".") {
			ext = "." + ext
		}
		safeID := sanitizeFilename(s.targetID)
		name := fmt.Sprintf("%s-%s%s", safeID, time.Now().UTC().Format("20060102T150405Z"), ext)
		path := filepath.Join(s.dir, name)
		f, err := os.Create(path)
		if err != nil {
			s.done = true
			return
		}
		s.file = f
		s.path = path
		s.started = time.Now()
	}
	if time.Since(s.started) >= s.limit {
		_ = s.file.Close()
		s.file = nil
		s.done = true
		return
	}
	n, _ := s.file.Write(p)
	s.written += int64(n)
}

func (s *sampleRecorder) Close() (string, int64) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.file != nil {
		_ = s.file.Close()
		s.file = nil
	}
	s.done = true
	return s.path, s.written
}

func sanitizeFilename(in string) string {
	var b strings.Builder
	for _, r := range in {
		if (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') || (r >= '0' && r <= '9') || r == '-' || r == '_' {
			b.WriteRune(r)
		} else {
			b.WriteByte('_')
		}
	}
	if b.Len() == 0 {
		return "stream"
	}
	return b.String()
}

type probeState struct {
	mu sync.Mutex

	target    Target
	opts      Options
	startedAt time.Time
	client    *http.Client
	sample    *sampleRecorder
	logf      func(format string, args ...any)

	finalURL        string
	protocol        string
	contentType     string
	stationHeader   string
	codecs          string
	declaredBitrate int
	totalBytes      int64
	segmentsFetched int
	connectedDur    time.Duration
	maxStall        time.Duration
	drops           []DropEvent
	firstError      string

	// Tracking active downtime so we can compute recovery duration.
	downSince *time.Time
}

func newHTTPClient() *http.Client {
	transport := &http.Transport{
		Proxy: http.ProxyFromEnvironment,
		DialContext: (&net.Dialer{
			Timeout:   15 * time.Second,
			KeepAlive: 30 * time.Second,
		}).DialContext,
		TLSHandshakeTimeout:   15 * time.Second,
		ResponseHeaderTimeout: 20 * time.Second,
		IdleConnTimeout:       60 * time.Second,
		MaxIdleConnsPerHost:   4,
	}
	return &http.Client{
		Transport: transport,
	}
}

func (p *probeState) newRequest(ctx context.Context, rawURL string) (*http.Request, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, rawURL, nil)
	if err != nil {
		return nil, err
	}
	if p.opts.UserAgent != "" {
		req.Header.Set("User-Agent", p.opts.UserAgent)
	}
	req.Header.Set("Icy-MetaData", "0")
	req.Header.Set("Accept", "*/*")
	for k, v := range p.target.Headers {
		req.Header.Set(k, v)
	}
	return req, nil
}

func (p *probeState) recordConnected(d time.Duration, n int64) {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.connectedDur += d
	p.totalBytes += n
	if p.downSince != nil && len(p.drops) > 0 {
		last := &p.drops[len(p.drops)-1]
		if !last.Recovered {
			last.Recovered = true
			last.RecoveredIn = time.Since(*p.downSince).Round(time.Millisecond)
			p.logf("[%s] RECOVERED after %s", p.target.ID, last.RecoveredIn)
		}
		p.downSince = nil
	}
}

func (p *probeState) recordStall(d time.Duration) {
	p.mu.Lock()
	defer p.mu.Unlock()
	if d > p.maxStall {
		p.maxStall = d
	}
}

func (p *probeState) recordDrop(se *streamError) {
	now := time.Now()
	elapsed := now.Sub(p.startedAt).Round(time.Second)

	p.mu.Lock()
	if p.firstError == "" {
		p.firstError = se.Error()
	}
	ev := DropEvent{
		Elapsed:    elapsed,
		ElapsedStr: elapsed.String(),
		Timestamp:  now.UTC(),
		Reason:     se.Reason,
		HTTPStatus: se.HTTPStatus,
	}
	p.drops = append(p.drops, ev)
	if p.downSince == nil {
		t := now
		p.downSince = &t
	}
	dropNum := len(p.drops)
	p.mu.Unlock()

	p.logf("[%s] DROP #%d at +%s: %s", p.target.ID, dropNum, elapsed, se.Error())
}

func (p *probeState) run(ctx context.Context) Report {
	soakCtx, cancel := context.WithTimeout(ctx, p.opts.Duration)
	defer cancel()

	// Periodic heartbeat logger so live logs stay informative during multi-hour runs.
	if p.opts.LogInterval > 0 {
		go func() {
			ticker := time.NewTicker(p.opts.LogInterval)
			defer ticker.Stop()
			for {
				select {
				case <-soakCtx.Done():
					return
				case <-ticker.C:
					p.logHeartbeat()
				}
			}
		}()
	}

	backoff := p.opts.ReconnectDelay
	if backoff <= 0 {
		backoff = 2 * time.Second
	}
	maxBackoff := p.opts.MaxReconnect
	if maxBackoff < backoff {
		maxBackoff = 30 * time.Second
	}

	for soakCtx.Err() == nil {
		sessionStart := time.Now()
		err := p.runSession(soakCtx)
		if soakCtx.Err() != nil {
			break
		}

		var se *streamError
		if !errors.As(err, &se) {
			se = &streamError{Reason: "stream error", Err: err}
		}
		p.recordDrop(se)

		// Reset backoff if the previous session stayed healthy for > 2 minutes.
		if time.Since(sessionStart) > 2*time.Minute {
			backoff = p.opts.ReconnectDelay
		}

		select {
		case <-soakCtx.Done():
		case <-time.After(backoff):
		}

		backoff *= 2
		if backoff > maxBackoff {
			backoff = maxBackoff
		}
	}

	return p.buildReport()
}

func (p *probeState) runSession(ctx context.Context) error {
	targetURL := p.target.URL

	// Unwrap .pls / simple .m3u wrappers up to 2 hops before streaming.
	for hop := 0; hop < 2; hop++ {
		req, err := p.newRequest(ctx, targetURL)
		if err != nil {
			return &streamError{Reason: "build request", Err: err}
		}
		resp, err := p.client.Do(req)
		if err != nil {
			return &streamError{Reason: "connect failed", Err: err}
		}
		if resp.StatusCode < 200 || resp.StatusCode >= 300 {
			_ = resp.Body.Close()
			return &streamError{
				Reason:     fmt.Sprintf("HTTP error %s", resp.Status),
				HTTPStatus: resp.StatusCode,
			}
		}

		finalURL := resp.Request.URL.String()
		ct := strings.ToLower(resp.Header.Get("Content-Type"))

		p.mu.Lock()
		p.finalURL = finalURL
		if p.contentType == "" {
			p.contentType = resp.Header.Get("Content-Type")
		}
		if name := resp.Header.Get("Icy-Name"); name != "" && p.stationHeader == "" {
			p.stationHeader = name
		}
		if br := resp.Header.Get("Icy-Br"); br != "" && p.declaredBitrate == 0 {
			if v, err := strconv.Atoi(strings.TrimSpace(br)); err == nil {
				p.declaredBitrate = v
			}
		}
		p.mu.Unlock()

		// Detect playlist types: HLS (.m3u8), .pls, or plain .m3u.
		lowerURL := strings.ToLower(finalURL)
		isHLS := strings.Contains(ct, "mpegurl") || strings.Contains(lowerURL, ".m3u8")
		isPLS := strings.Contains(ct, "scpls") || strings.HasSuffix(stripQuery(lowerURL), ".pls")
		isM3U := !isHLS && strings.HasSuffix(stripQuery(lowerURL), ".m3u")

		if isHLS || isPLS || isM3U {
			bodyBytes, readErr := io.ReadAll(io.LimitReader(resp.Body, maxPlaylistBytes))
			_ = resp.Body.Close()
			if readErr != nil {
				return &streamError{Reason: "read playlist", Err: readErr}
			}
			body := string(bodyBytes)

			if strings.HasPrefix(strings.TrimSpace(body), "#EXTM3U") && (strings.Contains(body, "#EXT-X-") || isHLS) {
				p.mu.Lock()
				p.protocol = "hls"
				p.mu.Unlock()
				return p.runHLSSession(ctx, finalURL, body)
			}

			if nextURL, ok := parseSimplePlaylist(body, finalURL); ok && nextURL != targetURL {
				p.logf("[%s] unwrapped playlist -> %s", p.target.ID, nextURL)
				targetURL = nextURL
				continue
			}

			return &streamError{Reason: "unrecognized playlist response"}
		}

		// Direct progressive stream (Icecast / Shoutcast / raw HTTP audio).
		proto := "http-stream"
		if resp.Header.Get("Icy-Br") != "" || resp.Header.Get("Icy-Name") != "" || resp.Header.Get("Icy-Metaint") != "" {
			proto = "icecast"
		}
		p.mu.Lock()
		p.protocol = proto
		p.mu.Unlock()

		return p.readDirectStream(ctx, resp)
	}

	return &streamError{Reason: "too many playlist redirects"}
}

func (p *probeState) readDirectStream(ctx context.Context, resp *http.Response) error {
	defer resp.Body.Close()

	ext := extFromContentType(resp.Header.Get("Content-Type"), resp.Request.URL.String())

	type readResult struct {
		data []byte
		err  error
	}

	readCh := make(chan readResult, 1)
	readerCtx, cancelReader := context.WithCancel(ctx)
	defer cancelReader()

	go func() {
		buf := make([]byte, readBufSize)
		for {
			n, err := resp.Body.Read(buf)
			var chunk []byte
			if n > 0 {
				chunk = make([]byte, n)
				copy(chunk, buf[:n])
			}
			select {
			case readCh <- readResult{data: chunk, err: err}:
			case <-readerCtx.Done():
				return
			}
			if err != nil {
				return
			}
		}
	}()

	lastData := time.Now()
	stallTimer := time.NewTimer(p.opts.StallTimeout)
	defer stallTimer.Stop()

	receivedAny := false
	for {
		select {
		case <-ctx.Done():
			if receivedAny {
				if tail := time.Since(lastData); tail > 0 && tail < p.opts.StallTimeout {
					p.recordConnected(tail, 0)
				}
			}
			return ctx.Err()
		case <-stallTimer.C:
			stalledFor := time.Since(lastData)
			p.recordStall(stalledFor)
			// Closing body unblocks the reader goroutine cleanly.
			_ = resp.Body.Close()
			return &streamError{Reason: fmt.Sprintf("silent stall (no bytes for %s)", stalledFor.Round(time.Second))}
		case res := <-readCh:
			now := time.Now()
			if len(res.data) > 0 {
				receivedAny = true
				gap := now.Sub(lastData)
				p.recordStall(gap)
				p.recordConnected(gap, int64(len(res.data)))
				p.sample.Write(res.data, ext)
				lastData = now
				if !stallTimer.Stop() {
					select {
					case <-stallTimer.C:
					default:
					}
				}
				stallTimer.Reset(p.opts.StallTimeout)
			}
			if res.err != nil {
				if ctx.Err() != nil {
					return ctx.Err()
				}
				if errors.Is(res.err, io.EOF) {
					return &streamError{Reason: "unexpected EOF (server closed stream)"}
				}
				return &streamError{Reason: "stream read error", Err: res.err}
			}
		}
	}
}

func (p *probeState) runHLSSession(ctx context.Context, playlistURL string, initialBody string) error {
	pl, err := parseHLSPlaylist(initialBody, playlistURL)
	if err != nil {
		return &streamError{Reason: "parse HLS playlist", Err: err}
	}

	mediaURL := playlistURL
	if pl.IsMaster {
		variant, ok := pickBestAudioVariant(pl.Variants)
		if !ok {
			return &streamError{Reason: "HLS master playlist had no variants"}
		}
		p.mu.Lock()
		if variant.Bandwidth > 0 && p.declaredBitrate == 0 {
			p.declaredBitrate = variant.Bandwidth / 1000
		}
		if variant.Codecs != "" && p.codecs == "" {
			p.codecs = variant.Codecs
		}
		p.mu.Unlock()

		mediaURL = variant.URI
		body, status, err := p.fetchText(ctx, mediaURL)
		if err != nil {
			return &streamError{Reason: "fetch HLS media playlist", HTTPStatus: status, Err: err}
		}
		pl, err = parseHLSPlaylist(body, mediaURL)
		if err != nil {
			return &streamError{Reason: "parse HLS media playlist", Err: err}
		}
	}

	seen := make(map[string]struct{}, len(pl.Segments))
	fetchedInit := false
	lastProgress := time.Now()

	// On initial join of a live playlist, start from the last 2 segments rather than re-downloading old DVR history.
	if len(pl.Segments) > 2 {
		for _, old := range pl.Segments[:len(pl.Segments)-2] {
			seen[old.URI] = struct{}{}
		}
	}

	for {
		if ctx.Err() != nil {
			return ctx.Err()
		}

		if pl.InitMapURI != "" && !fetchedInit {
			initBytes, ct, status, err := p.fetchBytes(ctx, pl.InitMapURI)
			if err != nil {
				return &streamError{Reason: "fetch HLS init map", HTTPStatus: status, Err: err}
			}
			ext := extFromContentType(ct, pl.InitMapURI)
			p.sample.Write(initBytes, ext)
			fetchedInit = true
		}

		newCount := 0
		for _, seg := range pl.Segments {
			if _, ok := seen[seg.URI]; ok {
				continue
			}
			if ctx.Err() != nil {
				return ctx.Err()
			}
			segBytes, ct, status, err := p.fetchBytes(ctx, seg.URI)
			if err != nil {
				return &streamError{Reason: "fetch HLS segment", HTTPStatus: status, Err: err}
			}
			seen[seg.URI] = struct{}{}

			segDur := time.Duration(seg.Duration * float64(time.Second))
			if segDur <= 0 {
				segDur = time.Since(lastProgress)
			}
			gap := time.Since(lastProgress)
			p.recordStall(gap)
			p.recordConnected(segDur, int64(len(segBytes)))

			p.mu.Lock()
			p.segmentsFetched++
			if p.contentType == "" || strings.Contains(strings.ToLower(p.contentType), "mpegurl") {
				if ct != "" {
					p.contentType = ct
				}
			}
			p.mu.Unlock()

			p.sample.Write(segBytes, extFromContentType(ct, seg.URI))
			lastProgress = time.Now()
			newCount++
		}

		// Keep seen bounded to the current live playlist window so DVR playlists
		// with thousands of segments never evict active entries or leak memory.
		if len(seen) > len(pl.Segments)*2 && len(pl.Segments) > 0 {
			pruned := make(map[string]struct{}, len(pl.Segments))
			for _, seg := range pl.Segments {
				if _, ok := seen[seg.URI]; ok {
					pruned[seg.URI] = struct{}{}
				}
			}
			seen = pruned
		}

		if newCount == 0 {
			stalledFor := time.Since(lastProgress)
			p.recordStall(stalledFor)
			if stalledFor >= p.opts.StallTimeout {
				return &streamError{Reason: fmt.Sprintf("HLS playlist stalled (no new segments for %s)", stalledFor.Round(time.Second))}
			}
		}

		if pl.EndList {
			return &streamError{Reason: "HLS playlist ended (#EXT-X-ENDLIST)"}
		}

		pollInterval := time.Duration(pl.TargetDuration/2.0*float64(time.Second))
		if pollInterval < 1500*time.Millisecond {
			pollInterval = 1500 * time.Millisecond
		}
		if pollInterval > 10*time.Second {
			pollInterval = 10 * time.Second
		}

		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(pollInterval):
		}

		body, status, err := p.fetchText(ctx, mediaURL)
		if err != nil {
			return &streamError{Reason: "refresh HLS playlist", HTTPStatus: status, Err: err}
		}
		pl, err = parseHLSPlaylist(body, mediaURL)
		if err != nil {
			return &streamError{Reason: "parse refreshed HLS playlist", Err: err}
		}
	}
}

func (p *probeState) fetchText(ctx context.Context, rawURL string) (string, int, error) {
	b, _, status, err := p.fetchBytes(ctx, rawURL)
	return string(b), status, err
}

func (p *probeState) fetchBytes(ctx context.Context, rawURL string) ([]byte, string, int, error) {
	reqCtx, cancel := context.WithTimeout(ctx, 20*time.Second)
	defer cancel()

	req, err := p.newRequest(reqCtx, rawURL)
	if err != nil {
		return nil, "", 0, err
	}
	resp, err := p.client.Do(req)
	if err != nil {
		return nil, "", 0, err
	}
	defer resp.Body.Close()

	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return nil, resp.Header.Get("Content-Type"), resp.StatusCode, fmt.Errorf("HTTP %s", resp.Status)
	}
	data, err := io.ReadAll(io.LimitReader(resp.Body, 16*1024*1024))
	return data, resp.Header.Get("Content-Type"), resp.StatusCode, err
}

func (p *probeState) logHeartbeat() {
	p.mu.Lock()
	elapsed := time.Since(p.startedAt).Round(time.Second)
	bytes := p.totalBytes
	drops := len(p.drops)
	proto := p.protocol
	conn := p.connectedDur
	p.mu.Unlock()

	if conn > elapsed {
		conn = elapsed
	}
	uptime := 0.0
	if elapsed > 0 {
		uptime = float64(conn) / float64(elapsed) * 100.0
	}
	kbps := 0.0
	if conn > 0 {
		kbps = float64(bytes) * 8.0 / conn.Seconds() / 1000.0
	}
	p.logf("[%s] +%s | proto=%s | uptime=%.1f%% | %.1f kbps | %.2f MiB | drops=%d",
		p.target.ID, elapsed, proto, uptime, kbps, float64(bytes)/(1024*1024), drops)
}

func (p *probeState) buildReport() Report {
	samplePath, sampleBytes := p.sample.Close()

	p.mu.Lock()
	defer p.mu.Unlock()

	totalDur := time.Since(p.startedAt)
	rawConnDur := p.connectedDur
	connDur := rawConnDur
	if connDur > totalDur {
		connDur = totalDur
	}

	uptime := 0.0
	if totalDur > 0 {
		uptime = float64(connDur) / float64(totalDur) * 100.0
	}

	measuredKbps := 0.0
	if rawConnDur > 0 {
		measuredKbps = float64(p.totalBytes) * 8.0 / rawConnDur.Seconds() / 1000.0
	}

	passed := p.totalBytes > 0 && uptime >= p.opts.MinUptimePct
	if p.opts.MaxDrops >= 0 && len(p.drops) > p.opts.MaxDrops {
		passed = false
	}

	verdict := "PASS"
	switch {
	case p.totalBytes == 0:
		verdict = "FAIL (no audio received)"
		passed = false
	case !passed:
		verdict = fmt.Sprintf("FAIL (uptime %.1f%%, %d drops)", uptime, len(p.drops))
	case len(p.drops) > 0:
		verdict = fmt.Sprintf("PASS_WITH_DROPS (%d drops, recovered)", len(p.drops))
	}

	proto := p.protocol
	if proto == "" {
		proto = "unknown"
	}

	dropsCopy := make([]DropEvent, len(p.drops))
	copy(dropsCopy, p.drops)

	return Report{
		ID:                  p.target.ID,
		URL:                 p.target.URL,
		FinalURL:            p.finalURL,
		Protocol:            proto,
		ContentType:         p.contentType,
		StationHeader:       p.stationHeader,
		Codecs:              p.codecs,
		DeclaredBitrateKbps: p.declaredBitrate,
		MeasuredBitrateKbps: measuredKbps,
		TotalBytes:          p.totalBytes,
		SegmentsFetched:     p.segmentsFetched,
		Duration:            totalDur.Round(time.Millisecond),
		ConnectedDuration:   connDur.Round(time.Millisecond),
		UptimePct:           uptime,
		Drops:               dropsCopy,
		MaxStall:            p.maxStall.Round(time.Millisecond),
		SamplePath:          samplePath,
		SampleBytes:         sampleBytes,
		Passed:              passed,
		Verdict:             verdict,
		FirstError:          p.firstError,
	}
}

func stripQuery(raw string) string {
	if idx := strings.IndexAny(raw, "?#"); idx >= 0 {
		return raw[:idx]
	}
	return raw
}

func extFromContentType(ct, rawURL string) string {
	ct = strings.ToLower(ct)
	switch {
	case strings.Contains(ct, "mpeg") || strings.Contains(ct, "mp3"):
		return ".mp3"
	case strings.Contains(ct, "aac"):
		return ".aac"
	case strings.Contains(ct, "ogg") || strings.Contains(ct, "opus"):
		return ".ogg"
	case strings.Contains(ct, "mp2t"):
		return ".ts"
	case strings.Contains(ct, "mp4") || strings.Contains(ct, "m4a"):
		return ".m4a"
	}
	clean := strings.ToLower(stripQuery(rawURL))
	for _, ext := range []string{".aac", ".mp3", ".ogg", ".ts", ".m4s", ".m4a", ".mp4"} {
		if strings.HasSuffix(clean, ext) {
			return ext
		}
	}
	return ".bin"
}
