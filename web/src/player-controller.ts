import {
  buildClipURL,
  buildLiveStreamURL,
  fetchStatus,
  fetchTimeline,
  fetchTranscript,
  type StationView,
  type StatusResponse,
  type TimelineResponse,
  type TranscriptResponse,
} from './api';
import { AudioDvrEngine, type PlaybackMode, type PlaybackSnapshot } from './audio-engine';
import { withBase } from './lib/base';
import { formatQuoteCitation } from './lib/editorial';
import { formatClock, formatDateISO, resolveLocalTimeMs } from './lib/format';
import { isAbortError } from './lib/http';
import { type ExternalMediaSessionContext, MediaSessionBridge } from './lib/media-session';
import {
  createVisibilityPoller,
  QueryCache,
  queryCache,
  queryKeys,
  type VisibilityPollerDocument,
  type VisibilityPollerWindow,
} from './lib/query';
import {
  PlayerTranscriptStore,
  type TimelineMarker,
  type TranscriptStatus,
} from './player/transcript-store';
import { PlayerTrimState, type TrimShowMeta } from './player/trim-state';
import type { IndexedSegment } from './transcript-layout';

export type { TimelineMarker, TranscriptStatus, TrimShowMeta };

export interface RoutePlayerParams {
  station?: string;
  date?: string;
  atMs?: number;
}

export interface LocateSegmentDetail {
  segmentId: number | null;
  smooth: boolean;
}

export interface PlayerEventMap {
  state: undefined;
  trim: undefined;
  transcript: undefined;
  playback: PlaybackSnapshot;
  'locate-segment': LocateSegmentDetail;
  'external-pause': undefined;
}

export type PlayerControllerMediaSession = Pick<
  MediaSessionBridge,
  'bindHandlers' | 'sync' | 'syncExternal' | 'releaseExternal'
>;

export interface PlayerControllerDeps {
  engine?: AudioDvrEngine;
  mediaSession?: PlayerControllerMediaSession;
  queryCache?: QueryCache;
  fetchStatus?: (signal?: AbortSignal) => Promise<StatusResponse>;
  fetchTimeline?: (
    station: string,
    date?: string,
    signal?: AbortSignal,
  ) => Promise<TimelineResponse>;
  fetchTranscript?: (
    station: string,
    date?: string,
    signal?: AbortSignal,
  ) => Promise<TranscriptResponse>;
  buildLiveStreamURL?: (station: string) => string;
  setInterval?: (fn: () => void, ms: number) => ReturnType<typeof setInterval>;
  clearInterval?: (id: ReturnType<typeof setInterval>) => void;
  document?: VisibilityPollerDocument | null;
  window?: VisibilityPollerWindow | null;
}

/**
 * Singleton persistent DVR player controller shared by the bottom-docked player
 * (<otr-player-dock>) and the Listen view (<otr-player>). Keeps audio playback,
 * timeline, trim selection, and loaded transcript intact across tab switches.
 */
export class PlayerController extends EventTarget {
  private engine: AudioDvrEngine;
  private mediaSession: PlayerControllerMediaSession;
  private cache: QueryCache;
  private fetchStatusFn: (signal?: AbortSignal) => Promise<StatusResponse>;
  private fetchTimelineFn: (
    station: string,
    date?: string,
    signal?: AbortSignal,
  ) => Promise<TimelineResponse>;
  private buildLiveStreamURLFn: (station: string) => string;
  private setIntervalFn?: (fn: () => void, ms: number) => ReturnType<typeof setInterval>;
  private clearIntervalFn?: (id: ReturnType<typeof setInterval>) => void;
  private documentDep?: VisibilityPollerDocument | null;
  private windowDep?: VisibilityPollerWindow | null;

  private readonly trim = new PlayerTrimState();
  private readonly transcript: PlayerTranscriptStore;

  private _stations: StationView[] = [];
  private _timezone = 'UTC';
  private _timeline: TimelineResponse | null = null;
  private _selectedStation = '';
  private _selectedDate = '';
  private _zoomed = true;
  private _wasPlaying = false;

  private initialized = false;
  private initPromise: Promise<void> | null = null;
  private timelineAC: AbortController | null = null;
  private pendingLocateOnTranscriptLoad = false;
  private liveStatusPollAC: AbortController | null = null;
  private keysBound = false;
  private keysSuspended = false;

  constructor(deps: PlayerControllerDeps = {}) {
    super();
    this.engine = deps.engine ?? new AudioDvrEngine();
    this.mediaSession = deps.mediaSession ?? new MediaSessionBridge();
    this.cache = deps.queryCache ?? (deps.fetchStatus ? new QueryCache() : queryCache);
    this.fetchStatusFn = deps.fetchStatus ?? fetchStatus;
    this.fetchTimelineFn = deps.fetchTimeline ?? fetchTimeline;
    this.transcript = new PlayerTranscriptStore(deps.fetchTranscript ?? fetchTranscript);
    this.buildLiveStreamURLFn = deps.buildLiveStreamURL ?? buildLiveStreamURL;
    this.setIntervalFn = deps.setInterval;
    this.clearIntervalFn = deps.clearInterval;
    this.documentDep = deps.document;
    this.windowDep = deps.window;

    this.engine.addEventListener('change', (e) => {
      const snap = (e as CustomEvent<PlaybackSnapshot>).detail;
      if (snap.playing && !this._wasPlaying) {
        this.mediaSession.releaseExternal();
        this.dispatchEvent(new CustomEvent('external-pause'));
      }
      if (snap.mode !== 'live') {
        this.stopLiveStatusPolling();
      }
      this._wasPlaying = snap.playing;
      this.transcript.updateActiveSegment(snap.mode === 'live' ? null : snap.playheadMs);
      this.syncMediaSession(snap);
      this.dispatchEvent(new CustomEvent<PlaybackSnapshot>('playback', { detail: snap }));
    });
    this.mediaSession.bindHandlers({
      onPlay: () => {
        if (!this.engine.getSnapshot().playing) this.engine.togglePlay();
      },
      onPause: () => {
        if (this.engine.getSnapshot().playing) this.engine.togglePlay();
      },
      onSeekBackward: (offsetSec) => this.engine.skipBy(-Math.abs(offsetSec || 15)),
      onSeekForward: (offsetSec) => this.engine.skipBy(Math.abs(offsetSec || 15)),
      onSeekTo: (seekTimeSec) => {
        const snap = this.engine.getSnapshot();
        if (snap.mode === 'live' || !snap.currentChunk) return;
        const startMs = Date.parse(snap.currentChunk.started_at_utc);
        if (Number.isFinite(startMs)) {
          this.engine.seek(startMs + Math.max(0, seekTimeSec) * 1000, snap.playing);
        }
      },
      onPreviousTrack: () => this.engine.skipBy(-300),
      onNextTrack: () => this.engine.skipBy(300),
    });
    this.engine.startTicker();
  }

  private syncMediaSession(snap: PlaybackSnapshot = this.engine.getSnapshot()): void {
    const st = this.getSelectedStationView();
    const stationName = st?.Name || this._timeline?.station.name || this._selectedStation || '';
    const activeSpeaker = this.transcript.activeSegment?.seg.speaker_name || '';
    this.mediaSession.sync({
      snapshot: snap,
      stationName,
      liveShowName: st?.State?.current_show_name || '',
      selectedDate: this._selectedDate || this._timeline?.date || '',
      activeSpeakerName: activeSpeaker,
    });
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
    return this.trim.enabled;
  }
  public get trimStartMs(): number | null {
    return this.trim.startMs;
  }
  public get trimEndMs(): number | null {
    return this.trim.endMs;
  }
  public get segments(): readonly IndexedSegment[] {
    return this.transcript.segments;
  }
  public get transcriptStatus(): TranscriptStatus {
    return this.transcript.status;
  }
  public get transcriptError(): string {
    return this.transcript.error;
  }
  public get autoFollow(): boolean {
    return this.transcript.autoFollow;
  }
  public get transcriptFilter(): string {
    return this.transcript.filter;
  }
  public get searchHighlightQuery(): string {
    return this.transcript.searchHighlightQuery;
  }
  public get mode(): PlaybackMode {
    return this.engine.getSnapshot().mode;
  }
  public get activeSegment(): IndexedSegment | null {
    return this.transcript.activeSegment;
  }
  public get activeSegmentId(): number | null {
    return this.transcript.activeSegmentId;
  }

  public getSelectedStationView(): StationView | null {
    return this._stations.find((s) => s.ID === this._selectedStation) ?? null;
  }

  /** Computes timeline hit markers from the active transcript filter or search highlight query. */
  public getTimelineMarkers(): TimelineMarker[] {
    return this.transcript.getTimelineMarkers();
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

  /** Temporarily disables Space / arrow playback shortcuts (e.g. while a modal is open). */
  public setGlobalKeysSuspended(suspended: boolean): void {
    this.keysSuspended = suspended;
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
    return this.transcript.activeSegment;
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

  public destroy(): void {
    this.stopLiveStatusPolling();
    this.timelineAC?.abort();
    this.transcript.abort();
    this.engine.destroy();
  }

  public async refreshStations(force = false, signal?: AbortSignal): Promise<void> {
    const st = force
      ? await this.cache.refetch(queryKeys.status, this.fetchStatusFn, { signal })
      : await this.cache.fetch(queryKeys.status, this.fetchStatusFn, { signal });
    if (signal?.aborted) return;
    this._stations = st.Stations || [];
    if (st.Timezone) this._timezone = st.Timezone;
    this.syncMediaSession();
    this.emitState();
  }

  private startLiveStatusPolling(): void {
    this.stopLiveStatusPolling();
    const ac = new AbortController();
    this.liveStatusPollAC = ac;
    createVisibilityPoller(
      () => {
        if (this.mode !== 'live') {
          this.stopLiveStatusPolling();
          return;
        }
        return this.refreshStations(true, ac.signal).catch(() => {});
      },
      60_000,
      ac.signal,
      {
        setInterval: this.setIntervalFn,
        clearInterval: this.clearIntervalFn,
        document: this.documentDep,
        window: this.windowDep,
      },
    );
  }

  private stopLiveStatusPolling(): void {
    this.liveStatusPollAC?.abort();
    this.liveStatusPollAC = null;
  }

  /** Re-syncs lock-screen / CarPlay Media Session metadata (e.g., after inline speaker edits). */
  public refreshMediaSession(): void {
    this.syncMediaSession();
  }

  /** Claims OS Media Session metadata and play/pause/seek controls for an external inline player (e.g. /clips). */
  public syncExternalMediaSession(ctx: ExternalMediaSessionContext): void {
    this.mediaSession.syncExternal(ctx);
  }

  /** Releases external Media Session ownership and restores DVR/live metadata. */
  public releaseExternalMediaSession(): void {
    this.mediaSession.releaseExternal();
    this.syncMediaSession();
  }

  /** Updates speaker labels on currently loaded transcript segments after a rename on /speakers. */
  public syncSpeakerRename(speakerId: string, label: string): void {
    if (this.transcript.syncSpeakerRename(speakerId, label)) {
      this.emitTranscript();
      this.syncMediaSession();
    }
  }

  /** Rewrites speaker IDs and labels on currently loaded transcript segments after a merge on /speakers. */
  public syncSpeakerMerge(sourceId: string, targetId: string, targetLabel: string): void {
    if (this.transcript.syncSpeakerMerge(sourceId, targetId, targetLabel)) {
      this.emitTranscript();
      this.syncMediaSession();
    }
  }

  /** Must be called synchronously inside a click handler before async loads. */
  public unlockAudio(): void {
    this.engine.unlock();
  }

  public async openFromRouteSearch(search: string): Promise<void> {
    const q = new URLSearchParams(search);
    const station = q.get('station') || undefined;
    const date = q.get('date') || undefined;
    const atRaw = q.get('at');
    const queryHighlight = (q.get('q') || '').trim();
    const wantLive = q.get('live') === '1' || q.get('live') === 'true';
    let atMs: number | undefined;
    if (atRaw) {
      const parsed = Date.parse(atRaw);
      if (!Number.isNaN(parsed)) atMs = parsed;
    }

    if (this.transcript.setSearchHighlightQuery(queryHighlight)) {
      this.emitTranscript();
      this.emitState();
    }

    // No explicit query params: keep existing playback/state completely untouched.
    if (!station && !date && atMs == null && !wantLive) {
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

    if (wantLive) {
      this.startLive(targetStation);
      return;
    }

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
    opts: {
      initialAtMs?: number;
      autoPlay?: boolean;
      locateAfterLoad?: boolean;
      preserveLive?: boolean;
    } = {},
  ): Promise<void> {
    if (!station) return;
    this.timelineAC?.abort();
    const ac = new AbortController();
    this.timelineAC = ac;

    const preserveLive = Boolean(opts.preserveLive);
    this.engine.loadChunks([], 'UTC', { preserveLive });
    if (!preserveLive) {
      this.engine.setNotice('Loading timeline…');
    }

    try {
      const tl = await this.fetchTimelineFn(station, date, ac.signal);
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
      this.trim.reset();

      this.engine.loadChunks(tl.chunks, tl.timezone, { preserveLive });
      this.pendingLocateOnTranscriptLoad = Boolean(opts.locateAfterLoad);
      this.emitState();
      this.emitTrim();

      void this.loadTranscript(tl.station.id, tl.date);

      if (!preserveLive) {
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
      }
    } catch (err) {
      if (ac.signal.aborted || isAbortError(err)) return;
      if (!preserveLive) {
        this.engine.setNotice(`Error loading timeline: ${(err as Error).message}`);
      }
    }
  }

  private async loadTranscript(station: string, date: string): Promise<void> {
    await this.transcript.load(station, date, {
      getPlayheadMs: () => this.engine.getSnapshot().playheadMs,
      onStart: () => {
        this.emitTranscript();
      },
      onLoaded: () => {
        this.syncMediaSession();
        this.emitTranscript();
        this.emitState();
        if (this.pendingLocateOnTranscriptLoad) {
          this.pendingLocateOnTranscriptLoad = false;
          this.emitLocate(this.transcript.activeSegmentId, true);
        }
      },
      onError: () => {
        this.pendingLocateOnTranscriptLoad = false;
        this.emitTranscript();
      },
    });
  }

  public togglePlay(): void {
    this.engine.togglePlay();
  }

  public pauseForExternalPlayback(): void {
    this.engine.pause();
  }

  public startLive(stationId?: string): void {
    const target = stationId || this._selectedStation || this._stations[0]?.ID || '';
    if (!target) return;
    const stationChanged = target !== this._selectedStation;
    this._selectedStation = target;
    if (this.trim.disable()) {
      this.emitTrim();
    }
    const stView = this.getSelectedStationView();
    const label = stView ? stView.Name : target;
    this.engine.startLive(this.buildLiveStreamURLFn(target), `Connecting live: ${label}…`);
    this.emitState();
    this.startLiveStatusPolling();
    void this.refreshStations(true).catch(() => {});
    if (stationChanged || !this._timeline || this._timeline.station.id !== target) {
      void this.loadTimeline(target, undefined, { preserveLive: true });
    }
  }

  public stopLive(): void {
    if (this.mode !== 'live') return;
    this.stopLiveStatusPolling();
    this.engine.stopLive(true);
    this.emitState();
    if (this._timeline && this._timeline.chunks.length > 0) {
      const lastEnd = Date.parse(
        this._timeline.chunks[this._timeline.chunks.length - 1].ended_at_utc,
      );
      const firstStart = Date.parse(this._timeline.chunks[0].started_at_utc);
      this.engine.seek(Math.max(firstStart, lastEnd - 60_000), false);
    }
  }

  public toggleLive(): void {
    if (this.mode === 'live') {
      this.stopLive();
    } else {
      this.startLive();
    }
  }

  public setNotice(msg: string): void {
    this.engine.setNotice(msg);
  }

  public skipBy(deltaSec: number): void {
    this.engine.skipBy(deltaSec);
  }

  public seek(targetMs: number, autoplay: boolean, opts: { locate?: boolean } = {}): void {
    const wasLive = this.mode === 'live';
    this.engine.seek(targetMs, autoplay);
    if (wasLive) {
      this.emitState();
    }
    if (opts.locate) {
      this.emitLocate(this.transcript.activeSegmentId, true);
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
    this.transcript.setAutoFollow(enabled);
    this.emitState();
  }

  public setTranscriptFilter(filter: string): void {
    this.transcript.setFilter(filter);
    this.emitTranscript();
    this.emitState();
  }

  public setSearchHighlightQuery(query: string): void {
    this.transcript.setSearchHighlightQuery(query);
    this.emitTranscript();
    this.emitState();
  }

  public getTrimTranscriptExcerpt(): string {
    return this.trim.getTranscriptExcerpt(this.transcript.segments);
  }

  public getTrimShowMeta(): TrimShowMeta {
    return this.trim.getShowMeta(this._timeline);
  }

  public async copyQuoteText(opts: {
    quote: string;
    stationId: string;
    stationName: string;
    showName?: string;
    timestampMs: number;
    timezone?: string;
  }): Promise<boolean> {
    if (!navigator.clipboard) {
      this.engine.setNotice('Clipboard unavailable in this context.');
      return false;
    }
    const text = formatQuoteCitation({
      quote: opts.quote,
      stationId: opts.stationId,
      stationName: opts.stationName,
      showName: opts.showName,
      timestampMs: opts.timestampMs,
      timezone: opts.timezone || this._timezone,
      origin: window.location.origin,
    });
    try {
      await navigator.clipboard.writeText(text);
      this.engine.setNotice('Copied quote + deep link to clipboard');
      return true;
    } catch {
      this.engine.setNotice('Failed to copy quote to clipboard.');
      return false;
    }
  }

  public locatePlayhead(): void {
    this.emitLocate(this.transcript.activeSegmentId, true);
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
    if (this.trim.toggle(this._timeline, this.engine.getSnapshot().playheadMs)) {
      this.emitTrim();
    }
  }

  public setTrimRange(startMs: number, endMs: number): void {
    this.trim.setRange(startMs, endMs);
    this.emitTrim();
  }

  public markTrimToPlayhead(which: 'start' | 'end'): void {
    if (this.trim.markToPlayhead(which, this.engine.getSnapshot().playheadMs)) {
      this.emitTrim();
    }
  }

  public nudgeTrim(which: 'start' | 'end', deltaSec: number): void {
    if (this.trim.nudge(which, deltaSec, this._timeline)) {
      this.emitTrim();
    }
  }

  public snapTrimToRange(which: 'start' | 'end', startMs: number, endMs: number): void {
    const snappedMs = this.trim.snapToRange(which, startMs, endMs, this._timeline);
    if (snappedMs == null || !this._timeline) return;
    this.emitTrim();
    this.engine.setNotice(
      `Clip ${which === 'start' ? 'In' : 'Out'} snapped to ${formatClock(
        snappedMs,
        this._timeline.timezone,
        true,
      )}`,
    );
  }

  public previewClip(): void {
    if (this.trim.startMs != null && this.trim.endMs != null) {
      this.engine.previewRange(this.trim.startMs, this.trim.endMs);
    }
  }

  public downloadClip(format: 'ogg' | 'mp3'): void {
    if (!this._timeline || this.trim.startMs == null || this.trim.endMs == null) return;
    const url = buildClipURL(this._timeline.station.id, this.trim.startMs, this.trim.endMs, format);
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
    const url = new URL(withBase('/listen'), window.location.origin);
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
    if (this.keysSuspended || e.metaKey || e.ctrlKey || e.altKey) return;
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

export const playerController: PlayerController =
  typeof Audio !== 'undefined'
    ? new PlayerController()
    : (undefined as unknown as PlayerController);
