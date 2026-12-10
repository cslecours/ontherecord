package config

import (
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"time"

	"gopkg.in/yaml.v3"
)

var (
	idPattern   = regexp.MustCompile(`^[a-z0-9][a-z0-9_-]*$`)
	timePattern = regexp.MustCompile(`^([01][0-9]|2[0-3]):([0-5][0-9])$`)
)

const (
	RecordingModeAll       = "all"
	RecordingModeScheduled = "scheduled_shows_only"
)

// Config is the top-level declarative configuration for ontherecord serve.
type Config struct {
	Timezone string         `yaml:"timezone"`
	Server   ServerConfig   `yaml:"server"`
	Storage  StorageConfig  `yaml:"storage"`
	Database DatabaseConfig `yaml:"database"`
	Encoding EncodingConfig `yaml:"encoding"`
	Alerts   AlertsConfig   `yaml:"alerts"`
	Stations []Station      `yaml:"stations"`

	Location *time.Location `yaml:"-"`
}

type ServerConfig struct {
	ListenAddr string `yaml:"listen_addr"`
}

type StorageConfig struct {
	Backend           string        `yaml:"backend"`
	Path              string        `yaml:"path"`
	StagingPath       string        `yaml:"staging_path"`
	SoftCapGB         float64       `yaml:"soft_cap_gb"`
	LowWatermarkGB    float64       `yaml:"low_watermark_gb"`
	QuotaGB           float64       `yaml:"quota_gb"`
	RetentionInterval time.Duration `yaml:"retention_interval"`
}

type DatabaseConfig struct {
	Path string `yaml:"path"`
}

type EncodingConfig struct {
	Codec               string `yaml:"codec"`
	BitrateKbps         int    `yaml:"bitrate_kbps"`
	Channels            int    `yaml:"channels"`
	ChunkMinutes        int    `yaml:"chunk_minutes"`
	PadBeforeSeconds    int    `yaml:"pad_before_seconds"`
	PadAfterSeconds     int    `yaml:"pad_after_seconds"`
	UserAgent           string `yaml:"user_agent"`
	StallTimeoutSeconds int    `yaml:"stall_timeout_seconds"`
	FFmpegPath          string `yaml:"ffmpeg_path"`
	FFprobePath         string `yaml:"ffprobe_path"`
}

type AlertsConfig struct {
	Enabled                bool   `yaml:"enabled"`
	StreamDownAfterMinutes int    `yaml:"stream_down_after_minutes"`
	SMTPHost               string `yaml:"smtp_host"`
	SMTPPort               int    `yaml:"smtp_port"`
	SMTPTLS                string `yaml:"smtp_tls"` // "implicit" | "starttls" | "none"
	SMTPUser               string `yaml:"smtp_user"`
	SMTPPasswordEnv        string `yaml:"smtp_password_env"`
	From                   string `yaml:"from"`
	To                     string `yaml:"to"`

	SMTPPassword string `yaml:"-"`
}

type Station struct {
	ID            string            `yaml:"id"`
	Name          string            `yaml:"name"`
	StreamURL     string            `yaml:"stream_url"`
	Enabled       *bool             `yaml:"enabled,omitempty"`
	RecordingMode string            `yaml:"recording_mode"`
	BitrateKbps   int               `yaml:"bitrate_kbps,omitempty"`
	Channels      int               `yaml:"channels,omitempty"`
	Headers       map[string]string `yaml:"headers,omitempty"`
	Shows         []Show            `yaml:"shows,omitempty"`
}

func (s Station) IsEnabled() bool {
	if s.Enabled == nil {
		return true
	}
	return *s.Enabled
}

type Show struct {
	ID     string   `yaml:"id"`
	Name   string   `yaml:"name"`
	Days   []string `yaml:"days"`
	Start  string   `yaml:"start"` // HH:MM (24-hour local time)
	End    string   `yaml:"end"`   // HH:MM (24-hour local time; may be <= Start for overnight shows)
	Record *bool    `yaml:"record,omitempty"`

	// Parsed fields populated during Validate().
	Weekdays    map[time.Weekday]bool `yaml:"-"`
	StartHour   int                   `yaml:"-"`
	StartMinute int                   `yaml:"-"`
	EndHour     int                   `yaml:"-"`
	EndMinute   int                   `yaml:"-"`
}

func (s Show) ShouldRecord() bool {
	if s.Record == nil {
		return true
	}
	return *s.Record
}

// Load reads, applies defaults, and validates a YAML config file.
func Load(path string) (*Config, error) {
	data, err := os.ReadFile(path)
	if err != nil {
		return nil, fmt.Errorf("read config %q: %w", path, err)
	}
	return Parse(data)
}

// Parse decodes, applies defaults, and validates YAML config bytes.
func Parse(data []byte) (*Config, error) {
	var cfg Config
	if err := yaml.Unmarshal(data, &cfg); err != nil {
		return nil, fmt.Errorf("parse YAML config: %w", err)
	}
	cfg.applyDefaults()
	if err := cfg.Validate(); err != nil {
		return nil, err
	}
	return &cfg, nil
}

func (c *Config) applyDefaults() {
	if strings.TrimSpace(c.Timezone) == "" {
		c.Timezone = "UTC"
	}
	if strings.TrimSpace(c.Server.ListenAddr) == "" {
		c.Server.ListenAddr = ":8080"
	}
	if strings.TrimSpace(c.Storage.Backend) == "" {
		c.Storage.Backend = "local"
	}
	if strings.TrimSpace(c.Storage.Path) == "" {
		c.Storage.Path = "/audio"
	}
	if strings.TrimSpace(c.Storage.StagingPath) == "" {
		c.Storage.StagingPath = filepath.Join(c.Storage.Path, ".tmp")
	}
	if c.Storage.QuotaGB <= 0 {
		c.Storage.QuotaGB = 500
	}
	if c.Storage.SoftCapGB <= 0 {
		c.Storage.SoftCapGB = 475
	}
	if c.Storage.LowWatermarkGB <= 0 {
		c.Storage.LowWatermarkGB = 450
	}
	if c.Storage.RetentionInterval <= 0 {
		c.Storage.RetentionInterval = time.Hour
	}
	if strings.TrimSpace(c.Database.Path) == "" {
		c.Database.Path = "/data/ontherecord.db"
	}
	if strings.TrimSpace(c.Encoding.Codec) == "" {
		c.Encoding.Codec = "libopus"
	}
	if c.Encoding.BitrateKbps <= 0 {
		c.Encoding.BitrateKbps = 32
	}
	if c.Encoding.Channels <= 0 {
		c.Encoding.Channels = 1
	}
	if c.Encoding.ChunkMinutes <= 0 {
		c.Encoding.ChunkMinutes = 15
	}
	if c.Encoding.PadBeforeSeconds < 0 {
		c.Encoding.PadBeforeSeconds = 0
	}
	if c.Encoding.PadAfterSeconds < 0 {
		c.Encoding.PadAfterSeconds = 0
	}
	if strings.TrimSpace(c.Encoding.UserAgent) == "" {
		c.Encoding.UserAgent = "Mozilla/5.0 (compatible; ontherecord/0.1)"
	}
	if c.Encoding.StallTimeoutSeconds <= 0 {
		c.Encoding.StallTimeoutSeconds = 60
	}
	if strings.TrimSpace(c.Encoding.FFmpegPath) == "" {
		c.Encoding.FFmpegPath = "ffmpeg"
	}
	if strings.TrimSpace(c.Encoding.FFprobePath) == "" {
		c.Encoding.FFprobePath = "ffprobe"
	}
	if c.Alerts.StreamDownAfterMinutes <= 0 {
		c.Alerts.StreamDownAfterMinutes = 15
	}
	if strings.TrimSpace(c.Alerts.SMTPHost) == "" {
		c.Alerts.SMTPHost = "smtp.mx.cloudflare.net"
	}
	if c.Alerts.SMTPPort <= 0 {
		c.Alerts.SMTPPort = 465
	}
	if strings.TrimSpace(c.Alerts.SMTPTLS) == "" {
		c.Alerts.SMTPTLS = "implicit"
	}
	if strings.TrimSpace(c.Alerts.SMTPUser) == "" {
		c.Alerts.SMTPUser = "api_token"
	}
	if strings.TrimSpace(c.Alerts.SMTPPasswordEnv) == "" {
		c.Alerts.SMTPPasswordEnv = "SMTP_PASSWORD"
	}
	c.Alerts.SMTPPassword = os.Getenv(c.Alerts.SMTPPasswordEnv)

	for i := range c.Stations {
		if strings.TrimSpace(c.Stations[i].RecordingMode) == "" {
			c.Stations[i].RecordingMode = RecordingModeScheduled
		}
		if strings.TrimSpace(c.Stations[i].Name) == "" {
			c.Stations[i].Name = c.Stations[i].ID
		}
	}
}

func (c *Config) Validate() error {
	loc, err := time.LoadLocation(c.Timezone)
	if err != nil {
		return fmt.Errorf("invalid timezone %q: %w", c.Timezone, err)
	}
	c.Location = loc

	if c.Storage.Backend != "local" {
		return fmt.Errorf("unsupported storage.backend %q (supported: local)", c.Storage.Backend)
	}
	if c.Storage.LowWatermarkGB >= c.Storage.SoftCapGB {
		return fmt.Errorf("storage.low_watermark_gb (%.1f) must be less than storage.soft_cap_gb (%.1f)",
			c.Storage.LowWatermarkGB, c.Storage.SoftCapGB)
	}
	if c.Encoding.BitrateKbps < 8 || c.Encoding.BitrateKbps > 320 {
		return fmt.Errorf("encoding.bitrate_kbps (%d) must be between 8 and 320", c.Encoding.BitrateKbps)
	}
	if c.Encoding.Channels != 1 && c.Encoding.Channels != 2 {
		return fmt.Errorf("encoding.channels (%d) must be 1 or 2", c.Encoding.Channels)
	}
	if c.Encoding.ChunkMinutes < 1 || c.Encoding.ChunkMinutes > 120 {
		return fmt.Errorf("encoding.chunk_minutes (%d) must be between 1 and 120", c.Encoding.ChunkMinutes)
	}

	switch strings.ToLower(c.Alerts.SMTPTLS) {
	case "implicit", "starttls", "none":
		c.Alerts.SMTPTLS = strings.ToLower(c.Alerts.SMTPTLS)
	default:
		return fmt.Errorf("alerts.smtp_tls %q must be implicit, starttls, or none", c.Alerts.SMTPTLS)
	}
	if c.Alerts.Enabled {
		if strings.TrimSpace(c.Alerts.From) == "" || strings.TrimSpace(c.Alerts.To) == "" {
			return fmt.Errorf("alerts.from and alerts.to are required when alerts.enabled is true")
		}
	}

	if len(c.Stations) == 0 {
		return fmt.Errorf("at least one station must be configured")
	}
	seenIDs := make(map[string]struct{}, len(c.Stations))
	for i := range c.Stations {
		st := &c.Stations[i]
		if !idPattern.MatchString(st.ID) {
			return fmt.Errorf("stations[%d].id %q must match ^[a-z0-9][a-z0-9_-]*$", i, st.ID)
		}
		if _, dup := seenIDs[st.ID]; dup {
			return fmt.Errorf("duplicate station id %q", st.ID)
		}
		seenIDs[st.ID] = struct{}{}

		if strings.TrimSpace(st.StreamURL) == "" {
			return fmt.Errorf("station %q missing stream_url", st.ID)
		}
		if st.RecordingMode != RecordingModeAll && st.RecordingMode != RecordingModeScheduled {
			return fmt.Errorf("station %q invalid recording_mode %q (expected %q or %q)",
				st.ID, st.RecordingMode, RecordingModeAll, RecordingModeScheduled)
		}
		if st.BitrateKbps != 0 && (st.BitrateKbps < 8 || st.BitrateKbps > 320) {
			return fmt.Errorf("station %q bitrate_kbps (%d) must be between 8 and 320", st.ID, st.BitrateKbps)
		}
		if st.Channels != 0 && st.Channels != 1 && st.Channels != 2 {
			return fmt.Errorf("station %q channels (%d) must be 1 or 2", st.ID, st.Channels)
		}

		seenShows := make(map[string]struct{}, len(st.Shows))
		for j := range st.Shows {
			sh := &st.Shows[j]
			if !idPattern.MatchString(sh.ID) {
				return fmt.Errorf("station %q shows[%d].id %q must match ^[a-z0-9][a-z0-9_-]*$", st.ID, j, sh.ID)
			}
			if _, dup := seenShows[sh.ID]; dup {
				return fmt.Errorf("station %q duplicate show id %q", st.ID, sh.ID)
			}
			seenShows[sh.ID] = struct{}{}
			if strings.TrimSpace(sh.Name) == "" {
				sh.Name = sh.ID
			}
			wd, err := parseWeekdays(sh.Days)
			if err != nil {
				return fmt.Errorf("station %q show %q: %w", st.ID, sh.ID, err)
			}
			sh.Weekdays = wd

			sh.StartHour, sh.StartMinute, err = parseClock(sh.Start)
			if err != nil {
				return fmt.Errorf("station %q show %q start: %w", st.ID, sh.ID, err)
			}
			sh.EndHour, sh.EndMinute, err = parseClock(sh.End)
			if err != nil {
				return fmt.Errorf("station %q show %q end: %w", st.ID, sh.ID, err)
			}
			if sh.Start == sh.End {
				return fmt.Errorf("station %q show %q start and end cannot be identical (%s)", st.ID, sh.ID, sh.Start)
			}
		}
	}
	return nil
}

// EffectiveBitrateKbps returns the station's configured bitrate or the global default.
func (c *Config) EffectiveBitrateKbps(st Station) int {
	if st.BitrateKbps > 0 {
		return st.BitrateKbps
	}
	return c.Encoding.BitrateKbps
}

// EffectiveChannels returns the station's configured channels or the global default.
func (c *Config) EffectiveChannels(st Station) int {
	if st.Channels > 0 {
		return st.Channels
	}
	return c.Encoding.Channels
}

func (c *Config) SoftCapBytes() int64 {
	return int64(c.Storage.SoftCapGB * 1024 * 1024 * 1024)
}

func (c *Config) LowWatermarkBytes() int64 {
	return int64(c.Storage.LowWatermarkGB * 1024 * 1024 * 1024)
}

func (c *Config) QuotaBytes() int64 {
	return int64(c.Storage.QuotaGB * 1024 * 1024 * 1024)
}

func parseClock(raw string) (int, int, error) {
	m := timePattern.FindStringSubmatch(strings.TrimSpace(raw))
	if m == nil {
		return 0, 0, fmt.Errorf("invalid HH:MM clock value %q", raw)
	}
	hh, _ := strconv.Atoi(m[1])
	mm, _ := strconv.Atoi(m[2])
	return hh, mm, nil
}

func parseWeekdays(days []string) (map[time.Weekday]bool, error) {
	if len(days) == 0 {
		return nil, fmt.Errorf("days must not be empty")
	}
	out := make(map[time.Weekday]bool, 7)
	for _, raw := range days {
		switch strings.ToLower(strings.TrimSpace(raw)) {
		case "sun", "sunday":
			out[time.Sunday] = true
		case "mon", "monday":
			out[time.Monday] = true
		case "tue", "tuesday":
			out[time.Tuesday] = true
		case "wed", "wednesday":
			out[time.Wednesday] = true
		case "thu", "thursday":
			out[time.Thursday] = true
		case "fri", "friday":
			out[time.Friday] = true
		case "sat", "saturday":
			out[time.Saturday] = true
		case "weekdays":
			for d := time.Monday; d <= time.Friday; d++ {
				out[d] = true
			}
		case "weekends":
			out[time.Saturday] = true
			out[time.Sunday] = true
		case "daily", "all":
			for d := time.Sunday; d <= time.Saturday; d++ {
				out[d] = true
			}
		default:
			return nil, fmt.Errorf("unknown weekday %q", raw)
		}
	}
	return out, nil
}
