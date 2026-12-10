package alerts

import (
	"context"
	"crypto/tls"
	"fmt"
	"net"
	"net/smtp"
	"strings"
	"time"

	"github.com/cslecours/ontherecord/internal/config"
)

// MailSender abstracts email delivery for unit testing.
type MailSender interface {
	Send(ctx context.Context, subject, body string) error
}

// SMTPSender delivers alert emails over Implicit TLS (:465, e.g. Cloudflare Email Sending),
// STARTTLS (:587), or plain SMTP.
type SMTPSender struct {
	cfg config.AlertsConfig
}

func NewSMTPSender(cfg config.AlertsConfig) *SMTPSender {
	return &SMTPSender{cfg: cfg}
}

func (s *SMTPSender) Send(ctx context.Context, subject, body string) error {
	addr := net.JoinHostPort(s.cfg.SMTPHost, fmt.Sprintf("%d", s.cfg.SMTPPort))
	tlsCfg := &tls.Config{
		ServerName: s.cfg.SMTPHost,
		MinVersion: tls.VersionTLS12,
	}

	dialer := &net.Dialer{Timeout: 15 * time.Second}
	var (
		client *smtp.Client
		err    error
	)

	switch s.cfg.SMTPTLS {
	case "implicit":
		rawConn, dialErr := dialer.DialContext(ctx, "tcp", addr)
		if dialErr != nil {
			return fmt.Errorf("dial smtps %s: %w", addr, dialErr)
		}
		tlsConn := tls.Client(rawConn, tlsCfg)
		if hsErr := tlsConn.HandshakeContext(ctx); hsErr != nil {
			_ = rawConn.Close()
			return fmt.Errorf("smtps tls handshake %s: %w", addr, hsErr)
		}
		client, err = smtp.NewClient(tlsConn, s.cfg.SMTPHost)
		if err != nil {
			_ = tlsConn.Close()
			return fmt.Errorf("smtp client init: %w", err)
		}
	case "starttls":
		rawConn, dialErr := dialer.DialContext(ctx, "tcp", addr)
		if dialErr != nil {
			return fmt.Errorf("dial smtp %s: %w", addr, dialErr)
		}
		client, err = smtp.NewClient(rawConn, s.cfg.SMTPHost)
		if err != nil {
			_ = rawConn.Close()
			return fmt.Errorf("smtp client init: %w", err)
		}
		if tlsErr := client.StartTLS(tlsCfg); tlsErr != nil {
			_ = client.Close()
			return fmt.Errorf("smtp starttls: %w", tlsErr)
		}
	default:
		rawConn, dialErr := dialer.DialContext(ctx, "tcp", addr)
		if dialErr != nil {
			return fmt.Errorf("dial smtp %s: %w", addr, dialErr)
		}
		client, err = smtp.NewClient(rawConn, s.cfg.SMTPHost)
		if err != nil {
			_ = rawConn.Close()
			return fmt.Errorf("smtp client init: %w", err)
		}
	}
	defer client.Close()

	if s.cfg.SMTPUser != "" && s.cfg.SMTPPassword != "" {
		auth := smtp.PlainAuth("", s.cfg.SMTPUser, s.cfg.SMTPPassword, s.cfg.SMTPHost)
		if err := client.Auth(auth); err != nil {
			return fmt.Errorf("smtp auth: %w", err)
		}
	}

	if err := client.Mail(s.cfg.From); err != nil {
		return fmt.Errorf("smtp MAIL FROM: %w", err)
	}
	if err := client.Rcpt(s.cfg.To); err != nil {
		return fmt.Errorf("smtp RCPT TO: %w", err)
	}

	wc, err := client.Data()
	if err != nil {
		return fmt.Errorf("smtp DATA: %w", err)
	}

	msg := buildRFC5322Message(s.cfg.From, s.cfg.To, subject, body)
	if _, err := wc.Write([]byte(msg)); err != nil {
		_ = wc.Close()
		return fmt.Errorf("smtp write body: %w", err)
	}
	if err := wc.Close(); err != nil {
		return fmt.Errorf("smtp close data: %w", err)
	}
	return client.Quit()
}

func buildRFC5322Message(from, to, subject, body string) string {
	var b strings.Builder
	b.WriteString("From: " + from + "\r\n")
	b.WriteString("To: " + to + "\r\n")
	b.WriteString("Subject: " + subject + "\r\n")
	b.WriteString("Date: " + time.Now().UTC().Format(time.RFC1123Z) + "\r\n")
	b.WriteString("MIME-Version: 1.0\r\n")
	b.WriteString("Content-Type: text/plain; charset=UTF-8\r\n")
	b.WriteString("\r\n")
	b.WriteString(body)
	if !strings.HasSuffix(body, "\n") {
		b.WriteString("\r\n")
	}
	return b.String()
}
