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

export interface StationView {
  ID: string;
  Name: string;
  RecordingMode: string;
  BitrateKbps: number;
  Channels: number;
  State: StationState;
  Usage: StationUsage;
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

export interface JobsResponse {
  timezone: string;
  now_utc: string;
  summary: TranscriptionStats;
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

export interface SearchHit extends TranscriptSegment {
  headline: string;
  rank: number;
}

export interface SearchResponse {
  query: string;
  timezone: string;
  count: number;
  hits: SearchHit[];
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
}

export async function fetchStatus(): Promise<StatusResponse> {
  const res = await fetch('/api/status');
  if (!res.ok) throw new Error(`Status error: HTTP ${res.status}`);
  return res.json();
}

export async function fetchTimeline(station: string, date?: string): Promise<TimelineResponse> {
  const params = new URLSearchParams();
  if (station) params.set('station', station);
  if (date) params.set('date', date);
  const res = await fetch(`/api/timeline?${params.toString()}`);
  if (!res.ok) throw new Error(`Timeline error: HTTP ${res.status}`);
  return res.json();
}

export async function fetchChunks(opts: { station?: string; show?: string; date?: string }): Promise<AudioChunkRow[]> {
  const params = new URLSearchParams();
  if (opts.station) params.set('station', opts.station);
  if (opts.show) params.set('show', opts.show);
  if (opts.date) params.set('date', opts.date);
  const res = await fetch(`/api/chunks?${params.toString()}`);
  if (!res.ok) throw new Error(`Chunks error: HTTP ${res.status}`);
  const data = await res.json();
  return Array.isArray(data) ? data : [];
}

export async function fetchTranscript(station: string, date?: string): Promise<TranscriptResponse> {
  const params = new URLSearchParams({ station });
  if (date) params.set('date', date);
  const res = await fetch(`/api/transcript?${params.toString()}`);
  if (!res.ok) throw new Error(`Transcript error: HTTP ${res.status}`);
  return res.json();
}

export async function fetchSearch(opts: {
  q: string;
  station?: string;
  show?: string;
  from?: string;
  to?: string;
  limit?: number;
  offset?: number;
}): Promise<SearchResponse> {
  const params = new URLSearchParams({ q: opts.q });
  if (opts.station) params.set('station', opts.station);
  if (opts.show) params.set('show', opts.show);
  if (opts.from) params.set('from', opts.from);
  if (opts.to) params.set('to', opts.to);
  if (opts.limit) params.set('limit', String(opts.limit));
  if (opts.offset) params.set('offset', String(opts.offset));
  const res = await fetch(`/api/search?${params.toString()}`);
  if (!res.ok) throw new Error(await res.text() || `Search error: HTTP ${res.status}`);
  return res.json();
}

export async function fetchSettings(): Promise<SettingsPayload> {
  const res = await fetch('/api/settings');
  if (!res.ok) throw new Error(`Settings error: HTTP ${res.status}`);
  return res.json();
}

export async function saveStations(stations: StationConfig[]): Promise<{ status: string; count: number }> {
  const res = await fetch('/api/settings/stations', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ stations }),
  });
  if (!res.ok) throw new Error((await res.text()).trim() || `Save failed: HTTP ${res.status}`);
  return res.json();
}

export async function saveGlossary(glossary: string[]): Promise<{ status: string; count: number; glossary: string[] }> {
  const res = await fetch('/api/settings/glossary', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ glossary }),
  });
  if (!res.ok) throw new Error((await res.text()).trim() || `Save failed: HTTP ${res.status}`);
  return res.json();
}

export async function importSettingsYAML(yamlText: string): Promise<{ status: string; stations: number; glossary: number }> {
  const res = await fetch('/api/settings/import', {
    method: 'POST',
    headers: { 'Content-Type': 'application/yaml' },
    body: yamlText,
  });
  if (!res.ok) throw new Error((await res.text()).trim() || `Import failed: HTTP ${res.status}`);
  return res.json();
}

export async function fetchJobs(opts: { status?: string; station?: string; limit?: number } = {}): Promise<JobsResponse> {
  const params = new URLSearchParams();
  if (opts.status) params.set('status', opts.status);
  if (opts.station) params.set('station', opts.station);
  if (opts.limit) params.set('limit', String(opts.limit));
  const qs = params.toString();
  const res = await fetch(qs ? `/api/jobs?${qs}` : '/api/jobs');
  if (!res.ok) throw new Error(`Jobs error: HTTP ${res.status}`);
  return res.json();
}

export async function retryJob(chunkID: string): Promise<void> {
  const res = await fetch(`/api/jobs/${encodeURIComponent(chunkID)}/retry`, { method: 'POST' });
  if (!res.ok) throw new Error((await res.text()).trim() || `Retry failed: HTTP ${res.status}`);
}

export async function retryFailedJobs(): Promise<{ requeued: number }> {
  const res = await fetch('/api/jobs/retry-failed', { method: 'POST' });
  if (!res.ok) throw new Error((await res.text()).trim() || `Retry failed: HTTP ${res.status}`);
  return res.json();
}

export function formatHumanDuration(totalSec: number | undefined): string {
  if (!totalSec || totalSec <= 0) return '—';
  const s = Math.round(totalSec);
  const days = Math.floor(s / 86400);
  const hrs = Math.floor((s % 86400) / 3600);
  const mins = Math.floor((s % 3600) / 60);
  const secs = s % 60;
  if (days > 0) return `${days}d ${hrs}h`;
  if (hrs > 0) return `${hrs}h ${mins}m`;
  if (mins > 0) return `${mins}m ${secs}s`;
  return `${secs}s`;
}

export function buildClipURL(station: string, startMs: number, endMs: number, format: 'ogg' | 'mp3'): string {
  const params = new URLSearchParams({
    station,
    start: new Date(startMs).toISOString(),
    end: new Date(endMs).toISOString(),
    format,
  });
  return `/api/clip?${params.toString()}`;
}

const clockFormatterCache = new Map<string, Intl.DateTimeFormat>();
const dateLongFormatterCache = new Map<string, Intl.DateTimeFormat>();
const dateISOFormatterCache = new Map<string, Intl.DateTimeFormat>();

function getCachedFormatter(
  cache: Map<string, Intl.DateTimeFormat>,
  key: string,
  create: () => Intl.DateTimeFormat,
): Intl.DateTimeFormat {
  let fmt = cache.get(key);
  if (!fmt) {
    fmt = create();
    cache.set(key, fmt);
  }
  return fmt;
}

export function formatClock(ms: number, tz: string, withSeconds = true): string {
  const key = `${tz}:${withSeconds ? 's' : 'm'}`;
  const fmt = getCachedFormatter(
    clockFormatterCache,
    key,
    () =>
      new Intl.DateTimeFormat('en-CA', {
        timeZone: tz,
        hour: '2-digit',
        minute: '2-digit',
        second: withSeconds ? '2-digit' : undefined,
        hour12: false,
      }),
  );
  return fmt.format(ms);
}

export function formatDateLong(ms: number, tz: string): string {
  const fmt = getCachedFormatter(
    dateLongFormatterCache,
    tz,
    () =>
      new Intl.DateTimeFormat('en-CA', {
        timeZone: tz,
        weekday: 'short',
        year: 'numeric',
        month: 'short',
        day: 'numeric',
        timeZoneName: 'short',
      }),
  );
  return fmt.format(ms);
}

export function formatDateISO(ms: number, tz: string): string {
  const fmt = getCachedFormatter(
    dateISOFormatterCache,
    tz,
    () =>
      new Intl.DateTimeFormat('en-CA', {
        timeZone: tz,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      }),
  );
  return fmt.format(ms);
}

export function formatDateTimeShort(iso: string | undefined, tz: string): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return `${formatDateISO(d.getTime(), tz)} ${formatClock(d.getTime(), tz)}`;
}

export function formatDuration(totalSec: number): string {
  const s = Math.max(0, Math.round(totalSec));
  const hrs = Math.floor(s / 3600);
  const mins = Math.floor((s % 3600) / 60);
  const secs = s % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  if (hrs > 0) return `${hrs}:${pad(mins)}:${pad(secs)}`;
  return `${pad(mins)}:${pad(secs)}`;
}

export function formatBytes(bytes: number): string {
  const kb = 1024;
  const mb = kb * 1024;
  const gb = mb * 1024;
  if (bytes >= gb) return `${(bytes / gb).toFixed(2)} GiB`;
  if (bytes >= mb) return `${(bytes / mb).toFixed(1)} MiB`;
  if (bytes >= kb) return `${(bytes / kb).toFixed(1)} KiB`;
  return `${bytes} B`;
}
