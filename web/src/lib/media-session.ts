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

export interface ExternalMediaSessionContext {
  title: string;
  artist: string;
  album?: string;
  playing: boolean;
  durationSec?: number;
  positionSec?: number;
  onPlay: () => void;
  onPause: () => void;
  onSeekTo?: (seekTimeSec: number) => void;
}

interface PositionSnapshot {
  kind: 'live' | 'dvr' | 'external';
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
  private actions: MediaSessionActions | null = null;
  private boundMode: 'none' | 'dvr' | 'live' | 'external' = 'none';
  private externalActive = false;

  private safeSetAction(
    ms: MediaSession,
    action: MediaSessionAction,
    handler: MediaSessionActionHandler | null,
  ): void {
    try {
      ms.setActionHandler(action, handler);
    } catch {
      // Ignore actions unsupported by the current browser / OS.
    }
  }

  private applyModeHandlers(mode: 'dvr' | 'live'): void {
    if (!this.actions || this.boundMode === mode) return;
    if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) return;
    const ms = navigator.mediaSession;
    const actions = this.actions;
    this.boundMode = mode;

    this.safeSetAction(ms, 'play', () => actions.onPlay());
    this.safeSetAction(ms, 'pause', () => actions.onPause());
    this.safeSetAction(ms, 'stop', () => actions.onPause());

    if (mode === 'live') {
      // Clear DVR seek/skip handlers so lock screens and CarPlay do not show dead buttons on live streams.
      this.safeSetAction(ms, 'seekbackward', null);
      this.safeSetAction(ms, 'seekforward', null);
      this.safeSetAction(ms, 'seekto', null);
      this.safeSetAction(ms, 'previoustrack', null);
      this.safeSetAction(ms, 'nexttrack', null);
      return;
    }

    // Enforce explicit ±15s broadcast skip rather than browser-default 10s offsets.
    this.safeSetAction(ms, 'seekbackward', () => actions.onSeekBackward(15));
    this.safeSetAction(ms, 'seekforward', () => actions.onSeekForward(15));
    if (actions.onSeekTo) {
      this.safeSetAction(ms, 'seekto', (details) => {
        if (typeof details?.seekTime === 'number' && Number.isFinite(details.seekTime)) {
          actions.onSeekTo?.(details.seekTime);
        }
      });
    } else {
      this.safeSetAction(ms, 'seekto', null);
    }
    this.safeSetAction(ms, 'previoustrack', () => actions.onPreviousTrack());
    this.safeSetAction(ms, 'nexttrack', () => actions.onNextTrack());
  }

  public bindHandlers(actions: MediaSessionActions): void {
    if (this.actions) return;
    if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) return;
    this.actions = actions;
    this.applyModeHandlers('dvr');
  }

  public syncExternal(ctx: ExternalMediaSessionContext, nowMs: number = Date.now()): void {
    if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) return;
    const ms = navigator.mediaSession;
    this.externalActive = true;

    // Bind handlers directly to the external audio source (e.g. inline saved clip player).
    this.boundMode = 'external';
    this.safeSetAction(ms, 'play', () => ctx.onPlay());
    this.safeSetAction(ms, 'pause', () => ctx.onPause());
    this.safeSetAction(ms, 'stop', () => ctx.onPause());
    this.safeSetAction(ms, 'seekbackward', null);
    this.safeSetAction(ms, 'seekforward', null);
    this.safeSetAction(ms, 'previoustrack', null);
    this.safeSetAction(ms, 'nexttrack', null);
    if (ctx.onSeekTo) {
      this.safeSetAction(ms, 'seekto', (details) => {
        if (typeof details?.seekTime === 'number' && Number.isFinite(details.seekTime)) {
          ctx.onSeekTo?.(details.seekTime);
        }
      });
    } else {
      this.safeSetAction(ms, 'seekto', null);
    }

    const title = ctx.title.trim() || 'Saved Clip';
    const artist = ctx.artist.trim() || 'ontherecord';
    const album = (ctx.album || 'ontherecord · Saved Clip').trim();
    const key = `ext|${title}|${artist}|${album}`;
    if (key !== this.lastKey && typeof MediaMetadata !== 'undefined') {
      this.lastKey = key;
      try {
        ms.metadata = new MediaMetadata({
          title,
          artist,
          album,
          artwork: DEFAULT_ARTWORK,
        });
      } catch {
        // Ignore MediaMetadata errors in restricted contexts.
      }
    }

    ms.playbackState = ctx.playing ? 'playing' : 'paused';

    if (typeof ms.setPositionState === 'function') {
      const dur = ctx.durationSec;
      if (typeof dur === 'number' && Number.isFinite(dur) && dur > 0) {
        const position = Math.max(
          0,
          Math.min(
            dur,
            typeof ctx.positionSec === 'number' && Number.isFinite(ctx.positionSec)
              ? ctx.positionSec
              : 0,
          ),
        );
        const prev = this.lastPosition;
        let shouldUpdate =
          prev?.kind !== 'external' ||
          prev.chunkId !== key ||
          prev.duration !== dur ||
          prev.playing !== ctx.playing;
        if (!shouldUpdate && prev) {
          const elapsedSec = Math.max(0, (nowMs - prev.updatedAtMs) / 1000);
          const expectedPos = prev.playing
            ? Math.min(dur, prev.position + elapsedSec)
            : prev.position;
          if (Math.abs(position - expectedPos) > 1.5 || elapsedSec >= 10) {
            shouldUpdate = true;
          }
        }
        if (shouldUpdate) {
          try {
            ms.setPositionState({ duration: dur, position, playbackRate: 1 });
            this.lastPosition = {
              kind: 'external',
              chunkId: key,
              duration: dur,
              position,
              playbackRate: 1,
              playing: ctx.playing,
              updatedAtMs: nowMs,
            };
          } catch {
            // Ignore transient invalid position state.
          }
        }
      }
    }
  }

  public releaseExternal(): void {
    if (!this.externalActive) return;
    this.externalActive = false;
    this.lastKey = '';
    this.lastPosition = null;
    this.boundMode = 'none';
  }

  public sync(ctx: MediaSessionContext, nowMs: number = Date.now()): void {
    if (this.externalActive) return;
    if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) return;
    const ms = navigator.mediaSession;
    const snap = ctx.snapshot;

    this.applyModeHandlers(snap.mode === 'live' ? 'live' : 'dvr');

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
