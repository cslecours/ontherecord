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
