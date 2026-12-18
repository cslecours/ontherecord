import { html } from 'lit-html';
import type { TranscriptSegment } from './api';
import type { MarkedPart } from './dom';

export interface IndexedSegment {
  seg: TranscriptSegment;
  startMs: number;
  endMs: number;
  normText: string;
  index: number;
}

export interface RenderedSegment {
  item: IndexedSegment;
  displayText: string;
  hasLeadingDash: boolean;
}

export type TranscriptBlock =
  | {
      kind: 'show';
      showName: string;
      startMs: number;
    }
  | {
      kind: 'break';
      gapSec: number;
      startMs: number;
    }
  | {
      kind: 'turn';
      turnIdx: number;
      speakerBand: 0 | 1;
      speakerId?: string;
      speakerName?: string;
      isTurnChange: boolean;
      pauseBeforeSec: number;
      hasDialogueDash: boolean;
      startMs: number;
      endMs: number;
      segments: RenderedSegment[];
    };

export function foldAccentLower(s: string): string {
  return s
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

const LEADING_DASH_RE = /^[-–—]\s+/;
const SENTENCE_END_RE = /[.!?…]["»”)\]]*$/;
const QUESTION_END_RE = /\?["»”)\]]*$/;
const STARTS_UPPER_RE = /^["«“(]*[A-ZÀ-ÖØ-Þ]/;

const LONG_BREAK_MS = 15_000;
const TURN_PAUSE_MS = 1_500;
const SENTENCE_PAUSE_MS = 850;
const QUESTION_PAUSE_MS = 250;
const MAX_PARAGRAPH_CHARS = 420;
const MAX_PARAGRAPH_SPAN_MS = 45_000;

/**
 * Groups flat Whisper transcript segments into linear, readable paragraphs and
 * conversational turns while preserving 1:1 segment clickability and highlighting.
 *
 * Speaker/turn shifts are inferred from dialogue dashes, Q&A handoffs, and
 * silence/VAD pauses between segments; long gaps (>= 15s) become break dividers
 * and show transitions become section headers.
 */
export function buildTranscriptBlocks(
  segments: readonly IndexedSegment[],
  opts: { filtered?: boolean } = {},
): TranscriptBlock[] {
  const blocks: TranscriptBlock[] = [];
  if (segments.length === 0) return blocks;

  const filtered = Boolean(opts.filtered);
  let prevItem: IndexedSegment | null = null;
  let prevShowKey = '';
  let currentTurn: Extract<TranscriptBlock, { kind: 'turn' }> | null = null;
  let currentCharCount = 0;
  let speakerBand: 0 | 1 = 0;
  let turnIdx = 0;

  for (const item of segments) {
    const rawText = item.seg.text.trim();
    if (!rawText) continue;

    const showName = (item.seg.show_name || '').trim();
    const showKey = item.seg.show_id || showName;

    // 1. Show boundary header
    let afterShowHeader = false;
    if (showName && showKey !== prevShowKey) {
      blocks.push({ kind: 'show', showName, startMs: item.startMs });
      prevShowKey = showKey;
      currentTurn = null;
      speakerBand = 0;
      afterShowHeader = true;
    } else if (!prevItem && showKey) {
      prevShowKey = showKey;
    }

    const gapMs = prevItem ? Math.max(0, item.startMs - prevItem.endMs) : 0;
    const isNonAdjacentFiltered = filtered && prevItem != null && item.index !== prevItem.index + 1;

    // 2. Long break divider (ads, music, station ID, off-air silence)
    let afterLongBreak = false;
    if (prevItem && !afterShowHeader && !isNonAdjacentFiltered && gapMs >= LONG_BREAK_MS) {
      blocks.push({
        kind: 'break',
        gapSec: Math.round(gapMs / 1000),
        startMs: item.startMs,
      });
      currentTurn = null;
      afterLongBreak = true;
    }

    const hasLeadingDash = LEADING_DASH_RE.test(rawText);
    const displayText = hasLeadingDash ? rawText.replace(LEADING_DASH_RE, '').trim() : rawText;

    // 3. Determine whether to start a new turn vs continuation paragraph vs append inline
    const segSpeakerId = item.seg.speaker_id || '';
    const segSpeakerName = item.seg.speaker_name || '';
    const curSpeakerId: string = currentTurn?.speakerId || '';
    const speakerChanged =
      Boolean(segSpeakerId) && Boolean(curSpeakerId) && segSpeakerId !== curSpeakerId;
    const sameKnownSpeaker =
      Boolean(segSpeakerId) && Boolean(curSpeakerId) && segSpeakerId === curSpeakerId;

    let startNewBlock = currentTurn == null;
    let isTurnChange = false;
    let pauseBeforeSec = 0;

    if (!startNewBlock && prevItem && currentTurn) {
      const prevText = prevItem.seg.text.trim();
      const prevEndedSentence = SENTENCE_END_RE.test(prevText);
      const prevEndedQuestion = QUESTION_END_RE.test(prevText);
      const startsUpper = STARTS_UPPER_RE.test(displayText);

      if (isNonAdjacentFiltered) {
        startNewBlock = true;
        isTurnChange = true;
      } else if (speakerChanged) {
        startNewBlock = true;
        isTurnChange = true;
        if (gapMs >= 1_000) pauseBeforeSec = gapMs / 1000;
      } else if (hasLeadingDash && !sameKnownSpeaker) {
        startNewBlock = true;
        isTurnChange = true;
      } else if (gapMs >= TURN_PAUSE_MS) {
        startNewBlock = true;
        isTurnChange = !sameKnownSpeaker;
        pauseBeforeSec = gapMs / 1000;
      } else if (
        !sameKnownSpeaker &&
        prevEndedQuestion &&
        (gapMs >= QUESTION_PAUSE_MS || startsUpper)
      ) {
        startNewBlock = true;
        isTurnChange = true;
        if (gapMs >= 1_000) pauseBeforeSec = gapMs / 1000;
      } else if (!sameKnownSpeaker && prevEndedSentence && gapMs >= SENTENCE_PAUSE_MS) {
        startNewBlock = true;
        isTurnChange = true;
        if (gapMs >= 1_000) pauseBeforeSec = gapMs / 1000;
      } else if (
        prevEndedSentence &&
        (currentCharCount >= MAX_PARAGRAPH_CHARS ||
          item.startMs - currentTurn.startMs >= MAX_PARAGRAPH_SPAN_MS)
      ) {
        // Long monologue: start a clean continuation paragraph keeping the same speaker band
        startNewBlock = true;
        isTurnChange = false;
      }
    } else if (startNewBlock && !afterShowHeader && (afterLongBreak || prevItem != null)) {
      isTurnChange = true;
    }

    if (startNewBlock) {
      if (isTurnChange && prevItem != null && !afterShowHeader) {
        speakerBand = speakerBand === 0 ? 1 : 0;
      }
      currentTurn = {
        kind: 'turn',
        turnIdx: turnIdx++,
        speakerBand,
        speakerId: segSpeakerId || undefined,
        speakerName: segSpeakerName || undefined,
        isTurnChange,
        pauseBeforeSec,
        hasDialogueDash: hasLeadingDash,
        startMs: item.startMs,
        endMs: item.endMs,
        segments: [{ item, displayText, hasLeadingDash }],
      };
      blocks.push(currentTurn);
      currentCharCount = displayText.length;
    } else if (currentTurn) {
      if (!currentTurn.speakerId && segSpeakerId) {
        currentTurn.speakerId = segSpeakerId;
        currentTurn.speakerName = segSpeakerName || undefined;
      }
      currentTurn.segments.push({ item, displayText, hasLeadingDash });
      currentTurn.endMs = Math.max(currentTurn.endMs, item.endMs);
      currentCharCount += displayText.length + 1;
    }

    prevItem = item;
  }

  return blocks;
}

/** Binary search for the segment covering playheadMs (with 1.5s trailing grace). */
export function findSegmentAtMs(
  segments: readonly IndexedSegment[],
  playheadMs: number | null,
): IndexedSegment | null {
  if (playheadMs == null || segments.length === 0) return null;

  let lo = 0;
  let hi = segments.length - 1;
  let best = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (segments[mid].startMs <= playheadMs) {
      best = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }

  if (best >= 0 && playheadMs <= segments[best].endMs + 1_500) {
    return segments[best];
  }
  return null;
}

/** Accent-insensitive substring highlight returning safe lit-html fragments with <mark>. */
export function highlightText(text: string, rawFilter: string): MarkedPart[] {
  const query = foldAccentLower(rawFilter.trim());
  if (!query) return [text];

  // Build mapping from folded string index -> original code unit ranges.
  const foldedChars: string[] = [];
  const origStarts: number[] = [];
  const origEnds: number[] = [];

  for (let i = 0; i < text.length; ) {
    const cp = text.codePointAt(i)!;
    const ch = String.fromCodePoint(cp);
    const nextI = i + ch.length;
    const folded = foldAccentLower(ch);
    for (let k = 0; k < folded.length; k++) {
      foldedChars.push(folded[k]);
      origStarts.push(i);
      origEnds.push(nextI);
    }
    i = nextI;
  }

  const foldedAll = foldedChars.join('');
  let pos = 0;
  let cursorOrig = 0;
  const out: MarkedPart[] = [];

  while (pos < foldedAll.length) {
    const found = foldedAll.indexOf(query, pos);
    if (found < 0) break;
    const matchOrigStart = origStarts[found];
    const matchOrigEnd = origEnds[found + query.length - 1];
    if (matchOrigStart > cursorOrig) {
      out.push(text.slice(cursorOrig, matchOrigStart));
    }
    out.push(html`<mark>${text.slice(matchOrigStart, matchOrigEnd)}</mark>`);
    cursorOrig = matchOrigEnd;
    pos = found + query.length;
  }

  if (cursorOrig < text.length) {
    out.push(text.slice(cursorOrig));
  }
  return out;
}
