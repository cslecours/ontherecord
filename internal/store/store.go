package store

import (
	"context"
	"time"
)

// AudioChunk represents one finalized recorded segment.
type AudioChunk struct {
	ID               string     `json:"id"`
	StationID        string     `json:"station_id"`
	ShowID           string     `json:"show_id,omitempty"`
	ShowName         string     `json:"show_name,omitempty"`
	ObjectKey        string     `json:"object_key"`
	StorageBackend   string     `json:"storage_backend"`
	StartedAtUTC     time.Time  `json:"started_at_utc"`
	EndedAtUTC       time.Time  `json:"ended_at_utc"`
	DurationSec      float64    `json:"duration_sec"`
	SizeBytes        int64      `json:"size_bytes"`
	SHA256           string     `json:"sha256"`
	IsPartial        bool       `json:"is_partial"`
	TranscriptStatus string     `json:"transcript_status"`
	DeletedAtUTC     *time.Time `json:"deleted_at_utc,omitempty"`
}

// ChunkFilter scopes ListChunks queries.
type ChunkFilter struct {
	StationID      string
	ShowID         string
	FromUTC        *time.Time
	ToUTC          *time.Time
	IncludeDeleted bool
	Limit          int
	Offset         int
}

// StationState holds live operational telemetry for a station.
type StationState struct {
	StationID         string     `json:"station_id"`
	Status            string     `json:"status"` // recording | idle_off_schedule | reconnecting | error
	CurrentShowName   string     `json:"current_show_name,omitempty"`
	LastChunkAtUTC    *time.Time `json:"last_chunk_at_utc,omitempty"`
	DowntimeStartedAt *time.Time `json:"downtime_started_at_utc,omitempty"`
	ReconnectCount    int64      `json:"reconnect_count"`
	LastError         string     `json:"last_error,omitempty"`
	UpdatedAtUTC      time.Time  `json:"updated_at_utc"`
}

// AlertState tracks deduplicated notification state across restarts.
type AlertState struct {
	AlertKey        string
	Active          bool
	TriggeredAtUTC  *time.Time
	LastNotifiedUTC *time.Time
	ResolvedAtUTC   *time.Time
}

// StationUsage aggregates active disk consumption per station.
type StationUsage struct {
	StationID  string `json:"station_id"`
	ChunkCount int64  `json:"chunk_count"`
	TotalBytes int64  `json:"total_bytes"`
}

// StorageStats summarizes active storage across all stations.
type StorageStats struct {
	TotalBytes      int64          `json:"total_bytes"`
	ActiveChunks    int64          `json:"active_chunks"`
	DeletedChunks   int64          `json:"deleted_chunks"`
	OldestChunkUTC  *time.Time     `json:"oldest_chunk_utc,omitempty"`
	NewestChunkUTC  *time.Time     `json:"newest_chunk_utc,omitempty"`
	BytesLast24h    int64          `json:"bytes_last_24h"`
	ByStation       []StationUsage `json:"by_station"`
}

// Store defines the metadata persistence interface (SQLite in M1, portable to Postgres in M2).
type Store interface {
	Ping(ctx context.Context) error
	Close() error

	InsertChunk(ctx context.Context, chunk AudioChunk) error
	GetChunk(ctx context.Context, id string) (AudioChunk, error)
	ListChunks(ctx context.Context, filter ChunkFilter) ([]AudioChunk, error)
	ListChunksOverlapping(ctx context.Context, stationID string, startUTC, endUTC time.Time) ([]AudioChunk, error)
	ListAvailableDates(ctx context.Context, stationID string, loc *time.Location) ([]string, error)
	OldestActiveChunks(ctx context.Context, limit int) ([]AudioChunk, error)
	MarkChunkDeleted(ctx context.Context, id string, deletedAt time.Time) error
	StorageStats(ctx context.Context) (StorageStats, error)

	UpsertStationState(ctx context.Context, st StationState) error
	ListStationStates(ctx context.Context) ([]StationState, error)

	GetAlertState(ctx context.Context, alertKey string) (AlertState, bool, error)
	UpsertAlertState(ctx context.Context, state AlertState) error
}
