package config

import (
	"fmt"
	"net/url"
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
	Timezone  string              `yaml:"timezone"`
	Server    ServerConfig        `yaml:"server"`
	Storage   StorageConfig       `yaml:"storage"`
	Database  DatabaseConfig      `yaml:"database"`
	Encoding  EncodingConfig      `yaml:"encoding"`
	Worker     WorkerConfig        `yaml:"worker"`
	Alerts     AlertsConfig        `yaml:"alerts"`
	Embeddings EmbeddingsConfig    `yaml:"embeddings,omitempty"`
	Speakers   SpeakersConfig      `yaml:"speakers,omitempty"`
	Stations   []Station           `yaml:"stations"`
	Glossary  []string            `yaml:"glossary,omitempty"`
	Aliases   []SeedSearchAlias   `yaml:"aliases,omitempty"`
	Watchlist []SeedWatchlistRule `yaml:"watchlist,omitempty"`

	Location *time.Location `yaml:"-"`
}

type ServerConfig struct {
	ListenAddr string `yaml:"listen_addr"`
	PublicURL  string `yaml:"public_url,omitempty"`
}

type SeedSearchAlias struct {
	Canonical  string   `yaml:"canonical"`
	EntityType string   `yaml:"entity_type,omitempty"`
	Aliases    []string `yaml:"aliases"`
}

type SeedWatchlistRule struct {
	ID                string   `yaml:"id,omitempty"`
	Name              string   `yaml:"name"`
	Terms             []string `yaml:"terms,omitempty"`
	SpeakerIDs        []string `yaml:"speaker_ids,omitempty"`
	SemanticQuery     string   `yaml:"semantic_query,omitempty"`
	SemanticThreshold float64  `yaml:"semantic_threshold,omitempty"`
	StationIDs        []string `yaml:"station_ids,omitempty"`
	Enabled           *bool    `yaml:"enabled,omitempty"`
	EmailEnabled      *bool    `yaml:"email_enabled,omitempty"`
	CooldownMinutes   int      `yaml:"cooldown_minutes,omitempty"`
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
	Driver      string `yaml:"driver,omitempty"` // "postgres" (default and only supported driver)
	DSNEnv      string `yaml:"dsn_env"`          // Optional full Postgres DSN env var (e.g. DATABASE_URL)
	Host        string `yaml:"host"`             // Postgres host
	Port        int    `yaml:"port"`             // Postgres port (default 5432)
	User        string `yaml:"user"`             // Postgres user
	DBName      string `yaml:"dbname"`           // Postgres database name
	PasswordEnv string `yaml:"password_env"`     // Postgres password env var (default DB_PASSWORD)
	SSLMode     string `yaml:"sslmode"`          // Postgres sslmode (default disable for internal Docker net)

	DSN string `yaml:"-"`
}

type WorkerConfig struct {
	TokenEnv        string `yaml:"token_env"`        // Shared bearer token env var (default WORKER_TOKEN)
	DefaultLanguage string `yaml:"default_language"` // Whisper language token (default auto)

	Token string `yaml:"-"`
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

// EmbeddingsConfig configures OpenAI-compatible /v1/embeddings generation for
// pgvector semantic search, hybrid search, and related coverage discovery.
type EmbeddingsConfig struct {
	Enabled       bool          `yaml:"enabled"`
	APIURL        string        `yaml:"api_url"`        // e.g. http://127.0.0.1:11434/v1/embeddings or https://api.openai.com/v1/embeddings
	APIKeyEnv     string        `yaml:"api_key_env"`    // Optional bearer token env var (default EMBEDDING_API_KEY)
	Model         string        `yaml:"model"`          // e.g. bge-m3, nomic-embed-text, text-embedding-3-small
	Dimensions    int           `yaml:"dimensions"`     // Optional requested dimensions (>0 passes "dimensions" in JSON request)
	WindowSeconds int           `yaml:"window_seconds"` // Sliding transcript window duration in seconds (default 60)
	StrideSeconds int           `yaml:"stride_seconds"` // Step between consecutive windows in seconds (default 45)
	BatchSize     int           `yaml:"batch_size"`     // Max windows per /v1/embeddings request (default 16)
	PollInterval  time.Duration `yaml:"poll_interval"`  // Backfill polling interval (default 15s)

	APIKey string `yaml:"-"`
}

// SpeakersConfig controls voice-based speaker diarization queueing and pgvector voiceprint matching.
type SpeakersConfig struct {
	Enabled            *bool   `yaml:"enabled,omitempty"`               // default true; auto-queues newly transcribed chunks for diarizer
	AutoMatchThreshold float64 `yaml:"auto_match_threshold,omitempty"`  // cosine similarity threshold to match an existing speaker (default 0.72)
	ShowBoost          float64 `yaml:"show_boost,omitempty"`            // cosine bonus when candidate speaker appeared on the same show (default 0.04)
	AdjacentChunkBoost float64 `yaml:"adjacent_chunk_boost,omitempty"`  // cosine bonus when candidate speaker appeared in an immediately adjacent chunk on the same station (default 0.06; supersedes show_boost)
	MinEnrollSpeechSec float64 `yaml:"min_enroll_speech_sec,omitempty"` // min clean speech seconds to create a new speaker profile (default 2.0)
}

func (s SpeakersConfig) IsEnabled() bool {
	if s.Enabled == nil {
		return true
	}
	return *s.Enabled
}

type Station struct {
	ID                 string            `yaml:"id" json:"id"`
	Name               string            `yaml:"name" json:"name"`
	StreamURL          string            `yaml:"stream_url" json:"stream_url"`
	Enabled            *bool             `yaml:"enabled,omitempty" json:"enabled,omitempty"`
	RecordingMode      string            `yaml:"recording_mode" json:"recording_mode"`
	BitrateKbps        int               `yaml:"bitrate_kbps,omitempty" json:"bitrate_kbps,omitempty"`
	Channels           int               `yaml:"channels,omitempty" json:"channels,omitempty"`
	Headers            map[string]string `yaml:"headers,omitempty" json:"headers,omitempty"`
	Shows              []Show            `yaml:"shows,omitempty" json:"shows,omitempty"`
	Transcribe         *bool             `yaml:"transcribe,omitempty" json:"transcribe,omitempty"`
	TranscribePriority int               `yaml:"transcribe_priority,omitempty" json:"transcribe_priority,omitempty"`
	Language           string            `yaml:"language,omitempty" json:"language,omitempty"`
}

func (s Station) IsEnabled() bool {
	if s.Enabled == nil {
		return true
	}
	return *s.Enabled
}

func (s Station) ShouldTranscribe() bool {
	if s.Transcribe == nil {
		return true
	}
	return *s.Transcribe
}

type Show struct {
	ID     string   `yaml:"id" json:"id"`
	Name   string   `yaml:"name" json:"name"`
	Days   []string `yaml:"days" json:"days"`
	Start  string   `yaml:"start" json:"start"` // HH:MM (24-hour local time)
	End    string   `yaml:"end" json:"end"`     // HH:MM (24-hour local time; may be <= Start for overnight shows)
	Record *bool    `yaml:"record,omitempty" json:"record,omitempty"`

	// Parsed fields populated during ValidateStations().
	Weekdays    map[time.Weekday]bool `yaml:"-" json:"-"`
	StartHour   int                   `yaml:"-" json:"-"`
	StartMinute int                   `yaml:"-" json:"-"`
	EndHour     int                   `yaml:"-" json:"-"`
	EndMinute   int                   `yaml:"-" json:"-"`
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
	c.Server.PublicURL = strings.TrimRight(strings.TrimSpace(c.Server.PublicURL), "/")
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

	c.Database.Driver = strings.ToLower(strings.TrimSpace(c.Database.Driver))
	if c.Database.Driver == "" {
		c.Database.Driver = "postgres"
	}
	if c.Database.Port <= 0 {
		c.Database.Port = 5432
	}
	if strings.TrimSpace(c.Database.User) == "" {
		c.Database.User = "ontherecord"
	}
	if strings.TrimSpace(c.Database.DBName) == "" {
		c.Database.DBName = "ontherecord"
	}
	if strings.TrimSpace(c.Database.PasswordEnv) == "" {
		c.Database.PasswordEnv = "DB_PASSWORD"
	}
	if strings.TrimSpace(c.Database.SSLMode) == "" {
		c.Database.SSLMode = "disable"
	}
	if c.Database.Driver == "postgres" {
		if c.Database.DSNEnv != "" && os.Getenv(c.Database.DSNEnv) != "" {
			c.Database.DSN = os.Getenv(c.Database.DSNEnv)
		} else if os.Getenv("DATABASE_URL") != "" {
			c.Database.DSN = os.Getenv("DATABASE_URL")
		} else if strings.TrimSpace(c.Database.Host) != "" {
			pw := os.Getenv(c.Database.PasswordEnv)
			u := &url.URL{
				Scheme: "postgres",
				User:   url.UserPassword(c.Database.User, pw),
				Host:   fmt.Sprintf("%s:%d", strings.TrimSpace(c.Database.Host), c.Database.Port),
				Path:   "/" + strings.TrimSpace(c.Database.DBName),
			}
			q := u.Query()
			q.Set("sslmode", c.Database.SSLMode)
			u.RawQuery = q.Encode()
			c.Database.DSN = u.String()
		}
	}

	if strings.TrimSpace(c.Worker.TokenEnv) == "" {
		c.Worker.TokenEnv = "WORKER_TOKEN"
	}
	c.Worker.Token = os.Getenv(c.Worker.TokenEnv)
	if strings.TrimSpace(c.Worker.DefaultLanguage) == "" {
		c.Worker.DefaultLanguage = "auto"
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
		c.Encoding.UserAgent = "Mozilla/5.0 (compatible; ontherecord/0.2)"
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

	if envURL := strings.TrimSpace(os.Getenv("EMBEDDING_API_URL")); envURL != "" && strings.TrimSpace(c.Embeddings.APIURL) == "" {
		c.Embeddings.APIURL = envURL
	}
	if envModel := strings.TrimSpace(os.Getenv("EMBEDDING_MODEL")); envModel != "" && strings.TrimSpace(c.Embeddings.Model) == "" {
		c.Embeddings.Model = envModel
	}
	if strings.TrimSpace(c.Embeddings.APIKeyEnv) == "" {
		c.Embeddings.APIKeyEnv = "EMBEDDING_API_KEY"
	}
	c.Embeddings.APIKey = os.Getenv(c.Embeddings.APIKeyEnv)
	if c.Embeddings.WindowSeconds <= 0 {
		c.Embeddings.WindowSeconds = 60
	}
	if c.Embeddings.StrideSeconds <= 0 {
		c.Embeddings.StrideSeconds = 45
	}
	if c.Embeddings.BatchSize <= 0 {
		c.Embeddings.BatchSize = 16
	}
	if c.Embeddings.PollInterval <= 0 {
		c.Embeddings.PollInterval = 15 * time.Second
	}

	if c.Speakers.AutoMatchThreshold <= 0 {
		c.Speakers.AutoMatchThreshold = 0.72
	}
	if c.Speakers.ShowBoost < 0 {
		c.Speakers.ShowBoost = 0
	} else if c.Speakers.ShowBoost == 0 {
		c.Speakers.ShowBoost = 0.04
	}
	if c.Speakers.AdjacentChunkBoost < 0 {
		c.Speakers.AdjacentChunkBoost = 0
	} else if c.Speakers.AdjacentChunkBoost == 0 {
		c.Speakers.AdjacentChunkBoost = 0.06
	}
	if c.Speakers.MinEnrollSpeechSec <= 0 {
		c.Speakers.MinEnrollSpeechSec = 2.0
	}
}

func (c *Config) Validate() error {
	loc, err := time.LoadLocation(c.Timezone)
	if err != nil {
		return fmt.Errorf("invalid timezone %q: %w", c.Timezone, err)
	}
	c.Location = loc

	if c.Database.Driver != "postgres" {
		return fmt.Errorf("unsupported database.driver %q (PostgreSQL is required; remove driver or set driver: postgres)", c.Database.Driver)
	}
	if strings.TrimSpace(c.Database.DSN) == "" {
		dsnHint := c.Database.DSNEnv
		if dsnHint == "" {
			dsnHint = "DATABASE_URL"
		}
		return fmt.Errorf("database.host or %s must be set for PostgreSQL", dsnHint)
	}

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

	if c.Embeddings.Enabled {
		if strings.TrimSpace(c.Embeddings.APIURL) == "" {
			return fmt.Errorf("embeddings.api_url is required when embeddings.enabled is true")
		}
		if u, err := url.Parse(strings.TrimSpace(c.Embeddings.APIURL)); err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
			return fmt.Errorf("embeddings.api_url %q must be a valid http:// or https:// URL", c.Embeddings.APIURL)
		}
		if strings.TrimSpace(c.Embeddings.Model) == "" {
			return fmt.Errorf("embeddings.model is required when embeddings.enabled is true")
		}
		if c.Embeddings.StrideSeconds > c.Embeddings.WindowSeconds {
			return fmt.Errorf("embeddings.stride_seconds (%d) must not exceed embeddings.window_seconds (%d)",
				c.Embeddings.StrideSeconds, c.Embeddings.WindowSeconds)
		}
		if c.Embeddings.BatchSize < 1 || c.Embeddings.BatchSize > 256 {
			return fmt.Errorf("embeddings.batch_size (%d) must be between 1 and 256", c.Embeddings.BatchSize)
		}
	}

	if len(c.Stations) > 0 {
		if err := ValidateStations(c.Stations); err != nil {
			return err
		}
	}
	return nil
}

// ValidateStations normalizes defaults and validates a slice of Stations (used for
// both YAML config loading and live Settings UI / API updates).
func ValidateStations(stations []Station) error {
	seenIDs := make(map[string]struct{}, len(stations))
	for i := range stations {
		st := &stations[i]
		st.ID = strings.TrimSpace(st.ID)
		if !idPattern.MatchString(st.ID) {
			return fmt.Errorf("stations[%d].id %q must match ^[a-z0-9][a-z0-9_-]*$", i, st.ID)
		}
		if _, dup := seenIDs[st.ID]; dup {
			return fmt.Errorf("duplicate station id %q", st.ID)
		}
		seenIDs[st.ID] = struct{}{}

		if strings.TrimSpace(st.Name) == "" {
			st.Name = st.ID
		}
		if strings.TrimSpace(st.StreamURL) == "" {
			return fmt.Errorf("station %q missing stream_url", st.ID)
		}
		if strings.TrimSpace(st.RecordingMode) == "" {
			st.RecordingMode = RecordingModeScheduled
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
		if st.TranscribePriority == 0 {
			st.TranscribePriority = 5
		}

		seenShows := make(map[string]struct{}, len(st.Shows))
		for j := range st.Shows {
			sh := &st.Shows[j]
			sh.ID = strings.TrimSpace(sh.ID)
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
