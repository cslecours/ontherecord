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

// ShowEpisode represents one contiguous broadcast airing of a show grouped from active chunks.
type ShowEpisode struct {
	StationID         string    `json:"station_id"`
	ShowID            string    `json:"show_id,omitempty"`
	ShowName          string    `json:"show_name,omitempty"`
	StartedAtUTC      time.Time `json:"started_at_utc"`
	EndedAtUTC        time.Time `json:"ended_at_utc"`
	DurationSec       float64   `json:"duration_sec"`
	SizeBytes         int64     `json:"size_bytes"`
	ChunkCount        int       `json:"chunk_count"`
	TranscribedChunks int       `json:"transcribed_chunks"`
	FirstChunkID      string    `json:"first_chunk_id,omitempty"`
}

// EpisodeFilter scopes ListShowEpisodes queries.
type EpisodeFilter struct {
	StationID    string
	FilterByShow bool
	ShowID       string
	ShowName     string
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
	ID                int64     `json:"id"`
	ChunkID           string    `json:"chunk_id"`
	StationID         string    `json:"station_id"`
	ShowID            string    `json:"show_id,omitempty"`
	ShowName          string    `json:"show_name,omitempty"`
	StartedAtUTC      time.Time `json:"started_at_utc"`
	EndedAtUTC        time.Time `json:"ended_at_utc"`
	Text              string    `json:"text"`
	AvgLogProb        float64   `json:"avg_logprob,omitempty"`
	SpeakerID         string    `json:"speaker_id,omitempty"`
	SpeakerName       string    `json:"speaker_name,omitempty"`
	SpeakerConfidence float64   `json:"speaker_confidence,omitempty"`
}

// SearchFilter scopes full-text & fuzzy transcript queries.
type SearchFilter struct {
	Query           string
	ExpandedQueries []string
	StationID       string
	ShowID          string
	SpeakerID       string
	FromUTC         *time.Time
	ToUTC           *time.Time
	Limit           int
	Offset          int
	BucketInterval  string // "hour" | "day" | "" (omit timeline buckets)
	Timezone        string // IANA timezone for timeline bucketing (defaults to UTC)
}

// ContextSegment holds a compact adjacent transcript segment (±1 context on search hits).
type ContextSegment struct {
	ID           int64     `json:"id"`
	StartedAtUTC time.Time `json:"started_at_utc"`
	EndedAtUTC   time.Time `json:"ended_at_utc"`
	Text         string    `json:"text"`
}

// SearchHit pairs a matched TranscriptSegment with a highlighted snippet, relevance score,
// and optional ±1 surrounding segments for conversational context.
type SearchHit struct {
	TranscriptSegment
	Headline    string          `json:"headline"`
	Rank        float64         `json:"rank"`
	MatchType   string          `json:"match_type,omitempty"` // "" | "keyword" | "semantic" | "both"
	Similarity  float64         `json:"similarity,omitempty"` // 0..1 cosine similarity when matched semantically
	PrevSegment *ContextSegment `json:"prev_segment,omitempty"`
	NextSegment *ContextSegment `json:"next_segment,omitempty"`
}

// SearchTimelineBucket aggregates match counts into an hourly or daily time bucket.
type SearchTimelineBucket struct {
	StartUTC time.Time `json:"start_utc"`
	EndUTC   time.Time `json:"end_utc"`
	Count    int       `json:"count"`
}

// SearchResult wraps paginated SearchHits with total match count and timeline distribution.
type SearchResult struct {
	Total   int                    `json:"total"`
	Hits    []SearchHit            `json:"hits"`
	Buckets []SearchTimelineBucket `json:"buckets,omitempty"`
}

// SavedClip represents a user-bookmarked broadcast range with notes, tags, and transcript excerpt.
type SavedClip struct {
	ID                string    `json:"id"`
	StationID         string    `json:"station_id"`
	StationName       string    `json:"station_name,omitempty"`
	ShowID            string    `json:"show_id,omitempty"`
	ShowName          string    `json:"show_name,omitempty"`
	StartedAtUTC      time.Time `json:"started_at_utc"`
	EndedAtUTC        time.Time `json:"ended_at_utc"`
	DurationSec       float64   `json:"duration_sec"`
	Title             string    `json:"title"`
	Notes             string    `json:"notes,omitempty"`
	Tags              []string  `json:"tags"`
	TranscriptExcerpt string    `json:"transcript_excerpt,omitempty"`
	CreatedAtUTC      time.Time `json:"created_at_utc"`
	UpdatedAtUTC      time.Time `json:"updated_at_utc"`
}

// ClipFilter scopes ListSavedClips queries.
type ClipFilter struct {
	Query     string
	StationID string
	Tag       string
	Limit     int
	Offset    int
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
	EmbedStatus           string     `json:"embed_status,omitempty"`
	EmbedError            string     `json:"embed_error,omitempty"`
	SpeakerStatus         string     `json:"speaker_status,omitempty"`
	SpeakerError          string     `json:"speaker_error,omitempty"`
}

// JobFilter scopes ListTranscriptionJobs queries.
type JobFilter struct {
	Status    string // processing | done | failed | pending | "" (recent activity)
	StationID string
	Limit     int
	Offset    int
}

// WorkerOnlineTTL is the window within which a non-stopped worker is considered online.
const WorkerOnlineTTL = 3 * time.Minute

// WorkerNode tracks live presence and runtime telemetry for a transcription worker.
type WorkerNode struct {
	WorkerID        string    `json:"worker_id"`
	Backend         string    `json:"backend,omitempty"`
	ModelID         string    `json:"model_id,omitempty"`
	Device          string    `json:"device,omitempty"`
	State           string    `json:"state"` // starting | idle | working | blackout | load_throttled | stopped
	StateDetail     string    `json:"state_detail,omitempty"`
	CurrentChunkID  string    `json:"current_chunk_id,omitempty"`
	HostLoad        float64   `json:"host_load"`
	DrainOnly       bool      `json:"drain_only"`
	ChunksCompleted int64     `json:"chunks_completed"`
	LastSpeedRT     float64   `json:"last_speed_rt"`
	StartedAtUTC    time.Time `json:"started_at_utc"`
	LastSeenAtUTC   time.Time `json:"last_seen_at_utc"`
	Online          bool      `json:"online"`
}

// SearchAlias maps a canonical entity/topic name to alternate spellings,
// phonetic Whisper variants, or acronyms for search expansion and NER canonicalization.
type SearchAlias struct {
	Canonical  string   `json:"canonical" yaml:"canonical"`
	EntityType string   `json:"entity_type,omitempty" yaml:"entity_type,omitempty"` // "" | PERSON | ORG
	Aliases    []string `json:"aliases" yaml:"aliases"`
}

// WatchlistRule defines a tracked keyword/alias, speaker voiceprint, and/or semantic concept
// rule that logs hits and optionally dispatches cooldown-deduplicated SMTPS email alerts.
type WatchlistRule struct {
	ID                string    `json:"id" yaml:"id"`
	Name              string    `json:"name" yaml:"name"`
	Terms             []string  `json:"terms" yaml:"terms,omitempty"`
	SpeakerIDs        []string  `json:"speaker_ids,omitempty" yaml:"speaker_ids,omitempty"`
	SemanticQuery     string    `json:"semantic_query,omitempty" yaml:"semantic_query,omitempty"`
	SemanticThreshold float64   `json:"semantic_threshold,omitempty" yaml:"semantic_threshold,omitempty"`
	SemanticModel     string    `json:"semantic_model,omitempty" yaml:"-"`
	SemanticEmbedding []float32 `json:"-" yaml:"-"`
	StationIDs        []string  `json:"station_ids,omitempty" yaml:"station_ids,omitempty"`
	Enabled           bool      `json:"enabled" yaml:"enabled"`
	EmailEnabled      bool      `json:"email_enabled" yaml:"email_enabled"`
	CooldownMinutes   int       `json:"cooldown_minutes" yaml:"cooldown_minutes"`
}

// WatchlistHit records one matched transcript segment or window for a WatchlistRule.
type WatchlistHit struct {
	ID           int64     `json:"id"`
	RuleID       string    `json:"rule_id"`
	RuleName     string    `json:"rule_name"`
	MatchKind    string    `json:"match_kind,omitempty"`  // "term" | "speaker" | "semantic"
	MatchScore   float64   `json:"match_score,omitempty"` // cosine similarity (semantic) or confidence (speaker)
	SpeakerID    string    `json:"speaker_id,omitempty"`
	MatchedTerm  string    `json:"matched_term"`
	ChunkID      string    `json:"chunk_id"`
	SegmentID    int64     `json:"segment_id,omitempty"`
	StationID    string    `json:"station_id"`
	ShowID       string    `json:"show_id,omitempty"`
	ShowName     string    `json:"show_name,omitempty"`
	StartedAtUTC time.Time `json:"started_at_utc"`
	EndedAtUTC   time.Time `json:"ended_at_utc"`
	Snippet      string    `json:"snippet"`
	Notified     bool      `json:"notified"`
	CreatedAtUTC time.Time `json:"created_at_utc"`
}

// WatchlistHitFilter scopes ListWatchlistHits queries.
type WatchlistHitFilter struct {
	RuleID    string
	StationID string
	MatchKind string
	FromUTC   *time.Time
	ToUTC     *time.Time
	Limit     int
	Offset    int
}

// TranscriptEntity records one extracted PERSON or ORG mention inside a transcript segment.
type TranscriptEntity struct {
	ID           int64     `json:"id"`
	ChunkID      string    `json:"chunk_id"`
	SegmentID    int64     `json:"segment_id,omitempty"`
	StationID    string    `json:"station_id"`
	ShowID       string    `json:"show_id,omitempty"`
	ShowName     string    `json:"show_name,omitempty"`
	StartedAtUTC time.Time `json:"started_at_utc"`
	EndedAtUTC   time.Time `json:"ended_at_utc"`
	EntityText   string    `json:"entity_text"`
	EntityNorm   string    `json:"entity_norm"`
	EntityType   string    `json:"entity_type"` // PERSON | ORG
	Source       string    `json:"source"`      // alias | glossary | heuristic | worker
	Snippet      string    `json:"snippet"`
}

// MentionFilter scopes ListMentionSummaries queries.
type MentionFilter struct {
	StationID  string
	EntityType string // "" | PERSON | ORG
	FromUTC    *time.Time
	ToUTC      *time.Time
	Limit      int
	Offset     int
}

// EntitySummary aggregates mention counts for one canonical entity over a time window.
type EntitySummary struct {
	EntityText         string    `json:"entity_text"`
	EntityNorm         string    `json:"entity_norm"`
	EntityType         string    `json:"entity_type"`
	MentionCount       int64     `json:"mention_count"`
	StationCount       int       `json:"station_count"`
	Stations           []string  `json:"stations"`
	Shows              []string  `json:"shows,omitempty"`
	FirstSeenUTC       time.Time `json:"first_seen_utc"`
	LastSeenUTC        time.Time `json:"last_seen_utc"`
	SampleSnippet      string    `json:"sample_snippet"`
	LinkedSpeakerID    string    `json:"linked_speaker_id,omitempty"`
	LinkedSpeakerLabel string    `json:"linked_speaker_label,omitempty"`
}

// OccurrenceFilter scopes ListEntityOccurrences queries.
type OccurrenceFilter struct {
	EntityNorm string
	EntityType string
	StationID  string
	FromUTC    *time.Time
	ToUTC      *time.Time
	Limit      int
	Offset     int
}

// TranscriptWindow represents a sliding passage (~60s) of transcript segments with a dense vector embedding.
type TranscriptWindow struct {
	ID             int64     `json:"id"`
	ChunkID        string    `json:"chunk_id"`
	StationID      string    `json:"station_id"`
	ShowID         string    `json:"show_id,omitempty"`
	ShowName       string    `json:"show_name,omitempty"`
	StartedAtUTC   time.Time `json:"started_at_utc"`
	EndedAtUTC     time.Time `json:"ended_at_utc"`
	FirstSegmentID int64     `json:"first_segment_id,omitempty"`
	LastSegmentID  int64     `json:"last_segment_id,omitempty"`
	Text           string    `json:"text"`
	EmbeddingModel string    `json:"embedding_model,omitempty"`
	EmbeddingDim   int       `json:"embedding_dim,omitempty"`
	Embedding      []float32 `json:"-"`
}

// EmbeddingStats reports pgvector readiness and backfill progress for the active embedding model.
type EmbeddingStats struct {
	VectorReady      bool   `json:"vector_ready"`
	Model            string `json:"model,omitempty"`
	EmbeddedChunks   int64  `json:"embedded_chunks"`
	PendingChunks    int64  `json:"pending_chunks"`
	ProcessingChunks int64  `json:"processing_chunks"`
	FailedChunks     int64  `json:"failed_chunks"`
	TotalWindows     int64  `json:"total_windows"`
}

// SemanticSearchFilter scopes pgvector cosine-similarity window searches.
type SemanticSearchFilter struct {
	Embedding     []float32
	Model         string
	StationID     string
	ShowID        string
	SpeakerID     string
	FromUTC       *time.Time
	ToUTC         *time.Time
	Limit         int
	MinSimilarity float64
}

// SemanticHit pairs a matched TranscriptWindow with its cosine similarity score (0..1)
// and optional dominant/filtered speaker attribution.
type SemanticHit struct {
	TranscriptWindow
	Similarity  float64 `json:"similarity"`
	SpeakerID   string  `json:"speaker_id,omitempty"`
	SpeakerName string  `json:"speaker_name,omitempty"`
}

// RelatedFilter scopes cross-station / cross-time related coverage lookups for a playback timestamp.
type RelatedFilter struct {
	StationID          string
	AtUTC              time.Time
	Model              string
	ExcludeSameStation bool
	ExcludeWithin      time.Duration // Exclude windows within ±ExcludeWithin on the same station (default 10m)
	Limit              int
	MinSimilarity      float64
}

// Speaker represents a voice-indexed speaker profile across recordings.
type Speaker struct {
	ID               string    `json:"id"`
	SeqNum           int64     `json:"seq_num"`
	DisplayName      string    `json:"display_name"`
	Label            string    `json:"label"` // DisplayName if set, otherwise "Speaker #<SeqNum>"
	Notes            string    `json:"notes,omitempty"`
	LinkedEntityNorm string    `json:"linked_entity_norm,omitempty"`
	Verified         bool      `json:"verified"`
	EmbeddingModel   string    `json:"embedding_model,omitempty"`
	EmbeddingDim     int       `json:"embedding_dim,omitempty"`
	SampleCount      int       `json:"sample_count"`
	TotalSpeechSec   float64   `json:"total_speech_sec"`
	ChunkCount       int       `json:"chunk_count,omitempty"`
	TopShows         []string  `json:"top_shows,omitempty"`
	Stations         []string  `json:"stations,omitempty"`
	FirstSeenAtUTC   time.Time `json:"first_seen_at_utc"`
	LastSeenAtUTC    time.Time `json:"last_seen_at_utc"`
}

// SpeakerShowStat summarizes a speaker's airtime on one station/show.
type SpeakerShowStat struct {
	StationID    string  `json:"station_id"`
	ShowID       string  `json:"show_id,omitempty"`
	ShowName     string  `json:"show_name"`
	SpeechSec    float64 `json:"speech_sec"`
	SegmentCount int     `json:"segment_count"`
}

// SpeakerMentionSummary aggregates on-air mentions linked to a voice-indexed speaker.
type SpeakerMentionSummary struct {
	EntityNorm     string             `json:"entity_norm,omitempty"`
	EntityText     string             `json:"entity_text,omitempty"`
	TotalMentions  int64              `json:"total_mentions"`
	Mentions30d    int64              `json:"mentions_30d"`
	RecentMentions []TranscriptEntity `json:"recent_mentions"`
}

// SimilarSpeaker pairs a candidate speaker with its cosine similarity to another speaker.
type SimilarSpeaker struct {
	Speaker    Speaker `json:"speaker"`
	Similarity float64 `json:"similarity"`
}

// SpeakerDuplicatePair pairs two distinct speakers whose voiceprint centroids exceed a similarity threshold.
type SpeakerDuplicatePair struct {
	SpeakerA   Speaker `json:"speaker_a"`
	SpeakerB   Speaker `json:"speaker_b"`
	Similarity float64 `json:"similarity"`
}

// ConsolidateSpeakersOptions configures dry-run preview or execution of batch speaker deduplication & pruning.
type ConsolidateSpeakersOptions struct {
	MinSimilarity       float64 `json:"min_similarity"`
	MergeDuplicates     *bool   `json:"merge_duplicates,omitempty"`
	PruneBelowSpeechSec float64 `json:"prune_below_speech_sec,omitempty"`
	DryRun              bool    `json:"dry_run"`
	MaxPreviewClusters  int     `json:"max_preview_clusters,omitempty"`
}

// ConsolidateClusterPreview summarizes one target speaker absorbing one or more unnamed duplicate profiles.
type ConsolidateClusterPreview struct {
	Target             Speaker  `json:"target"`
	MergedCount        int      `json:"merged_count"`
	MergedSpeechSec    float64  `json:"merged_speech_sec"`
	MinSimilarity      float64  `json:"min_similarity"`
	MaxSimilarity      float64  `json:"max_similarity"`
	SampleMergedLabels []string `json:"sample_merged_labels,omitempty"`
}

// ConsolidateSpeakersResult reports the impact of a dry-run preview or completed speaker consolidation.
type ConsolidateSpeakersResult struct {
	DryRun              bool                        `json:"dry_run"`
	MinSimilarity       float64                     `json:"min_similarity"`
	MergeDuplicates     bool                        `json:"merge_duplicates"`
	PruneBelowSpeechSec float64                     `json:"prune_below_speech_sec,omitempty"`
	TotalSpeakersBefore int                         `json:"total_speakers_before"`
	TotalSpeakersAfter  int                         `json:"total_speakers_after"`
	ClustersMerged      int                         `json:"clusters_merged"`
	SpeakersMerged      int                         `json:"speakers_merged"`
	SpeakersPruned      int                         `json:"speakers_pruned"`
	SegmentsReassigned  int64                       `json:"segments_reassigned,omitempty"`
	DurationMs          int64                       `json:"duration_ms"`
	PreviewClusters     []ConsolidateClusterPreview `json:"preview_clusters"`
}

// SpeakerDetail enriches a Speaker with similar merge candidates, recent sample segments,
// show airtime breakdown, and linked on-air mentions.
type SpeakerDetail struct {
	Speaker        Speaker                `json:"speaker"`
	Similar        []SimilarSpeaker       `json:"similar"`
	RecentSegments []TranscriptSegment    `json:"recent_segments"`
	ShowBreakdown  []SpeakerShowStat      `json:"show_breakdown"`
	Mentions       *SpeakerMentionSummary `json:"mentions,omitempty"`
}

// SpeakerFilter scopes ListSpeakers queries.
type SpeakerFilter struct {
	Query        string
	Named        string // "" | "all" | "named" | "unnamed"
	StationID    string
	ShowID       string
	MinSpeechSec float64
	Sort         string // "recent" | "speech" | "name"
	Limit        int
	Offset       int
}

// SpeakerStats summarizes voice-indexed speaker coverage and diarizer queue progress.
type SpeakerStats struct {
	VectorReady     bool  `json:"vector_ready"`
	TotalSpeakers   int64 `json:"total_speakers"`
	NamedSpeakers   int64 `json:"named_speakers"`
	UnnamedSpeakers int64 `json:"unnamed_speakers"`
	DiarizedChunks  int64 `json:"diarized_chunks"`
	PendingChunks   int64 `json:"pending_chunks"`
	EligibleChunks  int64 `json:"eligible_chunks"` // done chunks with speaker_status='none' available for backfill
	FailedChunks    int64 `json:"failed_chunks"`
}

// LocalSpeakerInput is one local diarized speaker cluster + L2-normalized voiceprint submitted by services/diarizer.
type LocalSpeakerInput struct {
	LocalID   string    `json:"local_id"`
	SpeechSec float64   `json:"speech_sec"`
	Embedding []float32 `json:"embedding"`
}

// SegmentSpeakerAssignment maps a transcript segment ID to a local speaker label from the diarizer.
type SegmentSpeakerAssignment struct {
	SegmentID    int64  `json:"segment_id"`
	LocalSpeaker string `json:"local_speaker"`
}

// SpeakerJobSegment is a lightweight segment range sent to services/diarizer on claim.
type SpeakerJobSegment struct {
	ID       int64   `json:"id"`
	StartSec float64 `json:"start_sec"`
	EndSec   float64 `json:"end_sec"`
}

// ClaimedSpeakerJob is returned by POST /api/worker/speakers/claim.
type ClaimedSpeakerJob struct {
	Chunk    AudioChunk          `json:"chunk"`
	Segments []SpeakerJobSegment `json:"segments"`
}

// FormatSpeakerLabel returns DisplayName if non-empty, else "Speaker #<seqNum>".
func FormatSpeakerLabel(displayName string, seqNum int64) string {
	if s := displayName; s != "" {
		return s
	}
	if seqNum > 0 {
		return "Speaker #" + formatInt64(seqNum)
	}
	return "Speaker"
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
	ListShowEpisodes(ctx context.Context, filter EpisodeFilter, loc *time.Location) ([]ShowEpisode, error)
	ListChunkPreviewTexts(ctx context.Context, chunkIDs []string, maxChars int) (map[string]string, error)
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
	ListChunkTranscriptSegments(ctx context.Context, chunkID string) ([]TranscriptSegment, error)
	ListTranscribedChunks(ctx context.Context, fromUTC *time.Time, limit int) ([]AudioChunk, error)
	SearchTranscripts(ctx context.Context, filter SearchFilter) ([]SearchHit, error)
	SearchTranscriptsRich(ctx context.Context, filter SearchFilter) (SearchResult, error)

	// Saved Clips / Quote Library
	CreateSavedClip(ctx context.Context, clip SavedClip) (SavedClip, error)
	GetSavedClip(ctx context.Context, id string) (SavedClip, error)
	ListSavedClips(ctx context.Context, filter ClipFilter) ([]SavedClip, error)
	UpdateSavedClip(ctx context.Context, id, title, notes string, tags []string, transcriptExcerpt *string) (SavedClip, error)
	DeleteSavedClip(ctx context.Context, id string) error

	// Milestone 3A: Search Aliases, Watchlist Alerts & Entity Mentions
	ListSearchAliases(ctx context.Context) ([]SearchAlias, error)
	ReplaceSearchAliases(ctx context.Context, aliases []SearchAlias) error
	ListWatchlistRules(ctx context.Context) ([]WatchlistRule, error)
	ReplaceWatchlistRules(ctx context.Context, rules []WatchlistRule) error
	UpdateWatchlistRuleEmbedding(ctx context.Context, ruleID, model string, embedding []float32) error
	ReplaceChunkEntities(ctx context.Context, chunkID string, entities []TranscriptEntity) error
	ListMentionSummaries(ctx context.Context, filter MentionFilter) ([]EntitySummary, error)
	ListEntityOccurrences(ctx context.Context, filter OccurrenceFilter) ([]TranscriptEntity, error)
	CountTranscriptEntities(ctx context.Context) (int64, error)
	ReplaceChunkWatchlistHits(ctx context.Context, chunkID string, hits []WatchlistHit) error
	ReplaceChunkWatchlistHitsByKind(ctx context.Context, chunkID, matchKind string, hits []WatchlistHit) error
	ListWatchlistHits(ctx context.Context, filter WatchlistHitFilter) ([]WatchlistHit, error)

	// Worker fleet presence
	UpsertWorkerPresence(ctx context.Context, w WorkerNode, completedDelta int64) error
	ListWorkers(ctx context.Context) ([]WorkerNode, error)

	// Semantic embeddings & related coverage (pgvector)
	HasVectorSupport(ctx context.Context) bool
	ReplaceChunkWindows(ctx context.Context, chunkID string, windows []TranscriptWindow) error
	ListChunksNeedingEmbeddings(ctx context.Context, model string, limit int) ([]AudioChunk, error)
	ClaimNextEmbedJob(ctx context.Context, workerID, model string, lease time.Duration) (*AudioChunk, error)
	CompleteEmbedJob(ctx context.Context, chunkID, workerID, model string, windows []TranscriptWindow) error
	FailEmbedJob(ctx context.Context, chunkID, workerID, errMsg string, retryable bool) error
	RetryEmbedJob(ctx context.Context, chunkID string) error
	RetryFailedEmbedJobs(ctx context.Context) (int64, error)
	EmbeddingStats(ctx context.Context, model string) (EmbeddingStats, error)
	SearchSemanticWindows(ctx context.Context, filter SemanticSearchFilter) ([]SemanticHit, error)
	FindRelatedWindows(ctx context.Context, filter RelatedFilter) ([]SemanticHit, error)
	ListEmbeddedWindows(ctx context.Context, model string, fromUTC, toUTC time.Time, stationID string, limit int) ([]TranscriptWindow, error)
	ListEntitiesInRange(ctx context.Context, fromUTC, toUTC time.Time, stationID string, limit int) ([]TranscriptEntity, error)

	// Voice-indexed speakers & diarizer queue
	MarkChunkSpeakerPending(ctx context.Context, chunkID string) error
	QueueSpeakerBackfill(ctx context.Context, stationID string) (int64, error)
	ClaimNextSpeakerJob(ctx context.Context, workerID string, lease time.Duration) (*ClaimedSpeakerJob, error)
	SaveChunkSpeakers(ctx context.Context, chunkID, workerID, model string, speakers []LocalSpeakerInput, assignments []SegmentSpeakerAssignment, cfg config.SpeakersConfig) (int, error)
	FailSpeakerJob(ctx context.Context, chunkID, workerID, errMsg string, retryable bool) error
	ListSpeakers(ctx context.Context, filter SpeakerFilter) ([]Speaker, int, error)
	ListSpeakerDuplicates(ctx context.Context, minSimilarity float64, limit int) ([]SpeakerDuplicatePair, error)
	ConsolidateSpeakers(ctx context.Context, opts ConsolidateSpeakersOptions) (ConsolidateSpeakersResult, error)
	GetSpeaker(ctx context.Context, id string) (SpeakerDetail, error)
	UpdateSpeaker(ctx context.Context, id, displayName, notes string, verified *bool, linkedEntityNorm *string) (Speaker, error)
	MergeSpeakers(ctx context.Context, sourceID, targetID string) (Speaker, error)
	DeleteSpeaker(ctx context.Context, id string) error
	DeleteSpeakers(ctx context.Context, ids []string) (int64, error)
	ReassignSegmentsSpeaker(ctx context.Context, segmentIDs []int64, speakerID string) ([]string, error)
	SpeakerStats(ctx context.Context) (SpeakerStats, error)
}

// StationChangeWatcher is optionally implemented by stores that support push
// notifications when app_stations is updated (e.g. PostgreSQL LISTEN/NOTIFY).
type StationChangeWatcher interface {
	WatchStationChanges(ctx context.Context, onChange func()) error
}
