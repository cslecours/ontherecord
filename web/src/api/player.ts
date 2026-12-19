import { withBase } from '../lib/base';

export function buildClipURL(
  station: string,
  startMs: number,
  endMs: number,
  format: 'ogg' | 'mp3',
): string {
  const params = new URLSearchParams({
    station,
    start: new Date(startMs).toISOString(),
    end: new Date(endMs).toISOString(),
    format,
  });
  return withBase(`/api/clip?${params.toString()}`);
}

export function buildLiveStreamURL(station: string): string {
  return withBase(`/api/live/${encodeURIComponent(station)}`);
}
