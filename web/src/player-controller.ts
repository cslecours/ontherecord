import {
  buildClipURL,
  fetchStatus,
  fetchTimeline,
  fetchTranscript,
  type StationView,
  type TimelineResponse,
} from './api';
import { AudioDvrEngine, type PlaybackSnapshot } from './audio-engine';
import { formatClock, formatDateISO, resolveLocalTimeMs } from './lib/format';
import { isAbortError } from './lib/http';
import { findSegmentAtMs, foldAccentLower, type IndexedSegment } from './transcript-layout';

export interface RoutePlayerParams {
  station?: string;
  date?: string;
  atMs?: number;
}

export interface LocateSegmentDetail {
  segmentId: number | null;
  smooth: boolean;
}

export type TranscriptStatus = 'idle' | 'loading' | 'ready' | 'error';

export interface PlayerEventMap {
  state: undefined;
  trim: undefined;
  transcript: undefined;
  playback: PlaybackSnapshot;
  'locate-segment': LocateSegmentDetail;
}

/**
 * Singleton persistent DVR player controller shared by the bottom-docked player
 * (<otr-player-dock>) and the Listen view (<otr-player>). Keeps audio playback,
 * timeline, trim selection, and loaded transcript intact across tab switches.
 */
export class PlayerController extends EventTarget {
  private engine = new AudioDvrEngine();

  private _stations: StationView[] = [];
  private _timezone = 'UTC';
  private _timeline: TimelineResponse | null = null;
  private _selectedStation = '';
  private _selectedDate = '';
  private _zoomed = true;

  private _trimEnabled = false;
  private _trimStartMs: number | null = null;
  private _trimEndMs: number | null = null;

  private _segments: IndexedSegment[] = [];
  private _transcriptStatus: TranscriptStatus = 'idle';
  private _transcriptError = '';
  private _autoFollow = true;
  private _transcriptFilter = '';
  private _activeSegment: IndexedSegment | null = null;
  private _activeSegmentId: number | null = null;

  private initialized = false;
  private initPromise: Promise<void> | null = null;
  private timelineAC: AbortController | null = null;
  private transcriptAC: AbortController | null = null;
  private pendingLocateOnTranscriptLoad = false;
  private keysBound = false;

  constructor() {
    super();
    this.engine.addEventListener('change', (e) => {
      const snap = (e as CustomEvent<PlaybackSnapshot>).detail;
      this.updateActiveSegment(snap.playheadMs);
      this.dispatchEvent(new CustomEvent<PlaybackSnapshot>('playback', { detail: snap }));
    });
    this.engine.startTicker();
  }

  public get stations(): readonly StationView[] {
    return this._stations;
  }
  public get timezone(): string {
    return this._timezone;
  }
  public get timeline(): TimelineResponse | null {
    return this._timeline;
  }
  public get selectedStation(): string {
    return this._selectedStation;
  }
  public get selectedDate(): string {
    return this._selectedDate;
  }
  public get zoomed(): boolean {
    return this._zoomed;
  }
  public get trimEnabled(): boolean {
    return this._trimEnabled;
  }
  public get trimStartMs(): number | null {
    return this._trimStartMs;
  }
  public get trimEndMs(): number | null {
    return this._trimEndMs;
  }
  public get segments(): readonly IndexedSegment[] {
    return this._segments;
  }
  public get transcriptStatus(): TranscriptStatus {
    return this._transcriptStatus;
  }
  public get transcriptError(): string {
    return this._transcriptError;
  }
  public get autoFollow(): boolean {
    return this._autoFollow;
  }
  public get transcriptFilter(): string {
    return this._transcriptFilter;
  }
  public get activeSegment(): IndexedSegment | null {
    return this._activeSegment;
  }
  public get activeSegmentId(): number | null {
    return this._activeSegmentId;
  }

  /** Subscribes to a strongly-typed controller event; pass an AbortSignal for automatic cleanup. */
  public on<K extends keyof PlayerEventMap>(
    type: K,
    listener: (detail: PlayerEventMap[K]) => void,
    signal?: AbortSignal,
  ): void {
    this.addEventListener(
      type,
      (e) => listener((e as CustomEvent<PlayerEventMap[K]>).detail),
      signal ? { signal } : undefined,
    );
  }

  public bindGlobalKeys(): void {
    if (this.keysBound) return;
    this.keysBound = true;
    window.addEventListener('keydown', (e) => this.onKeyDown(e));
  }

  public getSnapshot(): PlaybackSnapshot {
    return this.engine.getSnapshot();
  }

  public getActiveSegment(): IndexedSegment | null {
    return this._activeSegment;
  }

  public async ensureInitialized(): Promise<void> {
    if (this.initialized) return;
    if (this.initPromise) return this.initPromise;

    this.initPromise = (async () => {
      try {
        await this.refreshStations();
        if (!this._selectedStation && this._stations.length > 0) {
          this._selectedStation = this._stations[0].ID;
        }
        this.initialized = true;
        if (this._selectedStation) {
          await this.loadTimeline(this._selectedStation, this._selectedDate || undefined);
        }
      } catch (err) {
        if (!isAbortError(err)) {
          this.engine.setNotice(`Failed to load stations: ${(err as Error).message}`);
        }
      } finally {
        this.initPromise = null;
      }
    })();

    return this.initPromise;
  }

  public async refreshStations(): Promise<void> {
    const st = await fetchStatus();
    this._stations = st.Stations || [];
    if (st.Timezone) this._timezone = st.Timezone;
    this.emitState();
  }

  public async openFromRouteSearch(search: string): Promise<void> {
    const q = new URLSearchParams(search);
    const station = q.get('station') || undefined;
    const date = q.get('date') || undefined;
    const atRaw = q.get('at');
    let atMs: number | undefined;
    if (atRaw) {
      const parsed = Date.parse(atRaw);
      if (!Number.isNaN(parsed)) atMs = parsed;
    }

    // No explicit query params: keep existing playback/state completely untouched.
    if (!station && !date && atMs == null) {
      await this.ensureInitialized();
      return;
    }

    if (this._stations.length === 0) {
      try {
        await this.refreshStations();
      } catch (err) {
        if (!isAbortError(err)) {
          this.engine.setNotice(`Failed to load stations: ${(err as Error).message}`);
        }
        return;
      }
    }
    this.initialized = true;

    const targetStation = station || this._selectedStation || this._stations[0]?.ID || '';
    if (!targetStation) return;

    const targetDate =
      date ||
      (atMs != null ? formatDateISO(atMs, this._timezone) : this._selectedDate || undefined);

    // If the requested station & date are already loaded, seek immediately without reloading.
    if (
      this._timeline &&
      this._timeline.station.id === targetStation &&
      (!targetDate || this._timeline.date === targetDate)
    ) {
      if (atMs != null) {
        this.seek(atMs, true, { locate: true });
      }
      return;
    }

    await this.loadTimeline(targetStation, targetDate, {
      initialAtMs: atMs,
      autoPlay: atMs != null,
      locateAfterLoad: atMs != null,
    });
  }

  public async loadTimeline(
    station: string,
    date?: string,
    opts: { initialAtMs?: number; autoPlay?: boolean; locateAfterLoad?: boolean } = {},
  ): Promise<void> {
    if (!station) return;
    this.timelineAC?.abort();
    const ac = new AbortController();
    this.timelineAC = ac;

    this.engine.loadChunks([], 'UTC');
    this.engine.setNotice('Loading timeline…');

    try {
      const tl = await fetchTimeline(station, date, ac.signal);
      if (ac.signal.aborted) return;

      if (tl.chunks.length === 0 && !date && tl.available_dates.length > 0) {
        const latest = tl.available_dates[0];
        if (latest !== tl.date) {
          return this.loadTimeline(station, latest, opts);
        }
      }

      this._timeline = tl;
      this._timezone = tl.timezone || this._timezone;
      this._selectedStation = tl.station.id;
      this._selectedDate = tl.date;
      this._trimEnabled = false;
      this._trimStartMs = null;
      this._trimEndMs = null;

      this.engine.loadChunks(tl.chunks, tl.timezone);
      this.pendingLocateOnTranscriptLoad = Boolean(opts.locateAfterLoad);
      this.emitState();
      this.emitTrim();

      void this.loadTranscript(tl.station.id, tl.date);

      if (tl.chunks.length > 0) {
        let targetMs: number;
        let autoPlay = false;
        if (opts.initialAtMs != null) {
          targetMs = opts.initialAtMs;
          autoPlay = opts.autoPlay ?? true;
        } else {
          const lastEnd = Date.parse(tl.chunks[tl.chunks.length - 1].ended_at_utc);
          const firstStart = Date.parse(tl.chunks[0].started_at_utc);
          targetMs = Math.max(firstStart, lastEnd - 5 * 60_000);
        }
        this.engine.seek(targetMs, autoPlay);
      } else {
        this.engine.setNotice('No recordings available for this station on this date.');
      }
    } catch (err) {
      if (ac.signal.aborted || isAbortError(err)) return;
      this.engine.setNotice(`Error loading timeline: ${(err as Error).message}`);
    }
  }

  private async loadTranscript(station: string, date: string): Promise<void> {
    this.transcriptAC?.abort();
    const ac = new AbortController();
    this.transcriptAC = ac;

    this._segments = [];
    this._activeSegment = null;
    this._activeSegmentId = null;
    this._transcriptStatus = 'loading';
    this._transcriptError = '';
    this.emitTranscript();

    try {
      const res = await fetchTranscript(station, date, ac.signal);
      if (ac.signal.aborted) return;

      this._segments = (res.segments || []).map((seg, index) => ({
        seg,
        startMs: Date.parse(seg.started_at_utc),
        endMs: Date.parse(seg.ended_at_utc),
        normText: foldAccentLower(seg.text),
        index,
      }));
      this._transcriptStatus = 'ready';
      this.updateActiveSegment(this.engine.getSnapshot().playheadMs);
      this.emitTranscript();

      if (this.pendingLocateOnTranscriptLoad) {
        this.pendingLocateOnTranscriptLoad = false;
        this.emitLocate(this._activeSegmentId, true);
      }
    } catch (err) {
      if (ac.signal.aborted || isAbortError(err)) return;
      this._transcriptStatus = 'error';
      this._transcriptError = (err as Error).message;
      this.pendingLocateOnTranscriptLoad = false;
      this.emitTranscript();
    }
  }

  private updateActiveSegment(playheadMs: number | null): void {
    const match = findSegmentAtMs(this._segments, playheadMs);
    this._activeSegment = match;
    this._activeSegmentId = match ? match.seg.id : null;
  }

  public togglePlay(): void {
    this.engine.togglePlay();
  }

  public skipBy(deltaSec: number): void {
    this.engine.skipBy(deltaSec);
  }

  public seek(targetMs: number, autoplay: boolean, opts: { locate?: boolean } = {}): void {
    this.engine.seek(targetMs, autoplay);
    if (opts.locate) {
      this.emitLocate(this._activeSegmentId, true);
    }
  }

  public setPlaybackRate(rate: number): void {
    this.engine.setPlaybackRate(rate);
    this.emitState();
  }

  public toggleZoom(): void {
    this._zoomed = !this._zoomed;
    this.emitState();
  }

  public setAutoFollow(enabled: boolean): void {
    this._autoFollow = enabled;
    this.emitState();
  }

  public setTranscriptFilter(filter: string): void {
    this._transcriptFilter = filter;
    this.emitTranscript();
  }

  public locatePlayhead(): void {
    this.emitLocate(this._activeSegmentId, true);
  }

  public stepDate(deltaDays: number): void {
    if (!this._timeline) return;
    const [y, m, d] = this._timeline.date.split('-').map(Number);
    const next = new Date(Date.UTC(y, m - 1, d + deltaDays)).toISOString().slice(0, 10);
    void this.loadTimeline(this._selectedStation, next);
  }

  public jumpToLocalTime(hh: number, mm: number): void {
    if (!this._timeline || Number.isNaN(hh) || Number.isNaN(mm)) return;
    const tz = this._timeline.timezone || this._timezone;
    const targetMs =
      resolveLocalTimeMs(this._timeline.date, hh, mm, tz) ??
      Date.parse(this._timeline.day_start_utc) + (hh * 60 + mm) * 60_000;
    this.seek(targetMs, true, { locate: true });
  }

  public toggleTrimMode(): void {
    if (!this._timeline || this._timeline.chunks.length === 0) return;
    this._trimEnabled = !this._trimEnabled;
    if (this._trimEnabled) {
      const firstMs = Date.parse(this._timeline.chunks[0].started_at_utc);
      const lastMs = Date.parse(
        this._timeline.chunks[this._timeline.chunks.length - 1].ended_at_utc,
      );
      const center = this.engine.getSnapshot().playheadMs ?? firstMs;
      this._trimStartMs = Math.max(firstMs, center - 30_000);
      this._trimEndMs = Math.min(lastMs, this._trimStartMs + 120_000);
      if (this._trimEndMs - this._trimStartMs < 5_000) {
        this._trimStartMs = firstMs;
        this._trimEndMs = Math.min(lastMs, firstMs + 60_000);
      }
    }
    this.emitTrim();
  }

  public setTrimRange(startMs: number, endMs: number): void {
    this._trimStartMs = startMs;
    this._trimEndMs = endMs;
    this.emitTrim();
  }

  public markTrimToPlayhead(which: 'start' | 'end'): void {
    const p = this.engine.getSnapshot().playheadMs;
    if (p == null) return;
    if (which === 'start' && this._trimEndMs != null) {
      this._trimStartMs = Math.min(p, this._trimEndMs - 5_000);
      this.emitTrim();
    } else if (which === 'end' && this._trimStartMs != null) {
      this._trimEndMs = Math.max(p, this._trimStartMs + 5_000);
      this.emitTrim();
    }
  }

  public nudgeTrim(which: 'start' | 'end', deltaSec: number): void {
    if (this._trimStartMs == null || this._trimEndMs == null || !this._timeline) return;
    const minMs = Date.parse(this._timeline.day_start_utc);
    const maxMs = Date.parse(this._timeline.day_end_utc);
    const maxSpan = 60 * 60_000;

    if (which === 'start') {
      let s = Math.max(
        minMs,
        Math.min(this._trimStartMs + deltaSec * 1000, this._trimEndMs - 5_000),
      );
      if (this._trimEndMs - s > maxSpan) s = this._trimEndMs - maxSpan;
      this._trimStartMs = s;
    } else {
      let e = Math.min(
        maxMs,
        Math.max(this._trimEndMs + deltaSec * 1000, this._trimStartMs + 5_000),
      );
      if (e - this._trimStartMs > maxSpan) e = this._trimStartMs + maxSpan;
      this._trimEndMs = e;
    }
    this.emitTrim();
  }

  public snapTrimToRange(which: 'start' | 'end', startMs: number, endMs: number): void {
    if (!this._timeline || this._timeline.chunks.length === 0) return;
    const minMs = Date.parse(this._timeline.day_start_utc);
    const maxMs = Date.parse(this._timeline.day_end_utc);
    const maxSpan = 60 * 60_000;

    if (!this._trimEnabled) {
      this._trimEnabled = true;
      this._trimStartMs = Math.max(minMs, startMs);
      this._trimEndMs = Math.min(maxMs, Math.max(endMs, startMs + 15_000));
    }

    if (which === 'start') {
      this._trimStartMs = Math.max(minMs, startMs);
      if (this._trimEndMs == null || this._trimEndMs < this._trimStartMs + 5_000) {
        this._trimEndMs = Math.min(maxMs, Math.max(endMs, this._trimStartMs + 15_000));
      }
      if (this._trimEndMs - this._trimStartMs > maxSpan) {
        this._trimEndMs = this._trimStartMs + maxSpan;
      }
    } else {
      this._trimEndMs = Math.min(maxMs, endMs);
      if (this._trimStartMs == null || this._trimStartMs > this._trimEndMs - 5_000) {
        this._trimStartMs = Math.max(minMs, Math.min(startMs, this._trimEndMs - 15_000));
      }
      if (this._trimEndMs - this._trimStartMs > maxSpan) {
        this._trimStartMs = this._trimEndMs - maxSpan;
      }
    }

    this.emitTrim();
    this.engine.setNotice(
      `Clip ${which === 'start' ? 'In' : 'Out'} snapped to ${formatClock(
        which === 'start' ? this._trimStartMs! : this._trimEndMs!,
        this._timeline.timezone,
        true,
      )}`,
    );
  }

  public previewClip(): void {
    if (this._trimStartMs != null && this._trimEndMs != null) {
      this.engine.previewRange(this._trimStartMs, this._trimEndMs);
    }
  }

  public downloadClip(format: 'ogg' | 'mp3'): void {
    if (!this._timeline || this._trimStartMs == null || this._trimEndMs == null) return;
    const url = buildClipURL(this._timeline.station.id, this._trimStartMs, this._trimEndMs, format);
    const a = document.createElement('a');
    a.href = url;
    a.download = '';
    document.body.appendChild(a);
    a.click();
    a.remove();
    this.engine.setNotice(`Exporting ${format.toUpperCase()} clip…`);
  }

  public copyDeepLink(): void {
    const playheadMs = this.engine.getSnapshot().playheadMs;
    if (!this._timeline || playheadMs == null) return;
    const url = new URL('/listen', window.location.origin);
    url.searchParams.set('station', this._timeline.station.id);
    url.searchParams.set('at', new Date(playheadMs).toISOString());
    if (!navigator.clipboard) {
      this.engine.setNotice('Clipboard unavailable in this context.');
      return;
    }
    const tz = this._timeline.timezone;
    void navigator.clipboard.writeText(url.toString()).then(
      () => this.engine.setNotice(`Copied link at ${formatClock(playheadMs, tz)}`),
      () => this.engine.setNotice('Failed to copy link to clipboard.'),
    );
  }

  private onKeyDown(e: KeyboardEvent): void {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const origin = (e.composedPath()[0] ?? e.target) as HTMLElement | null;
    const tag = origin?.tagName;
    if (
      tag === 'INPUT' ||
      tag === 'SELECT' ||
      tag === 'TEXTAREA' ||
      tag === 'BUTTON' ||
      tag === 'A' ||
      origin?.isContentEditable
    ) {
      return;
    }

    if (e.code === 'Space') {
      e.preventDefault();
      this.engine.togglePlay();
    } else if (e.code === 'ArrowLeft') {
      e.preventDefault();
      this.engine.skipBy(e.shiftKey ? -60 : -10);
    } else if (e.code === 'ArrowRight') {
      e.preventDefault();
      this.engine.skipBy(e.shiftKey ? 60 : 10);
    }
  }

  private emitState(): void {
    this.dispatchEvent(new CustomEvent('state'));
  }

  private emitTrim(): void {
    this.dispatchEvent(new CustomEvent('trim'));
  }

  private emitTranscript(): void {
    this.dispatchEvent(new CustomEvent('transcript'));
  }

  private emitLocate(segmentId: number | null, smooth: boolean): void {
    this.dispatchEvent(
      new CustomEvent<LocateSegmentDetail>('locate-segment', { detail: { segmentId, smooth } }),
    );
  }
}

export const playerController = new PlayerController();
