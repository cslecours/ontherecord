import { requestJSON } from '../lib/http';
import type { StatusResponse } from './types';

export function fetchStatus(signal?: AbortSignal): Promise<StatusResponse> {
  return requestJSON<StatusResponse>('/api/status', { signal, fallbackError: 'Status error' });
}
