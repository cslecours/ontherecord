package probe

import (
	"bufio"
	"net/url"
	"strconv"
	"strings"
)

// hlsVariant represents a stream variant inside an HLS master playlist.
type hlsVariant struct {
	URI       string
	Bandwidth int
	Codecs    string
}

// hlsSegment represents a single media segment in an HLS media playlist.
type hlsSegment struct {
	URI      string
	Duration float64
}

// hlsPlaylist holds parsed metadata from either a master or media HLS playlist.
type hlsPlaylist struct {
	IsMaster       bool
	Variants       []hlsVariant
	TargetDuration float64
	MediaSequence  int64
	InitMapURI     string
	Segments       []hlsSegment
	EndList        bool
}

// parseHLSPlaylist parses an RFC 8216 M3U8 playlist (master or media).
func parseHLSPlaylist(body string, baseURL string) (*hlsPlaylist, error) {
	base, err := url.Parse(baseURL)
	if err != nil {
		return nil, err
	}

	pl := &hlsPlaylist{
		TargetDuration: 6,
	}

	scanner := bufio.NewScanner(strings.NewReader(body))
	var pendingVariant *hlsVariant
	var pendingDuration float64
	hasPendingSeg := false

	for scanner.Scan() {
		line := strings.TrimSpace(scanner.Text())
		if line == "" {
			continue
		}

		if strings.HasPrefix(line, "#") {
			switch {
			case strings.HasPrefix(line, "#EXT-X-STREAM-INF:"):
				pl.IsMaster = true
				attrs := parseHLSAttrs(strings.TrimPrefix(line, "#EXT-X-STREAM-INF:"))
				bw, _ := strconv.Atoi(attrs["BANDWIDTH"])
				pendingVariant = &hlsVariant{
					Bandwidth: bw,
					Codecs:    attrs["CODECS"],
				}
			case strings.HasPrefix(line, "#EXT-X-MEDIA:"):
				// Track standalone audio renditions if referenced directly with URI.
				attrs := parseHLSAttrs(strings.TrimPrefix(line, "#EXT-X-MEDIA:"))
				if strings.EqualFold(attrs["TYPE"], "AUDIO") && attrs["URI"] != "" {
					if resolved, err := resolveRelativeURL(base, attrs["URI"]); err == nil {
						pl.IsMaster = true
						pl.Variants = append(pl.Variants, hlsVariant{
							URI:       resolved,
							Bandwidth: 0,
							Codecs:    "audio",
						})
					}
				}
			case strings.HasPrefix(line, "#EXT-X-TARGETDURATION:"):
				v := strings.TrimSpace(strings.TrimPrefix(line, "#EXT-X-TARGETDURATION:"))
				if f, err := strconv.ParseFloat(v, 64); err == nil && f > 0 {
					pl.TargetDuration = f
				}
			case strings.HasPrefix(line, "#EXT-X-MEDIA-SEQUENCE:"):
				v := strings.TrimSpace(strings.TrimPrefix(line, "#EXT-X-MEDIA-SEQUENCE:"))
				if seq, err := strconv.ParseInt(v, 10, 64); err == nil {
					pl.MediaSequence = seq
				}
			case strings.HasPrefix(line, "#EXT-X-MAP:"):
				attrs := parseHLSAttrs(strings.TrimPrefix(line, "#EXT-X-MAP:"))
				if attrs["URI"] != "" {
					if resolved, err := resolveRelativeURL(base, attrs["URI"]); err == nil {
						pl.InitMapURI = resolved
					}
				}
			case strings.HasPrefix(line, "#EXTINF:"):
				raw := strings.TrimPrefix(line, "#EXTINF:")
				if comma := strings.Index(raw, ","); comma >= 0 {
					raw = raw[:comma]
				}
				if d, err := strconv.ParseFloat(strings.TrimSpace(raw), 64); err == nil && d >= 0 {
					pendingDuration = d
				}
				hasPendingSeg = true
			case line == "#EXT-X-ENDLIST":
				pl.EndList = true
			}
			continue
		}

		resolved, err := resolveRelativeURL(base, line)
		if err != nil {
			pendingVariant = nil
			hasPendingSeg = false
			continue
		}

		if pendingVariant != nil {
			pendingVariant.URI = resolved
			pl.Variants = append(pl.Variants, *pendingVariant)
			pendingVariant = nil
			continue
		}

		if hasPendingSeg {
			pl.Segments = append(pl.Segments, hlsSegment{
				URI:      resolved,
				Duration: pendingDuration,
			})
			pendingDuration = 0
			hasPendingSeg = false
		}
	}

	return pl, scanner.Err()
}

// pickBestAudioVariant selects the best variant from a master playlist.
// Prefers audio-only variants if present; otherwise chooses the highest-bandwidth stream.
func pickBestAudioVariant(variants []hlsVariant) (hlsVariant, bool) {
	if len(variants) == 0 {
		return hlsVariant{}, false
	}
	best := variants[0]
	for _, v := range variants[1:] {
		bestIsAudio := isAudioOnlyCodecs(best.Codecs)
		vIsAudio := isAudioOnlyCodecs(v.Codecs)
		if vIsAudio && !bestIsAudio {
			best = v
			continue
		}
		if vIsAudio == bestIsAudio && v.Bandwidth > best.Bandwidth {
			best = v
		}
	}
	return best, true
}

func isAudioOnlyCodecs(codecs string) bool {
	c := strings.ToLower(strings.TrimSpace(codecs))
	if c == "" {
		return false
	}
	if strings.Contains(c, "avc1") || strings.Contains(c, "hev1") || strings.Contains(c, "hvc1") || strings.Contains(c, "vp09") || strings.Contains(c, "av01") {
		return false
	}
	return strings.Contains(c, "mp4a") || strings.Contains(c, "opus") || strings.Contains(c, "aac") || strings.Contains(c, "mp3") || c == "audio"
}

// parseHLSAttrs splits KEY=VALUE,"QUOTED,VALUE" attribute lists.
func parseHLSAttrs(s string) map[string]string {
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

func resolveRelativeURL(base *url.URL, ref string) (string, error) {
	u, err := url.Parse(strings.TrimSpace(ref))
	if err != nil {
		return "", err
	}
	return base.ResolveReference(u).String(), nil
}

// parseSimplePlaylist extracts the first stream URL from a .pls or plain .m3u wrapper playlist.
func parseSimplePlaylist(body string, baseURL string) (string, bool) {
	base, err := url.Parse(baseURL)
	if err != nil {
		return "", false
	}
	scanner := bufio.NewScanner(strings.NewReader(body))
	for scanner.Scan() {
		line := strings.TrimSpace(scanner.Text())
		if line == "" || strings.HasPrefix(line, "#") || strings.HasPrefix(line, "[") {
			continue
		}
		lower := strings.ToLower(line)
		if strings.HasPrefix(lower, "file1=") || (strings.HasPrefix(lower, "file") && strings.Contains(lower, "=")) {
			idx := strings.Index(line, "=")
			candidate := strings.TrimSpace(line[idx+1:])
			if resolved, err := resolveRelativeURL(base, candidate); err == nil {
				return resolved, true
			}
		}
		if strings.HasPrefix(lower, "http://") || strings.HasPrefix(lower, "https://") {
			return line, true
		}
	}
	return "", false
}
