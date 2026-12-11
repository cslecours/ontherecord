import type { PlaybackSnapshot } from '../audio-engine';
import { esc } from '../dom';
import { iconLocate, iconTranscript } from '../icons';
import { OtrElement } from '../lib/element';
import { formatClock, formatHumanDuration } from '../lib/format';
import { playerController } from '../player-controller';
import { createSheet, sharedStyles } from '../shared-styles';
import {
  buildTranscriptBlocks,
  foldAccentLower,
  highlightText,
  type IndexedSegment,
  type TranscriptBlock,
} from '../transcript-layout';
import transcriptCSS from './otr-transcript.css?inline';

const transcriptSheet = createSheet(transcriptCSS);

export class OtrTranscript extends OtrElement {
  private segmentById = new Map<number, IndexedSegment>();
  private segElById = new Map<number, HTMLElement>();
  private visibleSegments: readonly IndexedSegment[] = [];
  private maxSegDurationMs = 0;
  private inTrimSegIds = new Set<number>();
  private turnBlocks = new Map<number, Extract<TranscriptBlock, { kind: 'turn' }>>();
  private highlightedSegId: number | null = null;
  private suppressNextAutoScroll = false;
  private lastTrimKey = '';
  private filterTimer: number | null = null;
  private trimRafId: number | null = null;

  private toolbarEl!: HTMLElement;
  private followBtn!: HTMLButtonElement;
  private filterInput!: HTMLInputElement;
  private activeClipPill!: HTMLElement;
  private activeClipTs!: HTMLElement;
  private streamEl!: HTMLElement;
  private countsEl!: HTMLElement;

  constructor() {
    super([sharedStyles, transcriptSheet]);
  }

  protected renderShell(): void {
    this.root.innerHTML = `
      <section class="card tx-card">
        <div class="tx-toolbar" id="tx-toolbar">
          <div class="tx-title-wrap">
            <h2>${iconTranscript} Transcript</h2>
            <span class="tx-counts" id="tx-counts"></span>
          </div>
          <div class="group">
            <input type="search" id="tx-filter" placeholder="Filter transcript…" style="min-width: 190px;" />
            <div class="tx-clip-pill hidden" id="tx-active-clip" title="Snap clip range to current phrase">
              <span id="tx-active-ts">--:--:--</span>
              <button type="button" class="tx-chip" id="btn-active-in">In</button>
              <button type="button" class="tx-chip" id="btn-active-out">Out</button>
            </div>
            <button type="button" class="btn sm" id="btn-locate" title="Scroll to current playhead">${iconLocate} Locate</button>
            <button type="button" class="btn sm" id="btn-tx-follow">Auto-follow: On</button>
          </div>
        </div>
        <div class="tx-legend">
          <span class="legend-item"><span class="legend-swatch a"></span><span class="legend-swatch b"></span> Alternating colors mark pauses &amp; turn shifts</span>
          <span>Click any phrase to play · Hover a turn for quick In/Out clip marks</span>
        </div>
        <div class="tx-stream" id="tx-stream"></div>
      </section>
    `;

    this.toolbarEl = this.$('#tx-toolbar');
    this.followBtn = this.$<HTMLButtonElement>('#btn-tx-follow');
    this.filterInput = this.$<HTMLInputElement>('#tx-filter');
    this.activeClipPill = this.$('#tx-active-clip');
    this.activeClipTs = this.$('#tx-active-ts');
    this.streamEl = this.$('#tx-stream');
    this.countsEl = this.$('#tx-counts');
  }

  protected bindEvents(): void {
    this.filterInput.addEventListener('input', () => {
      const value = this.filterInput.value;
      if (this.filterTimer != null) {
        window.clearTimeout(this.filterTimer);
        this.filterTimer = null;
      }
      if (value === '') {
        playerController.setTranscriptFilter('');
      } else {
        this.filterTimer = window.setTimeout(() => {
          this.filterTimer = null;
          playerController.setTranscriptFilter(this.filterInput.value);
        }, 150);
      }
    });

    this.$('#btn-locate').addEventListener('click', () => playerController.locatePlayhead());
    this.followBtn.addEventListener('click', () => {
      playerController.setAutoFollow(!playerController.autoFollow);
    });
    this.$('#btn-active-in').addEventListener('click', () => {
      const seg = playerController.getActiveSegment();
      if (seg) playerController.snapTrimToRange('start', seg.startMs, seg.endMs);
    });
    this.$('#btn-active-out').addEventListener('click', () => {
      const seg = playerController.getActiveSegment();
      if (seg) playerController.snapTrimToRange('end', seg.startMs, seg.endMs);
    });

    this.streamEl.addEventListener('click', (e) => {
      const target = e.target as HTMLElement | null;
      if (!target) return;

      const inBtn = target.closest<HTMLButtonElement>('[data-turn-in]');
      if (inBtn) {
        const blk = this.turnBlocks.get(Number(inBtn.dataset.turnIn));
        if (blk) playerController.snapTrimToRange('start', blk.startMs, blk.endMs);
        return;
      }

      const outBtn = target.closest<HTMLButtonElement>('[data-turn-out]');
      if (outBtn) {
        const blk = this.turnBlocks.get(Number(outBtn.dataset.turnOut));
        if (blk) playerController.snapTrimToRange('end', blk.startMs, blk.endMs);
        return;
      }

      const tsBtn = target.closest<HTMLButtonElement>('[data-turn-play]');
      if (tsBtn) {
        const blk = this.turnBlocks.get(Number(tsBtn.dataset.turnPlay));
        if (blk) this.seekWithoutAutoScroll(blk.startMs);
        return;
      }

      const segEl = target.closest<HTMLElement>('.tx-seg');
      if (segEl) {
        const item = this.segmentById.get(Number(segEl.dataset.segId));
        if (item) this.seekWithoutAutoScroll(item.startMs);
      }
    });
  }

  protected onConnect(): void {
    playerController.on('state', () => this.syncToolbarControls(), this.signal);
    playerController.on('trim', () => this.scheduleTrimHighlights(), this.signal);
    playerController.on('transcript', () => this.renderTranscript(), this.signal);
    playerController.on('playback', (snap) => this.syncPlayback(snap), this.signal);
    playerController.on(
      'locate-segment',
      ({ segmentId, smooth }) => {
        this.scrollToSegment(segmentId ?? playerController.activeSegmentId, smooth, true);
      },
      this.signal,
    );

    this.syncToolbarControls();
    this.renderTranscript();
    this.applyActiveHighlight(playerController.activeSegmentId, false, false);
  }

  protected onDisconnect(): void {
    if (this.filterTimer != null) {
      window.clearTimeout(this.filterTimer);
      this.filterTimer = null;
    }
    if (this.trimRafId != null) {
      window.cancelAnimationFrame(this.trimRafId);
      this.trimRafId = null;
    }
  }

  private seekWithoutAutoScroll(ms: number): void {
    this.suppressNextAutoScroll = true;
    try {
      playerController.seek(ms, true);
    } finally {
      this.suppressNextAutoScroll = false;
    }
  }

  private scheduleTrimHighlights(): void {
    if (this.trimRafId != null) return;
    this.trimRafId = window.requestAnimationFrame(() => {
      this.trimRafId = null;
      this.syncTrimHighlights();
    });
  }

  private syncToolbarControls(): void {
    this.followBtn.classList.toggle('active', playerController.autoFollow);
    this.followBtn.textContent = `Auto-follow: ${playerController.autoFollow ? 'On' : 'Off'}`;

    if (
      this.filterTimer == null &&
      this.root.activeElement !== this.filterInput &&
      this.filterInput.value !== playerController.transcriptFilter
    ) {
      this.filterInput.value = playerController.transcriptFilter;
    }

    this.syncActiveClipPill();
  }

  private syncActiveClipPill(): void {
    const seg = playerController.getActiveSegment();
    if (!seg) {
      this.activeClipPill.classList.add('hidden');
      return;
    }
    const tz = playerController.timeline?.timezone || playerController.timezone;
    this.activeClipTs.textContent = formatClock(seg.startMs, tz, true);
    this.activeClipPill.classList.remove('hidden');
  }

  private renderTranscript(): void {
    this.segmentById.clear();
    this.segElById.clear();
    this.inTrimSegIds.clear();
    this.visibleSegments = [];
    this.maxSegDurationMs = 0;
    this.turnBlocks.clear();
    this.highlightedSegId = null;

    if (
      playerController.transcriptStatus === 'loading' ||
      playerController.transcriptStatus === 'idle'
    ) {
      this.countsEl.textContent = '';
      this.streamEl.innerHTML = `<div class="tx-empty">Loading transcript…</div>`;
      return;
    }

    if (playerController.transcriptStatus === 'error') {
      this.countsEl.textContent = '';
      this.streamEl.innerHTML = `<div class="tx-empty">Transcript unavailable: ${esc(playerController.transcriptError)}</div>`;
      return;
    }

    const allSegments = playerController.segments;
    if (allSegments.length === 0) {
      this.countsEl.textContent = '0 segments';
      this.streamEl.innerHTML = `<div class="tx-empty">No transcript available for this day yet. Pending chunks are transcribed automatically in the background.</div>`;
      return;
    }

    const rawFilter = playerController.transcriptFilter.trim();
    const filterNorm = foldAccentLower(rawFilter);
    const visible = filterNorm
      ? allSegments.filter((s) => s.normText.includes(filterNorm))
      : allSegments;

    if (visible.length === 0) {
      this.countsEl.textContent = `0 / ${allSegments.length} segments`;
      this.streamEl.innerHTML = `<div class="tx-empty">No sentences match "${esc(rawFilter)}".</div>`;
      return;
    }

    this.visibleSegments = visible;
    for (const item of visible) {
      this.segmentById.set(item.seg.id, item);
      const dur = item.endMs - item.startMs;
      if (dur > this.maxSegDurationMs) this.maxSegDurationMs = dur;
    }

    const blocks = buildTranscriptBlocks(visible, { filtered: Boolean(filterNorm) });
    const turnCount = blocks.filter((b) => b.kind === 'turn' && b.isTurnChange).length || 1;
    this.countsEl.textContent = filterNorm
      ? `${visible.length} of ${allSegments.length} matching`
      : `${allSegments.length} segments · ${turnCount} turns`;

    const tz = playerController.timeline?.timezone || playerController.timezone;
    const activeId = playerController.activeSegmentId;
    const trimActive =
      playerController.trimEnabled &&
      playerController.trimStartMs != null &&
      playerController.trimEndMs != null;
    const trimStart = playerController.trimStartMs ?? 0;
    const trimEnd = playerController.trimEndMs ?? 0;
    this.lastTrimKey = trimActive ? `${trimStart}:${trimEnd}` : 'off';

    const htmlParts: string[] = [];
    for (const blk of blocks) {
      if (blk.kind === 'show') {
        htmlParts.push(`
          <div class="tx-show-divider">
            <span>${esc(blk.showName)}</span>
            <span class="tx-show-time">${esc(formatClock(blk.startMs, tz, false))}</span>
          </div>
        `);
        continue;
      }

      if (blk.kind === 'break') {
        htmlParts.push(`
          <div class="tx-break-divider">
            <span>${esc(formatHumanDuration(blk.gapSec))} break · ${esc(formatClock(blk.startMs, tz, true))}</span>
          </div>
        `);
        continue;
      }

      this.turnBlocks.set(blk.turnIdx, blk);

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
          ? `<span class="tx-pause-tag" title="Pause before this turn">+${blk.pauseBeforeSec.toFixed(1)}s</span>`
          : '';

      const proseHtml = blk.segments
        .map((seg, i) => {
          const isActive = seg.item.seg.id === activeId;
          const inTrim = trimActive && seg.item.endMs >= trimStart && seg.item.startMs <= trimEnd;
          if (inTrim) this.inTrimSegIds.add(seg.item.seg.id);
          const cls = ['tx-seg', isActive ? 'active' : '', inTrim ? 'in-trim' : '']
            .filter(Boolean)
            .join(' ');
          const tsLabel = formatClock(seg.item.startMs, tz, true);
          const dashPrefix =
            i === 0 && blk.hasDialogueDash
              ? `<span class="tx-dash" aria-hidden="true">—</span>`
              : '';
          const body = rawFilter ? highlightText(seg.displayText, rawFilter) : esc(seg.displayText);
          return `${dashPrefix}<span class="${cls}" data-seg-id="${seg.item.seg.id}" title="${esc(tsLabel)} — Click to play">${body}</span>`;
        })
        .join(' ');

      htmlParts.push(`
        <article class="${turnClasses}" data-turn-idx="${blk.turnIdx}">
          <div class="tx-gutter">
            <button type="button" class="tx-ts-btn" data-turn-play="${blk.turnIdx}" title="Play from ${esc(formatClock(blk.startMs, tz, true))}">
              <span class="turn-dot" aria-hidden="true"></span>
              <span>${esc(formatClock(blk.startMs, tz, true))}</span>
            </button>
            ${pauseHtml}
            <span class="tx-turn-actions">
              <button type="button" class="tx-chip" data-turn-in="${blk.turnIdx}" title="Set clip start to this turn">In</button>
              <button type="button" class="tx-chip" data-turn-out="${blk.turnIdx}" title="Set clip end to this turn">Out</button>
            </span>
          </div>
          <p class="tx-prose">${proseHtml}</p>
        </article>
      `);
    }

    this.streamEl.innerHTML = htmlParts.join('');
    for (const el of this.streamEl.querySelectorAll<HTMLElement>('.tx-seg')) {
      this.segElById.set(Number(el.dataset.segId), el);
    }
    this.highlightedSegId = activeId;
    this.syncActiveClipPill();
  }

  private syncPlayback(snap: PlaybackSnapshot): void {
    const nextId = playerController.activeSegmentId;
    const allowScroll = playerController.autoFollow && snap.playing && !this.suppressNextAutoScroll;
    this.applyActiveHighlight(nextId, allowScroll, false);
  }

  private applyActiveHighlight(
    nextId: number | null,
    shouldScroll: boolean,
    forceScroll: boolean,
  ): void {
    if (nextId === this.highlightedSegId && !forceScroll) {
      return;
    }

    if (this.highlightedSegId != null) {
      const prevEl = this.segElById.get(this.highlightedSegId);
      if (prevEl) {
        prevEl.classList.remove('active');
        prevEl.closest('.tx-turn')?.classList.remove('active-turn');
      }
    }

    this.highlightedSegId = nextId;
    this.syncActiveClipPill();

    if (nextId != null) {
      const nextEl = this.segElById.get(nextId);
      if (nextEl) {
        nextEl.classList.add('active');
        nextEl.closest('.tx-turn')?.classList.add('active-turn');
        if (shouldScroll) {
          this.scrollElementIntoSafeBand(nextEl, true, forceScroll);
        }
      }
    }
  }

  private scrollToSegment(segId: number | null, smooth: boolean, force: boolean): void {
    if (segId == null) return;
    const el = this.segElById.get(segId);
    if (el) {
      this.scrollElementIntoSafeBand(el, smooth, force);
    }
  }

  private scrollElementIntoSafeBand(el: HTMLElement, smooth: boolean, force: boolean): void {
    const rootStyles = getComputedStyle(document.documentElement);
    const headerH = parseFloat(rootStyles.getPropertyValue('--header-height')) || 56;
    const dockH = parseFloat(rootStyles.getPropertyValue('--dock-height')) || 128;
    const toolbarH = this.toolbarEl.getBoundingClientRect().height || 56;

    const safeTop = headerH + toolbarH + 24;
    const safeBottom = Math.max(safeTop + 80, window.innerHeight - dockH - 28);
    const rect = el.getBoundingClientRect();

    if (!force && rect.top >= safeTop && rect.bottom <= safeBottom) {
      return;
    }

    const desiredTop = safeTop + (safeBottom - safeTop) * 0.28;
    const targetY = Math.max(0, window.scrollY + rect.top - desiredTop);
    window.scrollTo({ top: targetY, behavior: smooth ? 'smooth' : 'auto' });
  }

  private syncTrimHighlights(): void {
    const trimActive =
      playerController.trimEnabled &&
      playerController.trimStartMs != null &&
      playerController.trimEndMs != null;
    const trimStart = playerController.trimStartMs ?? 0;
    const trimEnd = playerController.trimEndMs ?? 0;
    const trimKey = trimActive ? `${trimStart}:${trimEnd}` : 'off';

    if (trimKey === this.lastTrimKey) return;
    this.lastTrimKey = trimKey;

    if (!trimActive || this.visibleSegments.length === 0) {
      for (const id of this.inTrimSegIds) {
        this.segElById.get(id)?.classList.remove('in-trim');
      }
      this.inTrimSegIds.clear();
      return;
    }

    // Binary search for the earliest segment whose endMs can overlap trimStart.
    const minCandidateStart = trimStart - this.maxSegDurationMs;
    let lo = 0;
    let hi = this.visibleSegments.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (this.visibleSegments[mid].startMs < minCandidateStart) {
        lo = mid + 1;
      } else {
        hi = mid;
      }
    }

    const nextIds = new Set<number>();
    for (let i = lo; i < this.visibleSegments.length; i++) {
      const item = this.visibleSegments[i];
      if (item.startMs > trimEnd) break;
      if (item.endMs >= trimStart) {
        nextIds.add(item.seg.id);
      }
    }

    for (const id of this.inTrimSegIds) {
      if (!nextIds.has(id)) {
        this.segElById.get(id)?.classList.remove('in-trim');
      }
    }
    for (const id of nextIds) {
      if (!this.inTrimSegIds.has(id)) {
        this.segElById.get(id)?.classList.add('in-trim');
      }
    }
    this.inTrimSegIds = nextIds;
  }
}

customElements.define('otr-transcript', OtrTranscript);
