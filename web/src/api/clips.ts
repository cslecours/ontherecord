import { withBase } from '../lib/base';
import { requestJSON, requestVoid } from '../lib/http';
import type { ClipDetailResponse, ClipsListResponse } from './types';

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
  return withBase(`/api/clips/${encodeURIComponent(id)}/audio?${params.toString()}`);
}
