import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { StationView, TimelineResponse } from '../src/api';
import type { PlaybackSnapshot } from '../src/audio-engine';
import { describePlaybackDisplay } from '../src/player/playback-display';

function makeSnapshot(overrides: Partial<PlaybackSnapshot> = {}): PlaybackSnapshot {
  return {
    mode: 'dvr',
    playing: false,
    previewing: false,
    liveState: 'idle',
    playheadMs: null,
    currentChunk: null,
    playbackRate: 1,
    notice: '',
    ...overrides,
  };
}

function makeTimeline(overrides: Partial<TimelineResponse> = {}): TimelineResponse {
  return {
    station: { id: 'st1', name: 'Metro Radio', stream_url: 'https://example.test/live' },
    date: '2026-06-15',
    timezone: 'UTC',
    day_start_utc: '2026-06-15T00:00:00Z',
    day_end_utc: '2026-06-16T00:00:00Z',
    available_dates: ['2026-06-15'],
    chunks: [],
    show_blocks: [],
    ...overrides,
  };
}

function makeStationView(overrides: Partial<StationView> = {}): StationView {
  return {
    ID: 'st1',
    Name: 'Metro Radio Live',
    StreamURL: 'https://example.test/live',
    Enabled: true,
    RecordingMode: 'all',
    Transcribe: true,
    TranscribePriority: 5,
    Shows: [],
    State: {
      station_id: 'st1',
      status: 'recording',
      current_show_name: 'Morning Briefing',
    },
    ...overrides,
  };
}

describe('describePlaybackDisplay', () => {
  it('projects live mode clock, show title, state suffixes, and dot state', () => {
    const nowMs = Date.parse('2026-06-15T14:05:09Z');
    const playing = describePlaybackDisplay({
      snap: makeSnapshot({ mode: 'live', playing: true, liveState: 'playing', playheadMs: nowMs }),
      timeline: makeTimeline(),
      stationView: makeStationView(),
      selectedStation: 'st1',
      fallbackTimezone: 'UTC',
    });

    assert.equal(playing.isLive, true);
    assert.equal(playing.hasTime, true);
    assert.equal(playing.clockText, '14:05:09');
    assert.equal(playing.clockUtc, '2026-06-15T14:05:09Z');
    assert.ok(playing.clockLocal.length > 0);
    assert.equal(playing.showText, 'Metro Radio Live · Morning Briefing');
    assert.equal(playing.deckMetaText, 'Real-time stream');
    assert.equal(playing.dockMetaText, 'LIVE');
    assert.equal(playing.dockTitle, 'Metro Radio Live · Morning Briefing (Live)');
    assert.equal(playing.dotState, 'live');

    const connecting = describePlaybackDisplay({
      snap: makeSnapshot({ mode: 'live', playing: false, liveState: 'connecting' }),
      timeline: null,
      stationView: null,
      selectedStation: 'st1',
      fallbackTimezone: 'UTC',
      nowMs,
    });
    assert.equal(connecting.showText, 'st1 · Live Radio · Connecting…');
    assert.equal(connecting.dotState, 'paused');

    const reconnecting = describePlaybackDisplay({
      snap: makeSnapshot({ mode: 'live', playing: true, liveState: 'reconnecting' }),
      timeline: null,
      stationView: null,
      selectedStation: '',
      fallbackTimezone: 'UTC',
      nowMs,
    });
    assert.equal(reconnecting.showText, 'Radio · Live Radio · Reconnecting…');
    assert.equal(reconnecting.dotState, 'live');
  });

  it('projects DVR playback with active playhead, preview dot, and default show fallback', () => {
    const playheadMs = Date.parse('2026-06-15T09:30:15Z');
    const tl = makeTimeline();

    const playing = describePlaybackDisplay({
      snap: makeSnapshot({
        playing: true,
        playheadMs,
        currentChunk: {
          id: 1,
          station_id: 'st1',
          started_at_utc: '2026-06-15T09:00:00Z',
          ended_at_utc: '2026-06-15T10:00:00Z',
          duration_sec: 3600,
          show_name: 'City Desk',
          transcribe_status: 'done',
        },
      }),
      timeline: tl,
      stationView: null,
      selectedStation: 'st1',
      fallbackTimezone: 'UTC',
    });

    assert.equal(playing.isLive, false);
    assert.equal(playing.hasTime, true);
    assert.equal(playing.clockText, '09:30:15');
    assert.equal(playing.showText, 'Metro Radio · City Desk');
    assert.equal(playing.deckMetaText, '2026-06-15 · UTC');
    assert.equal(playing.dockMetaText, '2026-06-15');
    assert.equal(playing.dockTitle, 'Metro Radio · City Desk · 2026-06-15');
    assert.equal(playing.dotState, 'playing');

    const previewing = describePlaybackDisplay({
      snap: makeSnapshot({ playing: true, previewing: true, playheadMs }),
      timeline: tl,
      stationView: null,
      selectedStation: 'st1',
      fallbackTimezone: 'UTC',
    });
    assert.equal(previewing.showText, 'Metro Radio · Recorded Broadcast');
    assert.equal(previewing.dotState, 'preview');
  });

  it('projects timeline-without-playhead and initial loading states', () => {
    const tl = makeTimeline();

    const idleTimeline = describePlaybackDisplay({
      snap: makeSnapshot({ playheadMs: null }),
      timeline: tl,
      stationView: null,
      selectedStation: 'st1',
      fallbackTimezone: 'UTC',
    });
    assert.equal(idleTimeline.hasTime, false);
    assert.equal(idleTimeline.clockText, '--:--:--');
    assert.equal(idleTimeline.clockLocal, '');
    assert.equal(idleTimeline.clockUtc, '');
    assert.equal(idleTimeline.showText, 'Metro Radio');
    assert.equal(idleTimeline.deckMetaText, '2026-06-15 · UTC');
    assert.equal(idleTimeline.dockMetaText, '2026-06-15');
    assert.equal(idleTimeline.dockTitle, 'Metro Radio · 2026-06-15');
    assert.equal(idleTimeline.dotState, 'paused');

    const loading = describePlaybackDisplay({
      snap: makeSnapshot(),
      timeline: null,
      stationView: null,
      selectedStation: '',
      fallbackTimezone: 'UTC',
    });
    assert.equal(loading.hasTime, false);
    assert.equal(loading.clockText, '--:--:--');
    assert.equal(loading.showText, 'Loading player…');
    assert.equal(loading.deckMetaText, '');
    assert.equal(loading.dockMetaText, '');
    assert.equal(loading.dockTitle, 'Open Listen view');
    assert.equal(loading.dotState, 'paused');
  });
});
