import { formatClock, type TimelineChunk } from './api';

export interface PlaybackSnapshot {
  playing: boolean;
  previewing: boolean;
  playheadMs: number | null;
  chunkIdx: number;
  currentChunk: TimelineChunk | null;
  playbackRate: number;
  notice: string;
}

/**
 * Pure-TS continuous DVR audio engine using dual <audio> ping-pong pre-buffering.
 * Decouples all playback, wall-clock mapping, gap skipping, and clip preview logic
 * from the Web Component UI layer.
 */
export class AudioDvrEngine extends EventTarget {
  private audioA = new Audio();
  private audioB = new Audio();
  private activeSlot: 'A' | 'B' = 'A';

  private chunks: TimelineChunk[] = [];
  private timezone = 'UTC';
  private currentIdx = -1;
  private preloadedIdx = -1;
  private playheadMs: number | null = null;
  private playbackRate = 1;
  private previewEndMs: number | null = null;
  private notice = '';
  private tickTimer: number | null = null;

  constructor() {
    super();
    this.audioA.preload = 'auto';
    this.audioB.preload = 'auto';
    this.bindSlot(this.audioA, 'A');
    this.bindSlot(this.audioB, 'B');
  }

  public startTicker(): void {
    if (this.tickTimer == null) {
      this.tickTimer = window.setInterval(() => this.onTick(), 200);
    }
  }

  public destroy(): void {
    if (this.tickTimer != null) {
      window.clearInterval(this.tickTimer);
      this.tickTimer = null;
    }
    this.audioA.pause();
    this.audioB.pause();
  }

  private get active(): HTMLAudioElement {
    return this.activeSlot === 'A' ? this.audioA : this.audioB;
  }

  private get standby(): HTMLAudioElement {
    return this.activeSlot === 'A' ? this.audioB : this.audioA;
  }

  public getSnapshot(): PlaybackSnapshot {
    return {
      playing: !this.active.paused,
      previewing: this.previewEndMs != null && !this.active.paused,
      playheadMs: this.playheadMs,
      chunkIdx: this.currentIdx,
      currentChunk: this.currentIdx >= 0 ? this.chunks[this.currentIdx] ?? null : null,
      playbackRate: this.playbackRate,
      notice: this.notice,
    };
  }

  public loadChunks(chunks: TimelineChunk[], timezone: string): void {
    this.active.pause();
    this.standby.pause();
    this.chunks = chunks;
    this.timezone = timezone;
    this.currentIdx = -1;
    this.preloadedIdx = -1;
    this.playheadMs = null;
    this.previewEndMs = null;
    this.notice = '';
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
    if (this.chunks.length === 0) return;
    this.previewEndMs = null;
    if (this.active.paused) {
      if (this.currentIdx < 0 && this.playheadMs != null) {
        this.seek(this.playheadMs, true);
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
    if (this.playheadMs == null) return;
    this.previewEndMs = null;
    this.seek(this.playheadMs + deltaSec * 1000, !this.active.paused);
  }

  public previewRange(startMs: number, endMs: number): void {
    this.previewEndMs = endMs;
    this.seek(startMs, true);
    this.setNotice('Previewing clip selection…');
  }

  public seek(targetMs: number, autoplay: boolean): void {
    if (this.chunks.length === 0) return;
    const { idx, clampedMs, jumpedGap } = this.findChunkForMs(targetMs);
    if (idx < 0) return;

    const chunk = this.chunks[idx];
    const startMs = Date.parse(chunk.started_at_utc);
    const offsetSec = Math.max(0, Math.min(chunk.duration_sec - 0.1, (clampedMs - startMs) / 1000));

    this.notice = jumpedGap
      ? `Skipped off-air gap to ${formatClock(clampedMs, this.timezone)}`
      : '';

    const audio = this.active;
    const sameChunk = idx === this.currentIdx && audio.src.endsWith(chunk.audio_url);

    this.currentIdx = idx;
    this.playheadMs = clampedMs;
    this.preloadedIdx = -1;

    if (sameChunk && audio.readyState >= 1) {
      audio.currentTime = offsetSec;
      audio.playbackRate = this.playbackRate;
      if (autoplay) void audio.play().catch(() => {});
    } else {
      audio.pause();
      audio.src = chunk.audio_url;
      audio.playbackRate = this.playbackRate;
      const onLoaded = () => {
        audio.removeEventListener('loadedmetadata', onLoaded);
        try {
          audio.currentTime = offsetSec;
        } catch {
          // ignore
        }
        audio.playbackRate = this.playbackRate;
        if (autoplay) void audio.play().catch(() => {});
      };
      audio.addEventListener('loadedmetadata', onLoaded);
      audio.load();
    }

    this.emitChange();
  }

  private findChunkForMs(ms: number): { idx: number; clampedMs: number; jumpedGap: boolean } {
    for (let i = 0; i < this.chunks.length; i++) {
      const s = Date.parse(this.chunks[i].started_at_utc);
      const e = Date.parse(this.chunks[i].ended_at_utc);
      if (ms >= s && ms <= e) return { idx: i, clampedMs: ms, jumpedGap: false };
      if (ms < s) return { idx: i, clampedMs: s, jumpedGap: true };
    }
    const lastIdx = this.chunks.length - 1;
    const last = this.chunks[lastIdx];
    const lastEnd = Date.parse(last.ended_at_utc);
    const clamped = Math.max(Date.parse(last.started_at_utc), lastEnd - 1000);
    return { idx: lastIdx, clampedMs: clamped, jumpedGap: true };
  }

  private bindSlot(el: HTMLAudioElement, slot: 'A' | 'B'): void {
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
      if (this.activeSlot === slot) {
        this.setNotice('Playback error on current chunk — try skipping forward.');
      }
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
    const gapMs = Date.parse(next.started_at_utc) - Date.parse(prev.ended_at_utc);
    this.notice =
      gapMs > 15_000
        ? `Jumped off-air gap to ${formatClock(Date.parse(next.started_at_utc), this.timezone)}`
        : '';

    // Seamless swap when standby element already pre-buffered the next chunk.
    if (this.preloadedIdx === nextIdx && this.standby.readyState >= 2) {
      this.active.pause();
      this.activeSlot = this.activeSlot === 'A' ? 'B' : 'A';
      this.currentIdx = nextIdx;
      this.preloadedIdx = -1;
      this.active.currentTime = 0;
      this.active.playbackRate = this.playbackRate;
      void this.active.play().catch(() => {});
      this.playheadMs = Date.parse(next.started_at_utc);
      this.emitChange();
      return;
    }

    this.seek(Date.parse(next.started_at_utc), true);
  }

  private onTick(): void {
    if (this.currentIdx < 0 || this.active.paused) return;
    const chunk = this.chunks[this.currentIdx];
    if (!chunk || Number.isNaN(this.active.currentTime)) return;

    this.playheadMs = Date.parse(chunk.started_at_utc) + Math.round(this.active.currentTime * 1000);

    if (this.previewEndMs != null && this.playheadMs >= this.previewEndMs) {
      this.active.pause();
      this.previewEndMs = null;
      this.notice = 'Clip preview finished.';
    }

    const remaining = chunk.duration_sec - this.active.currentTime;
    const nextIdx = this.currentIdx + 1;
    if (remaining <= 15 && nextIdx < this.chunks.length && this.preloadedIdx !== nextIdx) {
      this.standby.src = this.chunks[nextIdx].audio_url;
      this.standby.load();
      this.preloadedIdx = nextIdx;
    }

    this.emitChange();
  }

  private emitChange(): void {
    this.dispatchEvent(new CustomEvent<PlaybackSnapshot>('change', { detail: this.getSnapshot() }));
  }
}
