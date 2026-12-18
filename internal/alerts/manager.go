package alerts

import (
	"context"
	"fmt"
	"log/slog"
	"net/url"
	"strings"
	"time"

	"github.com/cslecours/ontherecord/internal/config"
	"github.com/cslecours/ontherecord/internal/store"
)

// Manager deduplicates and dispatches stream outage, recovery, and storage alerts.
type Manager struct {
	enabled bool
	sender  MailSender
	store   store.Store
	log     *slog.Logger
}

func NewManager(cfg config.AlertsConfig, st store.Store, sender MailSender, log *slog.Logger) *Manager {
	if log == nil {
		log = slog.Default()
	}
	if sender == nil && cfg.Enabled {
		sender = NewSMTPSender(cfg)
	}
	return &Manager{
		enabled: cfg.Enabled,
		sender:  sender,
		store:   st,
		log:     log,
	}
}

func (m *Manager) NotifyStreamDown(ctx context.Context, stationID, stationName string, downSince time.Time, lastErr string) {
	key := "stream_down:" + stationID
	subject := fmt.Sprintf("[ontherecord] Stream DOWN: %s (%s)", stationName, stationID)
	body := fmt.Sprintf(
		"Station %s (%s) has been unreachable during an active recording window.\n\n"+
			"Down since: %s UTC (%s ago)\n"+
			"Last error: %s\n",
		stationName, stationID,
		downSince.UTC().Format(time.RFC3339),
		time.Since(downSince).Round(time.Second),
		lastErr,
	)
	m.triggerOnce(ctx, key, subject, body)
}

func (m *Manager) NotifyStreamRecovered(ctx context.Context, stationID, stationName string, downDur time.Duration) {
	key := "stream_down:" + stationID
	subject := fmt.Sprintf("[ontherecord] Stream RECOVERED: %s (%s)", stationName, stationID)
	body := fmt.Sprintf(
		"Station %s (%s) is recording cleanly again.\n\nTotal outage duration: %s\n",
		stationName, stationID, downDur.Round(time.Second),
	)
	m.resolveIfActive(ctx, key, subject, body)
}

func (m *Manager) NotifyStorageHigh(ctx context.Context, usedBytes, softCapBytes int64) {
	key := "storage_high"
	subject := "[ontherecord] Storage WARNING: usage still above soft cap after sweep"
	body := fmt.Sprintf(
		"Audio storage remains above the configured soft cap even after FIFO retention sweeping.\n\n"+
			"Current usage: %.2f GiB\nSoft cap: %.2f GiB\n",
		float64(usedBytes)/(1024*1024*1024),
		float64(softCapBytes)/(1024*1024*1024),
	)
	m.triggerOnce(ctx, key, subject, body)
}

func (m *Manager) NotifyStorageRecovered(ctx context.Context, usedBytes, softCapBytes int64) {
	key := "storage_high"
	subject := "[ontherecord] Storage RECOVERED: usage back under soft cap"
	body := fmt.Sprintf(
		"Audio storage usage is back below the soft cap.\n\nCurrent usage: %.2f GiB / %.2f GiB\n",
		float64(usedBytes)/(1024*1024*1024),
		float64(softCapBytes)/(1024*1024*1024),
	)
	m.resolveIfActive(ctx, key, subject, body)
}

// NotifyWatchlistHits sends a cooldown-deduplicated email summarizing one or more
// watchlist hits for a rule on a given station. Returns true when an email was sent.
func (m *Manager) NotifyWatchlistHits(
	ctx context.Context,
	rule store.WatchlistRule,
	stationID, stationName string,
	hits []store.WatchlistHit,
	publicURL string,
	loc *time.Location,
) bool {
	if !rule.EmailEnabled || len(hits) == 0 {
		return false
	}
	if loc == nil {
		loc = time.UTC
	}
	cooldown := time.Duration(rule.CooldownMinutes) * time.Minute
	if cooldown <= 0 {
		cooldown = 30 * time.Minute
	}

	matchKind := strings.ToLower(strings.TrimSpace(hits[0].MatchKind))
	if matchKind != "speaker" && matchKind != "semantic" {
		matchKind = "term"
	}

	key := "watchlist:" + rule.ID + ":" + stationID + ":" + matchKind
	existing, found, err := m.store.GetAlertState(ctx, key)
	if err != nil {
		m.log.Error("failed to read watchlist alert state", "key", key, "err", err)
		return false
	}
	now := time.Now().UTC()
	if found && existing.LastNotifiedUTC != nil && now.Sub(*existing.LastNotifiedUTC) < cooldown {
		return false
	}

	if stationName == "" {
		stationName = stationID
	}
	subject := fmt.Sprintf("[ontherecord] Watchlist match: %s on %s", rule.Name, stationName)

	unit := "segment(s)"
	switch matchKind {
	case "speaker":
		unit = "appearance(s)"
	case "semantic":
		unit = "passage(s)"
	}

	var body strings.Builder
	fmt.Fprintf(&body, "Watchlist rule %q matched %d %s on %s (%s).\n\n", rule.Name, len(hits), unit, stationName, stationID)
	base := strings.TrimRight(strings.TrimSpace(publicURL), "/")
	for i, h := range hits {
		if i >= 5 {
			fmt.Fprintf(&body, "... and %d more hit(s) in this chunk.\n", len(hits)-5)
			break
		}
		localTime := h.StartedAtUTC.In(loc).Format("2006-01-02 15:04:05 MST")
		var matchDesc string
		switch h.MatchKind {
		case "speaker":
			if h.MatchScore > 0 {
				matchDesc = fmt.Sprintf("voice detected: %s, %.0f%%", h.MatchedTerm, h.MatchScore*100)
			} else {
				matchDesc = fmt.Sprintf("voice detected: %s", h.MatchedTerm)
			}
		case "semantic":
			matchDesc = fmt.Sprintf("semantic match %.0f%%: %q", h.MatchScore*100, h.MatchedTerm)
		default:
			matchDesc = fmt.Sprintf("matched %q", h.MatchedTerm)
		}
		if h.ShowName != "" {
			fmt.Fprintf(&body, "- [%s] %s (%s):\n", localTime, h.ShowName, matchDesc)
		} else {
			fmt.Fprintf(&body, "- [%s] (%s):\n", localTime, matchDesc)
		}
		fmt.Fprintf(&body, "  \"%s\"\n", strings.TrimSpace(h.Snippet))
		if base != "" {
			jumpTime := h.StartedAtUTC.Add(-3 * time.Second)
			q := url.Values{}
			q.Set("station", stationID)
			q.Set("date", jumpTime.In(loc).Format("2006-01-02"))
			q.Set("at", jumpTime.UTC().Format(time.RFC3339))
			fmt.Fprintf(&body, "  Listen: %s/listen?%s\n", base, q.Encode())
		}
		body.WriteString("\n")
	}

	if !m.enabled || m.sender == nil {
		m.log.Info("watchlist hit logged (email disabled)", "key", key, "rule", rule.Name, "hits", len(hits))
		return false
	}
	if err := m.sender.Send(ctx, subject, body.String()); err != nil {
		m.log.Error("failed to send watchlist alert email", "key", key, "err", err)
		return false
	}
	m.log.Info("sent watchlist alert email", "key", key, "rule", rule.Name, "hits", len(hits))

	if err := m.store.UpsertAlertState(ctx, store.AlertState{
		AlertKey:        key,
		Active:          true,
		TriggeredAtUTC:  &now,
		LastNotifiedUTC: &now,
	}); err != nil {
		m.log.Error("failed to persist watchlist alert state", "key", key, "err", err)
	}
	return true
}

func (m *Manager) triggerOnce(ctx context.Context, key, subject, body string) {
	existing, found, err := m.store.GetAlertState(ctx, key)
	if err != nil {
		m.log.Error("failed to read alert state", "key", key, "err", err)
		return
	}
	if found && existing.Active {
		return // already notified
	}

	now := time.Now().UTC()
	state := store.AlertState{
		AlertKey:        key,
		Active:          true,
		TriggeredAtUTC:  &now,
		LastNotifiedUTC: &now,
	}

	if m.enabled && m.sender != nil {
		if err := m.sender.Send(ctx, subject, body); err != nil {
			m.log.Error("failed to send alert email", "key", key, "err", err)
			return
		}
		m.log.Info("sent alert email", "key", key, "subject", subject)
	} else {
		m.log.Warn("alert triggered (email disabled)", "key", key, "subject", subject)
	}

	if err := m.store.UpsertAlertState(ctx, state); err != nil {
		m.log.Error("failed to persist alert state", "key", key, "err", err)
	}
}

func (m *Manager) resolveIfActive(ctx context.Context, key, subject, body string) {
	existing, found, err := m.store.GetAlertState(ctx, key)
	if err != nil {
		m.log.Error("failed to read alert state", "key", key, "err", err)
		return
	}
	if !found || !existing.Active {
		return
	}

	now := time.Now().UTC()
	existing.Active = false
	existing.ResolvedAtUTC = &now

	if m.enabled && m.sender != nil {
		if err := m.sender.Send(ctx, subject, body); err != nil {
			m.log.Error("failed to send recovery email", "key", key, "err", err)
			return
		}
		m.log.Info("sent recovery email", "key", key, "subject", subject)
	} else {
		m.log.Info("alert resolved (email disabled)", "key", key, "subject", subject)
	}

	if err := m.store.UpsertAlertState(ctx, existing); err != nil {
		m.log.Error("failed to persist resolved alert state", "key", key, "err", err)
	}
}
