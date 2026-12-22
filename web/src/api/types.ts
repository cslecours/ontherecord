export interface StationState {
  station_id: string;
  status: string;
  current_show_name?: string;
  last_chunk_at_utc?: string;
  downtime_started_at_utc?: string;
  reconnect_count: number;
  last_error?: string;
  updated_at_utc: string;
}

export interface StationUsage {
  station_id: string;
  chunk_count: number;
  total_bytes: number;
}

export interface StationShowRef {
  id: string;
  name: string;
}

export interface StationView {
  ID: string;
  Name: string;
  RecordingMode: string;
  BitrateKbps: number;
  Channels: number;
  State: StationState;
  Usage: StationUsage;
  Shows?: StationShowRef[];
}

export interface StorageStats {
  total_bytes: number;
  active_chunks: number;
  deleted_chunks: number;
  oldest_chunk_utc?: string;
  newest_chunk_utc?: string;
  bytes_last_24h: number;
  by_station?: StationUsage[];
}

export interface TranscriptionStats {
  pending: number;
  processing: number;
  done: number;
  failed: number;
  segments: number;
  pending_audio_sec?: number;
  done_audio_sec?: number;
  avg_speed_rt?: number;
  eta_sec?: number;
  chunks_last_hour?: number;
}

export interface JobStationSummary {
  id: string;
  name: string;
  transcribe: boolean;
  priority: number;
  pending: number;
  processing: number;
  done: number;
  failed: number;
  pending_audio_sec: number;
  done_audio_sec: number;
  segments: number;
}

export interface TranscriptionJob {
  id: string;
  station_id: string;
  show_id?: string;
  show_name?: string;
  started_at_utc: string;
  ended_at_utc: string;
  duration_sec: number;
  transcript_status: string;
  claimed_by?: string;
  claimed_at_utc?: string;
  lease_expires_at_utc?: string;
  transcribed_at_utc?: string;
  transcribe_duration_sec: number;
  speed_rt: number;
  segments_count: number;
  attempts: number;
  progress_pct: number;
  stage?: string;
  error?: string;
  embed_status?: string;
  embed_error?: string;
  speaker_status?: string;
  speaker_error?: string;
}

export interface WorkerNode {
  worker_id: string;
  backend?: string;
  model_id?: string;
  device?: string;
  state: string;
  state_detail?: string;
  current_chunk_id?: string;
  host_load: number;
  drain_only: boolean;
  chunks_completed: number;
  last_speed_rt: number;
  started_at_utc: string;
  last_seen_at_utc: string;
  online: boolean;
}

export interface JobsResponse {
  timezone: string;
  now_utc: string;
  summary: TranscriptionStats;
  embeddings?: EmbeddingStatus;
  speakers?: SpeakerStatsResponse;
  workers: WorkerNode[];
  active: TranscriptionJob[];
  by_station: JobStationSummary[];
  jobs: TranscriptionJob[];
}

export interface StatusResponse {
  Timezone: string;
  NowLocal: string;
  Stats: StorageStats;
  Transcription?: TranscriptionStats;
  Embeddings?: EmbeddingStatus;
  Speakers?: SpeakerStatsResponse;
  WorkersOnline?: number;
  WorkersTotal?: number;
  QuotaBytes: number;
  SoftCapBytes: number;
  UsagePct: number;
  EstDaysLeft: string;
  Stations: StationView[];
}

export interface TimelineChunk {
  id: string;
  show_id?: string;
  show_name?: string;
  started_at_utc: string;
  ended_at_utc: string;
  duration_sec: number;
  size_bytes: number;
  is_partial: boolean;
  audio_url: string;
}

export interface ShowBlock {
  show_id?: string;
  show_name: string;
  started_at_utc: string;
  ended_at_utc: string;
}

export interface TimelineResponse {
  timezone: string;
  date: string;
  day_start_utc: string;
  day_end_utc: string;
  station: {
    id: string;
    name: string;
    recording_mode: string;
  };
  available_dates: string[];
  chunks: TimelineChunk[];
  show_blocks: ShowBlock[];
}

export interface AudioChunkRow {
  id: string;
  station_id: string;
  show_id?: string;
  show_name?: string;
  object_key: string;
  started_at_utc: string;
  ended_at_utc: string;
  duration_sec: number;
  size_bytes: number;
  is_partial: boolean;
  transcript_status?: string;
}

export interface TranscriptSegment {
  id: number;
  chunk_id: string;
  station_id: string;
  show_id?: string;
  show_name?: string;
  started_at_utc: string;
  ended_at_utc: string;
  text: string;
  avg_logprob?: number;
  speaker_id?: string;
  speaker_name?: string;
  speaker_confidence?: number;
}

export interface Speaker {
  id: string;
  seq_num: number;
  display_name: string;
  label: string;
  notes?: string;
  linked_entity_norm?: string;
  verified: boolean;
  embedding_model?: string;
  embedding_dim?: number;
  sample_count: number;
  total_speech_sec: number;
  chunk_count?: number;
  top_shows?: string[];
  stations?: string[];
  first_seen_at_utc: string;
  last_seen_at_utc: string;
}

export interface SpeakerShowStat {
  station_id: string;
  show_id?: string;
  show_name: string;
  speech_sec: number;
  segment_count: number;
}

export interface SpeakerMentionSummary {
  entity_norm?: string;
  entity_text?: string;
  total_mentions: number;
  mentions_30d: number;
  recent_mentions: TranscriptEntity[];
}

export interface SimilarSpeaker {
  speaker: Speaker;
  similarity: number;
}

export interface SpeakerDuplicatePair {
  speaker_a: Speaker;
  speaker_b: Speaker;
  similarity: number;
}

export interface SpeakerDuplicatesResponse {
  count: number;
  pairs: SpeakerDuplicatePair[];
}

export interface ConsolidateSpeakersRequest {
  min_similarity?: number;
  merge_duplicates?: boolean;
  prune_below_speech_sec?: number;
  dry_run: boolean;
  max_preview_clusters?: number;
}

export interface ConsolidateClusterPreview {
  target: Speaker;
  merged_count: number;
  merged_speech_sec: number;
  min_similarity: number;
  max_similarity: number;
  sample_merged_labels?: string[];
}

export interface ConsolidateSpeakersResponse {
  dry_run: boolean;
  min_similarity: number;
  merge_duplicates: boolean;
  prune_below_speech_sec?: number;
  total_speakers_before: number;
  total_speakers_after: number;
  clusters_merged: number;
  speakers_merged: number;
  speakers_pruned: number;
  segments_reassigned?: number;
  duration_ms: number;
  preview_clusters: ConsolidateClusterPreview[];
}

export interface SpeakerDetail {
  speaker: Speaker;
  similar: SimilarSpeaker[];
  recent_segments: TranscriptSegment[];
  show_breakdown?: SpeakerShowStat[];
  mentions?: SpeakerMentionSummary;
}

export interface SpeakerListResponse {
  total: number;
  count: number;
  speakers: Speaker[];
}

export interface SpeakerStats {
  vector_ready: boolean;
  total_speakers: number;
  named_speakers: number;
  unnamed_speakers: number;
  diarized_chunks: number;
  pending_chunks: number;
  eligible_chunks: number;
  failed_chunks: number;
}

export interface SpeakerStatsResponse {
  enabled: boolean;
  stats: SpeakerStats;
}

export interface TranscriptResponse {
  timezone: string;
  station: string;
  date: string;
  segments: TranscriptSegment[];
}

export interface ContextSegment {
  id: number;
  started_at_utc: string;
  ended_at_utc: string;
  text: string;
}

export type SearchMode = 'hybrid' | 'keyword' | 'semantic';

export interface SearchHit extends TranscriptSegment {
  headline: string;
  rank: number;
  match_type?: 'keyword' | 'semantic' | 'both';
  similarity?: number;
  prev_segment?: ContextSegment;
  next_segment?: ContextSegment;
}

export interface SearchTimelineBucket {
  start_utc: string;
  end_utc: string;
  count: number;
}

export interface SearchResponse {
  query: string;
  mode?: SearchMode;
  semantic_available?: boolean;
  expanded_terms?: string[];
  timezone: string;
  count: number;
  total: number;
  bucket_interval?: 'hour' | 'day';
  timeline?: SearchTimelineBucket[];
  hits: SearchHit[];
}

export interface EmbeddingStatus {
  enabled: boolean;
  vector_ready: boolean;
  model?: string;
  embedded_chunks: number;
  pending_chunks: number;
  processing_chunks?: number;
  failed_chunks?: number;
  total_windows: number;
  last_error?: string;
  last_embedded_at_utc?: string;
}

export interface RelatedHit {
  id: number;
  chunk_id: string;
  station_id: string;
  show_id?: string;
  show_name?: string;
  started_at_utc: string;
  ended_at_utc: string;
  first_segment_id?: number;
  last_segment_id?: number;
  text: string;
  similarity: number;
}

export interface RelatedResponse {
  station: string;
  at_utc: string;
  timezone: string;
  semantic_available: boolean;
  model?: string;
  related: RelatedHit[];
}

export interface SavedClip {
  id: string;
  station_id: string;
  station_name?: string;
  show_id?: string;
  show_name?: string;
  started_at_utc: string;
  ended_at_utc: string;
  duration_sec: number;
  title: string;
  notes?: string;
  tags: string[];
  transcript_excerpt?: string;
  created_at_utc: string;
  updated_at_utc: string;
}

export interface ClipsListResponse {
  timezone: string;
  count: number;
  clips: SavedClip[];
  tags: string[];
}

export interface ClipDetailResponse {
  timezone: string;
  clip: SavedClip;
  audio_available: boolean;
}

export interface SearchAlias {
  canonical: string;
  entity_type?: '' | 'PERSON' | 'ORG';
  aliases: string[];
}

export type WatchlistMatchKind = 'term' | 'speaker' | 'semantic';

export interface WatchlistRule {
  id: string;
  name: string;
  terms: string[];
  speaker_ids?: string[];
  semantic_query?: string;
  semantic_threshold?: number;
  semantic_model?: string;
  station_ids?: string[];
  enabled: boolean;
  email_enabled: boolean;
  cooldown_minutes: number;
}

export interface WatchlistHit {
  id: number;
  rule_id: string;
  rule_name: string;
  match_kind?: WatchlistMatchKind;
  match_score?: number;
  speaker_id?: string;
  matched_term: string;
  chunk_id: string;
  segment_id?: number;
  station_id: string;
  show_id?: string;
  show_name?: string;
  started_at_utc: string;
  ended_at_utc: string;
  snippet: string;
  notified: boolean;
  created_at_utc: string;
}

export interface TranscriptEntity {
  id: number;
  chunk_id: string;
  segment_id?: number;
  station_id: string;
  show_id?: string;
  show_name?: string;
  started_at_utc: string;
  ended_at_utc: string;
  entity_text: string;
  entity_norm: string;
  entity_type: 'PERSON' | 'ORG';
  source: string;
  snippet: string;
}

export interface EntitySummary {
  entity_text: string;
  entity_norm: string;
  entity_type: 'PERSON' | 'ORG';
  mention_count: number;
  station_count: number;
  stations: string[];
  shows?: string[];
  first_seen_utc: string;
  last_seen_utc: string;
  sample_snippet: string;
  linked_speaker_id?: string;
  linked_speaker_label?: string;
}

export interface MentionsSummaryStats {
  total_mentions: number;
  unique_entities: number;
  person_count: number;
  org_count: number;
  watchlist_hits_count: number;
}

export interface MentionsResponse {
  timezone: string;
  date: string;
  days: number;
  window_from_utc: string;
  window_to_utc: string;
  summary: MentionsSummaryStats;
  entities: EntitySummary[];
  watchlist_hits: WatchlistHit[];
}

export interface OccurrencesResponse {
  timezone: string;
  entity_norm: string;
  count: number;
  occurrences: TranscriptEntity[];
}

export interface WatchlistHitsResponse {
  timezone: string;
  count: number;
  hits: WatchlistHit[];
}

export interface StorySpan {
  station_id: string;
  show_id?: string;
  show_name?: string;
  started_at_utc: string;
  ended_at_utc: string;
  window_count: number;
  similarity: number;
  excerpt: string;
}

export interface StoryCluster {
  id: string;
  title: string;
  entities: string[];
  keywords: string[];
  summary_excerpt: string;
  score: number;
  station_count: number;
  stations: string[];
  span_count: number;
  window_count: number;
  first_seen_utc: string;
  last_seen_utc: string;
  spans: StorySpan[];
}

export interface StoriesResponse {
  timezone: string;
  date: string;
  days: number;
  window_from_utc: string;
  window_to_utc: string;
  semantic_available: boolean;
  model?: string;
  min_stations: number;
  analyzed_windows: number;
  count: number;
  stories: StoryCluster[];
}

export interface ShowConfig {
  id: string;
  name: string;
  days: string[];
  start: string;
  end: string;
  record?: boolean;
}

export interface StationConfig {
  id: string;
  name: string;
  stream_url: string;
  enabled?: boolean;
  recording_mode: 'all' | 'scheduled_shows_only';
  bitrate_kbps?: number;
  channels?: number;
  headers?: Record<string, string>;
  shows?: ShowConfig[];
  transcribe?: boolean;
  transcribe_priority?: number;
  language?: string;
}

export interface SettingsPayload {
  stations: StationConfig[];
  glossary: string[];
  aliases?: SearchAlias[];
  watchlist?: WatchlistRule[];
  semantic_available?: boolean;
  speakers_enabled?: boolean;
}

export interface ShowSummary {
  station_id: string;
  station_name: string;
  show_key: string;
  show_id?: string;
  show_name: string;
  schedule_days?: string[];
  schedule_start?: string;
  schedule_end?: string;
  is_live: boolean;
  episode_count: number;
  total_duration_sec: number;
  total_chunks: number;
  transcribed_chunks: number;
  latest_episode_date?: string;
  latest_episode_at_utc?: string;
  latest_episode_end_utc?: string;
  latest_episode_duration_sec?: number;
}

export interface ShowStationRow {
  id: string;
  name: string;
  recording_mode: string;
  status: string;
  current_show_name?: string;
  shows: ShowSummary[];
}

export interface ShowEpisode {
  episode_number: number;
  station_id: string;
  station_name: string;
  show_key: string;
  show_id?: string;
  show_name: string;
  date: string;
  started_at_utc: string;
  ended_at_utc: string;
  duration_sec: number;
  size_bytes: number;
  chunk_count: number;
  transcribed_chunks: number;
  transcript_status: 'done' | 'partial' | 'pending';
  preview_text?: string;
}

export interface ShowsCatalogResponse {
  timezone: string;
  now_utc: string;
  stations: ShowStationRow[];
  recent_episodes: ShowEpisode[];
}

export interface ShowDetailResponse {
  timezone: string;
  show: ShowSummary;
  total_episodes: number;
  episodes: ShowEpisode[];
}
