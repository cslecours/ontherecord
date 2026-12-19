import { html, type TemplateResult } from 'lit-html';
import type { PlaybackMode } from '../../audio-engine';
import { iconCheck, iconMic, iconQuote } from '../../icons';
import { formatClock, formatHumanDuration } from '../../lib/format';
import type { TranscriptStatus } from '../../player-controller';
import {
  foldAccentLower,
  highlightText,
  type IndexedSegment,
  type TranscriptBlock,
} from '../../transcript-layout';

export type TurnBlock = Extract<TranscriptBlock, { kind: 'turn' }>;

export interface TranscriptPreviewState {
  timeText: string;
  speakerText: string;
  bodyText: string;
}

export interface TranscriptPreviewInput {
  mode: PlaybackMode;
  activeSegment: IndexedSegment | null;
  timezone: string;
  status: TranscriptStatus;
  totalSegments: number;
}

export function describeTranscriptPreview(input: TranscriptPreviewInput): TranscriptPreviewState {
  if (input.mode === 'live') {
    return {
      timeText: '',
      speakerText: '',
      bodyText: 'Live radio — open transcript to browse earlier today',
    };
  }

  const active = input.activeSegment;
  if (active) {
    return {
      timeText: formatClock(active.startMs, input.timezone, true),
      speakerText: active.seg.speaker_name || '',
      bodyText: active.seg.text,
    };
  }

  if (input.status === 'loading' || input.status === 'idle') {
    return { timeText: '', speakerText: '', bodyText: 'Loading transcript…' };
  }
  if (input.status === 'error') {
    return { timeText: '', speakerText: '', bodyText: 'Transcript unavailable' };
  }
  if (input.totalSegments === 0) {
    return { timeText: '', speakerText: '', bodyText: 'No transcript available for this day yet' };
  }
  return { timeText: '', speakerText: '', bodyText: 'Click Show to browse full transcript' };
}

export function formatCollapsedTranscriptCounts(
  status: TranscriptStatus,
  allSegments: readonly IndexedSegment[],
  rawFilter: string,
): string {
  if (status === 'loading' || status === 'idle' || status === 'error') {
    return '';
  }
  if (allSegments.length === 0) {
    return '0 segments';
  }
  const filterNorm = foldAccentLower(rawFilter.trim());
  if (!filterNorm) {
    return `${allSegments.length} segments`;
  }
  let matchCount = 0;
  for (const s of allSegments) {
    if (s.normText.includes(filterNorm)) matchCount++;
  }
  return matchCount === 0
    ? `0 / ${allSegments.length} segments`
    : `${matchCount} of ${allSegments.length} matching`;
}

export function formatExpandedTranscriptCounts(
  totalCount: number,
  visibleCount: number,
  turnCount: number,
  filtered: boolean,
): string {
  if (visibleCount === 0) {
    return `0 / ${totalCount} segments`;
  }
  return filtered
    ? `${visibleCount} of ${totalCount} matching`
    : `${totalCount} segments · ${turnCount} turns`;
}

export interface RenderTranscriptStreamOptions {
  tz: string;
  activeId: number | null;
  trimActive: boolean;
  trimStart: number;
  trimEnd: number;
  highlightQuery: string;
}

export interface RenderedTranscriptStream {
  templates: TemplateResult[];
  turnBlocks: Map<number, TurnBlock>;
  inTrimSegIds: Set<number>;
}

export function renderTranscriptStream(
  blocks: readonly TranscriptBlock[],
  opts: RenderTranscriptStreamOptions,
): RenderedTranscriptStream {
  const { tz, activeId, trimActive, trimStart, trimEnd, highlightQuery } = opts;
  const templates: TemplateResult[] = [];
  const turnBlocks = new Map<number, TurnBlock>();
  const inTrimSegIds = new Set<number>();

  for (const blk of blocks) {
    if (blk.kind === 'show') {
      templates.push(html`
        <div class="tx-show-divider">
          <span>${blk.showName}</span>
          <span class="tx-show-time">${formatClock(blk.startMs, tz, false)}</span>
        </div>
      `);
      continue;
    }

    if (blk.kind === 'break') {
      templates.push(html`
        <div class="tx-break-divider">
          <span>${formatHumanDuration(blk.gapSec)} break · ${formatClock(blk.startMs, tz, true)}</span>
        </div>
      `);
      continue;
    }

    turnBlocks.set(blk.turnIdx, blk);

    const hasActiveSeg = activeId != null && blk.segments.some((s) => s.item.seg.id === activeId);
    const turnClasses = [
      'tx-turn',
      `band-${blk.speakerBand}`,
      blk.isTurnChange ? 'turn-change' : 'turn-cont',
      hasActiveSeg ? 'active-turn' : '',
    ]
      .filter(Boolean)
      .join(' ');

    const pauseHtml =
      blk.pauseBeforeSec >= 1.8
        ? html`<span class="tx-pause-tag" title="Pause before this turn"
            >+${blk.pauseBeforeSec.toFixed(1)}s</span
          >`
        : null;

    const proseTemplates = blk.segments.map((seg, i) => {
      const isActive = seg.item.seg.id === activeId;
      const inTrim = trimActive && seg.item.endMs >= trimStart && seg.item.startMs <= trimEnd;
      if (inTrim) inTrimSegIds.add(seg.item.seg.id);
      const cls = ['tx-seg', isActive ? 'active' : '', inTrim ? 'in-trim' : '']
        .filter(Boolean)
        .join(' ');
      const tsLabel = formatClock(seg.item.startMs, tz, true);
      const dashPrefix =
        i === 0 && blk.hasDialogueDash
          ? html`<span class="tx-dash" aria-hidden="true">—</span>`
          : null;
      const body = highlightQuery
        ? highlightText(seg.displayText, highlightQuery)
        : seg.displayText;
      return html`${dashPrefix}<span
            class=${cls}
            data-seg-id=${seg.item.seg.id}
            title=${`${tsLabel} — Click to play`}
            >${body}</span
          > `;
    });

    const speakerHtml = blk.speakerId
      ? html`<button
          type="button"
          class=${`tx-speaker-pill ${blk.speakerName?.startsWith('Speaker #') ? 'unnamed' : 'named'}`}
          data-turn-speaker=${blk.turnIdx}
          title="Rename, reassign, or browse speaker appearances"
        >
          ${iconMic}<span>${blk.speakerName || 'Speaker'}</span>
        </button>`
      : null;

    templates.push(html`
      <article class=${turnClasses} data-turn-idx=${blk.turnIdx}>
        <div class="tx-gutter">
          <button
            type="button"
            class="tx-ts-btn"
            data-turn-play=${blk.turnIdx}
            title=${`Play from ${formatClock(blk.startMs, tz, true)}`}
          >
            <span class="turn-dot" aria-hidden="true"></span>
            <span>${formatClock(blk.startMs, tz, true)}</span>
          </button>
          ${speakerHtml}
          ${pauseHtml}
          <span class="tx-turn-actions">
            <button type="button" class="tx-chip" data-turn-in=${blk.turnIdx} title="Set clip start to this turn">In</button>
            <button type="button" class="tx-chip" data-turn-out=${blk.turnIdx} title="Set clip end to this turn">Out</button>
            <button type="button" class="tx-chip quote" data-turn-quote=${blk.turnIdx} title="Copy quote + deep link" aria-label="Copy quote"><span data-ic-quote>${iconQuote}</span><span data-ic-check hidden>${iconCheck}</span></button>
          </span>
        </div>
        <p class="tx-prose">${proseTemplates}</p>
      </article>
    `);
  }

  return { templates, turnBlocks, inTrimSegIds };
}
