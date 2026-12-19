import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { TimelineResponse, TranscriptResponse } from '../src/api/types';
import { PlayerTranscriptStore } from '../src/player/transcript-store';
import { MAX_TRIM_SPAN_MS, MIN_TRIM_SPAN_MS, PlayerTrimState } from '../src/player/trim-state';
import { foldAccentLower, type IndexedSegment } from '../src/transcript-layout';

function makeTimeline(): TimelineResponse {
  return {
    station: { id: 's1', name: 'Radio One', timezone: 'UTC' },
    date: '2026-12-18',
    timezone: 'UTC',
    day_start_utc: '2026-12-18T00:00:00Z',
    day_end_utc: '2026-12-19T00:00:00Z',
    available_dates: ['2026-12-18'],
    chunks: [
      {
        id: 'c1',
        started_at_utc: '2026-12-18T10:00:00Z',
        ended_at_utc: '2026-12-18T12:00:00Z',
        duration_sec: 7200,
        size_bytes: 1000,
        show_id: 'morning',
        show_name: 'Morning News',
        audio_url: '/audio/c1.ogg',
      },
    ],
    show_blocks: [
      {
        show_id: 'morning',
        show_name: 'Morning News',
        started_at_utc: '2026-12-18T10:00:00Z',
        ended_at_utc: '2026-12-18T11:30:00Z',
        chunk_count: 1,
      },
    ],
  };
}

function makeIndexedSeg(
  id: number,
  startIso: string,
  endIso: string,
  text: string,
): IndexedSegment {
  return {
    seg: {
      id,
      chunk_id: 'c1',
      station_id: 's1',
      started_at_utc: startIso,
      ended_at_utc: endIso,
      text,
    },
    startMs: Date.parse(startIso),
    endMs: Date.parse(endIso),
    normText: foldAccentLower(text),
    index: id - 1,
  };
}

describe('PlayerTrimState', () => {
  const tl = makeTimeline();
  const baseMs = Date.parse('2026-12-18T10:30:00Z');

  it('initializes a 2-minute window around playhead when toggled on', () => {
    const trim = new PlayerTrimState();
    assert.equal(trim.toggle(null, baseMs), false);
    assert.equal(trim.toggle(tl, baseMs), true);
    assert.equal(trim.enabled, true);
    assert.equal(trim.startMs, baseMs - 30_000);
    assert.equal(trim.endMs, baseMs + 90_000);
  });

  it('enforces minimum 5s and maximum 60m spans on markToPlayhead and nudge', () => {
    const trim = new PlayerTrimState();
    trim.setRange(baseMs, baseMs + 20_000);

    assert.equal(trim.markToPlayhead('start', baseMs + 19_000), true);
    assert.equal(trim.startMs, baseMs + 20_000 - MIN_TRIM_SPAN_MS);

    assert.equal(trim.nudge('end', 7200, tl), true);
    assert.equal(trim.endMs! - trim.startMs!, MAX_TRIM_SPAN_MS);

    assert.equal(trim.nudge('start', -10_000, tl), true);
    assert.equal(trim.endMs! - trim.startMs!, MAX_TRIM_SPAN_MS);
  });

  it('auto-enables on snapToRange and resolves show metadata & transcript excerpt', () => {
    const trim = new PlayerTrimState();
    const snapped = trim.snapToRange('start', baseMs, baseMs + 25_000, tl);
    assert.equal(snapped, baseMs);
    assert.equal(trim.enabled, true);
    assert.equal(trim.endMs, baseMs + 25_000);

    assert.deepEqual(trim.getShowMeta(tl), {
      showId: 'morning',
      showName: 'Morning News',
    });

    const segs = [
      makeIndexedSeg(1, '2026-12-18T10:29:00Z', '2026-12-18T10:29:30Z', 'Before'),
      makeIndexedSeg(2, '2026-12-18T10:30:05Z', '2026-12-18T10:30:12Z', 'First line.'),
      makeIndexedSeg(3, '2026-12-18T10:30:15Z', '2026-12-18T10:30:22Z', 'Second line.'),
      makeIndexedSeg(4, '2026-12-18T10:31:00Z', '2026-12-18T10:31:10Z', 'After'),
    ];
    assert.equal(trim.getTranscriptExcerpt(segs), 'First line. Second line.');
  });
});

describe('PlayerTranscriptStore', () => {
  it('aborts superseded loads and computes accent-folded timeline markers', async () => {
    let firstAborted = false;
    let resolveFirst!: (res: TranscriptResponse) => void;
    let callCount = 0;

    const store = new PlayerTranscriptStore(async (_station, date, signal) => {
      callCount++;
      if (callCount === 1) {
        signal?.addEventListener('abort', () => {
          firstAborted = true;
        });
        return await new Promise<TranscriptResponse>((resolve) => {
          resolveFirst = resolve;
        });
      }
      return {
        station_id: 's1',
        date: date || '2026-12-18',
        timezone: 'UTC',
        segments: [
          {
            id: 10,
            chunk_id: 'c1',
            station_id: 's1',
            started_at_utc: '2026-12-18T10:00:00Z',
            ended_at_utc: '2026-12-18T10:00:05Z',
            text: 'Météo à Montréal ce matin',
            speaker_id: 'spk-1',
            speaker_name: 'Speaker #1',
          },
          {
            id: 11,
            chunk_id: 'c1',
            station_id: 's1',
            started_at_utc: '2026-12-18T10:00:06Z',
            ended_at_utc: '2026-12-18T10:00:10Z',
            text: 'Traffic update on Highway 40',
            speaker_id: 'spk-2',
            speaker_name: 'Speaker #2',
          },
        ],
      };
    });

    const events: string[] = [];
    const hooks = {
      getPlayheadMs: () => Date.parse('2026-12-18T10:00:02Z'),
      onStart: () => events.push('start'),
      onLoaded: () => events.push('loaded'),
      onError: () => events.push('error'),
    };

    const p1 = store.load('s1', '2026-12-17', hooks);
    const p2 = store.load('s1', '2026-12-18', hooks);
    resolveFirst({ station_id: 's1', date: '2026-12-17', timezone: 'UTC', segments: [] });
    await Promise.all([p1, p2]);

    assert.equal(firstAborted, true);
    assert.equal(store.status, 'ready');
    assert.equal(store.activeSegmentId, 10);
    assert.deepEqual(events, ['start', 'start', 'loaded']);

    assert.equal(store.setSearchHighlightQuery('  montreal meteo '), true);
    assert.equal(store.setSearchHighlightQuery('montreal meteo'), false);
    const markers = store.getTimelineMarkers();
    assert.equal(markers.length, 1);
    assert.equal(markers[0].ms, Date.parse('2026-12-18T10:00:00Z'));

    assert.equal(store.syncSpeakerRename('spk-1', 'Alex Rivera'), true);
    assert.equal(store.syncSpeakerRename('spk-1', 'Alex Rivera'), false);
    assert.equal(store.segments[0].seg.speaker_name, 'Alex Rivera');

    assert.equal(store.syncSpeakerMerge('spk-2', 'spk-1', 'Alex Rivera'), true);
    assert.equal(store.segments[1].seg.speaker_id, 'spk-1');
    assert.equal(store.segments[1].seg.speaker_name, 'Alex Rivera');
  });
});
