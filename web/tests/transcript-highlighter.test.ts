import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  computeSafeBandScrollTarget,
  computeTrimSegmentIds,
} from '../src/components/listen/transcript-highlighter';
import {
  describeTranscriptPreview,
  formatCollapsedTranscriptCounts,
  formatExpandedTranscriptCounts,
} from '../src/components/listen/transcript-renderer';
import { foldAccentLower, type IndexedSegment } from '../src/transcript-layout';

function makeIndexedSeg(
  id: number,
  startSec: number,
  endSec: number,
  text = `Segment ${id}`,
  speakerName?: string,
): IndexedSegment {
  const baseMs = Date.parse('2026-12-18T12:00:00Z');
  const startMs = baseMs + startSec * 1000;
  const endMs = baseMs + endSec * 1000;
  return {
    seg: {
      id,
      chunk_id: 'c1',
      station_id: 's1',
      started_at_utc: new Date(startMs).toISOString(),
      ended_at_utc: new Date(endMs).toISOString(),
      text,
      speaker_name: speakerName,
    },
    startMs,
    endMs,
    normText: foldAccentLower(text),
    index: id - 1,
  };
}

describe('computeTrimSegmentIds', () => {
  const baseMs = Date.parse('2026-12-18T12:00:00Z');

  it('returns an empty set for empty input or disjoint trim range', () => {
    assert.equal(computeTrimSegmentIds([], baseMs, baseMs + 10_000, 0).size, 0);
    const segs = [makeIndexedSeg(1, 0, 5), makeIndexedSeg(2, 10, 15)];
    assert.equal(computeTrimSegmentIds(segs, baseMs + 20_000, baseMs + 30_000, 5_000).size, 0);
  });

  it('catches long segments starting before trimStart via maxSegDurationMs lookback', () => {
    const segs = [
      makeIndexedSeg(1, 0, 5),
      makeIndexedSeg(2, 10, 50), // 40s long segment spanning into trim window
      makeIndexedSeg(3, 35, 42),
      makeIndexedSeg(4, 48, 55),
      makeIndexedSeg(5, 60, 65),
    ];
    const ids = computeTrimSegmentIds(segs, baseMs + 30_000, baseMs + 45_000, 40_000);
    assert.deepEqual(
      [...ids].sort((a, b) => a - b),
      [2, 3],
    );
  });

  it('includes boundary-touching segments inclusively', () => {
    const segs = [makeIndexedSeg(1, 0, 10), makeIndexedSeg(2, 10, 20), makeIndexedSeg(3, 20, 30)];
    const ids = computeTrimSegmentIds(segs, baseMs + 10_000, baseMs + 20_000, 10_000);
    assert.deepEqual(
      [...ids].sort((a, b) => a - b),
      [1, 2, 3],
    );
  });
});

describe('computeSafeBandScrollTarget', () => {
  const baseMetrics = {
    viewportHeight: 900,
    headerHeight: 56,
    dockHeight: 100,
    toolbarHeight: 48,
    scrollY: 500,
  };

  it('returns null when element is already inside safe band and force is false', () => {
    // safeTop = 56 + 48 + 24 = 128; safeBottom = 900 - 100 - 28 = 772
    const target = computeSafeBandScrollTarget(
      { ...baseMetrics, rectTop: 200, rectBottom: 240 },
      false,
    );
    assert.equal(target, null);
  });

  it('scrolls when forced even if element is already inside safe band', () => {
    const target = computeSafeBandScrollTarget(
      { ...baseMetrics, rectTop: 400, rectBottom: 440 },
      true,
    );
    // desiredTop = 128 + (772 - 128) * 0.28 = 308.32
    assert.ok(target !== null);
    assert.ok(Math.abs(target - (500 + 400 - 308.32)) < 0.01);
  });

  it('clamps target scroll position at 0 near top of page', () => {
    const target = computeSafeBandScrollTarget(
      { ...baseMetrics, scrollY: 10, rectTop: 40, rectBottom: 80 },
      false,
    );
    assert.equal(target, 0);
  });
});

describe('transcript preview and count formatters', () => {
  it('describes live, active, loading, error, empty, and ready preview states', () => {
    assert.equal(
      describeTranscriptPreview({
        mode: 'live',
        activeSegment: null,
        timezone: 'UTC',
        status: 'ready',
        totalSegments: 10,
      }).bodyText,
      'Live radio — open transcript to browse earlier today',
    );

    const active = makeIndexedSeg(1, 65, 70, 'Breaking update from City Hall.', 'Alex Rivera');
    const activePreview = describeTranscriptPreview({
      mode: 'dvr',
      activeSegment: active,
      timezone: 'UTC',
      status: 'ready',
      totalSegments: 10,
    });
    assert.equal(activePreview.timeText, '12:01:05');
    assert.equal(activePreview.speakerText, 'Alex Rivera');
    assert.equal(activePreview.bodyText, 'Breaking update from City Hall.');

    assert.equal(
      describeTranscriptPreview({
        mode: 'dvr',
        activeSegment: null,
        timezone: 'UTC',
        status: 'loading',
        totalSegments: 0,
      }).bodyText,
      'Loading transcript…',
    );
    assert.equal(
      describeTranscriptPreview({
        mode: 'dvr',
        activeSegment: null,
        timezone: 'UTC',
        status: 'error',
        totalSegments: 0,
      }).bodyText,
      'Transcript unavailable',
    );
    assert.equal(
      describeTranscriptPreview({
        mode: 'dvr',
        activeSegment: null,
        timezone: 'UTC',
        status: 'ready',
        totalSegments: 0,
      }).bodyText,
      'No transcript available for this day yet',
    );
    assert.equal(
      describeTranscriptPreview({
        mode: 'dvr',
        activeSegment: null,
        timezone: 'UTC',
        status: 'ready',
        totalSegments: 4,
      }).bodyText,
      'Click Show to browse full transcript',
    );
  });

  it('formats collapsed and expanded transcript counts with accent-folded filtering', () => {
    const segs = [
      makeIndexedSeg(1, 0, 5, 'Météo à Montréal'),
      makeIndexedSeg(2, 5, 10, 'Traffic report on Highway 40'),
    ];
    assert.equal(formatCollapsedTranscriptCounts('loading', segs, ''), '');
    assert.equal(formatCollapsedTranscriptCounts('ready', [], ''), '0 segments');
    assert.equal(formatCollapsedTranscriptCounts('ready', segs, ''), '2 segments');
    assert.equal(formatCollapsedTranscriptCounts('ready', segs, 'montreal'), '1 of 2 matching');
    assert.equal(formatCollapsedTranscriptCounts('ready', segs, 'nonexistent'), '0 / 2 segments');

    assert.equal(formatExpandedTranscriptCounts(100, 0, 0, true), '0 / 100 segments');
    assert.equal(formatExpandedTranscriptCounts(100, 7, 4, true), '7 of 100 matching');
    assert.equal(formatExpandedTranscriptCounts(100, 100, 18, false), '100 segments · 18 turns');
  });
});
