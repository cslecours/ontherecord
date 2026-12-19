import { html } from 'lit-html';
import type { PlaybackSnapshot } from '../../audio-engine';
import { onOtrEvent } from '../../dom';
import {
  iconCheck,
  iconChevronDown,
  iconChevronUp,
  iconDownload,
  iconLocate,
  iconQuote,
  iconTranscript,
} from '../../icons';
import { OtrElement } from '../../lib/element';
import { formatClock } from '../../lib/format';
import { playerController } from '../../player-controller';
import { createSheet, sharedStyles } from '../../shared-styles';
import {
  buildTranscriptBlocks,
  foldAccentLower,
  type IndexedSegment,
} from '../../transcript-layout';
import transcriptCSS from './otr-transcript.css?inline';
import type { OtrTranscriptSpeakerDialog } from './otr-transcript-speaker-dialog';
import {
  copyTurnQuote,
  populateExportScopes,
  type TranscriptExportFormat,
  triggerExport,
} from './transcript-export';
import { TranscriptHighlightController, type TrimRangeSnapshot } from './transcript-highlighter';
import {
  describeTranscriptPreview,
  formatCollapsedTranscriptCounts,
  formatExpandedTranscriptCounts,
  renderTranscriptStream,
  type TurnBlock,
} from './transcript-renderer';
import './otr-transcript-speaker-dialog';

const transcriptSheet = createSheet(transcriptCSS);

export class OtrTranscript extends OtrElement {
  private segmentById = new Map<number, IndexedSegment>();
  private turnBlocks = new Map<number, TurnBlock>();
  private searchMatchedSegs: IndexedSegment[] = [];
  private searchHitCursor = -1;
  private suppressNextAutoScroll = false;
  private filterTimer: number | null = null;
  private exportMenuOpen = false;
  private expanded = false;
  private streamDirty = true;
  private streamRendered = false;
  private lastAutoExpandedQuery = '';

  private readonly highlighter = new TranscriptHighlightController();

  private headEl!: HTMLElement;
  private toggleBtn!: HTMLButtonElement;
  private previewBtn!: HTMLButtonElement;
  private previewTimeEl!: HTMLElement;
  private previewSpeakerEl!: HTMLElement;
  private previewTextEl!: HTMLElement;
  private bodyEl!: HTMLElement;
  private toolbarEl!: HTMLElement;
  private followBtn!: HTMLButtonElement;
  private filterInput!: HTMLInputElement;
  private activeClipPill!: HTMLElement;
  private activeClipTs!: HTMLElement;
  private exportBtn!: HTMLButtonElement;
  private exportMenuEl!: HTMLElement;
  private exportScopeSelect!: HTMLSelectElement;
  private searchBannerEl!: HTMLElement;
  private searchBannerTextEl!: HTMLElement;
  private streamEl!: HTMLElement;
  private countsEl!: HTMLElement;
  private speakerDialogEl!: OtrTranscriptSpeakerDialog;

  constructor() {
    super([sharedStyles, transcriptSheet]);
  }

  protected renderShell(): void {
    this.renderLit(html`
      <section class="card tx-card">
        <div class="tx-head" id="tx-head">
          <div class="tx-head-row">
            <div class="tx-title-wrap">
              <h2>${iconTranscript} Transcript</h2>
              <span class="tx-counts" id="tx-counts"></span>
            </div>
            <button
              type="button"
              class="btn sm"
              id="btn-tx-toggle"
              aria-expanded="false"
              aria-controls="tx-body"
            >${iconChevronDown} Show</button>
          </div>
          <button
            type="button"
            class="tx-preview"
            id="tx-preview"
            title="Expand full transcript"
          >
            <span class="tx-preview-time hidden" id="tx-preview-time"></span>
            <span class="tx-preview-speaker hidden" id="tx-preview-speaker"></span>
            <span class="tx-preview-text" id="tx-preview-text">Click Show to browse full transcript</span>
          </button>
        </div>

        <div class="tx-body hidden" id="tx-body">
          <div class="tx-toolbar" id="tx-toolbar">
            <div class="group tx-toolbar-left">
              <input type="search" id="tx-filter" placeholder="Filter transcript…" style="min-width: 170px;" />
              <div class="tx-clip-pill hidden" id="tx-active-clip" title="Clip or copy current phrase">
                <span id="tx-active-ts">--:--:--</span>
                <button type="button" class="tx-chip" id="btn-active-in">In</button>
                <button type="button" class="tx-chip" id="btn-active-out">Out</button>
                <button type="button" class="tx-chip quote" id="btn-active-quote" title="Copy current phrase as quote"><span data-ic-quote>${iconQuote}</span><span data-ic-check hidden>${iconCheck}</span></button>
              </div>
            </div>
            <div class="group">
              <div class="export-popover">
                <button type="button" class="btn sm" id="btn-export-toggle" aria-haspopup="true" aria-expanded="false" title="Export transcript as .txt, .md, .srt, or .vtt">${iconDownload} Export</button>
                <div class="export-menu" id="export-menu">
                  <span class="export-menu-lbl">Scope</span>
                  <select id="export-scope" title="Transcript export scope"></select>
                  <span class="export-menu-lbl">Download format</span>
                  <div class="export-formats">
                    <button type="button" class="btn sm" data-export-fmt="txt">.txt</button>
                    <button type="button" class="btn sm" data-export-fmt="md">.md</button>
                    <button type="button" class="btn sm" data-export-fmt="srt">.srt</button>
                    <button type="button" class="btn sm" data-export-fmt="vtt">.vtt</button>
                  </div>
                </div>
              </div>
              <button type="button" class="btn sm" id="btn-locate" title="Scroll to current playhead">${iconLocate} Locate</button>
              <button type="button" class="btn sm" id="btn-tx-follow">Auto-follow: On</button>
            </div>
          </div>
          <div class="tx-search-banner hidden" id="tx-search-banner">
            <span id="tx-search-banner-text"></span>
            <div class="group">
              <button type="button" class="btn sm" id="btn-hit-prev" title="Previous match">↑ Prev</button>
              <button type="button" class="btn sm" id="btn-hit-next" title="Next match">↓ Next</button>
              <button type="button" class="btn sm" id="btn-hit-clear" title="Clear search highlight">Clear</button>
            </div>
          </div>
          <div class="tx-legend">
            <span class="legend-item"><span class="legend-swatch a"></span><span class="legend-swatch b"></span> Alternating colors mark pauses &amp; turn shifts</span>
            <span>Click any phrase to play · Hover a turn for In/Out marks or 1-click Quote copy</span>
          </div>
          <div class="tx-stream" id="tx-stream"></div>
        </div>
        <otr-transcript-speaker-dialog id="spk-dialog-host"></otr-transcript-speaker-dialog>
      </section>
    `);

    this.headEl = this.$('#tx-head');
    this.toggleBtn = this.$<HTMLButtonElement>('#btn-tx-toggle');
    this.previewBtn = this.$<HTMLButtonElement>('#tx-preview');
    this.previewTimeEl = this.$('#tx-preview-time');
    this.previewSpeakerEl = this.$('#tx-preview-speaker');
    this.previewTextEl = this.$('#tx-preview-text');
    this.bodyEl = this.$('#tx-body');
    this.toolbarEl = this.$('#tx-toolbar');
    this.followBtn = this.$<HTMLButtonElement>('#btn-tx-follow');
    this.filterInput = this.$<HTMLInputElement>('#tx-filter');
    this.activeClipPill = this.$('#tx-active-clip');
    this.activeClipTs = this.$('#tx-active-ts');
    this.exportBtn = this.$<HTMLButtonElement>('#btn-export-toggle');
    this.exportMenuEl = this.$('#export-menu');
    this.exportScopeSelect = this.$<HTMLSelectElement>('#export-scope');
    this.renderLit(html`<option value="day">Full day</option>`, this.exportScopeSelect);
    this.searchBannerEl = this.$('#tx-search-banner');
    this.searchBannerTextEl = this.$('#tx-search-banner-text');
    this.streamEl = this.$('#tx-stream');
    this.countsEl = this.$('#tx-counts');
    this.speakerDialogEl = this.$<OtrTranscriptSpeakerDialog>('#spk-dialog-host');
  }

  protected bindEvents(): void {
    this.toggleBtn.addEventListener('click', () => {
      this.setExpanded(!this.expanded, false);
    });
    this.previewBtn.addEventListener('click', () => {
      this.setExpanded(true, true);
    });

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
    this.$('#btn-active-quote').addEventListener('click', () => {
      const seg = playerController.getActiveSegment();
      const tl = playerController.timeline;
      if (!seg || !tl) return;
      void playerController.copyQuoteText({
        quote: seg.seg.text,
        stationId: tl.station.id,
        stationName: tl.station.name,
        showName: seg.seg.show_name,
        timestampMs: seg.startMs,
        timezone: tl.timezone,
      });
    });

    this.exportBtn.addEventListener('click', () => {
      this.exportMenuOpen = !this.exportMenuOpen;
      if (this.exportMenuOpen) {
        populateExportScopes(this.exportScopeSelect);
      }
      this.syncExportMenu();
    });

    this.exportMenuEl.addEventListener('click', (e) => {
      const btn = (e.target as HTMLElement | null)?.closest<HTMLButtonElement>('[data-export-fmt]');
      if (!btn) return;
      triggerExport(this.exportScopeSelect, btn.dataset.exportFmt as TranscriptExportFormat);
      this.exportMenuOpen = false;
      this.syncExportMenu();
    });

    this.$('#btn-hit-prev').addEventListener('click', () => this.stepSearchHit(-1));
    this.$('#btn-hit-next').addEventListener('click', () => this.stepSearchHit(1));
    this.$('#btn-hit-clear').addEventListener('click', () => {
      playerController.setSearchHighlightQuery('');
    });

    onOtrEvent(this.speakerDialogEl, 'speakers-updated', () => {
      this.renderTranscript();
    });

    this.streamEl.addEventListener('click', (e) => this.handleStreamClick(e));
  }

  protected onConnect(): void {
    window.addEventListener(
      'pointerdown',
      (e) => {
        if (!this.exportMenuOpen) return;
        const path = e.composedPath();
        if (!path.includes(this.exportBtn) && !path.includes(this.exportMenuEl)) {
          this.exportMenuOpen = false;
          this.syncExportMenu();
        }
      },
      { signal: this.signal },
    );

    window.addEventListener(
      'keydown',
      (e) => {
        if (e.key === 'Escape' && this.exportMenuOpen) {
          this.exportMenuOpen = false;
          this.syncExportMenu();
          this.exportBtn.focus();
        }
      },
      { signal: this.signal },
    );

    playerController.on('state', () => this.syncToolbarControls(), this.signal);
    playerController.on('trim', () => this.scheduleTrimHighlights(), this.signal);
    playerController.on('transcript', () => this.renderTranscript(), this.signal);
    playerController.on('playback', (snap) => this.syncPlayback(snap), this.signal);
    playerController.on(
      'locate-segment',
      ({ segmentId, smooth }) => {
        if (!this.expanded) return;
        this.highlighter.scrollToSegment(
          segmentId ?? playerController.activeSegmentId,
          smooth,
          true,
          this.toolbarEl,
        );
      },
      this.signal,
    );

    this.maybeAutoExpandForSearch();
    this.syncExpandedUI();
    this.syncToolbarControls();
    this.renderTranscript();
    if (
      this.highlighter.applyActiveHighlight(
        playerController.activeSegmentId,
        false,
        false,
        this.toolbarEl,
      )
    ) {
      this.syncActiveClipPill();
    }
    this.syncPreview();
  }

  protected onDisconnect(): void {
    if (this.filterTimer != null) {
      window.clearTimeout(this.filterTimer);
      this.filterTimer = null;
    }
    this.highlighter.cancelPendingRaf();
  }

  public expand(locate = false): void {
    this.setExpanded(true, locate);
  }

  private handleStreamClick(e: Event): void {
    const target = e.target as HTMLElement | null;
    if (!target) return;

    const spkBtn = target.closest<HTMLButtonElement>('[data-turn-speaker]');
    if (spkBtn) {
      const blk = this.turnBlocks.get(Number(spkBtn.dataset.turnSpeaker));
      if (blk?.speakerId) {
        void this.speakerDialogEl.openSpeakerDialog(blk);
      }
      return;
    }

    const quoteBtn = target.closest<HTMLButtonElement>('[data-turn-quote]');
    if (quoteBtn) {
      const blk = this.turnBlocks.get(Number(quoteBtn.dataset.turnQuote));
      if (blk) {
        void copyTurnQuote(this.root, blk, quoteBtn);
      }
      return;
    }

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
      // Don't hijack drag-selection when the user is selecting quote text.
      const sel = window.getSelection?.()?.toString().trim() || '';
      if (sel.length > 0) return;
      const item = this.segmentById.get(Number(segEl.dataset.segId));
      if (item) this.seekWithoutAutoScroll(item.startMs);
    }
  }

  private maybeAutoExpandForSearch(): void {
    const q = playerController.searchHighlightQuery.trim();
    if (q && q !== this.lastAutoExpandedQuery) {
      this.lastAutoExpandedQuery = q;
      if (!this.expanded) {
        this.expanded = true;
        this.syncExpandedUI();
      }
    } else if (!q) {
      this.lastAutoExpandedQuery = '';
    }
  }

  private setExpanded(open: boolean, locate: boolean): void {
    this.expanded = open;
    this.syncExpandedUI();
    if (open) {
      if (this.streamDirty) {
        this.renderTranscript();
      }
      this.scheduleTrimHighlights();
      if (locate && playerController.activeSegmentId != null) {
        window.requestAnimationFrame(() => {
          this.highlighter.scrollToSegment(
            playerController.activeSegmentId,
            true,
            true,
            this.toolbarEl,
          );
        });
      }
    } else if (this.exportMenuOpen) {
      this.exportMenuOpen = false;
      this.syncExportMenu();
    }
  }

  private syncExpandedUI(): void {
    this.bodyEl.classList.toggle('hidden', !this.expanded);
    this.previewBtn.classList.toggle('hidden', this.expanded);
    this.headEl.classList.toggle('is-open', this.expanded);
    this.toggleBtn.setAttribute('aria-expanded', String(this.expanded));
    this.renderLit(
      this.expanded ? html`${iconChevronUp} Hide` : html`${iconChevronDown} Show`,
      this.toggleBtn,
    );
  }

  private syncPreview(): void {
    const preview = describeTranscriptPreview({
      mode: playerController.mode,
      activeSegment: playerController.getActiveSegment(),
      timezone: playerController.timeline?.timezone || playerController.timezone,
      status: playerController.transcriptStatus,
      totalSegments: playerController.segments.length,
    });
    this.previewTimeEl.textContent = preview.timeText;
    this.previewTimeEl.classList.toggle('hidden', !preview.timeText);
    this.previewSpeakerEl.textContent = preview.speakerText;
    this.previewSpeakerEl.classList.toggle('hidden', !preview.speakerText);
    this.previewTextEl.textContent = preview.bodyText;
  }

  private syncExportMenu(): void {
    this.exportMenuEl.classList.toggle('open', this.exportMenuOpen);
    this.exportBtn.classList.toggle('active', this.exportMenuOpen);
    this.exportBtn.setAttribute('aria-expanded', String(this.exportMenuOpen));
  }

  private stepSearchHit(delta: number): void {
    if (this.searchMatchedSegs.length === 0) return;
    if (this.searchHitCursor < 0) {
      this.searchHitCursor = delta > 0 ? 0 : this.searchMatchedSegs.length - 1;
    } else {
      this.searchHitCursor =
        (this.searchHitCursor + delta + this.searchMatchedSegs.length) %
        this.searchMatchedSegs.length;
    }
    const target = this.searchMatchedSegs[this.searchHitCursor];
    if (target) {
      playerController.seek(target.startMs, true, { locate: true });
      this.syncSearchBanner();
    }
  }

  private syncSearchBanner(): void {
    const q = playerController.searchHighlightQuery.trim();
    if (!q || playerController.transcriptFilter.trim()) {
      this.searchBannerEl.classList.add('hidden');
      return;
    }
    this.searchBannerEl.classList.remove('hidden');
    const count = this.searchMatchedSegs.length;
    const pos = this.searchHitCursor >= 0 ? ` (${this.searchHitCursor + 1}/${count})` : '';
    this.searchBannerTextEl.textContent =
      count > 0
        ? `${count} match${count === 1 ? '' : 'es'} on this day for "${q}"${pos} — markers shown on timeline`
        : `No matches on this day for "${q}"`;
  }

  private seekWithoutAutoScroll(ms: number): void {
    this.suppressNextAutoScroll = true;
    try {
      playerController.seek(ms, true);
    } finally {
      this.suppressNextAutoScroll = false;
    }
  }

  private currentTrimRange(): TrimRangeSnapshot {
    const active =
      playerController.trimEnabled &&
      playerController.trimStartMs != null &&
      playerController.trimEndMs != null;
    return {
      active,
      start: playerController.trimStartMs ?? 0,
      end: playerController.trimEndMs ?? 0,
    };
  }

  private scheduleTrimHighlights(): void {
    this.highlighter.scheduleTrimHighlights(
      () => this.streamDirty,
      () => this.currentTrimRange(),
    );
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
    this.maybeAutoExpandForSearch();
    this.segmentById.clear();
    this.turnBlocks.clear();
    this.searchMatchedSegs = [];
    this.searchHitCursor = -1;
    this.highlighter.reset();

    // Defer building thousands of transcript DOM nodes while the panel is collapsed.
    if (!this.expanded) {
      this.streamDirty = true;
      if (this.streamRendered) {
        this.renderLit(html``, this.streamEl);
        this.streamRendered = false;
      }
      this.searchBannerEl.classList.add('hidden');
      this.countsEl.textContent = formatCollapsedTranscriptCounts(
        playerController.transcriptStatus,
        playerController.segments,
        playerController.transcriptFilter,
      );
      this.syncActiveClipPill();
      this.syncPreview();
      return;
    }

    this.streamDirty = false;
    this.streamRendered = true;

    if (
      playerController.transcriptStatus === 'loading' ||
      playerController.transcriptStatus === 'idle'
    ) {
      this.countsEl.textContent = '';
      this.searchBannerEl.classList.add('hidden');
      this.renderLit(html`<div class="tx-empty">Loading transcript…</div>`, this.streamEl);
      this.syncPreview();
      return;
    }

    if (playerController.transcriptStatus === 'error') {
      this.countsEl.textContent = '';
      this.searchBannerEl.classList.add('hidden');
      this.renderLit(
        html`<div class="tx-empty">Transcript unavailable: ${playerController.transcriptError}</div>`,
        this.streamEl,
      );
      this.syncPreview();
      return;
    }

    const allSegments = playerController.segments;
    if (allSegments.length === 0) {
      this.countsEl.textContent = '0 segments';
      this.searchBannerEl.classList.add('hidden');
      this.renderLit(
        html`<div class="tx-empty">
          No transcript available for this day yet. Pending chunks are transcribed automatically in
          the background.
        </div>`,
        this.streamEl,
      );
      this.syncPreview();
      return;
    }

    const rawFilter = playerController.transcriptFilter.trim();
    const filterNorm = foldAccentLower(rawFilter);
    const searchHighlight = rawFilter ? '' : playerController.searchHighlightQuery.trim();
    const visible = filterNorm
      ? allSegments.filter((s) => s.normText.includes(filterNorm))
      : allSegments;

    if (searchHighlight) {
      const tokens = foldAccentLower(searchHighlight).split(/\s+/).filter(Boolean);
      if (tokens.length > 0) {
        this.searchMatchedSegs = allSegments.filter((s) =>
          tokens.every((tok) => s.normText.includes(tok)),
        );
      }
    }
    this.syncSearchBanner();

    if (visible.length === 0) {
      this.countsEl.textContent = formatExpandedTranscriptCounts(allSegments.length, 0, 0, true);
      this.renderLit(
        html`<div class="tx-empty">No sentences match "${rawFilter}".</div>`,
        this.streamEl,
      );
      return;
    }

    for (const item of visible) {
      this.segmentById.set(item.seg.id, item);
    }

    const blocks = buildTranscriptBlocks(visible, { filtered: Boolean(filterNorm) });
    const turnCount = blocks.filter((b) => b.kind === 'turn' && b.isTurnChange).length || 1;
    this.countsEl.textContent = formatExpandedTranscriptCounts(
      allSegments.length,
      visible.length,
      turnCount,
      Boolean(filterNorm),
    );

    const tz = playerController.timeline?.timezone || playerController.timezone;
    const activeId = playerController.activeSegmentId;
    const trim = this.currentTrimRange();
    const trimKey = trim.active ? `${trim.start}:${trim.end}` : 'off';

    const rendered = renderTranscriptStream(blocks, {
      tz,
      activeId,
      trimActive: trim.active,
      trimStart: trim.start,
      trimEnd: trim.end,
      highlightQuery: rawFilter || searchHighlight,
    });

    this.turnBlocks = rendered.turnBlocks;
    this.renderLit(html`${rendered.templates}`, this.streamEl);
    this.highlighter.indexRenderedStream(
      this.streamEl,
      visible,
      activeId,
      rendered.inTrimSegIds,
      trimKey,
    );
    this.syncActiveClipPill();
    this.syncPreview();
  }

  private syncPlayback(snap: PlaybackSnapshot): void {
    const nextId = playerController.activeSegmentId;
    const allowScroll =
      this.expanded && playerController.autoFollow && snap.playing && !this.suppressNextAutoScroll;
    if (this.highlighter.applyActiveHighlight(nextId, allowScroll, false, this.toolbarEl)) {
      this.syncActiveClipPill();
    }
    this.syncPreview();
  }
}

customElements.define('otr-transcript', OtrTranscript);
