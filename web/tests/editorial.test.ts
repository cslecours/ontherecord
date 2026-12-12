import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { buildLiveStreamURL, buildSavedClipAudioURL, buildTranscriptExportURL } from '../src/api';
import {
  computeDatePreset,
  detectDatePreset,
  formatQuoteCitation,
  parseTagsInput,
} from '../src/lib/editorial';

describe('editorial helpers', () => {
  it('formats 1-click quote citation with station, show, local HH:MM, and deep link', () => {
    // 2026-06-10T11:15:00Z = 07:15 EDT in America/Toronto
    const ts = Date.parse('2026-06-10T11:15:00Z');
    const out = formatQuoteCitation({
      quote: '  Bonjour   tout le monde. ',
      stationId: 'station-alpha',
      stationName: 'Alpha Talk',
      showName: 'Morning Show',
      timestampMs: ts,
      timezone: 'America/Toronto',
      origin: 'https://radio.example.test',
    });
    assert.equal(
      out,
      '"Bonjour tout le monde." — Alpha Talk, Morning Show, 07:15\nhttps://radio.example.test/listen?station=station-alpha&date=2026-06-10&at=2026-06-10T11%3A15%3A00.000Z',
    );
  });

  it('omits empty show name cleanly in quote citation', () => {
    const ts = Date.parse('2026-06-10T11:15:00Z');
    const out = formatQuoteCitation({
      quote: 'Test quote',
      stationId: 'st-1',
      stationName: 'Station 1',
      timestampMs: ts,
      timezone: 'UTC',
      origin: 'https://radio.example.test',
    });
    assert.ok(out.startsWith('"Test quote" — Station 1, 11:15\n'));
  });

  it('computes and detects Today / 7d / 30d / All date presets', () => {
    const now = Date.parse('2026-06-10T15:00:00Z');
    assert.deepEqual(computeDatePreset('today', 'America/Toronto', now), {
      from: '2026-06-10',
      to: '2026-06-10',
    });
    assert.deepEqual(computeDatePreset('7d', 'America/Toronto', now), {
      from: '2026-06-04',
      to: '2026-06-10',
    });
    assert.deepEqual(computeDatePreset('30d', 'America/Toronto', now), {
      from: '2026-05-12',
      to: '2026-06-10',
    });
    assert.deepEqual(computeDatePreset('all', 'America/Toronto', now), {
      from: '',
      to: '',
    });

    assert.equal(detectDatePreset('2026-06-04', '2026-06-10', 'America/Toronto', now), '7d');
    assert.equal(detectDatePreset('', '', 'America/Toronto', now), 'all');
    assert.equal(detectDatePreset('2026-06-01', '2026-06-05', 'America/Toronto', now), null);
  });

  it('parses and deduplicates comma-separated tags', () => {
    assert.deepEqual(parseTagsInput(' politics, Quote, , POLITICS , energy '), [
      'politics',
      'Quote',
      'energy',
    ]);
  });

  it('builds saved clip audio, transcript export, and live stream URLs', () => {
    assert.equal(
      buildSavedClipAudioURL('abc123', 'ogg', false),
      '/api/clips/abc123/audio?format=ogg',
    );
    assert.equal(
      buildSavedClipAudioURL('abc123', 'mp3', true),
      '/api/clips/abc123/audio?format=mp3&download=1',
    );
    assert.equal(
      buildTranscriptExportURL({
        station: 'station-alpha',
        format: 'srt',
        startMs: Date.parse('2026-06-10T11:00:00Z'),
        endMs: Date.parse('2026-06-10T11:05:00Z'),
      }),
      '/api/transcript/export?station=station-alpha&format=srt&start=2026-06-10T11%3A00%3A00.000Z&end=2026-06-10T11%3A05%3A00.000Z',
    );
    assert.equal(
      buildTranscriptExportURL({
        station: 'station-alpha',
        format: 'md',
        date: '2026-06-10',
        show: 'morning',
      }),
      '/api/transcript/export?station=station-alpha&format=md&date=2026-06-10&show=morning',
    );
    assert.equal(buildLiveStreamURL('station-alpha'), '/api/live/station-alpha');
  });
});
