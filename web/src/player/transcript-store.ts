import type { TranscriptResponse } from '../api';
import { isAbortError } from '../lib/http';
import { findSegmentAtMs, foldAccentLower, type IndexedSegment } from '../transcript-layout';

export interface TimelineMarker {
  ms: number;
  label: string;
}

export type TranscriptStatus = 'idle' | 'loading' | 'ready' | 'error';

export type FetchTranscriptFn = (
  station: string,
  date?: string,
  signal?: AbortSignal,
) => Promise<TranscriptResponse>;

export interface TranscriptLoadHooks {
  getPlayheadMs: () => number | null;
  onStart: () => void;
  onLoaded: () => void;
  onError: () => void;
}

/**
 * Manages loaded transcript segments, fetch cancellation, active-segment lookup,
 * filter/search-highlight timeline markers, and live speaker rename/merge patching.
 */
export class PlayerTranscriptStore {
  private readonly fetchTranscriptFn: FetchTranscriptFn;
  private _segments: IndexedSegment[] = [];
  private _status: TranscriptStatus = 'idle';
  private _error = '';
  private _autoFollow = true;
  private _filter = '';
  private _searchHighlightQuery = '';
  private _activeSegment: IndexedSegment | null = null;
  private _activeSegmentId: number | null = null;
  private ac: AbortController | null = null;

  constructor(fetchTranscriptFn: FetchTranscriptFn) {
    this.fetchTranscriptFn = fetchTranscriptFn;
  }

  public get segments(): readonly IndexedSegment[] {
    return this._segments;
  }

  public get status(): TranscriptStatus {
    return this._status;
  }

  public get error(): string {
    return this._error;
  }

  public get autoFollow(): boolean {
    return this._autoFollow;
  }

  public get filter(): string {
    return this._filter;
  }

  public get searchHighlightQuery(): string {
    return this._searchHighlightQuery;
  }

  public get activeSegment(): IndexedSegment | null {
    return this._activeSegment;
  }

  public get activeSegmentId(): number | null {
    return this._activeSegmentId;
  }

  public abort(): void {
    this.ac?.abort();
    this.ac = null;
  }

  public async load(station: string, date: string, hooks: TranscriptLoadHooks): Promise<void> {
    this.ac?.abort();
    const ac = new AbortController();
    this.ac = ac;

    this._segments = [];
    this._activeSegment = null;
    this._activeSegmentId = null;
    this._status = 'loading';
    this._error = '';
    hooks.onStart();

    try {
      const res = await this.fetchTranscriptFn(station, date, ac.signal);
      if (ac.signal.aborted) return;

      this._segments = (res.segments || []).map((seg, index) => ({
        seg,
        startMs: Date.parse(seg.started_at_utc),
        endMs: Date.parse(seg.ended_at_utc),
        normText: foldAccentLower(seg.text),
        index,
      }));
      this._status = 'ready';
      this.updateActiveSegment(hooks.getPlayheadMs());
      hooks.onLoaded();
    } catch (err) {
      if (ac.signal.aborted || isAbortError(err)) return;
      this._status = 'error';
      this._error = (err as Error).message;
      hooks.onError();
    }
  }

  public updateActiveSegment(playheadMs: number | null): void {
    const match = findSegmentAtMs(this._segments, playheadMs);
    this._activeSegment = match;
    this._activeSegmentId = match ? match.seg.id : null;
  }

  public setAutoFollow(enabled: boolean): void {
    this._autoFollow = enabled;
  }

  public setFilter(filter: string): void {
    this._filter = filter;
  }

  /** Sets the trimmed search highlight query. Returns `true` if the value changed. */
  public setSearchHighlightQuery(query: string): boolean {
    const trimmed = query.trim();
    if (trimmed === this._searchHighlightQuery) return false;
    this._searchHighlightQuery = trimmed;
    return true;
  }

  /** Computes timeline hit markers from the active transcript filter or search highlight query. */
  public getTimelineMarkers(): TimelineMarker[] {
    const raw = (this._filter.trim() || this._searchHighlightQuery.trim()).trim();
    if (!raw || this._segments.length === 0) return [];
    const tokens = foldAccentLower(raw).split(/\s+/).filter(Boolean);
    if (tokens.length === 0) return [];

    const markers: TimelineMarker[] = [];
    for (const item of this._segments) {
      const matched = tokens.every((tok) => item.normText.includes(tok));
      if (!matched) continue;
      const snippet =
        item.seg.text.length > 72 ? `${item.seg.text.slice(0, 71).trimEnd()}…` : item.seg.text;
      markers.push({ ms: item.startMs, label: snippet });
    }
    return markers;
  }

  /** Updates speaker labels on currently loaded transcript segments; returns `true` if any changed. */
  public syncSpeakerRename(speakerId: string, label: string): boolean {
    if (!speakerId) return false;
    let changed = false;
    for (const item of this._segments) {
      if (item.seg.speaker_id === speakerId && item.seg.speaker_name !== label) {
        item.seg.speaker_name = label;
        changed = true;
      }
    }
    return changed;
  }

  /** Rewrites speaker IDs and labels on currently loaded segments; returns `true` if any changed. */
  public syncSpeakerMerge(sourceId: string, targetId: string, targetLabel: string): boolean {
    if (!sourceId || !targetId) return false;
    let changed = false;
    for (const item of this._segments) {
      if (item.seg.speaker_id === sourceId) {
        item.seg.speaker_id = targetId;
        item.seg.speaker_name = targetLabel;
        changed = true;
      }
    }
    return changed;
  }
}
