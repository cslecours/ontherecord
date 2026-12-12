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
  return `/api/clip?${params.toString()}`;
}

export function buildLiveStreamURL(station: string): string {
  return `/api/live/${encodeURIComponent(station)}`;
}
