package alerts

import (
	"context"
	"fmt"
	"log/slog"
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
