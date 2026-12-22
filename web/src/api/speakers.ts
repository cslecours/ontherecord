import { requestJSON } from '../lib/http';
import type {
  ConsolidateSpeakersRequest,
  ConsolidateSpeakersResponse,
  Speaker,
  SpeakerDetail,
  SpeakerDuplicatesResponse,
  SpeakerListResponse,
  SpeakerStatsResponse,
} from './types';

export function fetchSpeakers(
  opts: {
    q?: string;
    named?: 'all' | 'named' | 'unnamed';
    station?: string;
    show?: string;
    min_speech_sec?: number;
    sort?: 'recent' | 'speech' | 'name';
    limit?: number;
    offset?: number;
  } = {},
  signal?: AbortSignal,
): Promise<SpeakerListResponse> {
  const params = new URLSearchParams();
  if (opts.q) params.set('q', opts.q);
  if (opts.named && opts.named !== 'all') params.set('named', opts.named);
  if (opts.station) params.set('station', opts.station);
  if (opts.show) params.set('show', opts.show);
  if (opts.min_speech_sec && opts.min_speech_sec > 0) {
    params.set('min_speech_sec', String(opts.min_speech_sec));
  }
  if (opts.sort) params.set('sort', opts.sort);
  if (opts.limit) params.set('limit', String(opts.limit));
  if (opts.offset) params.set('offset', String(opts.offset));
  const qs = params.toString();
  return requestJSON<SpeakerListResponse>(`/api/speakers${qs ? `?${qs}` : ''}`, {
    signal,
    fallbackError: 'Failed to load speakers',
  });
}

export function fetchSpeakerStats(signal?: AbortSignal): Promise<SpeakerStatsResponse> {
  return requestJSON<SpeakerStatsResponse>('/api/speakers/stats', {
    signal,
    fallbackError: 'Failed to load speaker stats',
  });
}

export function fetchSpeakerDetail(id: string, signal?: AbortSignal): Promise<SpeakerDetail> {
  return requestJSON<SpeakerDetail>(`/api/speakers/${encodeURIComponent(id)}`, {
    signal,
    fallbackError: 'Failed to load speaker',
  });
}

export function updateSpeaker(
  id: string,
  payload: {
    display_name: string;
    notes?: string;
    verified?: boolean;
    linked_entity_norm?: string;
  },
): Promise<Speaker> {
  return requestJSON<Speaker>(`/api/speakers/${encodeURIComponent(id)}`, {
    method: 'PUT',
    json: payload,
    fallbackError: 'Failed to update speaker',
  });
}

export function mergeSpeaker(sourceId: string, targetId: string): Promise<Speaker> {
  return requestJSON<Speaker>(`/api/speakers/${encodeURIComponent(sourceId)}/merge`, {
    method: 'POST',
    json: { target_id: targetId },
    fallbackError: 'Failed to merge speakers',
  });
}

export async function deleteSpeaker(id: string): Promise<void> {
  await requestJSON<void>(`/api/speakers/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    fallbackError: 'Failed to delete speaker',
  });
}

export function bulkDeleteSpeakers(ids: string[]): Promise<{ deleted: number }> {
  return requestJSON<{ deleted: number }>('/api/speakers/bulk-delete', {
    method: 'POST',
    json: { ids },
    fallbackError: 'Failed to delete speakers',
  });
}

export function fetchSpeakerDuplicates(
  opts: { min_similarity?: number; limit?: number } = {},
  signal?: AbortSignal,
): Promise<SpeakerDuplicatesResponse> {
  const params = new URLSearchParams();
  if (opts.min_similarity && opts.min_similarity > 0) {
    params.set('min_similarity', String(opts.min_similarity));
  }
  if (opts.limit && opts.limit > 0) {
    params.set('limit', String(opts.limit));
  }
  const qs = params.toString();
  return requestJSON<SpeakerDuplicatesResponse>(`/api/speakers/duplicates${qs ? `?${qs}` : ''}`, {
    signal,
    fallbackError: 'Failed to load duplicate speakers',
  });
}

export function reassignSegmentsSpeaker(
  segmentIds: number[],
  speakerId: string,
): Promise<{ updated: number; speaker_id: string }> {
  return requestJSON<{ updated: number; speaker_id: string }>('/api/segments/speaker', {
    method: 'PUT',
    json: { segment_ids: segmentIds, speaker_id: speakerId },
    fallbackError: 'Failed to reassign speaker',
  });
}

export function triggerSpeakerBackfill(stationId = ''): Promise<{ queued: number }> {
  return requestJSON<{ queued: number }>('/api/speakers/backfill', {
    method: 'POST',
    json: stationId ? { station_id: stationId } : {},
    fallbackError: 'Failed to queue speaker backfill',
  });
}

export function consolidateSpeakers(
  payload: ConsolidateSpeakersRequest,
  signal?: AbortSignal,
): Promise<ConsolidateSpeakersResponse> {
  return requestJSON<ConsolidateSpeakersResponse>('/api/speakers/consolidate', {
    method: 'POST',
    json: payload,
    signal,
    fallbackError: 'Failed to consolidate speakers',
  });
}
