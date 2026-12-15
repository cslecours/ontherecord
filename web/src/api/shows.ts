import { requestJSON } from '../lib/http';
import type { ShowDetailResponse, ShowsCatalogResponse } from './types';

export function fetchShowsCatalog(
  opts: { station?: string; q?: string } = {},
  signal?: AbortSignal,
): Promise<ShowsCatalogResponse> {
  const params = new URLSearchParams();
  if (opts.station) params.set('station', opts.station);
  if (opts.q) params.set('q', opts.q);
  const qs = params.toString();
  return requestJSON<ShowsCatalogResponse>(`/api/shows${qs ? `?${qs}` : ''}`, {
    signal,
    fallbackError: 'Failed to load shows catalog',
  });
}

export function fetchShowDetail(
  stationId: string,
  showKey: string,
  opts: { limit?: number; offset?: number } = {},
  signal?: AbortSignal,
): Promise<ShowDetailResponse> {
  const params = new URLSearchParams();
  if (opts.limit) params.set('limit', String(opts.limit));
  if (opts.offset) params.set('offset', String(opts.offset));
  const qs = params.toString();
  const path = `/api/shows/${encodeURIComponent(stationId)}/${encodeURIComponent(showKey)}${qs ? `?${qs}` : ''}`;
  return requestJSON<ShowDetailResponse>(path, {
    signal,
    fallbackError: 'Failed to load show episodes',
  });
}
