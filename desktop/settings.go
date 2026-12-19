package main

import (
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"time"

	"gopkg.in/yaml.v3"
)

const (
	ModeLocal  = "local"
	ModeRemote = "remote"

	DefaultListenPort   = 18080
	DefaultPostgresPort = 15432
	DefaultQuotaGB      = 100
)

// AppDirs holds all OS-appropriate directories used by the desktop wrapper.
type AppDirs struct {
	Base       string
	Audio      string
	Staging    string
	PGData     string
	PGSocket   string
	Logs       string
	DesktopCfg string
	ServerCfg  string
}

// ResolveAppDirs returns the application data layout under the OS user config/data root.
// Set ONTHERECORD_DESKTOP_HOME to override the base directory (useful for testing/dev).
func ResolveAppDirs() (AppDirs, error) {
	base := strings.TrimSpace(os.Getenv("ONTHERECORD_DESKTOP_HOME"))
	if base == "" {
		root, err := os.UserConfigDir()
		if err != nil {
			return AppDirs{}, fmt.Errorf("resolve user config dir: %w", err)
		}
		base = filepath.Join(root, "ontherecord")
	}
	return NewAppDirs(base), nil
}

// NewAppDirs builds an AppDirs layout rooted at base.
func NewAppDirs(base string) AppDirs {
	audio := filepath.Join(base, "audio")
	return AppDirs{
		Base:       base,
		Audio:      audio,
		Staging:    filepath.Join(audio, ".tmp"),
		PGData:     filepath.Join(base, "pgdata"),
		PGSocket:   filepath.Join(base, "run"),
		Logs:       filepath.Join(base, "logs"),
		DesktopCfg: filepath.Join(base, "desktop.yaml"),
		ServerCfg:  filepath.Join(base, "config.yaml"),
	}
}

// Ensure creates the directory structure if it does not already exist.
func (d AppDirs) Ensure() error {
	for _, dir := range []string{d.Base, d.Audio, d.Staging, d.PGSocket, d.Logs} {
		if err := os.MkdirAll(dir, 0o755); err != nil {
			return fmt.Errorf("create dir %s: %w", dir, err)
		}
	}
	return nil
}

// DesktopSettings persists launcher preferences in <AppData>/desktop.yaml.
type DesktopSettings struct {
	Mode           string  `yaml:"mode" json:"mode"`
	RemoteURL      string  `yaml:"remote_url,omitempty" json:"remote_url"`
	ListenPort     int     `yaml:"listen_port" json:"listen_port"`
	PostgresPort   int     `yaml:"postgres_port" json:"postgres_port"`
	DatabaseDSN    string  `yaml:"database_dsn,omitempty" json:"database_dsn"`
	Timezone       string  `yaml:"timezone" json:"timezone"`
	StorageQuotaGB float64 `yaml:"storage_quota_gb" json:"storage_quota_gb"`
	WorkerToken    string  `yaml:"worker_token" json:"worker_token"`
}

func defaultDesktopSettings() DesktopSettings {
	return DesktopSettings{
		Mode:           ModeLocal,
		ListenPort:     DefaultListenPort,
		PostgresPort:   DefaultPostgresPort,
		Timezone:       detectLocalTimezone(),
		StorageQuotaGB: DefaultQuotaGB,
		WorkerToken:    randomHexToken(24),
	}
}

func detectLocalTimezone() string {
	if tz := strings.TrimSpace(os.Getenv("TZ")); tz != "" {
		if _, err := time.LoadLocation(tz); err == nil {
			return tz
		}
	}
	if target, err := os.Readlink("/etc/localtime"); err == nil {
		if _, after, ok := strings.Cut(target, "zoneinfo/"); ok {
			if _, err := time.LoadLocation(after); err == nil {
				return after
			}
		}
	}
	return "UTC"
}

func randomHexToken(numBytes int) string {
	buf := make([]byte, numBytes)
	if _, err := rand.Read(buf); err != nil {
		return "desktop-worker-token"
	}
	return hex.EncodeToString(buf)
}

// LoadDesktopSettings loads desktop.yaml or returns sensible defaults if absent.
func LoadDesktopSettings(path string) (DesktopSettings, bool, error) {
	data, err := os.ReadFile(path)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return defaultDesktopSettings(), false, nil
		}
		return DesktopSettings{}, false, err
	}
	cfg := defaultDesktopSettings()
	if err := yaml.Unmarshal(data, &cfg); err != nil {
		return DesktopSettings{}, false, fmt.Errorf("parse %s: %w", path, err)
	}
	cfg.normalize()
	return cfg, true, nil
}

// SaveDesktopSettings atomically persists desktop.yaml.
func SaveDesktopSettings(path string, cfg DesktopSettings) error {
	cfg.normalize()
	if err := cfg.Validate(); err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return err
	}
	out, err := yaml.Marshal(&cfg)
	if err != nil {
		return err
	}
	tmp := path + ".tmp"
	if err := os.WriteFile(tmp, out, 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, path)
}

func (s *DesktopSettings) normalize() {
	s.Mode = strings.ToLower(strings.TrimSpace(s.Mode))
	if s.Mode != ModeLocal && s.Mode != ModeRemote {
		s.Mode = ModeLocal
	}
	s.RemoteURL = strings.TrimRight(strings.TrimSpace(s.RemoteURL), "/")
	s.DatabaseDSN = strings.TrimSpace(s.DatabaseDSN)
	if s.ListenPort <= 0 || s.ListenPort > 65535 {
		s.ListenPort = DefaultListenPort
	}
	if s.PostgresPort <= 0 || s.PostgresPort > 65535 {
		s.PostgresPort = DefaultPostgresPort
	}
	if strings.TrimSpace(s.Timezone) == "" {
		s.Timezone = detectLocalTimezone()
	}
	if s.StorageQuotaGB < 5 {
		s.StorageQuotaGB = DefaultQuotaGB
	}
	if strings.TrimSpace(s.WorkerToken) == "" {
		s.WorkerToken = randomHexToken(24)
	}
}

func (s DesktopSettings) Validate() error {
	if s.Mode == ModeRemote {
		u, err := url.Parse(s.RemoteURL)
		if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
			return fmt.Errorf("remote URL must be a valid http:// or https:// URL")
		}
	}
	if _, err := time.LoadLocation(s.Timezone); err != nil {
		return fmt.Errorf("invalid timezone %q: %w", s.Timezone, err)
	}
	return nil
}
