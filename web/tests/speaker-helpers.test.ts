import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { SpeakerStats, TranscriptSegment } from '../src/api/types';
import {
  buildSpeakersQuery,
  diarizationProgressPct,
  parseSpeakersQuery,
  pickOrderedSamples,
  speakerAvatarTone,
  speakerInitials,
} from '../src/components/speakers/speaker-helpers';

function makeSeg(overrides: Partial<TranscriptSegment>): TranscriptSegment {
  return {
    id: 1,
    chunk_id: 'c1',
    station_id: 's1',
    started_at_utc: '2026-12-15T12:00:00Z',
    ended_at_utc: '2026-12-15T12:00:05Z',
    text: 'Default clear spoken segment for testing.',
    speaker_confidence: 0.9,
    ...overrides,
  };
}

describe('pickOrderedSamples', () => {
  it('prefers clear >=2.5s segments over short blips', () => {
    const shortBlip = makeSeg({
      id: 1,
      started_at_utc: '2026-12-15T12:10:00Z',
      ended_at_utc: '2026-12-15T12:10:01Z',
      text: 'Yeah.',
      speaker_confidence: 0.99,
    });
    const clearSeg = makeSeg({
      id: 2,
      started_at_utc: '2026-12-15T12:05:00Z',
      ended_at_utc: '2026-12-15T12:05:06Z',
      text: 'Welcome back to the morning broadcast from downtown.',
      speaker_confidence: 0.85,
    });
    const ordered = pickOrderedSamples([shortBlip, clearSeg]);
    assert.equal(ordered[0].id, 2);
    assert.equal(ordered[1].id, 1);
  });

  it('ranks higher speaker confidence first among clear segments', () => {
    const lower = makeSeg({ id: 1, speaker_confidence: 0.72 });
    const higher = makeSeg({ id: 2, speaker_confidence: 0.94 });
    const ordered = pickOrderedSamples([lower, higher]);
    assert.equal(ordered[0].id, 2);
  });
});

describe('speakerInitials and speakerAvatarTone', () => {
  it('computes initials for named and unnamed speakers', () => {
    assert.equal(speakerInitials({ display_name: 'Alex Rivera', seq_num: 3 }), 'AR');
    assert.equal(speakerInitials({ display_name: 'Cher', seq_num: 4 }), 'CH');
    assert.equal(speakerInitials({ display_name: '', seq_num: 14 }), '#14');
    assert.equal(speakerInitials({ display_name: '', seq_num: 0 }), '?');
  });

  it('maps seq_num deterministically into 1..6', () => {
    for (let n = 1; n <= 12; n++) {
      const tone = speakerAvatarTone(n);
      assert.ok(tone >= 1 && tone <= 6);
    }
    assert.equal(speakerAvatarTone(1), 1);
    assert.equal(speakerAvatarTone(6), 6);
    assert.equal(speakerAvatarTone(7), 1);
  });
});

describe('URL query parsing and serialization', () => {
  it('round-trips non-default filter state cleanly', () => {
    const qs = buildSpeakersQuery({
      q: 'Alex',
      named: 'unnamed',
      station: 'radio-1',
      show: 'morning',
      minSpeechSec: 60,
      sort: 'speech',
      page: 3,
      focusId: 'spk-42',
    });
    const parsed = parseSpeakersQuery(`?${qs}`);
    assert.deepEqual(parsed, {
      q: 'Alex',
      named: 'unnamed',
      station: 'radio-1',
      show: 'morning',
      minSpeechSec: 60,
      sort: 'speech',
      page: 3,
      focusId: 'spk-42',
    });
  });

  it('omits defaults when building query string', () => {
    const qs = buildSpeakersQuery({
      q: '',
      named: 'all',
      station: '',
      show: '',
      minSpeechSec: 0,
      sort: 'recent',
      page: 1,
    });
    assert.equal(qs, '');
  });

  it('sanitizes invalid URL query params', () => {
    const parsed = parseSpeakersQuery('?named=bogus&sort=weird&min_speech=-5&page=0');
    assert.equal(parsed.named, 'all');
    assert.equal(parsed.sort, 'recent');
    assert.equal(parsed.minSpeechSec, 0);
    assert.equal(parsed.page, 1);
  });
});

describe('diarizationProgressPct', () => {
  it('computes percentage across diarized and pending chunks', () => {
    const stats: SpeakerStats = {
      vector_ready: true,
      total_speakers: 10,
      named_speakers: 4,
      unnamed_speakers: 6,
      diarized_chunks: 75,
      pending_chunks: 25,
      eligible_chunks: 0,
      failed_chunks: 0,
    };
    assert.equal(diarizationProgressPct(stats), 75);
    assert.equal(diarizationProgressPct(null), 0);
  });
});
