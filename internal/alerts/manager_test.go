package alerts

import (
	"context"
	"sync"
	"testing"
	"time"

	"github.com/cslecours/ontherecord/internal/config"
	"github.com/cslecours/ontherecord/internal/store"
)

type fakeSender struct {
	mu       sync.Mutex
	subjects []string
}

func (f *fakeSender) Send(_ context.Context, subject, _ string) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.subjects = append(f.subjects, subject)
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
