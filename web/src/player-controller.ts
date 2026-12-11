import {
  buildClipURL,
  fetchStatus,
  fetchTimeline,
  fetchTranscript,
  formatClock,
  formatDateISO,
  type StationView,
  type TimelineResponse,
} from './api';
import { AudioDvrEngine, type PlaybackSnapshot } from './audio-engine';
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

/**
 * Singleton persistent DVR player controller shared by the bottom-docked player
 * (<otr-player-dock>) and the Listen view (<otr-player>). Keeps audio playback,
 * timeline, trim selection, and loaded transcript intact across tab switches.
 */
export class PlayerController extends EventTarget {
  private engine = new AudioDvrEngine();

  public stations: StationView[] = [];
  public timezone = 'UTC';
  public timeline: TimelineResponse | null = null;
  public selectedStation = '';
  public selectedDate = '';
  public zoomed = true;

  public trimEnabled = false;
  public trimStartMs: number | null = null;
  public trimEndMs: number | null = null;

  public segments: IndexedSegment[] = [];
  public transcriptStatus: 'idle' | 'loading' | 'ready' | 'error' = 'idle';
  public transcriptError = '';
  public autoFollow = true;
  public transcriptFilter = '';
  public activeSegment: IndexedSegment | null = null;
  public activeSegmentId: number | null = null;

  private initialized = false;
  private initPromise: Promise<void> | null = null;
  private timelineLoadSeq = 0;
  private transcriptLoadSeq = 0;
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

  public bindGlobalKeys(): void {
    if (this.keysBound) return;
    this.keysBound = true;
    window.addEventListener('keydown', (e) => this.onKeyDown(e));
  }

  public getSnapshot(): PlaybackSnapshot {
    return this.engine.getSnapshot();
  }

  public getActiveSegment(): IndexedSegment | null {
    return this.activeSegment;
  }

  public async ensureInitialized(): Promise<void> {
    if (this.initialized) return;
    if (this.initPromise) return this.initPromise;

    this.initPromise = (async () => {
      try {
        await this.refreshStations();
        if (!this.selectedStation && this.stations.length > 0) {
          this.selectedStation = this.stations[0].ID;
        }
        this.initialized = true;
        if (this.selectedStation) {
          await this.loadTimeline(this.selectedStation, this.selectedDate || undefined);
        }
      } catch (err) {
        this.engine.setNotice(`Failed to load stations: ${(err as Error).message}`);
      } finally {
        this.initPromise = null;
      }
    })();

    return this.initPromise;
  }

  public async refreshStations(): Promise<void> {
    const st = await fetchStatus();
    this.stations = st.Stations || [];
    if (st.Timezone) this.timezone = st.Timezone;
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

    if (this.stations.length === 0) {
      try {
        await this.refreshStations();
      } catch (err) {
        this.engine.setNotice(`Failed to load stations: ${(err as Error).message}`);
        return;
      }
    }
    this.initialized = true;

    const targetStation = station || this.selectedStation || this.stations[0]?.ID || '';
    if (!targetStation) return;

    const targetDate = date || (atMs != null ? formatDateISO(atMs, this.timezone) : this.selectedDate || undefined);

    // If the requested station & date are already loaded, seek immediately without reloading.
    if (
      this.timeline &&
      this.timeline.station.id === targetStation &&
      (!targetDate || this.timeline.date === targetDate)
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
    const seq = ++this.timelineLoadSeq;

    this.engine.loadChunks([], 'UTC');
    this.engine.setNotice('Loading timeline…');

    try {
      const tl = await fetchTimeline(station, date);
      if (seq !== this.timelineLoadSeq) return;

      if (tl.chunks.length === 0 && !date && tl.available_dates.length > 0) {
        const latest = tl.available_dates[0];
        if (latest !== tl.date) {
          return this.loadTimeline(station, latest, opts);
        }
      }

      this.timeline = tl;
      this.timezone = tl.timezone || this.timezone;
      this.selectedStation = tl.station.id;
      this.selectedDate = tl.date;
      this.trimEnabled = false;
      this.trimStartMs = null;
      this.trimEndMs = null;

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
      if (seq !== this.timelineLoadSeq) return;
      this.engine.setNotice(`Error loading timeline: ${(err as Error).message}`);
    }
  }

  private async loadTranscript(station: string, date: string): Promise<void> {
    const seq = ++this.transcriptLoadSeq;
    this.segments = [];
    this.activeSegment = null;
    this.activeSegmentId = null;
    this.transcriptStatus = 'loading';
    this.transcriptError = '';
    this.emitTranscript();

    try {
      const res = await fetchTranscript(station, date);
      if (seq !== this.transcriptLoadSeq) return;

      this.segments = (res.segments || []).map((seg, index) => ({
        seg,
        startMs: Date.parse(seg.started_at_utc),
        endMs: Date.parse(seg.ended_at_utc),
        normText: foldAccentLower(seg.text),
        index,
      }));
      this.transcriptStatus = 'ready';
      this.updateActiveSegment(this.engine.getSnapshot().playheadMs);
      this.emitTranscript();

      if (this.pendingLocateOnTranscriptLoad) {
        this.pendingLocateOnTranscriptLoad = false;
        this.emitLocate(this.activeSegmentId, true);
      }
    } catch (err) {
      if (seq !== this.transcriptLoadSeq) return;
      this.transcriptStatus = 'error';
      this.transcriptError = (err as Error).message;
      this.pendingLocateOnTranscriptLoad = false;
      this.emitTranscript();
    }
  }

  private updateActiveSegment(playheadMs: number | null): void {
    const match = findSegmentAtMs(this.segments, playheadMs);
    this.activeSegment = match;
    this.activeSegmentId = match ? match.seg.id : null;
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
      this.emitLocate(this.activeSegmentId, true);
    }
  }

  public setPlaybackRate(rate: number): void {
    this.engine.setPlaybackRate(rate);
    this.emitState();
  }

  public toggleZoom(): void {
    this.zoomed = !this.zoomed;
    this.emitState();
  }

  public setAutoFollow(enabled: boolean): void {
    this.autoFollow = enabled;
    this.emitState();
  }

  public setTranscriptFilter(filter: string): void {
    this.transcriptFilter = filter;
    this.emitTranscript();
  }

  public locatePlayhead(): void {
    this.emitLocate(this.activeSegmentId, true);
  }

  public stepDate(deltaDays: number): void {
    if (!this.timeline) return;
    const [y, m, d] = this.timeline.date.split('-').map(Number);
    const next = new Date(Date.UTC(y, m - 1, d + deltaDays)).toISOString().slice(0, 10);
    void this.loadTimeline(this.selectedStation, next);
  }

  public jumpToLocalTime(hh: number, mm: number): void {
    if (!this.timeline || Number.isNaN(hh) || Number.isNaN(mm)) return;
    const targetMs = Date.parse(this.timeline.day_start_utc) + (hh * 60 + mm) * 60_000;
    this.seek(targetMs, true, { locate: true });
  }

  public toggleTrimMode(): void {
    if (!this.timeline || this.timeline.chunks.length === 0) return;
    this.trimEnabled = !this.trimEnabled;
    if (this.trimEnabled) {
      const firstMs = Date.parse(this.timeline.chunks[0].started_at_utc);
      const lastMs = Date.parse(this.timeline.chunks[this.timeline.chunks.length - 1].ended_at_utc);
      const center = this.engine.getSnapshot().playheadMs ?? firstMs;
      this.trimStartMs = Math.max(firstMs, center - 30_000);
      this.trimEndMs = Math.min(lastMs, this.trimStartMs + 120_000);
      if (this.trimEndMs - this.trimStartMs < 5_000) {
        this.trimStartMs = firstMs;
        this.trimEndMs = Math.min(lastMs, firstMs + 60_000);
      }
    }
    this.emitTrim();
  }

  public setTrimRange(startMs: number, endMs: number): void {
    this.trimStartMs = startMs;
    this.trimEndMs = endMs;
    this.emitTrim();
  }

  public markTrimToPlayhead(which: 'start' | 'end'): void {
    const p = this.engine.getSnapshot().playheadMs;
    if (p == null) return;
    if (which === 'start' && this.trimEndMs != null) {
      this.trimStartMs = Math.min(p, this.trimEndMs - 5_000);
      this.emitTrim();
    } else if (which === 'end' && this.trimStartMs != null) {
      this.trimEndMs = Math.max(p, this.trimStartMs + 5_000);
      this.emitTrim();
    }
  }

  public nudgeTrim(which: 'start' | 'end', deltaSec: number): void {
    if (this.trimStartMs == null || this.trimEndMs == null || !this.timeline) return;
    const minMs = Date.parse(this.timeline.day_start_utc);
    const maxMs = Date.parse(this.timeline.day_end_utc);
    const maxSpan = 60 * 60_000;

    if (which === 'start') {
      let s = Math.max(minMs, Math.min(this.trimStartMs + deltaSec * 1000, this.trimEndMs - 5_000));
      if (this.trimEndMs - s > maxSpan) s = this.trimEndMs - maxSpan;
      this.trimStartMs = s;
    } else {
      let e = Math.min(maxMs, Math.max(this.trimEndMs + deltaSec * 1000, this.trimStartMs + 5_000));
      if (e - this.trimStartMs > maxSpan) e = this.trimStartMs + maxSpan;
      this.trimEndMs = e;
    }
    this.emitTrim();
  }

  public snapTrimToRange(which: 'start' | 'end', startMs: number, endMs: number): void {
    if (!this.timeline || this.timeline.chunks.length === 0) return;
    const minMs = Date.parse(this.timeline.day_start_utc);
    const maxMs = Date.parse(this.timeline.day_end_utc);
    const maxSpan = 60 * 60_000;

    if (!this.trimEnabled) {
      this.trimEnabled = true;
      this.trimStartMs = Math.max(minMs, startMs);
      this.trimEndMs = Math.min(maxMs, Math.max(endMs, startMs + 15_000));
    }

    if (which === 'start') {
      this.trimStartMs = Math.max(minMs, startMs);
      if (this.trimEndMs == null || this.trimEndMs < this.trimStartMs + 5_000) {
        this.trimEndMs = Math.min(maxMs, Math.max(endMs, this.trimStartMs + 15_000));
      }
      if (this.trimEndMs - this.trimStartMs > maxSpan) {
        this.trimEndMs = this.trimStartMs + maxSpan;
      }
    } else {
      this.trimEndMs = Math.min(maxMs, endMs);
      if (this.trimStartMs == null || this.trimStartMs > this.trimEndMs - 5_000) {
        this.trimStartMs = Math.max(minMs, Math.min(startMs, this.trimEndMs - 15_000));
      }
      if (this.trimEndMs - this.trimStartMs > maxSpan) {
        this.trimStartMs = this.trimEndMs - maxSpan;
      }
    }

    this.emitTrim();
    this.engine.setNotice(
      `Clip ${which === 'start' ? 'In' : 'Out'} snapped to ${formatClock(
        which === 'start' ? this.trimStartMs! : this.trimEndMs!,
        this.timeline.timezone,
        true,
      )}`,
    );
  }

  public previewClip(): void {
    if (this.trimStartMs != null && this.trimEndMs != null) {
      this.engine.previewRange(this.trimStartMs, this.trimEndMs);
    }
  }

  public downloadClip(format: 'ogg' | 'mp3'): void {
    if (!this.timeline || this.trimStartMs == null || this.trimEndMs == null) return;
    const url = buildClipURL(this.timeline.station.id, this.trimStartMs, this.trimEndMs, format);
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
    if (!this.timeline || playheadMs == null) return;
    const url = new URL('/listen', window.location.origin);
    url.searchParams.set('station', this.timeline.station.id);
    url.searchParams.set('at', new Date(playheadMs).toISOString());
    void navigator.clipboard.writeText(url.toString()).then(() => {
      this.engine.setNotice(`Copied link at ${formatClock(playheadMs, this.timeline!.timezone)}`);
    });
  }

  private onKeyDown(e: KeyboardEvent): void {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const origin = (e.composedPath()[0] ?? e.target) as HTMLElement | null;
    const tag = origin?.tagName;
    if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA' || origin?.isContentEditable) return;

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
