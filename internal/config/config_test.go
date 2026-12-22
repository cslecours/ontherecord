package config

import (
	"strings"
	"testing"
	"time"
)

func TestParseConfigDefaultsAndValidation(t *testing.T) {
	raw := `
timezone: "America/Toronto"
database:
  host: "127.0.0.1"
stations:
  - id: "station-alpha"
    name: "Alpha Talk"
    stream_url: "https://stream.example.invalid/alpha.m3u8"
    recording_mode: "scheduled_shows_only"
    shows:
      - id: "morning"
        name: "Morning Show"
        days: ["weekdays"]
        start: "05:30"
        end: "09:00"
`
	cfg, err := Parse([]byte(raw))
	if err != nil {
		t.Fatalf("Parse failed: %v", err)
	}
	if cfg.Encoding.BitrateKbps != 32 || cfg.Encoding.Channels != 1 || cfg.Encoding.ChunkMinutes != 15 {
		t.Errorf("unexpected encoding defaults: %+v", cfg.Encoding)
	}
	if cfg.Storage.SoftCapGB != 475 || cfg.Storage.LowWatermarkGB != 450 {
		t.Errorf("unexpected storage defaults: %+v", cfg.Storage)
	}
	if cfg.Location.String() != "America/Toronto" {
		t.Errorf("unexpected location: %v", cfg.Location)
	}
	sh := cfg.Stations[0].Shows[0]
	if !sh.Weekdays[time.Monday] || !sh.Weekdays[time.Friday] || sh.Weekdays[time.Saturday] {
		t.Errorf("unexpected weekdays expansion: %+v", sh.Weekdays)
	}
}

func TestParseUsesInternationalDefaults(t *testing.T) {
	raw := `
database:
  host: "127.0.0.1"
`
	cfg, err := Parse([]byte(raw))
	if err != nil {
		t.Fatalf("Parse failed: %v", err)
	}
	if cfg.Location.String() != "UTC" {
		t.Errorf("expected UTC timezone default, got %v", cfg.Location)
	}
	if cfg.Worker.DefaultLanguage != "auto" {
		t.Errorf("expected auto language default, got %q", cfg.Worker.DefaultLanguage)
	}
	if cfg.Speakers.AutoMatchThreshold != 0.66 || cfg.Speakers.ShowBoost != 0.04 || cfg.Speakers.AdjacentChunkBoost != 0.06 || cfg.Speakers.MinEnrollSpeechSec != 8.0 {
		t.Errorf("unexpected speaker defaults: %+v", cfg.Speakers)
	}
}

func TestParseConfigValidationErrors(t *testing.T) {
	cases := []struct {
		name string
		yaml string
		want string
	}{
		{
			name: "watermark >= soft_cap",
			yaml: "database:\n  host: 127.0.0.1\nstorage:\n  soft_cap_gb: 450\n  low_watermark_gb: 460\nstations:\n  - id: a\n    stream_url: https://example.invalid\n",
			want: "low_watermark_gb",
		},
		{
			name: "duplicate station id",
			yaml: "database:\n  host: 127.0.0.1\nstations:\n  - id: a\n    stream_url: https://example.invalid/1\n  - id: a\n    stream_url: https://example.invalid/2\n",
			want: "duplicate station",
		},
		{
			name: "invalid show time",
			yaml: "database:\n  host: 127.0.0.1\nstations:\n  - id: a\n    stream_url: https://example.invalid/1\n    shows:\n      - id: s1\n        days: [mon]\n        start: '25:00'\n        end: '09:00'\n",
			want: "invalid HH:MM",
		},
		{
			name: "sqlite driver rejected",
			yaml: "database:\n  driver: sqlite\n",
			want: "PostgreSQL is required",
		},
		{
			name: "missing postgres host and dsn",
			yaml: "timezone: UTC\n",
			want: "database.host",
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			_, err := Parse([]byte(tc.yaml))
			if err == nil || !strings.Contains(err.Error(), tc.want) {
				t.Fatalf("expected error containing %q, got %v", tc.want, err)
			}
		})
	}
}

func TestParseSeedWatchlistV2Fields(t *testing.T) {
	raw := `
database:
  host: "127.0.0.1"
watchlist:
  - id: "housing-mayor"
    name: "Housing & Mayor"
    terms: ["zoning"]
    speaker_ids: ["spk_aaa", "spk_bbb"]
    semantic_query: "housing affordability and rent control"
    semantic_threshold: 0.70
    station_ids: ["radio-1"]
    enabled: true
    email_enabled: false
    cooldown_minutes: 45
`
	cfg, err := Parse([]byte(raw))
	if err != nil {
		t.Fatalf("Parse failed: %v", err)
	}
	if len(cfg.Watchlist) != 1 {
		t.Fatalf("expected 1 watchlist seed rule, got %d", len(cfg.Watchlist))
	}
	r := cfg.Watchlist[0]
	if r.ID != "housing-mayor" || len(r.SpeakerIDs) != 2 || r.SpeakerIDs[0] != "spk_aaa" || r.SpeakerIDs[1] != "spk_bbb" {
		t.Fatalf("unexpected speaker_ids: %+v", r)
	}
	if r.SemanticQuery != "housing affordability and rent control" || r.SemanticThreshold != 0.70 {
		t.Fatalf("unexpected semantic fields: %+v", r)
	}
	if r.EmailEnabled == nil || *r.EmailEnabled {
		t.Fatalf("expected email_enabled=false, got %+v", r.EmailEnabled)
	}
}
