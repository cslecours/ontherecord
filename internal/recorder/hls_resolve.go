package recorder

import (
	"bufio"
	"context"
	"io"
	"log/slog"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/cslecours/ontherecord/internal/config"
)

type masterVariant struct {
	URI       string
	Bandwidth int
	Codecs    string
	Index     int
}

// ResolveStreamInput inspects HLS master playlists (.m3u8) before launching ffmpeg
// and selects a single healthy audio media playlist URL. This prevents ffmpeg from
// opening every variant in a master playlist simultaneously (which wastes bandwidth
// and fails if a CDN backup variant returns 403).
//
// Non-HLS URLs are returned unchanged with zero network calls.
func ResolveStreamInput(ctx context.Context, cfg *config.Config, st config.Station, log *slog.Logger) string {
	return resolveStreamInput(ctx, cfg, st, log)
}

// LooksLikeHLS reports whether rawURL points to an HLS .m3u8 playlist.
func LooksLikeHLS(rawURL string) bool {
	return looksLikeHLS(rawURL)
}

func resolveStreamInput(ctx context.Context, cfg *config.Config, st config.Station, log *slog.Logger) string {
	if !looksLikeHLS(st.StreamURL) {
		return st.StreamURL
	}

	rCtx, cancel := context.WithTimeout(ctx, 12*time.Second)
	defer cancel()

	client := &http.Client{Timeout: 8 * time.Second}
	body, finalURL, ok := fetchPlaylistBody(rCtx, client, cfg, st, st.StreamURL)
	if !ok || !strings.Contains(body, "#EXT-X-STREAM-INF:") {
		return st.StreamURL
	}

	variants := parseMasterVariants(body, finalURL)
	if len(variants) == 0 {
		return st.StreamURL
	}

	minDesiredBps := cfg.EffectiveBitrateKbps(st) * 3 * 1000
	if minDesiredBps < 96000 {
		minDesiredBps = 96000
	}

	candidates := orderVariantCandidates(variants, minDesiredBps)
	for _, v := range candidates {
		if verifyMediaPlaylist(rCtx, client, cfg, st, v.URI) {
			if log != nil {
				log.Info("resolved HLS master playlist to healthy audio variant",
					"station", st.ID,
					"bandwidth_kbps", v.Bandwidth/1000,
					"variant_url", v.URI,
				)
			}
			return v.URI
		}
		if log != nil {
			log.Debug("skipping unhealthy HLS variant during preflight",
				"station", st.ID,
				"bandwidth_kbps", v.Bandwidth/1000,
				"variant_url", v.URI,
			)
		}
	}

	return st.StreamURL
}

func looksLikeHLS(rawURL string) bool {
	clean := strings.ToLower(rawURL)
	if idx := strings.IndexAny(clean, "?#"); idx >= 0 {
		clean = clean[:idx]
	}
	return strings.HasSuffix(clean, ".m3u8")
}

func newPreflightRequest(ctx context.Context, method string, cfg *config.Config, st config.Station, rawURL string) (*http.Request, error) {
	req, err := http.NewRequestWithContext(ctx, method, rawURL, nil)
	if err != nil {
		return nil, err
	}
	if cfg.Encoding.UserAgent != "" {
		req.Header.Set("User-Agent", cfg.Encoding.UserAgent)
	}
	for k, v := range st.Headers {
		req.Header.Set(k, v)
	}
	return req, nil
}

func fetchPlaylistBody(ctx context.Context, client *http.Client, cfg *config.Config, st config.Station, rawURL string) (string, string, bool) {
	req, err := newPreflightRequest(ctx, http.MethodGet, cfg, st, rawURL)
	if err != nil {
		return "", "", false
	}
	resp, err := client.Do(req)
	if err != nil {
		return "", "", false
	}
	defer resp.Body.Close()

	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return "", "", false
	}
	data, err := io.ReadAll(io.LimitReader(resp.Body, 1024*1024))
	if err != nil {
		return "", "", false
	}
	return string(data), resp.Request.URL.String(), true
}

// verifyMediaPlaylist checks that a media playlist returns HTTP 2xx and that its
// latest media segment is also reachable (catching CDN backup variants that serve
// a playlist but return 403 on segment fetches).
func verifyMediaPlaylist(ctx context.Context, client *http.Client, cfg *config.Config, st config.Station, mediaURL string) bool {
	body, finalURL, ok := fetchPlaylistBody(ctx, client, cfg, st, mediaURL)
	if !ok {
		return false
	}
	segURL, hasSeg := lastSegmentURL(body, finalURL)
	if !hasSeg {
		return false
	}

	req, err := newPreflightRequest(ctx, http.MethodGet, cfg, st, segURL)
	if err != nil {
		return false
	}
	req.Header.Set("Range", "bytes=0-1023")
	resp, err := client.Do(req)
	if err != nil {
		return false
	}
	defer resp.Body.Close()
	_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 4096))
	return resp.StatusCode >= 200 && resp.StatusCode < 300
}

func parseMasterVariants(body, baseURL string) []masterVariant {
	base, err := url.Parse(baseURL)
	if err != nil {
		return nil
	}
	var out []masterVariant
	scanner := bufio.NewScanner(strings.NewReader(body))
	var pending *masterVariant

	for scanner.Scan() {
		line := strings.TrimSpace(scanner.Text())
		if line == "" {
			continue
		}
		if strings.HasPrefix(line, "#EXT-X-STREAM-INF:") {
			attrs := parseAttrList(strings.TrimPrefix(line, "#EXT-X-STREAM-INF:"))
			bw, _ := strconv.Atoi(attrs["BANDWIDTH"])
			pending = &masterVariant{
				Bandwidth: bw,
				Codecs:    attrs["CODECS"],
				Index:     len(out),
			}
			continue
		}
		if strings.HasPrefix(line, "#") {
			continue
		}
		if pending != nil {
			if ref, err := url.Parse(line); err == nil {
				pending.URI = base.ResolveReference(ref).String()
				out = append(out, *pending)
			}
			pending = nil
		}
	}
	return out
}

// orderVariantCandidates orders master variants preserving primary-before-backup
// ordering while preferring audio-only streams at or above minDesiredBps (lowest
// sufficient bitrate first to save bandwidth without sacrificing source quality).
func orderVariantCandidates(variants []masterVariant, minDesiredBps int) []masterVariant {
	var tier1, tier2, tier3 []masterVariant

	for _, v := range variants {
		audioOnly := isAudioVariant(v.Codecs)
		switch {
		case audioOnly && v.Bandwidth >= minDesiredBps:
			tier1 = append(tier1, v)
		case audioOnly:
			tier2 = append(tier2, v)
		default:
			tier3 = append(tier3, v)
		}
	}

	// Within tier1, preserve master playlist order (primary variants appear before
	// CDN backup variants, and variants are usually listed ascending in bitrate).
	out := make([]masterVariant, 0, len(variants))
	out = append(out, tier1...)
	out = append(out, tier2...)
	out = append(out, tier3...)
	return out
}

func isAudioVariant(codecs string) bool {
	c := strings.ToLower(strings.TrimSpace(codecs))
	if c == "" {
		return true
	}
	for _, vid := range []string{"avc1", "hev1", "hvc1", "vp09", "av01"} {
		if strings.Contains(c, vid) {
			return false
		}
	}
	return true
}

func lastSegmentURL(body, baseURL string) (string, bool) {
	base, err := url.Parse(baseURL)
	if err != nil {
		return "", false
	}
	scanner := bufio.NewScanner(strings.NewReader(body))
	var last string
	expectURI := false
	for scanner.Scan() {
		line := strings.TrimSpace(scanner.Text())
		if line == "" {
			continue
		}
		if strings.HasPrefix(line, "#EXTINF:") {
			expectURI = true
			continue
		}
		if strings.HasPrefix(line, "#") {
			continue
		}
		if expectURI {
			if ref, err := url.Parse(line); err == nil {
				last = base.ResolveReference(ref).String()
			}
			expectURI = false
		}
	}
	return last, last != ""
}

func parseAttrList(s string) map[string]string {
	out := make(map[string]string)
	i := 0
	n := len(s)
	for i < n {
		for i < n && (s[i] == ',' || s[i] == ' ') {
			i++
		}
		eq := strings.IndexByte(s[i:], '=')
		if eq < 0 {
			break
		}
		key := strings.TrimSpace(s[i : i+eq])
		i += eq + 1
		if i >= n {
			break
		}
		var val string
		if s[i] == '"' {
			i++
			start := i
			for i < n && s[i] != '"' {
				i++
			}
			val = s[start:i]
			if i < n && s[i] == '"' {
				i++
			}
		} else {
			start := i
			for i < n && s[i] != ',' {
				i++
			}
			val = strings.TrimSpace(s[start:i])
		}
		out[key] = val
	}
	return out
}
