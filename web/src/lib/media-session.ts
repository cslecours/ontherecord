import type { PlaybackSnapshot } from '../audio-engine';

export interface MediaSessionContext {
  snapshot: PlaybackSnapshot;
  stationName: string;
  liveShowName?: string;
  selectedDate?: string;
  activeSpeakerName?: string;
}

export interface MediaMetadataDescriptor {
  title: string;
  artist: string;
  album: string;
  artwork: MediaImage[];
}

const DEFAULT_ARTWORK: MediaImage[] = [
  { src: '/icon-192.png', sizes: '192x192', type: 'image/png' },
  { src: '/icon-512.png', sizes: '512x512', type: 'image/png' },
];

/**
 * Pure builder for OS lock-screen / CarPlay / notification MediaMetadata.
 */
export function buildMediaMetadataDescriptor(ctx: MediaSessionContext): MediaMetadataDescriptor {
  const station = ctx.stationName.trim() || 'ontherecord';
  const isLive = ctx.snapshot.mode === 'live';
  const show = isLive
    ? (ctx.liveShowName || '').trim()
    : (ctx.snapshot.currentChunk?.show_name || '').trim();
  const speaker = isLive ? '' : (ctx.activeSpeakerName || '').trim();

  const title = isLive ? (show ? `LIVE · ${show}` : `LIVE · ${station}`) : show || station;

  const artistParts = [station];
  if (speaker) artistParts.push(speaker);
  const artist = artistParts.join(' · ');

  const album = isLive
    ? 'ontherecord · Live'
    : ctx.selectedDate
      ? `ontherecord · ${ctx.selectedDate}`
      : 'ontherecord';

  return {
    title,
    artist,
    album,
    artwork: DEFAULT_ARTWORK,
  };
}

export interface MediaSessionActions {
  onPlay: () => void;
  onPause: () => void;
  onSeekBackward: (offsetSec: number) => void;
  onSeekForward: (offsetSec: number) => void;
  onSeekTo?: (seekTimeSec: number) => void;
  onPreviousTrack: () => void;
  onNextTrack: () => void;
}

interface PositionSnapshot {
  kind: 'live' | 'dvr';
  chunkId: string;
  duration: number;
  position: number;
  playbackRate: number;
  playing: boolean;
  updatedAtMs: number;
}

export class MediaSessionBridge {
  private lastKey = '';
  private lastPosition: PositionSnapshot | null = null;
  private handlersBound = false;

  public bindHandlers(actions: MediaSessionActions): void {
    if (this.handlersBound) return;
    if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) return;
    this.handlersBound = true;
    const ms = navigator.mediaSession;
    const safeSet = (action: MediaSessionAction, handler: MediaSessionActionHandler | null) => {
      try {
        ms.setActionHandler(action, handler);
      } catch {
        // Ignore actions unsupported by the current browser / OS.
      }
    };

    safeSet('play', () => actions.onPlay());
    safeSet('pause', () => actions.onPause());
    safeSet('stop', () => actions.onPause());
    // Enforce explicit ±15s broadcast skip rather than browser-default 10s offsets.
    safeSet('seekbackward', () => actions.onSeekBackward(15));
    safeSet('seekforward', () => actions.onSeekForward(15));
    if (actions.onSeekTo) {
      safeSet('seekto', (details) => {
        if (typeof details?.seekTime === 'number' && Number.isFinite(details.seekTime)) {
          actions.onSeekTo?.(details.seekTime);
        }
      });
    }
    safeSet('previoustrack', () => actions.onPreviousTrack());
    safeSet('nexttrack', () => actions.onNextTrack());
  }

  public sync(ctx: MediaSessionContext, nowMs: number = Date.now()): void {
    if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) return;
    const ms = navigator.mediaSession;
    const snap = ctx.snapshot;

    if (!snap.playing && snap.playheadMs == null && snap.mode !== 'live') {
      ms.playbackState = 'none';
      this.lastPosition = null;
      return;
    }

    const desc = buildMediaMetadataDescriptor(ctx);
    const key = `${desc.title}|${desc.artist}|${desc.album}`;
    if (key !== this.lastKey && typeof MediaMetadata !== 'undefined') {
      this.lastKey = key;
      try {
        ms.metadata = new MediaMetadata({
          title: desc.title,
          artist: desc.artist,
          album: desc.album,
          artwork: desc.artwork,
        });
      } catch {
        // Ignore MediaMetadata errors in restricted contexts.
      }
    }

    ms.playbackState = snap.playing ? 'playing' : 'paused';

    if (typeof ms.setPositionState === 'function') {
      try {
        if (snap.mode === 'live' || !snap.currentChunk || snap.playheadMs == null) {
          if (this.lastPosition?.kind !== 'live') {
            ms.setPositionState();
            this.lastPosition = {
              kind: 'live',
              chunkId: '',
              duration: 0,
              position: 0,
              playbackRate: 1,
              playing: snap.playing,
              updatedAtMs: nowMs,
            };
          }
        } else {
          const startMs = Date.parse(snap.currentChunk.started_at_utc);
          const endMs = Date.parse(snap.currentChunk.ended_at_utc);
          const duration = Math.max(
            1,
            snap.currentChunk.duration_sec || (endMs - startMs) / 1000 || 0,
          );
          const rawPos = (snap.playheadMs - startMs) / 1000;
          const position = Math.max(0, Math.min(duration, Number.isFinite(rawPos) ? rawPos : 0));
          const playbackRate =
            Number.isFinite(snap.playbackRate) && snap.playbackRate > 0 ? snap.playbackRate : 1;

          const prev = this.lastPosition;
          let shouldUpdate =
            prev?.kind !== 'dvr' ||
            prev.chunkId !== snap.currentChunk.id ||
            prev.duration !== duration ||
            prev.playbackRate !== playbackRate ||
            prev.playing !== snap.playing;
          if (!shouldUpdate && prev) {
            const elapsedSec = Math.max(0, (nowMs - prev.updatedAtMs) / 1000);
            const expectedPos = prev.playing
              ? Math.min(duration, prev.position + elapsedSec * prev.playbackRate)
              : prev.position;
            if (Math.abs(position - expectedPos) > 1.5 || elapsedSec >= 10) {
              shouldUpdate = true;
            }
          }
          if (shouldUpdate) {
            ms.setPositionState({ duration, position, playbackRate });
            this.lastPosition = {
              kind: 'dvr',
              chunkId: snap.currentChunk.id,
              duration,
              position,
              playbackRate,
              playing: snap.playing,
              updatedAtMs: nowMs,
            };
          }
        }
      } catch {
        // Ignore setPositionState errors if duration/position is transiently invalid.
      }
    }
  }
}
