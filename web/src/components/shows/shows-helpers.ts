import { html, type TemplateResult } from 'lit-html';
import type { ShowEpisode, ShowStationRow, ShowSummary } from '../../api';
import type { PlaybackSnapshot } from '../../audio-engine';

const DAY_LABELS: Record<string, string> = {
  mon: 'Mon',
  tue: 'Tue',
  wed: 'Wed',
  thu: 'Thu',
  fri: 'Fri',
  sat: 'Sat',
  sun: 'Sun',
};

export interface ShowRouteTarget {
  stationId: string;
  showKey: string;
}

export function hashTone(seed: string): number {
  let h = 0;
  for (let i = 0; i < seed.length; i++) {
    h = (h * 31 + seed.charCodeAt(i)) >>> 0;
  }
  return (h % 6) + 1;
}

export function showMonogram(name: string): string {
  const words = name
    .trim()
    .split(/\s+/)
    .filter((w) => w.length > 0 && !/^(le|la|les|de|du|des|the|of|and|et|à|au)$/i.test(w));
  if (words.length === 0) return name.slice(0, 2).toUpperCase() || 'TV';
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
  return (words[0][0] + words[1][0]).toUpperCase();
}

export function formatSchedule(
  show: Pick<ShowSummary, 'schedule_days' | 'schedule_start' | 'schedule_end'>,
): string {
  const days = show.schedule_days || [];
  let dayStr = '';
  if (days.length === 7) {
    dayStr = 'Daily';
  } else if (
    days.length === 5 &&
    ['mon', 'tue', 'wed', 'thu', 'fri'].every((d) => days.includes(d))
  ) {
    dayStr = 'Mon–Fri';
  } else if (days.length === 2 && days.includes('sat') && days.includes('sun')) {
    dayStr = 'Weekends';
  } else if (days.length > 0) {
    dayStr = days.map((d) => DAY_LABELS[d.toLowerCase()] || d).join(', ');
  }
  const timeStr =
    show.schedule_start && show.schedule_end ? `${show.schedule_start}–${show.schedule_end}` : '';
  if (dayStr && timeStr) return `${dayStr} · ${timeStr}`;
  return dayStr || timeStr || 'On-demand archive';
}

export function parseShowsPath(pathname: string): ShowRouteTarget | null {
  const trimmed = pathname.replace(/\/+$/, '');
  const parts = trimmed.split('/').filter(Boolean);
  if (parts[0] === 'shows' && parts.length >= 3) {
    return {
      stationId: decodeURIComponent(parts[1]),
      showKey: decodeURIComponent(parts.slice(2).join('/')),
    };
  }
  return null;
}

export function showPath(stationId: string, showKey: string): string {
  return `/shows/${encodeURIComponent(stationId)}/${encodeURIComponent(showKey)}`;
}

export function listenEpisodePath(
  ep: Pick<ShowEpisode, 'station_id' | 'date' | 'started_at_utc'>,
): string {
  const params = new URLSearchParams({
    station: ep.station_id,
    date: ep.date,
    at: ep.started_at_utc,
  });
  return `/listen?${params.toString()}`;
}

export function episodeKey(ep: Pick<ShowEpisode, 'station_id' | 'started_at_utc'>): string {
  return `${ep.station_id}|${ep.started_at_utc}`;
}

export function pickFeaturedShow(stations: readonly ShowStationRow[]): ShowSummary | null {
  const all: ShowSummary[] = [];
  for (const st of stations) {
    for (const sh of st.shows) all.push(sh);
  }
  if (all.length === 0) return null;
  const liveShow = all.find((s) => s.is_live);
  if (liveShow) return liveShow;
  let best = all[0];
  let bestMs = best.latest_episode_at_utc ? Date.parse(best.latest_episode_at_utc) : -1;
  for (const sh of all.slice(1)) {
    const ms = sh.latest_episode_at_utc ? Date.parse(sh.latest_episode_at_utc) : -1;
    if (ms > bestMs) {
      best = sh;
      bestMs = ms;
    }
  }
  return best;
}

export function findPlayingEpisodeKey(
  episodes: readonly ShowEpisode[],
  selectedStation: string,
  snap: Pick<PlaybackSnapshot, 'playing' | 'mode' | 'playheadMs'>,
): string {
  if (!snap.playing || snap.mode === 'live' || snap.playheadMs == null) return '';
  for (const ep of episodes) {
    if (ep.station_id !== selectedStation) continue;
    const startMs = Date.parse(ep.started_at_utc);
    const endMs = Date.parse(ep.ended_at_utc);
    if (snap.playheadMs >= startMs - 2000 && snap.playheadMs <= endMs + 2000) {
      return episodeKey(ep);
    }
  }
  return '';
}

export function renderTranscriptBadge(ep: ShowEpisode): TemplateResult {
  if (ep.transcript_status === 'done') {
    return html`<span class="badge green">Transcribed</span>`;
  }
  if (ep.transcript_status === 'partial') {
    return html`<span class="badge amber">Partial (${ep.transcribed_chunks}/${ep.chunk_count})</span>`;
  }
  return html`<span class="badge muted">Pending transcript</span>`;
}

export function scrollCarouselTrack(btn: HTMLElement, dir: -1 | 1): void {
  const shelf = btn.closest('.shelf');
  const track = shelf?.querySelector<HTMLElement>('.carousel-track');
  if (!track) return;
  const step = Math.max(260, Math.round(track.clientWidth * 0.78));
  track.scrollBy({ left: dir * step, behavior: 'smooth' });
}
