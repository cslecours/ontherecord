import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type {
  StationView,
  StatusResponse,
  TimelineChunk,
  TimelineResponse,
  TranscriptResponse,
  TranscriptSegment,
} from '../src/api';
import { AudioDvrEngine } from '../src/audio-engine';
import type {
  ExternalMediaSessionContext,
  MediaSessionActions,
  MediaSessionContext,
} from '../src/lib/media-session';
import {
  type LocateSegmentDetail,
  PlayerController,
  type PlayerControllerMediaSession,
} from '../src/player-controller';
import { createAudioEngineTestHarness, flushMicrotasks } from './helpers/fake-audio';

function makeStation(id: string, name: string, currentShow = ''): StationView {
  return {
    ID: id,
    Name: name,
    RecordingMode: 'continuous',
    BitrateKbps: 64,
    Channels: 1,
    State: {
      station_id: id,
      status: 'recording',
      current_show_name: currentShow,
      reconnect_count: 0,
      updated_at_utc: '2026-12-16T13:00:00Z',
    },
    Usage: {
      station_id: id,
      chunk_count: 10,
      total_bytes: 36_000_000,
    },
  };
}

function makeStatus(
  stations: StationView[] = [makeStation('ici', 'ICI Première'), makeStation('985', '98.5 FM')],
  timezone = 'America/Toronto',
): StatusResponse {
  return {
    Timezone: timezone,
    NowLocal: '2026-12-16 08:00:00',
    Stats: {
      total_bytes: 36_000_000,
      active_chunks: 10,
      deleted_chunks: 0,
      bytes_last_24h: 36_000_000,
    },
    QuotaBytes: 1_000_000_000,
    SoftCapBytes: 800_000_000,
    UsagePct: 3.6,
    EstDaysLeft: '30d',
    Stations: stations,
  };
}

function makeChunk(
  id: string,
  startIso: string,
  durationSec = 900,
  showName = 'Tout un matin',
): TimelineChunk {
  const startMs = Date.parse(startIso);
  const endMs = startMs + durationSec * 1000;
  return {
    id,
    show_id: 'morning',
    show_name: showName,
    started_at_utc: new Date(startMs).toISOString(),
    ended_at_utc: new Date(endMs).toISOString(),
    duration_sec: durationSec,
    size_bytes: 3_600_000,
    is_partial: false,
    audio_url: `/api/chunks/${id}/audio`,
  };
}

function makeTimeline(
  stationId: string,
  date: string,
  opts: {
    timezone?: string;
    dayStartUtc?: string;
    dayEndUtc?: string;
    chunks?: TimelineChunk[];
    availableDates?: string[];
  } = {},
): TimelineResponse {
  const chunks = opts.chunks ?? [
    makeChunk(`${stationId}-c0`, `${date}T13:00:00Z`, 900),
    makeChunk(`${stationId}-c1`, `${date}T13:15:00Z`, 900),
  ];
  return {
    timezone: opts.timezone ?? 'America/Toronto',
    date,
    day_start_utc: opts.dayStartUtc ?? `${date}T05:00:00Z`,
    day_end_utc: opts.dayEndUtc ?? `${date}T23:59:59Z`,
    station: {
      id: stationId,
      name: stationId === 'ici' ? 'ICI Première' : '98.5 FM',
      recording_mode: 'continuous',
    },
    available_dates: opts.availableDates ?? [date],
    chunks,
    show_blocks: [
      {
        show_id: 'morning',
        show_name: 'Tout un matin',
        started_at_utc: `${date}T13:00:00Z`,
        ended_at_utc: `${date}T14:00:00Z`,
      },
    ],
  };
}

function makeSegment(
  id: number,
  startIso: string,
  endIso: string,
  text: string,
  overrides: Partial<TranscriptSegment> = {},
): TranscriptSegment {
  return {
    id,
    chunk_id: 'ici-c0',
    station_id: 'ici',
    show_id: 'morning',
    show_name: 'Tout un matin',
    started_at_utc: startIso,
    ended_at_utc: endIso,
    text,
    ...overrides,
  };
}

class SpyMediaSession implements PlayerControllerMediaSession {
  public boundActions: MediaSessionActions | null = null;
  public syncCalls: MediaSessionContext[] = [];
  public externalSyncCalls: ExternalMediaSessionContext[] = [];
  public releaseExternalCalls = 0;
  public events: string[] = [];

  public bindHandlers(actions: MediaSessionActions): void {
    this.boundActions = actions;
    this.events.push('bindHandlers');
  }

  public sync(ctx: MediaSessionContext): void {
    this.syncCalls.push(ctx);
    this.events.push(`sync:${ctx.snapshot.playing ? 'playing' : 'paused'}`);
  }

  public syncExternal(ctx: ExternalMediaSessionContext): void {
    this.externalSyncCalls.push(ctx);
    this.events.push(`syncExternal:${ctx.title}`);
  }

  public releaseExternal(): void {
    this.releaseExternalCalls += 1;
    this.events.push('releaseExternal');
  }
}

function createControllerHarness(
  opts: {
    status?: StatusResponse;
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
    document?: { hidden: boolean; addEventListener: EventTarget['addEventListener'] } | null;
    window?: EventTarget | null;
  } = {},
) {
  const audio = createAudioEngineTestHarness();
  const engine = new AudioDvrEngine(audio.deps);
  const mediaSession = new SpyMediaSession();

  const statusCalls: number[] = [];
  const timelineCalls: Array<{ station: string; date?: string }> = [];
  const transcriptCalls: Array<{ station: string; date?: string }> = [];

  const statusData = opts.status ?? makeStatus();
  const fetchStatus = async () => {
    statusCalls.push(audio.clock.nowMs);
    return statusData;
  };
  const fetchTimeline = async (station: string, date?: string, signal?: AbortSignal) => {
    timelineCalls.push({ station, date });
    if (opts.fetchTimeline) return opts.fetchTimeline(station, date, signal);
    return makeTimeline(station, date ?? '2026-12-16');
  };
  const fetchTranscript = async (
    station: string,
    date?: string,
    signal?: AbortSignal,
  ): Promise<TranscriptResponse> => {
    transcriptCalls.push({ station, date });
    if (opts.fetchTranscript) return opts.fetchTranscript(station, date, signal);
    return {
      timezone: 'America/Toronto',
      station,
      date: date ?? '2026-12-16',
      segments: [],
    };
  };

  const controller = new PlayerController({
    engine,
    mediaSession,
    fetchStatus,
    fetchTimeline,
    fetchTranscript,
    setInterval: audio.clock.setInterval as unknown as (
      fn: () => void,
      ms: number,
    ) => ReturnType<typeof setInterval>,
    clearInterval: audio.clock.clearInterval as unknown as (
      id: ReturnType<typeof setInterval>,
    ) => void,
    document: opts.document,
    window: opts.window,
  });

  return {
    audio,
    engine,
    mediaSession,
    controller,
    statusCalls,
    timelineCalls,
    transcriptCalls,
  };
}

describe('PlayerController openFromRouteSearch()', () => {
  it('parses station, date, at, and q params, seeks with autoplay, and locates active segment after transcript load', async () => {
    const segs = [
      makeSegment(10, '2026-12-16T13:00:00Z', '2026-12-16T13:00:10Z', 'Intro matinale'),
      makeSegment(
        11,
        '2026-12-16T13:02:00Z',
        '2026-12-16T13:02:12Z',
        'Discussion sur le budget provincial',
        { speaker_id: 'spk-1', speaker_name: 'Patrick Masbourian' },
      ),
    ];
    const h = createControllerHarness({
      fetchTranscript: async (station, date) => ({
        timezone: 'America/Toronto',
        station,
        date: date ?? '2026-12-16',
        segments: segs,
      }),
    });

    const located: LocateSegmentDetail[] = [];
    h.controller.on('locate-segment', (detail) => located.push(detail));

    await h.controller.openFromRouteSearch(
      '?station=985&date=2026-12-16&at=2026-12-16T13:02:05Z&q=%20budget%20',
    );
    await flushMicrotasks();

    assert.equal(h.controller.selectedStation, '985');
    assert.equal(h.controller.selectedDate, '2026-12-16');
    assert.equal(h.controller.searchHighlightQuery, 'budget');
    assert.deepEqual(h.timelineCalls, [{ station: '985', date: '2026-12-16' }]);
    assert.equal(h.controller.getSnapshot().playheadMs, Date.parse('2026-12-16T13:02:05Z'));
    assert.equal(h.controller.activeSegmentId, 11);
    assert.deepEqual(located, [{ segmentId: 11, smooth: true }]);

    // Verify autoplay was requested on seek (audioA starts playing on loadedmetadata).
    h.audio.getAudioA().emitLoadedMetadata(900, 4);
    assert.equal(h.controller.getSnapshot().playing, true);

    h.controller.destroy();
  });

  it('falls back to first station when omitted, derives local date from at in station timezone, and ignores invalid at', async () => {
    const h = createControllerHarness({
      status: makeStatus(
        [makeStation('ici', 'ICI Première'), makeStation('985', '98.5 FM')],
        'America/Toronto',
      ),
    });

    // 2026-12-17T02:30:00Z is 2026-12-16 21:30 in America/Toronto (UTC-5).
    await h.controller.openFromRouteSearch('?at=2026-12-17T02:30:00Z');
    assert.equal(h.controller.selectedStation, 'ici');
    assert.deepEqual(h.timelineCalls, [{ station: 'ici', date: '2026-12-16' }]);

    // Invalid `at` does not crash or trigger a seek/reload when station+date already match.
    await h.controller.openFromRouteSearch('?station=ici&date=2026-12-16&at=not-a-timestamp');
    assert.equal(h.timelineCalls.length, 1);

    h.controller.destroy();
  });

  it('seeks immediately without reloading timeline when requested station and date are already loaded', async () => {
    const segs = [
      makeSegment(1, '2026-12-16T13:00:00Z', '2026-12-16T13:00:30Z', 'Premier segment'),
      makeSegment(2, '2026-12-16T13:05:00Z', '2026-12-16T13:05:30Z', 'Deuxième segment'),
    ];
    const h = createControllerHarness({
      fetchTranscript: async (station, date) => ({
        timezone: 'America/Toronto',
        station,
        date: date ?? '2026-12-16',
        segments: segs,
      }),
    });

    await h.controller.openFromRouteSearch('?station=ici&date=2026-12-16');
    await flushMicrotasks();
    assert.equal(h.timelineCalls.length, 1);

    const located: LocateSegmentDetail[] = [];
    h.controller.on('locate-segment', (detail) => located.push(detail));

    // Same station & date with new `at` -> fast-path seek + locate, zero extra timeline fetch.
    await h.controller.openFromRouteSearch('?station=ici&date=2026-12-16&at=2026-12-16T13:05:10Z');
    assert.equal(h.timelineCalls.length, 1);
    assert.equal(h.controller.getSnapshot().playheadMs, Date.parse('2026-12-16T13:05:10Z'));
    assert.equal(h.controller.activeSegmentId, 2);
    assert.deepEqual(located, [{ segmentId: 2, smooth: true }]);

    h.controller.destroy();
  });

  it('falls back to latest available_dates[0] when default date has no chunks and handles live=1', async () => {
    const h = createControllerHarness({
      fetchTimeline: async (station, date) => {
        if (!date) {
          return makeTimeline(station, '2026-12-16', {
            chunks: [],
            availableDates: ['2026-12-15', '2026-12-14'],
          });
        }
        return makeTimeline(station, date);
      },
    });

    // Empty search runs ensureInitialized() -> default station -> date fallback to 2026-12-15.
    await h.controller.openFromRouteSearch('');
    assert.equal(h.controller.selectedStation, 'ici');
    assert.equal(h.controller.selectedDate, '2026-12-15');
    assert.deepEqual(h.timelineCalls, [
      { station: 'ici', date: undefined },
      { station: 'ici', date: '2026-12-15' },
    ]);

    // Subsequent empty search leaves existing state untouched.
    await h.controller.openFromRouteSearch('');
    assert.equal(h.timelineCalls.length, 2);

    // live=1 switches to live mode on the requested station.
    await h.controller.openFromRouteSearch('?station=985&live=1');
    assert.equal(h.controller.mode, 'live');
    assert.equal(h.controller.selectedStation, '985');

    h.controller.destroy();
  });
});

describe('PlayerController trim bounds clamping, adjustment, and clearing', () => {
  it('initializes trim bounds on toggle, clamps nudge/mark/snap within min 5s and max 60m, and clears on timeline reload or live', async () => {
    const date = '2026-12-16';
    const dayStartIso = '2026-12-16T12:00:00Z';
    const dayEndIso = '2026-12-16T15:00:00Z';
    const dayStartMs = Date.parse(dayStartIso);
    const dayEndMs = Date.parse(dayEndIso);

    const segs = [
      makeSegment(1, '2026-12-16T13:01:00Z', '2026-12-16T13:01:20Z', 'Premier extrait'),
      makeSegment(2, '2026-12-16T13:01:30Z', '2026-12-16T13:01:50Z', 'Deuxième extrait'),
    ];
    const h = createControllerHarness({
      fetchTimeline: async (station, d) =>
        makeTimeline(station, d ?? date, {
          dayStartUtc: dayStartIso,
          dayEndUtc: dayEndIso,
          chunks: [
            makeChunk('c0', '2026-12-16T13:00:00Z', 900),
            makeChunk('c1', '2026-12-16T13:15:00Z', 900),
          ],
        }),
      fetchTranscript: async (station, d) => ({
        timezone: 'America/Toronto',
        station,
        date: d ?? date,
        segments: segs,
      }),
    });

    // toggleTrimMode before timeline loads is a no-op.
    h.controller.toggleTrimMode();
    assert.equal(h.controller.trimEnabled, false);

    await h.controller.loadTimeline('ici', date, {
      initialAtMs: Date.parse('2026-12-16T13:05:00Z'),
      autoPlay: false,
    });
    await flushMicrotasks();

    let trimEvents = 0;
    h.controller.on('trim', () => {
      trimEvents += 1;
    });

    // Toggle trim ON -> [playhead - 30s, start + 120s].
    h.controller.toggleTrimMode();
    assert.equal(h.controller.trimEnabled, true);
    assert.equal(h.controller.trimStartMs, Date.parse('2026-12-16T13:04:30Z'));
    assert.equal(h.controller.trimEndMs, Date.parse('2026-12-16T13:06:30Z'));
    assert.equal(trimEvents, 1);

    // markTrimToPlayhead enforces 5-second minimum duration.
    h.controller.setTrimRange(
      Date.parse('2026-12-16T13:01:00Z'),
      Date.parse('2026-12-16T13:02:00Z'),
    );
    assert.equal(h.controller.getTrimTranscriptExcerpt(), 'Premier extrait Deuxième extrait');
    assert.deepEqual(h.controller.getTrimShowMeta(), {
      showId: 'morning',
      showName: 'Tout un matin',
    });

    // Seek past trimEndMs and mark start -> clamped to trimEndMs - 5s.
    h.controller.seek(Date.parse('2026-12-16T13:03:00Z'), false);
    h.controller.markTrimToPlayhead('start');
    assert.equal(h.controller.trimStartMs, Date.parse('2026-12-16T13:01:55Z'));

    // Seek before trimStartMs and mark end -> clamped to trimStartMs + 5s.
    h.controller.seek(Date.parse('2026-12-16T13:00:30Z'), false);
    h.controller.markTrimToPlayhead('end');
    assert.equal(h.controller.trimEndMs, Date.parse('2026-12-16T13:02:00Z'));

    // nudgeTrim clamps against day bounds, 5s minimum gap, and 60m maximum span.
    h.controller.setTrimRange(
      Date.parse('2026-12-16T12:10:00Z'),
      Date.parse('2026-12-16T12:11:00Z'),
    );
    h.controller.nudgeTrim('start', -3600); // beyond dayStartUtc (12:00)
    assert.equal(h.controller.trimStartMs, dayStartMs);

    h.controller.nudgeTrim('start', 900); // past trimEndMs (12:11) -> clamped to end - 5s
    assert.equal(h.controller.trimStartMs, Date.parse('2026-12-16T12:10:55Z'));

    h.controller.nudgeTrim('end', 7200); // +2h -> capped to maxSpan (60m) from start
    assert.equal(h.controller.trimEndMs! - h.controller.trimStartMs!, 60 * 60_000);

    h.controller.setTrimRange(
      Date.parse('2026-12-16T14:50:00Z'),
      Date.parse('2026-12-16T14:55:00Z'),
    );
    h.controller.nudgeTrim('end', 600); // past dayEndUtc (15:00) -> clamped to dayEndMs
    assert.equal(h.controller.trimEndMs, dayEndMs);

    // snapTrimToRange re-enables trim if disabled and enforces >= 5s / <= 60m span.
    h.controller.toggleTrimMode();
    assert.equal(h.controller.trimEnabled, false);
    h.controller.snapTrimToRange(
      'start',
      Date.parse('2026-12-16T13:01:00Z'),
      Date.parse('2026-12-16T13:01:08Z'),
    );
    assert.equal(h.controller.trimEnabled, true);
    assert.equal(h.controller.trimStartMs, Date.parse('2026-12-16T13:01:00Z'));
    assert.equal(h.controller.trimEndMs, Date.parse('2026-12-16T13:01:15Z'));

    // Starting live disables trim mode.
    h.controller.startLive('ici');
    assert.equal(h.controller.trimEnabled, false);

    // Loading a timeline clears trim bounds completely.
    h.controller.stopLive();
    h.controller.toggleTrimMode();
    assert.equal(h.controller.trimEnabled, true);
    await h.controller.loadTimeline('ici', '2026-12-15');
    assert.equal(h.controller.trimEnabled, false);
    assert.equal(h.controller.trimStartMs, null);
    assert.equal(h.controller.trimEndMs, null);

    h.controller.destroy();
  });
});

describe('PlayerController active segment, locate-segment, and external-pause coordination', () => {
  it('tracks active segment across seeks and ticks, updates on speaker edits, and dispatches locate-segment', async () => {
    const segs = [
      makeSegment(101, '2026-12-16T13:00:05Z', '2026-12-16T13:00:15Z', 'Bonjour Montréal', {
        speaker_id: 'spk-a',
        speaker_name: 'Speaker 1',
      }),
      makeSegment(102, '2026-12-16T13:00:25Z', '2026-12-16T13:00:40Z', 'La météo du matin', {
        speaker_id: 'spk-b',
        speaker_name: 'Speaker 2',
      }),
    ];
    const h = createControllerHarness({
      fetchTranscript: async (station, date) => ({
        timezone: 'America/Toronto',
        station,
        date: date ?? '2026-12-16',
        segments: segs,
      }),
    });

    await h.controller.loadTimeline('ici', '2026-12-16', {
      initialAtMs: Date.parse('2026-12-16T13:00:10Z'),
      autoPlay: true,
    });
    await flushMicrotasks();

    assert.equal(h.controller.activeSegmentId, 101);
    assert.equal(h.controller.activeSegment?.seg.speaker_name, 'Speaker 1');

    // Speaker rename updates loaded segment and refreshes media session.
    let transcriptEvents = 0;
    h.controller.on('transcript', () => {
      transcriptEvents += 1;
    });
    h.controller.syncSpeakerRename('spk-a', 'Patrick Masbourian');
    assert.equal(h.controller.activeSegment?.seg.speaker_name, 'Patrick Masbourian');
    assert.equal(transcriptEvents, 1);

    // Advance playhead via audio tick into segment 102.
    const audioA = h.audio.getAudioA();
    audioA.emitLoadedMetadata(900, 4);
    audioA.currentTime = 30; // 13:00:30Z -> inside segment 102
    h.audio.clock.advance(200);
    assert.equal(h.controller.activeSegmentId, 102);

    // locatePlayhead and seek(..., { locate: true }) dispatch locate-segment.
    const located: LocateSegmentDetail[] = [];
    h.controller.on('locate-segment', (d) => located.push(d));
    h.controller.locatePlayhead();
    h.controller.seek(Date.parse('2026-12-16T13:00:08Z'), false, { locate: true });
    assert.deepEqual(located, [
      { segmentId: 102, smooth: true },
      { segmentId: 101, smooth: true },
    ]);

    // Switching to live clears active segment.
    h.controller.startLive('ici');
    assert.equal(h.controller.activeSegmentId, null);

    h.controller.destroy();
  });

  it('releases external media session and dispatches external-pause once when DVR resumes from paused state', async () => {
    const h = createControllerHarness();
    await h.controller.loadTimeline('ici', '2026-12-16', {
      initialAtMs: Date.parse('2026-12-16T13:01:00Z'),
      autoPlay: false,
    });
    await flushMicrotasks();

    const audioA = h.audio.getAudioA();
    audioA.emitLoadedMetadata(900, 4);
    assert.equal(h.controller.getSnapshot().playing, false);

    // Simulate inline clip/speaker player taking over audio & Media Session.
    h.controller.pauseForExternalPlayback();
    h.controller.syncExternalMediaSession({
      title: 'Saved Clip',
      artist: 'ICI Première',
      playing: true,
      durationSec: 30,
      positionSec: 0,
      onPlay: () => {},
      onPause: () => {},
    });

    const eventOrder: string[] = [];
    h.controller.on('external-pause', () => {
      eventOrder.push('external-pause');
    });
    h.mediaSession.events.length = 0;

    // Resuming DVR transitions playing: false -> true.
    h.controller.togglePlay();
    assert.equal(h.controller.getSnapshot().playing, true);
    assert.deepEqual(eventOrder, ['external-pause']);
    assert.equal(h.mediaSession.releaseExternalCalls, 1);
    assert.equal(h.mediaSession.events[0], 'releaseExternal');
    assert.equal(h.mediaSession.events[1], 'sync:playing');

    // Ongoing playback ticks while already playing must NOT re-emit external-pause or releaseExternal.
    audioA.currentTime = 62;
    h.audio.clock.advance(200);
    audioA.currentTime = 63;
    h.audio.clock.advance(200);
    assert.equal(eventOrder.length, 1);
    assert.equal(h.mediaSession.releaseExternalCalls, 1);

    // Pausing and resuming again fires external-pause once more.
    h.controller.togglePlay(); // pause
    assert.equal(h.controller.getSnapshot().playing, false);
    assert.equal(eventOrder.length, 1);

    h.controller.togglePlay(); // resume
    assert.equal(h.controller.getSnapshot().playing, true);
    assert.equal(eventOrder.length, 2);
    assert.equal(h.mediaSession.releaseExternalCalls, 2);

    h.controller.destroy();
  });
});

describe('PlayerController timeline hit marker generation', () => {
  it('generates accent-insensitive multi-token markers, prioritizes transcriptFilter over searchHighlightQuery, and truncates long labels', async () => {
    const longText =
      'Une analyse très détaillée sur la réforme du système de santé et les budgets hospitaliers au Québec cette année.';
    const segs = [
      makeSegment(
        1,
        '2026-12-16T13:00:00Z',
        '2026-12-16T13:00:10Z',
        'Météo ensoleillée à Montréal.',
      ),
      makeSegment(2, '2026-12-16T13:01:00Z', '2026-12-16T13:01:15Z', longText),
      makeSegment(
        3,
        '2026-12-16T13:02:00Z',
        '2026-12-16T13:02:10Z',
        'Le budget du Québec en éducation est annoncé.',
      ),
    ];

    const h = createControllerHarness({
      fetchTranscript: async (station, date) => ({
        timezone: 'America/Toronto',
        station,
        date: date ?? '2026-12-16',
        segments: segs,
      }),
    });

    await h.controller.loadTimeline('ici', '2026-12-16');
    await flushMicrotasks();

    // No filter or highlight -> empty markers.
    assert.deepEqual(h.controller.getTimelineMarkers(), []);

    // searchHighlightQuery matches accent-insensitively with multi-token AND semantics.
    h.controller.setSearchHighlightQuery('  quebec BUDGET ');
    const highlightMarkers = h.controller.getTimelineMarkers();
    assert.equal(highlightMarkers.length, 2);
    assert.equal(highlightMarkers[0].ms, Date.parse('2026-12-16T13:01:00Z'));
    assert.ok(highlightMarkers[0].label.endsWith('…'));
    assert.ok(highlightMarkers[0].label.length <= 72);
    assert.equal(highlightMarkers[1].ms, Date.parse('2026-12-16T13:02:00Z'));
    assert.equal(highlightMarkers[1].label, 'Le budget du Québec en éducation est annoncé.');

    // transcriptFilter overrides searchHighlightQuery while non-empty.
    h.controller.setTranscriptFilter('montreal meteo');
    const filterMarkers = h.controller.getTimelineMarkers();
    assert.deepEqual(filterMarkers, [
      {
        ms: Date.parse('2026-12-16T13:00:00Z'),
        label: 'Météo ensoleillée à Montréal.',
      },
    ]);

    // Clearing transcriptFilter falls back to searchHighlightQuery.
    h.controller.setTranscriptFilter('   ');
    assert.equal(h.controller.getTimelineMarkers().length, 2);

    // Clearing searchHighlightQuery returns empty markers again.
    h.controller.setSearchHighlightQuery('');
    assert.deepEqual(h.controller.getTimelineMarkers(), []);

    h.controller.destroy();
  });
});

describe('PlayerController live status polling', () => {
  it('pauses live status polling while document is hidden, refreshes immediately on focus, and stops cleanly on stopLive()', async () => {
    class FakeDocument extends EventTarget {
      public hidden = false;
    }
    const doc = new FakeDocument();
    const win = new EventTarget();
    const h = createControllerHarness({ document: doc, window: win });

    await h.controller.ensureInitialized();
    assert.equal(h.statusCalls.length, 1);

    // Entering live mode triggers an immediate refresh and starts the 60s visibility poller.
    h.controller.startLive('ici');
    await flushMicrotasks();
    assert.equal(h.statusCalls.length, 2);

    // Advancing 60s while visible triggers a status refresh.
    h.audio.clock.advance(60_000);
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(h.statusCalls.length, 3);

    // Hiding the tab pauses periodic polling.
    doc.hidden = true;
    h.audio.clock.advance(180_000);
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(h.statusCalls.length, 3);

    // Returning to the tab triggers an immediate refresh (visibilitychange + focus coalesced).
    doc.hidden = false;
    doc.dispatchEvent(new Event('visibilitychange'));
    win.dispatchEvent(new Event('focus'));
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(h.statusCalls.length, 4);

    // Exiting live mode stops polling and removes listeners.
    h.controller.stopLive();
    h.audio.clock.advance(120_000);
    win.dispatchEvent(new Event('focus'));
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(h.statusCalls.length, 4);

    h.controller.destroy();
  });
});
