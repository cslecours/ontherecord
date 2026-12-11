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

export interface StatusResponse {
  Timezone: string;
  NowLocal: string;
  Stats: StorageStats;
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

export function buildClipURL(station: string, startMs: number, endMs: number, format: 'ogg' | 'mp3'): string {
  const params = new URLSearchParams({
    station,
    start: new Date(startMs).toISOString(),
    end: new Date(endMs).toISOString(),
    format,
  });
  return `/api/clip?${params.toString()}`;
}

export function formatClock(ms: number, tz: string, withSeconds = true): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: tz,
    hour: '2-digit',
    minute: '2-digit',
    second: withSeconds ? '2-digit' : undefined,
    hour12: false,
  }).format(new Date(ms));
}

export function formatDateLong(ms: number, tz: string): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: tz,
    weekday: 'short',
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    timeZoneName: 'short',
  }).format(new Date(ms));
}

export function formatDateISO(ms: number, tz: string): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: tz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(ms));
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
