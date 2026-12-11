package scheduler

import (
	"testing"
	"time"

	"github.com/cslecours/ontherecord/internal/config"
)

func mustParseConfig(t *testing.T, yml string) *config.Config {
	t.Helper()
	cfg, err := config.Parse([]byte("database:\n  host: 127.0.0.1\n" + yml))
	if err != nil {
		t.Fatalf("config.Parse failed: %v", err)
	}
	return cfg
}

func TestEvaluateShowDrivenWithPadding(t *testing.T) {
	cfg := mustParseConfig(t, `
timezone: "America/Toronto"
encoding:
  pad_before_seconds: 60
  pad_after_seconds: 120
stations:
  - id: "station-regional"
    stream_url: "https://stream.example.invalid/r.m3u8"
    recording_mode: "scheduled_shows_only"
    shows:
      - id: "morning"
        name: "Regional Morning"
        days: ["mon", "tue", "wed", "thu", "fri"]
        start: "05:30"
        end: "09:00"
      - id: "afternoon"
        name: "Regional Afternoon"
        days: ["mon", "tue", "wed", "thu", "fri"]
        start: "15:00"
        end: "18:00"
`)
	st := cfg.Stations[0]
	loc := cfg.Location
	padBefore := time.Duration(cfg.Encoding.PadBeforeSeconds) * time.Second
	padAfter := time.Duration(cfg.Encoding.PadAfterSeconds) * time.Second

	// Monday 05:28 -> outside padding
	d := Evaluate(st, loc, padBefore, padAfter, time.Date(2026, 3, 9, 5, 28, 0, 0, loc))
	if d.ShouldRecord {
		t.Errorf("expected off-schedule at 05:28, got %+v", d)
	}

	// Monday 05:29 -> inside 60s pad_before
	d = Evaluate(st, loc, padBefore, padAfter, time.Date(2026, 3, 9, 5, 29, 0, 0, loc))
	if !d.ShouldRecord || d.ShowID != "morning" {
		t.Errorf("expected recording morning at 05:29, got %+v", d)
	}

	// Monday 09:01:30 -> inside 120s pad_after
	d = Evaluate(st, loc, padBefore, padAfter, time.Date(2026, 3, 9, 9, 1, 30, 0, loc))
	if !d.ShouldRecord || d.ShowID != "morning" {
		t.Errorf("expected recording morning pad_after at 09:01:30, got %+v", d)
	}

	// Monday 09:02:00 -> off schedule
	d = Evaluate(st, loc, padBefore, padAfter, time.Date(2026, 3, 9, 9, 2, 0, 0, loc))
	if d.ShouldRecord {
		t.Errorf("expected off-schedule at 09:02, got %+v", d)
	}

	// Saturday 07:00 -> off schedule (weekdays only)
	d = Evaluate(st, loc, padBefore, padAfter, time.Date(2026, 3, 14, 7, 0, 0, 0, loc))
	if d.ShouldRecord {
		t.Errorf("expected off-schedule on Saturday, got %+v", d)
	}
}

func TestEvaluateAdjacentShowsAndOvernight(t *testing.T) {
	cfg := mustParseConfig(t, `
timezone: "America/Toronto"
encoding:
  pad_before_seconds: 60
  pad_after_seconds: 120
stations:
  - id: "station-talk"
    stream_url: "https://stream.example.invalid/t.aac"
    recording_mode: "scheduled_shows_only"
    shows:
      - id: "show-a"
        name: "Show A"
        days: ["daily"]
        start: "05:30"
        end: "09:00"
      - id: "show-b"
        name: "Show B"
        days: ["daily"]
        start: "09:00"
        end: "11:30"
      - id: "late-night"
        name: "Late Night"
        days: ["fri"]
        start: "23:00"
        end: "01:00"
`)
	st := cfg.Stations[0]
	loc := cfg.Location
	padBefore := 60 * time.Second
	padAfter := 120 * time.Second

	// At 09:00:30, exact match should attribute Show B (not Show A's pad_after).
	d := Evaluate(st, loc, padBefore, padAfter, time.Date(2026, 3, 9, 9, 0, 30, 0, loc))
	if !d.ShouldRecord || d.ShowID != "show-b" {
		t.Errorf("expected show-b at 09:00:30, got %+v", d)
	}

	// Saturday 00:30 should still match Friday's 23:00-01:00 overnight show.
	d = Evaluate(st, loc, padBefore, padAfter, time.Date(2026, 3, 14, 0, 30, 0, 0, loc))
	if !d.ShouldRecord || d.ShowID != "late-night" {
		t.Errorf("expected late-night at Sat 00:30, got %+v", d)
	}
}

func TestEvaluateAcrossSpringForwardDST(t *testing.T) {
	cfg := mustParseConfig(t, `
timezone: "America/Toronto"
stations:
  - id: "station-dst"
    stream_url: "https://stream.example.invalid/dst.m3u8"
    recording_mode: "scheduled_shows_only"
    shows:
      - id: "daytime"
        name: "Daytime"
        days: ["daily"]
        start: "05:00"
        end: "22:00"
`)
	st := cfg.Stations[0]
	loc := cfg.Location

	// 2026-03-08 is spring-forward DST day in America/Toronto (02:00 jumps to 03:00).
	// 05:00 EDT must still start cleanly at 05:00 local wall-clock time.
	dBefore := Evaluate(st, loc, 0, 0, time.Date(2026, 3, 8, 4, 59, 0, 0, loc))
	if dBefore.ShouldRecord {
		t.Errorf("expected off before 05:00 on DST day")
	}
	dStart := Evaluate(st, loc, 0, 0, time.Date(2026, 3, 8, 5, 0, 0, 0, loc))
	if !dStart.ShouldRecord || dStart.ShowID != "daytime" {
		t.Errorf("expected recording at 05:00 EDT on DST day, got %+v", dStart)
	}
}
