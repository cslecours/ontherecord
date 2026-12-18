import type { AudioElementLike, PlaybackSnapshot } from '../audio-engine';
import { type PlayerController, playerController } from '../player-controller';
import { formatDateISO } from './format';
import type { ExternalMediaSessionContext } from './media-session';

export interface ListenTarget {
  stationId: string;
  timestampMs: number;
  timezone: string;
  leadInMs?: number;
  query?: string;
}

/** Builds URLSearchParams for seeking the DVR player to a station timestamp. */
export function buildListenSearchParams(target: ListenTarget): URLSearchParams {
  const jumpMs = Math.max(0, target.timestampMs - (target.leadInMs ?? 0));
  const params = new URLSearchParams({
    station: target.stationId,
    date: formatDateISO(jumpMs, target.timezone),
    at: new Date(jumpMs).toISOString(),
  });
  if (target.query) {
    params.set('q', target.query);
  }
  return params;
}

/** Builds a `/listen?...` deep-link path for a station timestamp. */
export function buildListenPath(target: ListenTarget): string {
  return `/listen?${buildListenSearchParams(target).toString()}`;
}

export interface InlineAudioTrack {
  id: string;
  src: string;
  durationSec: number;
  mediaSession?: {
    title: string;
    artist: string;
    album: string;
  };
}

export interface InlineAudioPlayerControllerDeps {
  on: PlayerController['on'];
  pauseForExternalPlayback: () => void;
  syncExternalMediaSession: (ctx: ExternalMediaSessionContext) => void;
  releaseExternalMediaSession: () => void;
  setNotice: (msg: string) => void;
}

export interface InlineAudioPlayerOptions {
  onChange: () => void;
  errorNotice?: string;
  audio?: AudioElementLike;
  controller?: InlineAudioPlayerControllerDeps;
}

export interface InlineAudioProgress {
  currentSec: number;
  durationSec: number;
  pct: number;
}

/**
 * Coordinates a single shared `<audio>` element across a list of cards/rows
 * (e.g., saved clips), enforcing mutual exclusion with the persistent DVR player
 * and syncing OS Media Session controls.
 */
export class InlineAudioPlayer {
  private readonly audio: AudioElementLike;
  private readonly controller: InlineAudioPlayerControllerDeps;
  private readonly onChange: () => void;
  private readonly errorNotice: string;
  private readonly ac = new AbortController();

  private currentTrack: InlineAudioTrack | null = null;
  private playing = false;
  private currentSec = 0;
  private durationSec = 0;
  private pausedByExternal = false;

  constructor(opts: InlineAudioPlayerOptions) {
    this.audio = opts.audio ?? new Audio();
    this.audio.preload = 'none';
    this.controller = opts.controller ?? playerController;
    this.onChange = opts.onChange;
    this.errorNotice = opts.errorNotice ?? 'Audio unavailable for inline playback.';

    const { signal } = this.ac;

    this.audio.addEventListener(
      'play',
      () => {
        this.pausedByExternal = false;
        this.playing = true;
        this.onChange();
        this.syncMediaSession();
      },
      { signal },
    );

    this.audio.addEventListener(
      'pause',
      () => {
        this.playing = false;
        this.onChange();
        if (this.pausedByExternal) {
          this.pausedByExternal = false;
        } else if (this.currentTrack) {
          this.syncMediaSession();
        }
      },
      { signal },
    );

    this.audio.addEventListener(
      'ended',
      () => {
        this.playing = false;
        this.currentSec = 0;
        this.onChange();
        this.controller.releaseExternalMediaSession();
      },
      { signal },
    );

    this.audio.addEventListener(
      'timeupdate',
      () => {
        this.currentSec = this.audio.currentTime || 0;
        if (Number.isFinite(this.audio.duration) && this.audio.duration > 0) {
          this.durationSec = this.audio.duration;
        }
        this.onChange();
        if (this.playing) {
          this.syncMediaSession();
        }
      },
      { signal },
    );

    this.audio.addEventListener(
      'error',
      () => {
        this.playing = false;
        this.onChange();
        this.controller.releaseExternalMediaSession();
        if (this.errorNotice) {
          this.controller.setNotice(this.errorNotice);
        }
      },
      { signal },
    );
  }

  public connect(signal: AbortSignal): void {
    this.controller.on(
      'external-pause',
      () => {
        if (this.playing) {
          this.pausedByExternal = true;
          this.audio.pause();
        }
      },
      signal,
    );
  }

  public get activeId(): string | null {
    return this.currentTrack?.id ?? null;
  }

  public isCurrent(id: string): boolean {
    return this.currentTrack?.id === id;
  }

  public isPlaying(id: string): boolean {
    return this.currentTrack?.id === id && this.playing;
  }

  public progressFor(id: string, fallbackDurationSec: number): InlineAudioProgress {
    const isCur = this.currentTrack?.id === id;
    const durationSec = isCur && this.durationSec > 0 ? this.durationSec : fallbackDurationSec;
    const currentSec = isCur ? this.currentSec : 0;
    const pct = durationSec > 0 ? Math.min(100, (currentSec / durationSec) * 100) : 0;
    return { currentSec, durationSec, pct };
  }

  public toggle(track: InlineAudioTrack): void {
    if (this.currentTrack?.id === track.id && this.playing) {
      this.audio.pause();
      return;
    }

    this.controller.pauseForExternalPlayback();
    if (this.currentTrack?.id !== track.id) {
      this.currentTrack = track;
      this.currentSec = 0;
      this.durationSec = track.durationSec;
      this.audio.src = track.src;
      this.audio.load();
    } else {
      this.currentTrack = track;
    }
    void this.audio.play().catch(() => {});
    this.onChange();
  }

  public seek(track: InlineAudioTrack, ratio: number): void {
    const clamped = Math.max(0, Math.min(1, ratio));
    if (this.currentTrack?.id !== track.id) {
      this.toggle(track);
    }
    const dur =
      Number.isFinite(this.audio.duration) && this.audio.duration > 0
        ? this.audio.duration
        : track.durationSec;
    if (dur > 0) {
      try {
        const nextTime = clamped * dur;
        this.audio.currentTime = nextTime;
        this.currentSec = nextTime;
        this.onChange();
      } catch {
        // Ignore if audio metadata is not ready yet.
      }
    }
  }

  public stop(): void {
    const hadMedia =
      this.currentTrack !== null || this.playing || this.audio.getAttribute('src') !== null;
    this.pausedByExternal = true;
    this.audio.pause();
    if (hadMedia) {
      this.audio.removeAttribute('src');
      this.audio.load();
    }
    this.currentTrack = null;
    this.playing = false;
    this.currentSec = 0;
    this.durationSec = 0;
    if (hadMedia) {
      this.controller.releaseExternalMediaSession();
    }
  }

  public dispose(): void {
    this.stop();
    this.ac.abort();
  }

  private syncMediaSession(): void {
    const track = this.currentTrack;
    if (!track?.mediaSession) return;
    const dur =
      Number.isFinite(this.audio.duration) && this.audio.duration > 0
        ? this.audio.duration
        : this.durationSec || track.durationSec;
    this.controller.syncExternalMediaSession({
      title: track.mediaSession.title,
      artist: track.mediaSession.artist,
      album: track.mediaSession.album,
      playing: this.playing,
      durationSec: dur,
      positionSec: this.currentSec,
      onPlay: () => {
        this.controller.pauseForExternalPlayback();
        void this.audio.play().catch(() => {});
      },
      onPause: () => {
        this.audio.pause();
      },
      onSeekTo: (seekSec) => {
        if (dur > 0) {
          try {
            this.audio.currentTime = Math.max(0, Math.min(dur, seekSec));
          } catch {
            // Ignore if metadata is not ready yet.
          }
        }
      },
    });
  }
}

export interface InlineDvrControllerDeps {
  on: PlayerController['on'];
  getSnapshot: () => Pick<PlaybackSnapshot, 'playing'>;
  unlockAudio: () => void;
  togglePlay: () => void;
  openFromRouteSearch: (search: string) => Promise<void>;
}

export interface InlineDvrPlayerOptions {
  onChange: () => void;
  onError?: (message: string) => void;
  controller?: InlineDvrControllerDeps;
}

/**
 * Coordinates inline play/pause/loading button state for views that play audio
 * samples through the persistent DVR `playerController`.
 */
export class InlineDvrPlayer {
  private readonly controller: InlineDvrControllerDeps;
  private readonly onChange: () => void;
  private readonly onError?: (message: string) => void;

  private playingId: string | null = null;
  private loadingId: string | null = null;
  private playSeq = 0;

  constructor(opts: InlineDvrPlayerOptions) {
    this.controller = opts.controller ?? playerController;
    this.onChange = opts.onChange;
    this.onError = opts.onError;
  }

  public connect(signal: AbortSignal): void {
    this.controller.on(
      'playback',
      (snap) => {
        if (!snap.playing && this.playingId && !this.loadingId) {
          this.playingId = null;
          this.onChange();
        } else if (snap.playing && this.playingId) {
          this.onChange();
        }
      },
      signal,
    );
  }

  public isPlaying(id: string): boolean {
    return this.playingId === id && this.controller.getSnapshot().playing;
  }

  public isLoading(id: string): boolean {
    return this.loadingId === id;
  }

  public pauseIfPlaying(id: string): boolean {
    if (!this.isPlaying(id)) return false;
    this.controller.togglePlay();
    this.playingId = null;
    this.onChange();
    return true;
  }

  public clearActive(): void {
    if (!this.playingId && !this.loadingId) return;
    this.playSeq += 1;
    this.playingId = null;
    this.loadingId = null;
    this.onChange();
  }

  public async play(
    id: string,
    resolveTarget: () => Promise<ListenTarget | null> | ListenTarget | null,
    fallbackError = 'Could not play audio',
  ): Promise<boolean> {
    this.controller.unlockAudio();
    const seq = ++this.playSeq;
    this.loadingId = id;
    this.playingId = id;
    this.onChange();
    try {
      const target = await resolveTarget();
      if (seq !== this.playSeq) return false;
      if (!target) {
        this.playingId = null;
        return false;
      }
      await this.controller.openFromRouteSearch(buildListenSearchParams(target).toString());
      return seq === this.playSeq;
    } catch (err) {
      if (seq === this.playSeq) {
        this.playingId = null;
        this.onError?.(err instanceof Error ? err.message : fallbackError);
      }
      return false;
    } finally {
      if (seq === this.playSeq) {
        this.loadingId = null;
        this.onChange();
      }
    }
  }

  public playDetached(target: ListenTarget): void {
    if (this.playingId || this.loadingId) {
      this.playSeq += 1;
      this.playingId = null;
      this.loadingId = null;
      this.onChange();
    }
    this.controller.unlockAudio();
    void this.controller.openFromRouteSearch(buildListenSearchParams(target).toString());
  }
}
