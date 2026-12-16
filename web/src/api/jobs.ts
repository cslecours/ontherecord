import { requestJSON, requestVoid } from '../lib/http';
import type { JobsResponse } from './types';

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

export function retryEmbedJob(chunkID: string): Promise<void> {
  return requestVoid(`/api/jobs/${encodeURIComponent(chunkID)}/retry-embed`, {
    method: 'POST',
    fallbackError: 'Retry embed failed',
  });
}

export function retryFailedEmbedJobs(): Promise<{ requeued: number }> {
  return requestJSON('/api/embeddings/retry-failed', {
    method: 'POST',
    fallbackError: 'Retry failed embeddings error',
  });
}

export function retrySpeakerJob(chunkID: string): Promise<void> {
  return requestVoid(`/api/jobs/${encodeURIComponent(chunkID)}/retry-speaker`, {
    method: 'POST',
    fallbackError: 'Retry speaker failed',
  });
}
