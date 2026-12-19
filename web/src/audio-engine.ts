import type { TimelineChunk } from './api';
import { withBase } from './lib/base';
import { formatClock } from './lib/format';

export type PlaybackMode = 'dvr' | 'live';
export type LiveState = 'idle' | 'connecting' | 'playing' | 'reconnecting' | 'error';

export interface PlaybackSnapshot {
  mode: PlaybackMode;
  liveState: LiveState;
  playing: boolean;
  previewing: boolean;
  playheadMs: number | null;
  chunkIdx: number;
  currentChunk: TimelineChunk | null;
  playbackRate: number;
  notice: string;
}

export interface AudioElementLike {
  src: string;
  readonly currentSrc: string;
  preload: '' | 'none' | 'metadata' | 'auto';
  readonly paused: boolean;
  currentTime: number;
  readonly duration: number;
  playbackRate: number;
  readonly readyState: number;
  readonly error: { readonly code: number; readonly message?: string } | null;
  load(): void;
  play(): Promise<void>;
  pause(): void;
  canPlayType(type: string): string;
  getAttribute(name: string): string | null;
  removeAttribute(name: string): void;
  addEventListener(
    type: string,
    listener: EventListenerOrEventListenerObject,
    options?: boolean | AddEventListenerOptions,
  ): void;
  removeEventListener(
    type: string,
    listener: EventListenerOrEventListenerObject,
    options?: boolean | EventListenerOptions,
  ): void;
}

export interface AudioDvrEngineDeps {
  createAudio?: () => AudioElementLike;
  now?: () => number;
  setInterval?: (fn: () => void, ms: number) => number;
  clearInterval?: (id: number) => void;
  setTimeout?: (fn: () => void, ms: number) => number;
  clearTimeout?: (id: number) => void;
  headFetch?: (url: string) => Promise<{ status: number }>;
}

interface ResolvedAudioDvrEngineDeps {
  createAudio: () => AudioElementLike;
  now: () => number;
  setInterval: (fn: () => void, ms: number) => number;
  clearInterval: (id: number) => void;
  setTimeout: (fn: () => void, ms: number) => number;
  clearTimeout: (id: number) => void;
  headFetch: (url: string) => Promise<{ status: number }>;
}

interface IndexedChunk {
  chunk: TimelineChunk;
  startMs: number;
  endMs: number;
}

const MEDIA_ERR_ABORTED = 1;
const MEDIA_ERR_NETWORK = 2;
const MEDIA_ERR_DECODE = 3;
const MEDIA_ERR_SRC_NOT_SUPPORTED = 4;

function supportsOggOpus(el: AudioElementLike): boolean {
  return el.canPlayType('audio/ogg; codecs="opus"') !== '' || el.canPlayType('audio/ogg') !== '';
}

export function describeMediaError(
  code: number | undefined,
  canPlayOgg: boolean,
  httpStatus?: number,
): string | null {
  if (code === MEDIA_ERR_ABORTED) return null;
  if (httpStatus === 404) return 'Chunk file missing on server (404).';
  if (httpStatus != null && httpStatus >= 500) return `Server error loading audio (${httpStatus}).`;
  if (
    code === MEDIA_ERR_SRC_NOT_SUPPORTED &&
    (!canPlayOgg || (httpStatus != null && httpStatus >= 200 && httpStatus < 300))
  ) {
    return 'Audio playback unsupported in this browser.';
  }
  if (code === MEDIA_ERR_NETWORK) {
    return 'Network error loading audio — check connection.';
  }
  if (code === MEDIA_ERR_DECODE) {
    return 'Audio decode error — try skipping forward.';
  }
  return 'Chunk unavailable — skip forward.';
}

/**
 * Pure-TS continuous DVR audio engine using dual <audio> ping-pong pre-buffering.
 * Decouples all playback, wall-clock mapping, gap skipping, and clip preview logic
 * from the Web Component UI layer.
 */
export class AudioDvrEngine extends EventTarget {
  private readonly deps: ResolvedAudioDvrEngineDeps;
  private audioA: AudioElementLike;
  private audioB: AudioElementLike;
  private liveAudio: AudioElementLike;
  private activeSlot: 'A' | 'B' = 'A';

  private mode: PlaybackMode = 'dvr';
  private liveState: LiveState = 'idle';
  private liveStreamURL = '';
  private liveReconnectAttempts = 0;
  private liveReconnectTimer: number | null = null;
  private lastLiveClockTickSec = 0;

  private chunks: IndexedChunk[] = [];
  private timezone = 'UTC';
  private currentIdx = -1;
  private preloadedIdx = -1;
  private playheadMs: number | null = null;
  private playbackRate = 1;
  private previewEndMs: number | null = null;
  private notice = '';
  private tickTimer: number | null = null;
  private seekAC: AbortController | null = null;

  constructor(deps: AudioDvrEngineDeps = {}) {
    super();
    this.deps = {
      createAudio: deps.createAudio ?? (() => new Audio()),
      now: deps.now ?? (() => Date.now()),
      setInterval: deps.setInterval ?? ((fn, ms) => window.setInterval(fn, ms)),
      clearInterval: deps.clearInterval ?? ((id) => window.clearInterval(id)),
      setTimeout: deps.setTimeout ?? ((fn, ms) => window.setTimeout(fn, ms)),
      clearTimeout: deps.clearTimeout ?? ((id) => window.clearTimeout(id)),
      headFetch: deps.headFetch ?? ((url) => fetch(url, { method: 'HEAD' })),
    };
    this.audioA = this.deps.createAudio();
    this.audioB = this.deps.createAudio();
    this.liveAudio = this.deps.createAudio();
    this.audioA.preload = 'auto';
    this.audioB.preload = 'auto';
    this.liveAudio.preload = 'none';
    this.bindSlot(this.audioA, 'A');
    this.bindSlot(this.audioB, 'B');
    this.bindLiveAudio();
  }

  public startTicker(): void {
    if (this.tickTimer == null) {
      this.tickTimer = this.deps.setInterval(() => this.onTick(), 200);
    }
  }

  public destroy(): void {
    this.cancelPendingSeek();
    this.clearLiveReconnect();
    if (this.tickTimer != null) {
      this.deps.clearInterval(this.tickTimer);
      this.tickTimer = null;
    }
    this.audioA.pause();
    this.audioB.pause();
    this.disconnectLiveAudio();
  }

  private cancelPendingSeek(): void {
    this.seekAC?.abort();
    this.seekAC = null;
  }

  private get active(): AudioElementLike {
    return this.activeSlot === 'A' ? this.audioA : this.audioB;
  }

  private get standby(): AudioElementLike {
    return this.activeSlot === 'A' ? this.audioB : this.audioA;
  }

  public getSnapshot(): PlaybackSnapshot {
    const isLive = this.mode === 'live';
    return {
      mode: this.mode,
      liveState: this.liveState,
      playing: isLive
        ? this.liveState === 'playing' ||
          this.liveState === 'connecting' ||
          this.liveState === 'reconnecting'
        : !this.active.paused,
      previewing: !isLive && this.previewEndMs != null && !this.active.paused,
      playheadMs: isLive ? this.deps.now() : this.playheadMs,
      chunkIdx: isLive ? -1 : this.currentIdx,
      currentChunk:
        !isLive && this.currentIdx >= 0 ? (this.chunks[this.currentIdx]?.chunk ?? null) : null,
      playbackRate: this.playbackRate,
      notice: this.notice,
    };
  }

  public startLive(streamURL: string, noticeMsg = ''): void {
    this.cancelPendingSeek();
    this.clearLiveReconnect();
    this.active.pause();
    this.standby.pause();
    this.previewEndMs = null;

    this.mode = 'live';
    this.liveStreamURL = streamURL;
    this.liveReconnectAttempts = 0;
    this.liveState = 'connecting';
    this.notice = noticeMsg;
    this.openLiveConnection(streamURL);
    this.emitChange();
  }

  public stopLive(returnToDvr = true): void {
    this.clearLiveReconnect();
    this.disconnectLiveAudio();
    this.liveState = 'idle';
    if (returnToDvr) {
      this.mode = 'dvr';
      this.liveStreamURL = '';
    }
    this.emitChange();
  }

  public pause(): void {
    if (this.mode === 'live') {
      this.clearLiveReconnect();
      this.disconnectLiveAudio();
      this.liveState = 'idle';
      this.emitChange();
      return;
    }
    this.previewEndMs = null;
    this.active.pause();
    this.emitChange();
  }

  private openLiveConnection(baseURL: string): void {
    this.disconnectLiveAudio();
    const sep = baseURL.includes('?') ? '&' : '?';
    this.liveAudio.src = `${baseURL}${sep}t=${this.deps.now()}`;
    this.liveAudio.load();
    void this.liveAudio.play().catch((err) => {
      if (this.mode !== 'live' || this.liveStreamURL !== baseURL) return;
      if ((err as DOMException)?.name === 'AbortError') return;
      if ((err as DOMException)?.name === 'NotAllowedError') {
        this.liveState = 'idle';
        this.notice = 'Click Play to start live radio audio.';
        this.emitChange();
      }
    });
  }

  private disconnectLiveAudio(): void {
    this.liveAudio.pause();
    this.liveAudio.removeAttribute('src');
    this.liveAudio.load();
  }

  private clearLiveReconnect(): void {
    if (this.liveReconnectTimer != null) {
      this.deps.clearTimeout(this.liveReconnectTimer);
      this.liveReconnectTimer = null;
    }
  }

  private bindLiveAudio(): void {
    this.liveAudio.addEventListener('playing', () => {
      if (this.mode !== 'live') return;
      this.liveReconnectAttempts = 0;
      this.liveState = 'playing';
      if (this.notice.startsWith('Connecting') || this.notice.startsWith('Reconnecting')) {
        this.notice = '';
      }
      this.emitChange();
    });

    this.liveAudio.addEventListener('waiting', () => {
      if (this.mode !== 'live' || this.liveState === 'idle') return;
      if (this.liveState === 'playing') {
        this.liveState = 'connecting';
        this.emitChange();
      }
    });

    const handleDrop = () => {
      if (this.mode !== 'live' || !this.liveStreamURL || this.liveState === 'idle') return;
      if (this.liveReconnectAttempts >= 3) {
        this.disconnectLiveAudio();
        this.liveState = 'error';
        this.notice = 'Live stream disconnected — click Play to reconnect.';
        this.emitChange();
        return;
      }
      this.liveReconnectAttempts++;
      const delayMs = 2000 * 2 ** (this.liveReconnectAttempts - 1);
      this.liveState = 'reconnecting';
      this.notice = `Reconnecting live stream (${this.liveReconnectAttempts}/3)…`;
      this.emitChange();
      this.clearLiveReconnect();
      const targetURL = this.liveStreamURL;
      this.liveReconnectTimer = this.deps.setTimeout(() => {
        this.liveReconnectTimer = null;
        if (this.mode === 'live' && this.liveStreamURL === targetURL) {
          this.openLiveConnection(targetURL);
        }
      }, delayMs);
    };

    this.liveAudio.addEventListener('error', () => {
      if (this.mode !== 'live' || !this.liveAudio.getAttribute('src')) return;
      if (this.liveAudio.error?.code === MEDIA_ERR_ABORTED) return;
      handleDrop();
    });

    this.liveAudio.addEventListener('ended', () => {
      if (this.mode !== 'live' || !this.liveAudio.getAttribute('src')) return;
      handleDrop();
    });
  }

  public loadChunks(
    chunks: TimelineChunk[],
    timezone: string,
    opts: { preserveLive?: boolean } = {},
  ): void {
    this.cancelPendingSeek();
    this.active.pause();
    this.standby.pause();
    if (!opts.preserveLive && this.mode === 'live') {
      this.clearLiveReconnect();
      this.disconnectLiveAudio();
      this.mode = 'dvr';
      this.liveState = 'idle';
      this.liveStreamURL = '';
    }
    this.chunks = chunks.map((chunk) => ({
      chunk,
      startMs: Date.parse(chunk.started_at_utc),
      endMs: Date.parse(chunk.ended_at_utc),
    }));
    this.timezone = timezone;
    this.currentIdx = -1;
    this.preloadedIdx = -1;
    this.playheadMs = null;
    this.previewEndMs = null;
    if (!opts.preserveLive) {
      this.notice = '';
    }
    this.emitChange();
  }

  public setPlaybackRate(rate: number): void {
    this.playbackRate = rate;
    this.active.playbackRate = rate;
    this.emitChange();
  }

  public setNotice(msg: string): void {
    this.notice = msg;
    this.emitChange();
  }

  public togglePlay(): void {
    if (this.mode === 'live') {
      if (this.liveState === 'idle' || this.liveState === 'error') {
        if (this.liveStreamURL) {
          this.startLive(this.liveStreamURL, 'Connecting to live stream…');
        }
      } else {
        this.pause();
      }
      return;
    }
    if (this.chunks.length === 0) return;
    this.previewEndMs = null;
    if (this.active.paused) {
      if (this.currentIdx < 0 || this.active.error != null) {
        this.seek(this.playheadMs ?? this.chunks[0].startMs, true);
        return;
      }
      this.active.playbackRate = this.playbackRate;
      void this.active.play().catch(() => {});
    } else {
      this.active.pause();
    }
    this.emitChange();
  }

  public skipBy(deltaSec: number): void {
    if (this.mode === 'live' || this.playheadMs == null) return;
    this.previewEndMs = null;
    this.seek(this.playheadMs + deltaSec * 1000, !this.active.paused);
  }

  public previewRange(startMs: number, endMs: number): void {
    if (this.mode === 'live') {
      this.stopLive(true);
    }
    this.previewEndMs = endMs;
    this.seek(startMs, true);
    this.setNotice('Previewing clip selection…');
  }

  /**
   * Synchronously primes the active HTMLAudioElement inside a user click gesture so
   * subsequent async audio.play() calls (after fetchTimeline / loadedmetadata) are
   * never blocked by browser autoplay policies.
   */
  public unlock(): void {
    const a = this.active;
    if (!a.paused) return;
    if (!a.getAttribute('src')) {
      // Minimal valid silent WAV (44 bytes) to unlock the element without network I/O.
      a.src = 'data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YQAAAAA=';
    }
    const p = a.play();
    if (p && typeof p.then === 'function') {
      p.then(() => {
        if (this.currentIdx < 0) {
          a.pause();
        }
      }).catch(() => {});
    }
  }

  public seek(targetMs: number, autoplay: boolean): void {
    if (this.mode === 'live') {
      this.clearLiveReconnect();
      this.disconnectLiveAudio();
      this.mode = 'dvr';
      this.liveState = 'idle';
      this.liveStreamURL = '';
    }
    if (this.chunks.length === 0) return;
    const { idx, clampedMs, jumpedGap } = this.findChunkForMs(targetMs);
    if (idx < 0) return;

    const entry = this.chunks[idx];
    const { chunk, startMs } = entry;
    const offsetSec = Math.max(0, Math.min(chunk.duration_sec - 0.1, (clampedMs - startMs) / 1000));

    this.notice = jumpedGap
      ? `Skipped off-air gap to ${formatClock(clampedMs, this.timezone)}`
      : '';

    const audio = this.active;
    const audioUrl = withBase(chunk.audio_url);
    const sameChunk = idx === this.currentIdx && audio.getAttribute('src') === audioUrl;

    this.cancelPendingSeek();
    this.currentIdx = idx;
    this.playheadMs = clampedMs;
    this.preloadedIdx = -1;

    if (sameChunk && audio.readyState >= 1) {
      audio.currentTime = offsetSec;
      audio.playbackRate = this.playbackRate;
      if (autoplay) {
        void audio.play().catch((err) => {
          if ((err as DOMException)?.name === 'NotAllowedError') {
            this.notice = 'Playback blocked by browser — click Play in the dock.';
            this.emitChange();
          }
        });
      }
    } else {
      audio.pause();
      audio.src = audioUrl;
      audio.playbackRate = this.playbackRate;
      const ac = new AbortController();
      this.seekAC = ac;
      const startAtOffset = () => {
        if (ac.signal.aborted) return;
        this.seekAC = null;
        try {
          audio.currentTime = offsetSec;
        } catch {
          // ignore
        }
        audio.playbackRate = this.playbackRate;
        if (autoplay) {
          void audio.play().catch((err) => {
            if ((err as DOMException)?.name === 'AbortError') return;
            if ((err as DOMException)?.name === 'NotAllowedError') {
              this.notice = 'Playback blocked by browser — click Play in the dock.';
              this.emitChange();
            }
          });
        }
      };
      audio.addEventListener('loadedmetadata', startAtOffset, { once: true, signal: ac.signal });
      audio.load();
    }

    this.emitChange();
  }

  private findChunkForMs(ms: number): { idx: number; clampedMs: number; jumpedGap: boolean } {
    let lo = 0;
    let hi = this.chunks.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (this.chunks[mid].endMs < ms) {
        lo = mid + 1;
      } else {
        hi = mid;
      }
    }
    if (lo < this.chunks.length) {
      const c = this.chunks[lo];
      if (ms >= c.startMs) return { idx: lo, clampedMs: ms, jumpedGap: false };
      return { idx: lo, clampedMs: c.startMs, jumpedGap: true };
    }
    const lastIdx = this.chunks.length - 1;
    const last = this.chunks[lastIdx];
    const clamped = Math.max(last.startMs, last.endMs - 1000);
    return { idx: lastIdx, clampedMs: clamped, jumpedGap: true };
  }

  private bindSlot(el: AudioElementLike, slot: 'A' | 'B'): void {
    el.addEventListener('play', () => {
      if (this.activeSlot === slot) this.emitChange();
    });
    el.addEventListener('pause', () => {
      if (this.activeSlot === slot) this.emitChange();
    });
    el.addEventListener('ended', () => {
      if (this.activeSlot === slot) this.advanceNext();
    });
    el.addEventListener('error', () => {
      if (this.activeSlot !== slot) return;
      const code = el.error?.code;
      if (code === MEDIA_ERR_ABORTED) return;
      const src = el.currentSrc || el.getAttribute('src') || '';
      const canPlay = supportsOggOpus(el);
      console.warn('[ontherecord audio error]', {
        code,
        message: el.error?.message,
        canPlayOgg: canPlay,
        src,
      });

      if (code === MEDIA_ERR_SRC_NOT_SUPPORTED && canPlay && src) {
        const expectedIdx = this.currentIdx;
        void this.deps
          .headFetch(src)
          .then((res) => {
            if (this.activeSlot !== slot || this.currentIdx !== expectedIdx) return;
            const msg = describeMediaError(code, canPlay, res.status);
            if (msg) this.setNotice(msg);
          })
          .catch(() => {
            if (this.activeSlot !== slot || this.currentIdx !== expectedIdx) return;
            this.setNotice('Network error loading audio — check connection.');
          });
        return;
      }

      const msg = describeMediaError(code, canPlay);
      if (msg) this.setNotice(msg);
    });
  }

  private advanceNext(): void {
    const nextIdx = this.currentIdx + 1;
    if (nextIdx >= this.chunks.length) {
      this.previewEndMs = null;
      this.setNotice('Reached the end of recordings for this date.');
      return;
    }

    const prev = this.chunks[this.currentIdx];
    const next = this.chunks[nextIdx];
    const gapMs = next.startMs - prev.endMs;
    this.notice =
      gapMs > 15_000 ? `Jumped off-air gap to ${formatClock(next.startMs, this.timezone)}` : '';

    // Seamless swap when standby element already pre-buffered the next chunk.
    if (this.preloadedIdx === nextIdx && this.standby.readyState >= 2) {
      this.cancelPendingSeek();
      this.active.pause();
      this.activeSlot = this.activeSlot === 'A' ? 'B' : 'A';
      this.currentIdx = nextIdx;
      this.preloadedIdx = -1;
      this.active.currentTime = 0;
      this.active.playbackRate = this.playbackRate;
      void this.active.play().catch(() => {});
      this.playheadMs = next.startMs;
      this.emitChange();
      return;
    }

    this.seek(next.startMs, true);
  }

  private onTick(): void {
    if (this.mode === 'live') {
      const nowSec = Math.floor(this.deps.now() / 1000);
      if (nowSec !== this.lastLiveClockTickSec) {
        this.lastLiveClockTickSec = nowSec;
        this.emitChange();
      }
      return;
    }
    if (this.currentIdx < 0 || this.active.paused) return;
    const entry = this.chunks[this.currentIdx];
    if (!entry || Number.isNaN(this.active.currentTime)) return;

    this.playheadMs = entry.startMs + Math.round(this.active.currentTime * 1000);

    if (this.previewEndMs != null && this.playheadMs >= this.previewEndMs) {
      this.active.pause();
      this.previewEndMs = null;
      this.notice = 'Clip preview finished.';
    }

    const remaining = entry.chunk.duration_sec - this.active.currentTime;
    const nextIdx = this.currentIdx + 1;
    if (remaining <= 15 && nextIdx < this.chunks.length && this.preloadedIdx !== nextIdx) {
      this.standby.src = withBase(this.chunks[nextIdx].chunk.audio_url);
      this.standby.load();
      this.preloadedIdx = nextIdx;
    }

    this.emitChange();
  }

  private emitChange(): void {
    this.dispatchEvent(new CustomEvent<PlaybackSnapshot>('change', { detail: this.getSnapshot() }));
  }
}
