package store

import (
	"context"
	"time"

	"github.com/cslecours/ontherecord/internal/config"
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
	TotalBytes     int64          `json:"total_bytes"`
	ActiveChunks   int64          `json:"active_chunks"`
	DeletedChunks  int64          `json:"deleted_chunks"`
	OldestChunkUTC *time.Time     `json:"oldest_chunk_utc,omitempty"`
	NewestChunkUTC *time.Time     `json:"newest_chunk_utc,omitempty"`
	BytesLast24h   int64          `json:"bytes_last_24h"`
	ByStation      []StationUsage `json:"by_station"`
}

// TranscriptSegment represents one timestamped spoken utterance inside an audio chunk.
type TranscriptSegment struct {
	ID           int64     `json:"id"`
	ChunkID      string    `json:"chunk_id"`
	StationID    string    `json:"station_id"`
	ShowID       string    `json:"show_id,omitempty"`
	ShowName     string    `json:"show_name,omitempty"`
	StartedAtUTC time.Time `json:"started_at_utc"`
	EndedAtUTC   time.Time `json:"ended_at_utc"`
	Text         string    `json:"text"`
	AvgLogProb   float64   `json:"avg_logprob,omitempty"`
}

// SearchFilter scopes full-text & fuzzy transcript queries.
type SearchFilter struct {
	Query     string
	StationID string
	ShowID    string
	FromUTC   *time.Time
	ToUTC     *time.Time
	Limit     int
	Offset    int
}

// SearchHit pairs a matched TranscriptSegment with a highlighted snippet and relevance score.
type SearchHit struct {
	TranscriptSegment
	Headline string  `json:"headline"`
	Rank     float64 `json:"rank"`
}

// ClaimedJob is handed to a transcription worker when claiming the next pending chunk.
type ClaimedJob struct {
	Chunk     AudioChunk  `json:"chunk"`
	PrevChunk *AudioChunk `json:"prev_chunk,omitempty"`
	Glossary  []string    `json:"glossary,omitempty"`
	Language  string      `json:"language"`
}

// TranscriptionStats reports queue counts, throughput, and ETA for observability.
type TranscriptionStats struct {
	Pending         int64   `json:"pending"`
	Processing      int64   `json:"processing"`
	Done            int64   `json:"done"`
	Failed          int64   `json:"failed"`
	Segments        int64   `json:"segments"`
	PendingAudioSec float64 `json:"pending_audio_sec"`
	DoneAudioSec    float64 `json:"done_audio_sec"`
	AvgSpeedRT      float64 `json:"avg_speed_rt"`
	ETASec          float64 `json:"eta_sec"`
	ChunksLastHour  int64   `json:"chunks_last_hour"`
}

// StationTranscriptionStats reports per-station transcription progress.
type StationTranscriptionStats struct {
	StationID       string  `json:"station_id"`
	Pending         int64   `json:"pending"`
	Processing      int64   `json:"processing"`
	Done            int64   `json:"done"`
	Failed          int64   `json:"failed"`
	PendingAudioSec float64 `json:"pending_audio_sec"`
	DoneAudioSec    float64 `json:"done_audio_sec"`
	Segments        int64   `json:"segments"`
}

// TranscriptionJob exposes per-chunk transcription telemetry for the Jobs UI.
type TranscriptionJob struct {
	ID                    string     `json:"id"`
	StationID             string     `json:"station_id"`
	ShowID                string     `json:"show_id,omitempty"`
	ShowName              string     `json:"show_name,omitempty"`
	StartedAtUTC          time.Time  `json:"started_at_utc"`
	EndedAtUTC            time.Time  `json:"ended_at_utc"`
	DurationSec           float64    `json:"duration_sec"`
	TranscriptStatus      string     `json:"transcript_status"`
	ClaimedBy             string     `json:"claimed_by,omitempty"`
	ClaimedAtUTC          *time.Time `json:"claimed_at_utc,omitempty"`
	LeaseExpiresAtUTC     *time.Time `json:"lease_expires_at_utc,omitempty"`
	TranscribedAtUTC      *time.Time `json:"transcribed_at_utc,omitempty"`
	TranscribeDurationSec float64    `json:"transcribe_duration_sec"`
	SpeedRT               float64    `json:"speed_rt"`
	SegmentsCount         int        `json:"segments_count"`
	Attempts              int        `json:"attempts"`
	ProgressPct           float64    `json:"progress_pct"`
	Stage                 string     `json:"stage,omitempty"`
	Error                 string     `json:"error,omitempty"`
}

// JobFilter scopes ListTranscriptionJobs queries.
type JobFilter struct {
	Status    string // processing | done | failed | pending | "" (recent activity)
	StationID string
	Limit     int
	Offset    int
}

// Store defines the metadata, settings, transcription queue, and search persistence interface.
type Store interface {
	Ping(ctx context.Context) error
	Close() error

	// Chunks & Storage
	InsertChunk(ctx context.Context, chunk AudioChunk) error
	GetChunk(ctx context.Context, id string) (AudioChunk, error)
	ListChunks(ctx context.Context, filter ChunkFilter) ([]AudioChunk, error)
	ListChunksOverlapping(ctx context.Context, stationID string, startUTC, endUTC time.Time) ([]AudioChunk, error)
	ListAvailableDates(ctx context.Context, stationID string, loc *time.Location) ([]string, error)
	OldestActiveChunks(ctx context.Context, limit int) ([]AudioChunk, error)
	MarkChunkDeleted(ctx context.Context, id string, deletedAt time.Time) error
	StorageStats(ctx context.Context) (StorageStats, error)

	// Station runtime telemetry & alerts
	UpsertStationState(ctx context.Context, st StationState) error
	ListStationStates(ctx context.Context) ([]StationState, error)
	GetAlertState(ctx context.Context, alertKey string) (AlertState, bool, error)
	UpsertAlertState(ctx context.Context, state AlertState) error

	// DB-backed Stations & Whisper Glossary (Option 1B)
	ListStations(ctx context.Context) ([]config.Station, error)
	ReplaceStations(ctx context.Context, stations []config.Station) error
	ListGlossary(ctx context.Context) ([]string, error)
	ReplaceGlossary(ctx context.Context, terms []string) error

	// Transcription queue, observability & search
	ClaimNextTranscriptionJob(ctx context.Context, workerID string, lease time.Duration, defaultLang string) (*ClaimedJob, error)
	HeartbeatTranscriptionJob(ctx context.Context, chunkID, workerID string, extend time.Duration, progressPct float64, stage string) error
	SaveTranscript(ctx context.Context, chunkID, workerID string, wallSec float64, segments []TranscriptSegment) error
	FailTranscriptionJob(ctx context.Context, chunkID, workerID, errMsg string, retryable bool) error
	TranscriptionStats(ctx context.Context) (TranscriptionStats, error)
	ListStationTranscriptionStats(ctx context.Context) ([]StationTranscriptionStats, error)
	ListTranscriptionJobs(ctx context.Context, filter JobFilter) ([]TranscriptionJob, error)
	RetryTranscriptionJob(ctx context.Context, chunkID string) error
	RetryFailedTranscriptionJobs(ctx context.Context) (int64, error)
	ListTranscriptSegments(ctx context.Context, stationID string, startUTC, endUTC time.Time) ([]TranscriptSegment, error)
	SearchTranscripts(ctx context.Context, filter SearchFilter) ([]SearchHit, error)
}

// StationChangeWatcher is optionally implemented by stores that support push
// notifications when app_stations is updated (e.g. PostgreSQL LISTEN/NOTIFY).
type StationChangeWatcher interface {
	WatchStationChanges(ctx context.Context, onChange func()) error
}
