import { requestJSON } from '../lib/http';
import type { MentionsResponse, OccurrencesResponse } from './types';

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
