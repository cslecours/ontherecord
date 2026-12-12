import { requestJSON } from '../lib/http';
import type { SearchResponse } from './types';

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
