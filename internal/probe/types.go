package probe

import (
	"bufio"
	"encoding/json"
	"fmt"
	"os"
	"strings"
	"time"
)

// Target represents a single radio stream to probe.
type Target struct {
	ID      string            `json:"id"`
	URL     string            `json:"url"`
	Headers map[string]string `json:"headers,omitempty"`
}

// Options configures a soak-test run.
type Options struct {
	Duration       time.Duration
	StallTimeout   time.Duration
	ReconnectDelay time.Duration
	MaxReconnect   time.Duration
	UserAgent      string
	SaveSample     time.Duration
	SampleDir      string
	LogInterval    time.Duration
	MinUptimePct   float64
	MaxDrops       int // < 0 means unlimited (only MinUptimePct gates pass/fail)
}

// DefaultOptions returns sensible defaults for a live radio soak test.
func DefaultOptions() Options {
	return Options{
		Duration:       15 * time.Minute,
		StallTimeout:   30 * time.Second,
		ReconnectDelay: 3 * time.Second,
		MaxReconnect:   30 * time.Second,
		UserAgent:      "Mozilla/5.0 (compatible; ontherecord-probe/0.1)",
		LogInterval:    5 * time.Minute,
		MinUptimePct:   95.0,
		MaxDrops:       -1,
	}
}

// DropEvent records a single disconnect, HTTP kick, or silent stall during a soak test.
type DropEvent struct {
	Elapsed     time.Duration `json:"elapsed_ns"`
	ElapsedStr  string        `json:"elapsed"`
	Timestamp   time.Time     `json:"timestamp"`
	Reason      string        `json:"reason"`
	HTTPStatus  int           `json:"http_status,omitempty"`
	RecoveredIn time.Duration `json:"recovered_in_ns,omitempty"`
	Recovered   bool          `json:"recovered"`
}

// Report summarizes the outcome of probing a single stream.
type Report struct {
	ID                  string        `json:"id"`
	URL                 string        `json:"url"`
	FinalURL            string        `json:"final_url,omitempty"`
	Protocol            string        `json:"protocol"`
	ContentType         string        `json:"content_type,omitempty"`
	StationHeader       string        `json:"station_header,omitempty"`
	Codecs              string        `json:"codecs,omitempty"`
	DeclaredBitrateKbps int           `json:"declared_bitrate_kbps,omitempty"`
	MeasuredBitrateKbps float64       `json:"measured_bitrate_kbps"`
	TotalBytes          int64         `json:"total_bytes"`
	SegmentsFetched     int           `json:"segments_fetched,omitempty"`
	Duration            time.Duration `json:"duration_ns"`
	ConnectedDuration   time.Duration `json:"connected_duration_ns"`
	UptimePct           float64       `json:"uptime_pct"`
	Drops               []DropEvent   `json:"drops,omitempty"`
	MaxStall            time.Duration `json:"max_stall_ns,omitempty"`
	SamplePath          string        `json:"sample_path,omitempty"`
	SampleBytes         int64         `json:"sample_bytes,omitempty"`
	Passed              bool          `json:"passed"`
	Verdict             string        `json:"verdict"`
	FirstError          string        `json:"first_error,omitempty"`
}

// ParseTargetFlag parses a "name=url" CLI argument into a Target.
func ParseTargetFlag(raw string) (Target, error) {
	idx := strings.Index(raw, "=")
	if idx <= 0 || idx == len(raw)-1 {
		return Target{}, fmt.Errorf("invalid --stream %q: expected format name=url", raw)
	}
	id := strings.TrimSpace(raw[:idx])
	u := strings.TrimSpace(raw[idx+1:])
	if id == "" || u == "" {
		return Target{}, fmt.Errorf("invalid --stream %q: empty name or url", raw)
	}
	return Target{ID: id, URL: u}, nil
}

// LoadTargetsFile loads targets from either a JSON file (array of Target) or
// a plain-text file with one "id=url" pair per line (# comments and blank lines ignored).
func LoadTargetsFile(path string) ([]Target, error) {
	data, err := os.ReadFile(path)
	if err != nil {
		return nil, fmt.Errorf("read targets file: %w", err)
	}
	trimmed := strings.TrimSpace(string(data))
	if trimmed == "" {
		return nil, fmt.Errorf("targets file %q is empty", path)
	}

	if strings.HasPrefix(trimmed, "[") {
		var targets []Target
		if err := json.Unmarshal(data, &targets); err != nil {
			return nil, fmt.Errorf("parse JSON targets file %q: %w", path, err)
		}
		for i, t := range targets {
			if strings.TrimSpace(t.ID) == "" || strings.TrimSpace(t.URL) == "" {
				return nil, fmt.Errorf("JSON target at index %d missing id or url", i)
			}
		}
		return targets, nil
	}

	var targets []Target
	scanner := bufio.NewScanner(strings.NewReader(string(data)))
	lineNum := 0
	for scanner.Scan() {
		lineNum++
		line := strings.TrimSpace(scanner.Text())
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		t, err := ParseTargetFlag(line)
		if err != nil {
			return nil, fmt.Errorf("%s:%d: %w", path, lineNum, err)
		}
		targets = append(targets, t)
	}
	if err := scanner.Err(); err != nil {
		return nil, fmt.Errorf("scan targets file %q: %w", path, err)
	}
	if len(targets) == 0 {
		return nil, fmt.Errorf("no stream targets found in %q", path)
	}
	return targets, nil
}
