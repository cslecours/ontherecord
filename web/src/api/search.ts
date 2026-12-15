import { requestJSON } from '../lib/http';
import type { EmbeddingStatus, RelatedResponse, SearchMode, SearchResponse } from './types';

export function fetchSearch(
  opts: {
    q: string;
    mode?: SearchMode;
    station?: string;
    show?: string;
    speaker?: string;
    from?: string;
    to?: string;
    limit?: number;
    offset?: number;
  },
  signal?: AbortSignal,
): Promise<SearchResponse> {
  const params = new URLSearchParams({ q: opts.q });
  if (opts.mode) params.set('mode', opts.mode);
  if (opts.station) params.set('station', opts.station);
  if (opts.show) params.set('show', opts.show);
  if (opts.speaker) params.set('speaker', opts.speaker);
  if (opts.from) params.set('from', opts.from);
  if (opts.to) params.set('to', opts.to);
  if (opts.limit) params.set('limit', String(opts.limit));
  if (opts.offset) params.set('offset', String(opts.offset));
  return requestJSON<SearchResponse>(`/api/search?${params.toString()}`, {
    signal,
    fallbackError: 'Search error',
  });
}

export function fetchEmbeddingStatus(signal?: AbortSignal): Promise<EmbeddingStatus> {
  return requestJSON<EmbeddingStatus>('/api/embeddings/status', {
    signal,
    fallbackError: 'Embedding status error',
  });
}

export function fetchRelated(
  opts: {
    station: string;
    at: string;
    limit?: number;
    excludeSameStation?: boolean;
  },
  signal?: AbortSignal,
): Promise<RelatedResponse> {
  const params = new URLSearchParams({
    station: opts.station,
    at: opts.at,
  });
  if (opts.limit) params.set('limit', String(opts.limit));
  if (opts.excludeSameStation) params.set('exclude_same_station', 'true');
  return requestJSON<RelatedResponse>(`/api/related?${params.toString()}`, {
    signal,
    fallbackError: 'Related coverage error',
  });
}
