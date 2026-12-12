import { requestJSON, requestVoid } from './lib/http';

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

export interface SearchHit extends TranscriptSegment {
  headline: string;
  rank: number;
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
  expanded_terms?: string[];
  timezone: string;
  count: number;
  total: number;
  bucket_interval?: 'hour' | 'day';
  timeline?: SearchTimelineBucket[];
  hits: SearchHit[];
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

export interface WatchlistRule {
  id: string;
  name: string;
  terms: string[];
  station_ids?: string[];
  enabled: boolean;
  email_enabled: boolean;
  cooldown_minutes: number;
}

export interface WatchlistHit {
  id: number;
  rule_id: string;
  rule_name: string;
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
}

export function fetchStatus(signal?: AbortSignal): Promise<StatusResponse> {
  return requestJSON<StatusResponse>('/api/status', { signal, fallbackError: 'Status error' });
}

export function fetchTimeline(
  station: string,
  date?: string,
  signal?: AbortSignal,
): Promise<TimelineResponse> {
  const params = new URLSearchParams();
  if (station) params.set('station', station);
  if (date) params.set('date', date);
  return requestJSON<TimelineResponse>(`/api/timeline?${params.toString()}`, {
    signal,
    fallbackError: 'Timeline error',
  });
}

export async function fetchChunks(
  opts: { station?: string; show?: string; date?: string },
  signal?: AbortSignal,
): Promise<AudioChunkRow[]> {
  const params = new URLSearchParams();
  if (opts.station) params.set('station', opts.station);
  if (opts.show) params.set('show', opts.show);
  if (opts.date) params.set('date', opts.date);
  const data = await requestJSON<unknown>(`/api/chunks?${params.toString()}`, {
    signal,
    fallbackError: 'Chunks error',
  });
  return Array.isArray(data) ? (data as AudioChunkRow[]) : [];
}

export function fetchTranscript(
  station: string,
  date?: string,
  signal?: AbortSignal,
): Promise<TranscriptResponse> {
  const params = new URLSearchParams({ station });
  if (date) params.set('date', date);
  return requestJSON<TranscriptResponse>(`/api/transcript?${params.toString()}`, {
    signal,
    fallbackError: 'Transcript error',
  });
}

export function fetchSearch(
  opts: {
    q: string;
    station?: string;
    show?: string;
    from?: string;
    to?: string;
    limit?: number;
    offset?: number;
  },
  signal?: AbortSignal,
): Promise<SearchResponse> {
  const params = new URLSearchParams({ q: opts.q });
  if (opts.station) params.set('station', opts.station);
  if (opts.show) params.set('show', opts.show);
  if (opts.from) params.set('from', opts.from);
  if (opts.to) params.set('to', opts.to);
  if (opts.limit) params.set('limit', String(opts.limit));
  if (opts.offset) params.set('offset', String(opts.offset));
  return requestJSON<SearchResponse>(`/api/search?${params.toString()}`, {
    signal,
    fallbackError: 'Search error',
  });
}

export function fetchSettings(signal?: AbortSignal): Promise<SettingsPayload> {
  return requestJSON<SettingsPayload>('/api/settings', { signal, fallbackError: 'Settings error' });
}

export function saveStations(
  stations: StationConfig[],
): Promise<{ status: string; count: number }> {
  return requestJSON('/api/settings/stations', {
    method: 'PUT',
    json: { stations },
    fallbackError: 'Save failed',
  });
}

export function saveGlossary(
  glossary: string[],
): Promise<{ status: string; count: number; glossary: string[] }> {
  return requestJSON('/api/settings/glossary', {
    method: 'PUT',
    json: { glossary },
    fallbackError: 'Save failed',
  });
}

export function saveAliases(
  aliases: SearchAlias[],
): Promise<{ status: string; count: number; aliases: SearchAlias[] }> {
  return requestJSON('/api/settings/aliases', {
    method: 'PUT',
    json: { aliases },
    fallbackError: 'Save failed',
  });
}

export function saveWatchlist(
  watchlist: WatchlistRule[],
): Promise<{ status: string; count: number; watchlist: WatchlistRule[] }> {
  return requestJSON('/api/settings/watchlist', {
    method: 'PUT',
    json: { watchlist },
    fallbackError: 'Save failed',
  });
}

export function importSettingsYAML(yamlText: string): Promise<{
  status: string;
  stations: number;
  glossary: number;
  aliases?: number;
  watchlist?: number;
}> {
  return requestJSON('/api/settings/import', {
    method: 'POST',
    headers: { 'Content-Type': 'application/yaml' },
    body: yamlText,
    fallbackError: 'Import failed',
  });
}

export function fetchMentions(
  opts: { date?: string; days?: number; station?: string; type?: string; limit?: number } = {},
  signal?: AbortSignal,
): Promise<MentionsResponse> {
  const params = new URLSearchParams();
  if (opts.date) params.set('date', opts.date);
  if (opts.days) params.set('days', String(opts.days));
  if (opts.station) params.set('station', opts.station);
  if (opts.type) params.set('type', opts.type);
  if (opts.limit) params.set('limit', String(opts.limit));
  const qs = params.toString();
  return requestJSON<MentionsResponse>(qs ? `/api/mentions?${qs}` : '/api/mentions', {
    signal,
    fallbackError: 'Mentions error',
  });
}

export function fetchMentionOccurrences(
  opts: {
    entity: string;
    type?: string;
    date?: string;
    days?: number;
    station?: string;
    limit?: number;
  },
  signal?: AbortSignal,
): Promise<OccurrencesResponse> {
  const params = new URLSearchParams({ entity: opts.entity });
  if (opts.type) params.set('type', opts.type);
  if (opts.date) params.set('date', opts.date);
  if (opts.days) params.set('days', String(opts.days));
  if (opts.station) params.set('station', opts.station);
  if (opts.limit) params.set('limit', String(opts.limit));
  return requestJSON<OccurrencesResponse>(`/api/mentions/occurrences?${params.toString()}`, {
    signal,
    fallbackError: 'Occurrences error',
  });
}

export function reindexMentions(
  days = 7,
): Promise<{ status: string; days: number; chunks_processed: number; entities_extracted: number }> {
  return requestJSON('/api/mentions/reindex', {
    method: 'POST',
    json: { days },
    fallbackError: 'Re-index failed',
  });
}

export function fetchJobs(
  opts: { status?: string; station?: string; limit?: number } = {},
  signal?: AbortSignal,
): Promise<JobsResponse> {
  const params = new URLSearchParams();
  if (opts.status) params.set('status', opts.status);
  if (opts.station) params.set('station', opts.station);
  if (opts.limit) params.set('limit', String(opts.limit));
  const qs = params.toString();
  return requestJSON<JobsResponse>(qs ? `/api/jobs?${qs}` : '/api/jobs', {
    signal,
    fallbackError: 'Jobs error',
  });
}

export function retryJob(chunkID: string): Promise<void> {
  return requestVoid(`/api/jobs/${encodeURIComponent(chunkID)}/retry`, {
    method: 'POST',
    fallbackError: 'Retry failed',
  });
}

export function retryFailedJobs(): Promise<{ requeued: number }> {
  return requestJSON('/api/jobs/retry-failed', {
    method: 'POST',
    fallbackError: 'Retry failed',
  });
}

export function buildClipURL(
  station: string,
  startMs: number,
  endMs: number,
  format: 'ogg' | 'mp3',
): string {
  const params = new URLSearchParams({
    station,
    start: new Date(startMs).toISOString(),
    end: new Date(endMs).toISOString(),
    format,
  });
  return `/api/clip?${params.toString()}`;
}

export function fetchClips(
  opts: { q?: string; station?: string; tag?: string; limit?: number; offset?: number } = {},
  signal?: AbortSignal,
): Promise<ClipsListResponse> {
  const params = new URLSearchParams();
  if (opts.q) params.set('q', opts.q);
  if (opts.station) params.set('station', opts.station);
  if (opts.tag) params.set('tag', opts.tag);
  if (opts.limit) params.set('limit', String(opts.limit));
  if (opts.offset) params.set('offset', String(opts.offset));
  const qs = params.toString();
  return requestJSON<ClipsListResponse>(qs ? `/api/clips?${qs}` : '/api/clips', {
    signal,
    fallbackError: 'Saved clips error',
  });
}

export function fetchClipById(id: string, signal?: AbortSignal): Promise<ClipDetailResponse> {
  return requestJSON<ClipDetailResponse>(`/api/clips/${encodeURIComponent(id)}`, {
    signal,
    fallbackError: 'Clip not found',
  });
}

export function createClip(payload: {
  station_id: string;
  show_id?: string;
  show_name?: string;
  started_at_utc: string;
  ended_at_utc: string;
  title: string;
  notes?: string;
  tags?: string[];
  transcript_excerpt?: string;
}): Promise<ClipDetailResponse> {
  return requestJSON<ClipDetailResponse>('/api/clips', {
    method: 'POST',
    json: payload,
    fallbackError: 'Failed to save clip',
  });
}

export function updateClip(
  id: string,
  payload: { title: string; notes: string; tags: string[]; transcript_excerpt?: string },
): Promise<ClipDetailResponse> {
  return requestJSON<ClipDetailResponse>(`/api/clips/${encodeURIComponent(id)}`, {
    method: 'PUT',
    json: payload,
    fallbackError: 'Failed to update clip',
  });
}

export function deleteClip(id: string): Promise<void> {
  return requestVoid(`/api/clips/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    fallbackError: 'Failed to delete clip',
  });
}

export function buildSavedClipAudioURL(
  id: string,
  format: 'ogg' | 'mp3' = 'ogg',
  download = false,
): string {
  const params = new URLSearchParams({ format });
  if (download) params.set('download', '1');
  return `/api/clips/${encodeURIComponent(id)}/audio?${params.toString()}`;
}

export function buildTranscriptExportURL(opts: {
  station: string;
  format: 'txt' | 'md' | 'srt' | 'vtt';
  date?: string;
  show?: string;
  startMs?: number;
  endMs?: number;
}): string {
  const params = new URLSearchParams({
    station: opts.station,
    format: opts.format,
  });
  if (opts.startMs != null && opts.endMs != null) {
    params.set('start', new Date(opts.startMs).toISOString());
    params.set('end', new Date(opts.endMs).toISOString());
  } else if (opts.date) {
    params.set('date', opts.date);
  }
  if (opts.show) params.set('show', opts.show);
  return `/api/transcript/export?${params.toString()}`;
}

export function buildLiveStreamURL(station: string): string {
  return `/api/live/${encodeURIComponent(station)}`;
}
