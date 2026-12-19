import { withBase } from '../lib/base';
import { requestJSON } from '../lib/http';
import type { AudioChunkRow, TimelineResponse, TranscriptResponse } from './types';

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
  return withBase(`/api/transcript/export?${params.toString()}`);
}
