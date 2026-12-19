import type { TimelineResponse } from '../api';
import type { IndexedSegment } from '../transcript-layout';

export const MIN_TRIM_SPAN_MS = 5_000;
export const MAX_TRIM_SPAN_MS = 60 * 60_000;

export interface TrimShowMeta {
  showId: string;
  showName: string;
}

/**
 * Pure stateful controller for clip trim selection, clamping rules, show metadata
 * lookup, and transcript excerpt extraction.
 */
export class PlayerTrimState {
  private _enabled = false;
  private _startMs: number | null = null;
  private _endMs: number | null = null;

  public get enabled(): boolean {
    return this._enabled;
  }

  public get startMs(): number | null {
    return this._startMs;
  }

  public get endMs(): number | null {
    return this._endMs;
  }

  public reset(): void {
    this._enabled = false;
    this._startMs = null;
    this._endMs = null;
  }

  /** Disables trim mode without clearing bounds. Returns `true` if state changed. */
  public disable(): boolean {
    if (!this._enabled) return false;
    this._enabled = false;
    return true;
  }

  /**
   * Toggles trim mode, initializing a default 2-minute window around `playheadMs`
   * when enabling. Returns `true` if state changed.
   */
  public toggle(timeline: TimelineResponse | null, playheadMs: number | null): boolean {
    if (!timeline || timeline.chunks.length === 0) return false;
    this._enabled = !this._enabled;
    if (this._enabled) {
      const firstMs = Date.parse(timeline.chunks[0].started_at_utc);
      const lastMs = Date.parse(timeline.chunks[timeline.chunks.length - 1].ended_at_utc);
      const center = playheadMs ?? firstMs;
      this._startMs = Math.max(firstMs, center - 30_000);
      this._endMs = Math.min(lastMs, this._startMs + 120_000);
      if (this._endMs - this._startMs < MIN_TRIM_SPAN_MS) {
        this._startMs = firstMs;
        this._endMs = Math.min(lastMs, firstMs + 60_000);
      }
    }
    return true;
  }

  public setRange(startMs: number, endMs: number): void {
    this._startMs = startMs;
    this._endMs = endMs;
  }

  /** Marks start or end to the playhead while respecting minimum span. Returns `true` if updated. */
  public markToPlayhead(which: 'start' | 'end', playheadMs: number | null): boolean {
    if (playheadMs == null) return false;
    if (which === 'start' && this._endMs != null) {
      this._startMs = Math.min(playheadMs, this._endMs - MIN_TRIM_SPAN_MS);
      return true;
    }
    if (which === 'end' && this._startMs != null) {
      this._endMs = Math.max(playheadMs, this._startMs + MIN_TRIM_SPAN_MS);
      return true;
    }
    return false;
  }

  /** Nudges trim start or end by `deltaSec`, clamped to day bounds and span limits. */
  public nudge(
    which: 'start' | 'end',
    deltaSec: number,
    timeline: TimelineResponse | null,
  ): boolean {
    if (this._startMs == null || this._endMs == null || !timeline) return false;
    const minMs = Date.parse(timeline.day_start_utc);
    const maxMs = Date.parse(timeline.day_end_utc);

    if (which === 'start') {
      let s = Math.max(
        minMs,
        Math.min(this._startMs + deltaSec * 1000, this._endMs - MIN_TRIM_SPAN_MS),
      );
      if (this._endMs - s > MAX_TRIM_SPAN_MS) s = this._endMs - MAX_TRIM_SPAN_MS;
      this._startMs = s;
    } else {
      let e = Math.min(
        maxMs,
        Math.max(this._endMs + deltaSec * 1000, this._startMs + MIN_TRIM_SPAN_MS),
      );
      if (e - this._startMs > MAX_TRIM_SPAN_MS) e = this._startMs + MAX_TRIM_SPAN_MS;
      this._endMs = e;
    }
    return true;
  }

  /**
   * Snaps trim In or Out to `[startMs, endMs]`, auto-enabling trim mode if needed.
   * Returns the snapped timestamp in ms, or `null` if no timeline chunks exist.
   */
  public snapToRange(
    which: 'start' | 'end',
    startMs: number,
    endMs: number,
    timeline: TimelineResponse | null,
  ): number | null {
    if (!timeline || timeline.chunks.length === 0) return null;
    const minMs = Date.parse(timeline.day_start_utc);
    const maxMs = Date.parse(timeline.day_end_utc);

    if (!this._enabled) {
      this._enabled = true;
      this._startMs = Math.max(minMs, startMs);
      this._endMs = Math.min(maxMs, Math.max(endMs, startMs + 15_000));
    }

    if (which === 'start') {
      this._startMs = Math.max(minMs, startMs);
      if (this._endMs == null || this._endMs < this._startMs + MIN_TRIM_SPAN_MS) {
        this._endMs = Math.min(maxMs, Math.max(endMs, this._startMs + 15_000));
      }
      if (this._endMs - this._startMs > MAX_TRIM_SPAN_MS) {
        this._endMs = this._startMs + MAX_TRIM_SPAN_MS;
      }
      return this._startMs;
    }

    this._endMs = Math.min(maxMs, endMs);
    if (this._startMs == null || this._startMs > this._endMs - MIN_TRIM_SPAN_MS) {
      this._startMs = Math.max(minMs, Math.min(startMs, this._endMs - 15_000));
    }
    if (this._endMs - this._startMs > MAX_TRIM_SPAN_MS) {
      this._startMs = this._endMs - MAX_TRIM_SPAN_MS;
    }
    return this._endMs;
  }

  public getTranscriptExcerpt(segments: readonly IndexedSegment[]): string {
    if (this._startMs == null || this._endMs == null || segments.length === 0) {
      return '';
    }
    const start = this._startMs;
    const end = this._endMs;
    const parts: string[] = [];
    for (const item of segments) {
      if (item.startMs > end) break;
      if (item.endMs >= start) {
        const txt = item.seg.text.trim();
        if (txt) parts.push(txt);
      }
    }
    return parts.join(' ');
  }

  public getShowMeta(timeline: TimelineResponse | null): TrimShowMeta {
    if (!timeline || this._startMs == null || this._endMs == null) {
      return { showId: '', showName: '' };
    }
    const mid = (this._startMs + this._endMs) / 2;
    for (const blk of timeline.show_blocks) {
      const s = Date.parse(blk.started_at_utc);
      const e = Date.parse(blk.ended_at_utc);
      if (mid >= s && mid <= e) {
        return { showId: blk.show_id || '', showName: blk.show_name || '' };
      }
    }
    for (const ch of timeline.chunks) {
      const s = Date.parse(ch.started_at_utc);
      const e = Date.parse(ch.ended_at_utc);
      if (e >= this._startMs && s <= this._endMs && ch.show_name) {
        return { showId: ch.show_id || '', showName: ch.show_name };
      }
    }
    return { showId: '', showName: '' };
  }
}
