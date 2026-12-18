import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { TimelineResponse } from '../src/api/types';
import {
  buildExportScopeOptions,
  resolveExportURL,
} from '../src/components/listen/transcript-export';

const MOCK_TIMELINE: TimelineResponse = {
  station: { id: 'radio-1', name: 'Radio One', timezone: 'UTC' },
  date: '2026-12-18',
  timezone: 'UTC',
  day_start_utc: '2026-12-18T00:00:00Z',
  day_end_utc: '2026-12-19T00:00:00Z',
  chunks: [],
  show_blocks: [
    {
      show_id: 'morning',
      show_name: 'Morning Edition',
      started_at_utc: '2026-12-18T06:00:00Z',
      ended_at_utc: '2026-12-18T09:00:00Z',
    },
  ],
};

describe('transcript export helpers', () => {
  it('builds day, trim, and show scope options cleanly', () => {
    const startMs = Date.parse('2026-12-18T07:05:10Z');
    const endMs = Date.parse('2026-12-18T07:08:30Z');

    const withTrim = buildExportScopeOptions(MOCK_TIMELINE, true, startMs, endMs);
    assert.deepEqual(
      withTrim.map((o) => o.value),
      ['day', 'trim', 'show:0'],
    );
    assert.match(withTrim[1].label, /^Trim window \(07:05:10–07:08:30\)$/);
    assert.match(withTrim[2].label, /^Show: Morning Edition \(06:00–09:00\)$/);

    const withoutTrim = buildExportScopeOptions(MOCK_TIMELINE, false, startMs, endMs);
    assert.deepEqual(
      withoutTrim.map((o) => o.value),
      ['day', 'show:0'],
    );
  });

  it('resolves export URLs for day, trim, show, and missing timeline', () => {
    assert.equal(resolveExportURL('day', 'txt', null, null, null), null);

    const dayUrl = resolveExportURL('day', 'md', MOCK_TIMELINE, null, null);
    assert.ok(dayUrl?.includes('station=radio-1'));
    assert.ok(dayUrl?.includes('format=md'));
    assert.ok(dayUrl?.includes('date=2026-12-18'));

    const startMs = Date.parse('2026-12-18T07:00:00Z');
    const endMs = Date.parse('2026-12-18T07:05:00Z');
    const trimUrl = resolveExportURL('trim', 'srt', MOCK_TIMELINE, startMs, endMs);
    assert.ok(trimUrl?.includes('format=srt'));
    assert.ok(trimUrl?.includes('start=2026-12-18T07%3A00%3A00.000Z'));
    assert.ok(trimUrl?.includes('end=2026-12-18T07%3A05%3A00.000Z'));

    const showUrl = resolveExportURL('show:0', 'vtt', MOCK_TIMELINE, null, null);
    assert.ok(showUrl?.includes('format=vtt'));
    assert.ok(showUrl?.includes('start=2026-12-18T06%3A00%3A00.000Z'));
    assert.ok(showUrl?.includes('end=2026-12-18T09%3A00%3A00.000Z'));

    assert.equal(resolveExportURL('show:99', 'txt', MOCK_TIMELINE, null, null), null);
  });
});
