import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { PlaybackSnapshot } from '../src/audio-engine';
import { buildMediaMetadataDescriptor } from '../src/lib/media-session';

function makeSnapshot(overrides: Partial<PlaybackSnapshot> = {}): PlaybackSnapshot {
  return {
    mode: 'dvr',
    liveState: 'idle',
    playing: true,
    previewing: false,
    playheadMs: Date.parse('2026-12-16T13:15:30Z'),
    chunkIdx: 0,
    currentChunk: {
      id: 'c1',
      show_id: 'morning',
      show_name: 'Tout un matin',
      started_at_utc: '2026-12-16T13:00:00Z',
      ended_at_utc: '2026-12-16T13:15:00Z',
      duration_sec: 900,
      size_bytes: 3600000,
      is_partial: false,
      transcript_status: 'done',
    },
    playbackRate: 1,
    notice: '',
    ...overrides,
  };
}

describe('buildMediaMetadataDescriptor', () => {
  it('builds DVR metadata with show title, station + active speaker, and date album', () => {
    const meta = buildMediaMetadataDescriptor({
      snapshot: makeSnapshot(),
      stationName: 'ICI Première',
      selectedDate: '2026-12-16',
      activeSpeakerName: 'Patrick Masbourian',
    });
    assert.equal(meta.title, 'Tout un matin');
    assert.equal(meta.artist, 'ICI Première · Patrick Masbourian');
    assert.equal(meta.album, 'ontherecord · 2026-12-16');
    assert.equal(meta.artwork.length, 2);
  });

  it('builds Live metadata with LIVE prefix and omits DVR speaker', () => {
    const meta = buildMediaMetadataDescriptor({
      snapshot: makeSnapshot({ mode: 'live', currentChunk: null }),
      stationName: '98.5 FM',
      liveShowName: 'Lagacé le matin',
      selectedDate: '2026-12-16',
      activeSpeakerName: 'Should Be Ignored',
    });
    assert.equal(meta.title, 'LIVE · Lagacé le matin');
    assert.equal(meta.artist, '98.5 FM');
    assert.equal(meta.album, 'ontherecord · Live');
  });

  it('falls back gracefully to station name when show is unscheduled', () => {
    const meta = buildMediaMetadataDescriptor({
      snapshot: makeSnapshot({ currentChunk: null }),
      stationName: 'QUB Radio',
    });
    assert.equal(meta.title, 'QUB Radio');
    assert.equal(meta.artist, 'QUB Radio');
    assert.equal(meta.album, 'ontherecord');
  });
});
