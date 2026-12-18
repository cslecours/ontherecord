import { requestJSON } from '../lib/http';
import type {
  MentionsResponse,
  OccurrencesResponse,
  StoriesResponse,
  WatchlistHitsResponse,
  WatchlistMatchKind,
} from './types';

export function fetchMentions(
  opts: {
    date?: string;
    days?: number;
    station?: string;
    type?: string;
    kind?: WatchlistMatchKind;
    limit?: number;
  } = {},
  signal?: AbortSignal,
): Promise<MentionsResponse> {
  const params = new URLSearchParams();
  if (opts.date) params.set('date', opts.date);
  if (opts.days) params.set('days', String(opts.days));
  if (opts.station) params.set('station', opts.station);
  if (opts.type) params.set('type', opts.type);
  if (opts.kind) params.set('kind', opts.kind);
  if (opts.limit) params.set('limit', String(opts.limit));
  const qs = params.toString();
  return requestJSON<MentionsResponse>(qs ? `/api/mentions?${qs}` : '/api/mentions', {
    signal,
    fallbackError: 'Mentions error',
  });
}

export function fetchWatchlistHits(
  opts: {
    date?: string;
    days?: number;
    station?: string;
    kind?: WatchlistMatchKind;
    rule_id?: string;
    limit?: number;
  } = {},
  signal?: AbortSignal,
): Promise<WatchlistHitsResponse> {
  const params = new URLSearchParams();
  if (opts.date) params.set('date', opts.date);
  if (opts.days) params.set('days', String(opts.days));
  if (opts.station) params.set('station', opts.station);
  if (opts.kind) params.set('kind', opts.kind);
  if (opts.rule_id) params.set('rule_id', opts.rule_id);
  if (opts.limit) params.set('limit', String(opts.limit));
  const qs = params.toString();
  return requestJSON<WatchlistHitsResponse>(
    qs ? `/api/watchlist/hits?${qs}` : '/api/watchlist/hits',
    {
      signal,
      fallbackError: 'Watchlist hits error',
    },
  );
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

export function fetchStories(
  opts: {
    date?: string;
    days?: number;
    station?: string;
    min_stations?: number;
    limit?: number;
  } = {},
  signal?: AbortSignal,
): Promise<StoriesResponse> {
  const params = new URLSearchParams();
  if (opts.date) params.set('date', opts.date);
  if (opts.days) params.set('days', String(opts.days));
  if (opts.station) params.set('station', opts.station);
  if (opts.min_stations && opts.min_stations > 0) {
    params.set('min_stations', String(opts.min_stations));
  }
  if (opts.limit && opts.limit > 0) params.set('limit', String(opts.limit));
  const qs = params.toString();
  return requestJSON<StoriesResponse>(qs ? `/api/stories?${qs}` : '/api/stories', {
    signal,
    fallbackError: 'Stories error',
  });
}
