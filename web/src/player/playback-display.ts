import type { StationView, TimelineResponse } from '../api';
import type { PlaybackSnapshot } from '../audio-engine';
import { formatClock, formatTimeHover } from '../lib/format';

export type PlaybackDotState = 'preview' | 'playing' | 'live' | 'paused';

export interface PlaybackDisplayInput {
  snap: PlaybackSnapshot;
  timeline: TimelineResponse | null;
  stationView: StationView | null;
  selectedStation: string;
  fallbackTimezone: string;
  nowMs?: number;
}

export interface PlaybackDisplayState {
  isLive: boolean;
  hasTime: boolean;
  clockText: string;
  clockLocal: string;
  clockUtc: string;
  showText: string;
  deckMetaText: string;
  dockMetaText: string;
  dockTitle: string;
  dotState: PlaybackDotState;
}

/**
 * Pure projection of PlaybackSnapshot + timeline/station context into the
 * clock, tooltip, show title, metadata, and status-dot state shared by
 * `<otr-player>` and `<otr-player-dock>`.
 */
export function describePlaybackDisplay(input: PlaybackDisplayInput): PlaybackDisplayState {
  const { snap, timeline, stationView, selectedStation, fallbackTimezone } = input;
  const isLive = snap.mode === 'live';

  const dotState: PlaybackDotState = isLive
    ? snap.playing
      ? 'live'
      : 'paused'
    : snap.previewing
      ? 'preview'
      : snap.playing
        ? 'playing'
        : 'paused';

  if (isLive) {
    const tz = timeline?.timezone || fallbackTimezone;
    const nowMs = snap.playheadMs ?? input.nowMs ?? Date.now();
    const hover = formatTimeHover(nowMs);
    const stName = stationView?.Name || timeline?.station.name || selectedStation || 'Radio';
    const liveShow = stationView?.State?.current_show_name || 'Live Radio';
    const stateSuffix =
      snap.liveState === 'connecting'
        ? ' · Connecting…'
        : snap.liveState === 'reconnecting'
          ? ' · Reconnecting…'
          : '';
    const showText = `${stName} · ${liveShow}${stateSuffix}`;
    return {
      isLive: true,
      hasTime: true,
      clockText: formatClock(nowMs, tz, true),
      clockLocal: hover.local,
      clockUtc: hover.utc,
      showText,
      deckMetaText: 'Real-time stream',
      dockMetaText: 'LIVE',
      dockTitle: `${showText} (Live)`,
      dotState,
    };
  }

  if (timeline && snap.playheadMs != null) {
    const hover = formatTimeHover(snap.playheadMs);
    const showName = snap.currentChunk?.show_name || 'Recorded Broadcast';
    const showText = `${timeline.station.name} · ${showName}`;
    return {
      isLive: false,
      hasTime: true,
      clockText: formatClock(snap.playheadMs, timeline.timezone, true),
      clockLocal: hover.local,
      clockUtc: hover.utc,
      showText,
      deckMetaText: `${timeline.date} · ${timeline.timezone}`,
      dockMetaText: timeline.date,
      dockTitle: `${showText} · ${timeline.date}`,
      dotState,
    };
  }

  if (timeline) {
    return {
      isLive: false,
      hasTime: false,
      clockText: '--:--:--',
      clockLocal: '',
      clockUtc: '',
      showText: timeline.station.name,
      deckMetaText: `${timeline.date} · ${timeline.timezone}`,
      dockMetaText: timeline.date,
      dockTitle: `${timeline.station.name} · ${timeline.date}`,
      dotState,
    };
  }

  return {
    isLive: false,
    hasTime: false,
    clockText: '--:--:--',
    clockLocal: '',
    clockUtc: '',
    showText: 'Loading player…',
    deckMetaText: '',
    dockMetaText: '',
    dockTitle: 'Open Listen view',
    dotState,
  };
}
