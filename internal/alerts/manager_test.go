package alerts

import (
	"context"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/cslecours/ontherecord/internal/config"
	"github.com/cslecours/ontherecord/internal/store"
)

type fakeSender struct {
	mu       sync.Mutex
	subjects []string
	bodies   []string
}

func (f *fakeSender) Send(_ context.Context, subject, body string) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.subjects = append(f.subjects, subject)
	f.bodies = append(f.bodies, body)
	return nil
}

func TestAlertDeduplicationAndRecovery(t *testing.T) {
	ctx := context.Background()
	st := store.NewMemStore()
	defer st.Close()

	sender := &fakeSender{}
	mgr := NewManager(config.AlertsConfig{Enabled: true}, st, sender, nil)

	since := time.Now().Add(-20 * time.Minute)
	mgr.NotifyStreamDown(ctx, "station-a", "Alpha", since, "HTTP 403")
	mgr.NotifyStreamDown(ctx, "station-a", "Alpha", since, "HTTP 403 again")
	if len(sender.subjects) != 1 {
		t.Fatalf("expected exactly 1 deduplicated down alert, got %d", len(sender.subjects))
	}

	mgr.NotifyStreamRecovered(ctx, "station-a", "Alpha", 22*time.Minute)
	mgr.NotifyStreamRecovered(ctx, "station-a", "Alpha", 22*time.Minute)
	if len(sender.subjects) != 2 {
		t.Fatalf("expected exactly 1 recovery alert (2 total), got %d", len(sender.subjects))
	}
}

func TestWatchlistCooldownScopedByMatchKind(t *testing.T) {
	ctx := context.Background()
	st := store.NewMemStore()
	defer st.Close()

	sender := &fakeSender{}
	mgr := NewManager(config.AlertsConfig{Enabled: true}, st, sender, nil)

	rule := store.WatchlistRule{
		ID:              "multi-rule",
		Name:            "Mayor Housing",
		Enabled:         true,
		EmailEnabled:    true,
		CooldownMinutes: 60,
	}
	now := time.Now().UTC()

	// Keyword, voice, and semantic hits on the same rule+station should each get their own cooldown bucket.
	if !mgr.NotifyWatchlistHits(ctx, rule, "st-1", "Radio 1", []store.WatchlistHit{
		{MatchKind: "term", MatchedTerm: "rent", StartedAtUTC: now, Snippet: "Rent is rising."},
	}, "", time.UTC) {
		t.Fatal("expected term hit email to send")
	}
	if mgr.NotifyWatchlistHits(ctx, rule, "st-1", "Radio 1", []store.WatchlistHit{
		{MatchKind: "term", MatchedTerm: "rent", StartedAtUTC: now, Snippet: "Second rent mention."},
	}, "", time.UTC) {
		t.Fatal("expected duplicate term hit within cooldown to be suppressed")
	}
	if !mgr.NotifyWatchlistHits(ctx, rule, "st-1", "Radio 1", []store.WatchlistHit{
		{MatchKind: "speaker", MatchedTerm: "Mayor Alex", MatchScore: 0.91, StartedAtUTC: now, Snippet: "Good morning."},
	}, "", time.UTC) {
		t.Fatal("expected speaker hit email to send independently of term cooldown")
	}
	if !mgr.NotifyWatchlistHits(ctx, rule, "st-1", "Radio 1", []store.WatchlistHit{
		{MatchKind: "semantic", MatchedTerm: "housing affordability", MatchScore: 0.84, StartedAtUTC: now, Snippet: "Affordable homes."},
	}, "", time.UTC) {
		t.Fatal("expected semantic hit email to send independently of term/speaker cooldown")
	}

	if len(sender.bodies) != 3 {
		t.Fatalf("expected 3 alert emails, got %d", len(sender.bodies))
	}
	if !strings.Contains(sender.bodies[0], "1 segment(s)") {
		t.Fatalf("expected segment(s) wording for term hit, got:\n%s", sender.bodies[0])
	}
	if !strings.Contains(sender.bodies[1], "1 appearance(s)") {
		t.Fatalf("expected appearance(s) wording for speaker hit, got:\n%s", sender.bodies[1])
	}
	if !strings.Contains(sender.bodies[2], "1 passage(s)") {
		t.Fatalf("expected passage(s) wording for semantic hit, got:\n%s", sender.bodies[2])
	}
}
