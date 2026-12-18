import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { MarkedPart } from '../src/dom';
import {
  buildTranscriptBlocks,
  findSegmentAtMs,
  foldAccentLower,
  highlightText,
  type IndexedSegment,
} from '../src/transcript-layout';

function inspectMarked(parts: MarkedPart[]): Array<string | { mark: string }> {
  return parts.map((p) => {
    if (typeof p === 'string') return p;
    assert.deepEqual([...p.strings], ['<mark>', '</mark>']);
    assert.equal(p.values.length, 1);
    assert.equal(typeof p.values[0], 'string');
    return { mark: p.values[0] as string };
  });
}

function makeSeg(
  id: number,
  startSec: number,
  endSec: number,
  text: string,
  opts: {
    show_id?: string;
    show_name?: string;
    index?: number;
    speaker_id?: string;
    speaker_name?: string;
  } = {},
): IndexedSegment {
  const baseMs = Date.parse('2026-01-15T12:00:00Z');
  const startMs = baseMs + startSec * 1000;
  const endMs = baseMs + endSec * 1000;
  return {
    seg: {
      id,
      chunk_id: 'c1',
      station_id: 'st1',
      show_id: opts.show_id,
      show_name: opts.show_name,
      started_at_utc: new Date(startMs).toISOString(),
      ended_at_utc: new Date(endMs).toISOString(),
      text,
      speaker_id: opts.speaker_id,
      speaker_name: opts.speaker_name,
    },
    startMs,
    endMs,
    normText: foldAccentLower(text),
    index: opts.index ?? id - 1,
  };
}

describe('foldAccentLower and highlightText', () => {
  it('folds French accents and casing', () => {
    assert.equal(foldAccentLower('Café & Résumé — Naïve!'), 'cafe & resume — naive!');
  });

  it('highlights accent-insensitively with safe <mark> templates and preserves surrogate pairs', () => {
    assert.deepEqual(inspectMarked(highlightText('🎙️ À Énergie <live> à Énergie!', 'energie')), [
      '🎙️ À ',
      { mark: 'Énergie' },
      ' <live> à ',
      { mark: 'Énergie' },
      '!',
    ]);
  });

  it('returns plain text without <mark> templates when filter is blank', () => {
    assert.deepEqual(inspectMarked(highlightText('a < b & c', '   ')), ['a < b & c']);
  });
});

describe('findSegmentAtMs', () => {
  const segs = [
    makeSeg(1, 0, 4, 'First sentence.'),
    makeSeg(2, 5, 9, 'Second sentence.'),
    makeSeg(3, 20, 24, 'After a long gap.'),
  ];
  const baseMs = segs[0].startMs;

  it('finds exact segment and respects 1.5s trailing grace window', () => {
    assert.equal(findSegmentAtMs(segs, baseMs + 2_000)?.seg.id, 1);
    assert.equal(findSegmentAtMs(segs, baseMs + 10_200)?.seg.id, 2);
    assert.equal(findSegmentAtMs(segs, baseMs + 12_000), null);
    assert.equal(findSegmentAtMs(segs, baseMs + 22_000)?.seg.id, 3);
  });

  it('handles null playhead, empty list, and before-first timestamp', () => {
    assert.equal(findSegmentAtMs([], baseMs), null);
    assert.equal(findSegmentAtMs(segs, null), null);
    assert.equal(findSegmentAtMs(segs, baseMs - 1_000), null);
  });
});

describe('buildTranscriptBlocks', () => {
  it('creates show headers, break dividers, and alternating turns on dialogue dashes and pauses', () => {
    const segs = [
      makeSeg(1, 0, 3, 'Bonjour tout le monde?', { show_id: 's1', show_name: 'Matin' }),
      makeSeg(2, 3.5, 6, 'Oui très bien merci.', { show_id: 's1', show_name: 'Matin' }),
      makeSeg(3, 6.2, 9, '— Et vous comment allez-vous?', { show_id: 's1', show_name: 'Matin' }),
      makeSeg(4, 30, 34, 'De retour après la pause.', { show_id: 's1', show_name: 'Matin' }),
      makeSeg(5, 35, 38, 'Nouvelle émission.', { show_id: 's2', show_name: 'Midi' }),
    ];

    const blocks = buildTranscriptBlocks(segs);
    assert.deepEqual(
      blocks.map((b) => b.kind),
      ['show', 'turn', 'turn', 'turn', 'break', 'turn', 'show', 'turn'],
    );

    const turns = blocks.filter((b) => b.kind === 'turn');
    assert.equal(turns[0].speakerBand, 0);
    assert.equal(turns[1].speakerBand, 1); // question handoff
    assert.equal(turns[2].speakerBand, 0); // leading dash
    assert.equal(turns[2].hasDialogueDash, true);
    assert.equal(turns[2].segments[0].displayText, 'Et vous comment allez-vous?');
    assert.equal(turns[4].speakerBand, 0); // reset on new show
  });

  it('splits long monologues into continuation paragraphs on the same speaker band', () => {
    const longSentence = `${'mot '.repeat(110).trim()}.`;
    const segs = [
      makeSeg(1, 0, 10, longSentence),
      makeSeg(2, 10.2, 15, 'Suite du même monologue.'),
    ];

    const blocks = buildTranscriptBlocks(segs);
    const turns = blocks.filter((b) => b.kind === 'turn');
    assert.equal(turns.length, 2);
    assert.equal(turns[0].speakerBand, 0);
    assert.equal(turns[1].speakerBand, 0);
    assert.equal(turns[1].isTurnChange, false);
  });

  it('omits false break dividers for non-adjacent filtered segments', () => {
    const segs = [
      makeSeg(1, 0, 3, 'Premier extrait', { index: 0 }),
      makeSeg(2, 120, 124, 'Deuxième extrait', { index: 45 }),
    ];

    const blocks = buildTranscriptBlocks(segs, { filtered: true });
    assert.deepEqual(
      blocks.map((b) => b.kind),
      ['turn', 'turn'],
    );
  });

  it('starts new turns and switches bands when speaker_id changes', () => {
    const segs = [
      makeSeg(1, 0, 3, 'Bonjour.', { speaker_id: 'spk_a', speaker_name: 'Host' }),
      makeSeg(2, 3.2, 6, 'Bienvenue à tous.', { speaker_id: 'spk_a', speaker_name: 'Host' }),
      makeSeg(3, 6.3, 9, 'Merci beaucoup.', { speaker_id: 'spk_b', speaker_name: 'Guest' }),
    ];

    const blocks = buildTranscriptBlocks(segs);
    const turns = blocks.filter((b) => b.kind === 'turn');
    assert.equal(turns.length, 2);
    assert.equal(turns[0].speakerId, 'spk_a');
    assert.equal(turns[0].speakerName, 'Host');
    assert.equal(turns[0].segments.length, 2);
    assert.equal(turns[1].speakerId, 'spk_b');
    assert.equal(turns[1].speakerName, 'Guest');
    assert.equal(turns[1].speakerBand, 1);
  });
});
