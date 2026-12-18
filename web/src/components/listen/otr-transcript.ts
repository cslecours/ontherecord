import { html, type TemplateResult } from 'lit-html';
import type { PlaybackSnapshot } from '../../audio-engine';
import { onOtrEvent } from '../../dom';
import {
  iconCheck,
  iconChevronDown,
  iconChevronUp,
  iconDownload,
  iconLocate,
  iconMic,
  iconQuote,
  iconTranscript,
} from '../../icons';
import { OtrElement } from '../../lib/element';
import { formatClock, formatHumanDuration } from '../../lib/format';
import { playerController } from '../../player-controller';
import { createSheet, sharedStyles } from '../../shared-styles';
import {
  buildTranscriptBlocks,
  foldAccentLower,
  highlightText,
  type IndexedSegment,
  type TranscriptBlock,
} from '../../transcript-layout';
import transcriptCSS from './otr-transcript.css?inline';
import type { OtrTranscriptSpeakerDialog } from './otr-transcript-speaker-dialog';
import {
  copyTurnQuote,
  populateExportScopes,
  type TranscriptExportFormat,
  triggerExport,
} from './transcript-export';
import './otr-transcript-speaker-dialog';

const transcriptSheet = createSheet(transcriptCSS);

export class OtrTranscript extends OtrElement {
  private segmentById = new Map<number, IndexedSegment>();
  private segElById = new Map<number, HTMLElement>();
  private visibleSegments: readonly IndexedSegment[] = [];
  private searchMatchedSegs: IndexedSegment[] = [];
  private searchHitCursor = -1;
  private maxSegDurationMs = 0;
  private inTrimSegIds = new Set<number>();
  private turnBlocks = new Map<number, Extract<TranscriptBlock, { kind: 'turn' }>>();
  private highlightedSegId: number | null = null;
  private suppressNextAutoScroll = false;
  private lastTrimKey = '';
  private filterTimer: number | null = null;
  private trimRafId: number | null = null;
  private exportMenuOpen = false;
  private expanded = false;
  private streamDirty = true;
  private streamRendered = false;
  private lastAutoExpandedQuery = '';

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

    this.streamEl.addEventListener('click', (e) => {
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
    });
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
        this.scrollToSegment(segmentId ?? playerController.activeSegmentId, smooth, true);
      },
      this.signal,
    );

    this.maybeAutoExpandForSearch();
    this.syncExpandedUI();
    this.syncToolbarControls();
    this.renderTranscript();
    this.applyActiveHighlight(playerController.activeSegmentId, false, false);
    this.syncPreview();
  }

  public expand(locate = false): void {
    this.setExpanded(true, locate);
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
          this.scrollToSegment(playerController.activeSegmentId, true, true);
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
    if (playerController.mode === 'live') {
      this.previewTimeEl.classList.add('hidden');
      this.previewSpeakerEl.classList.add('hidden');
      this.previewTextEl.textContent = 'Live radio — open transcript to browse earlier today';
      return;
    }

    const active = playerController.getActiveSegment();
    if (active) {
      const tz = playerController.timeline?.timezone || playerController.timezone;
      this.previewTimeEl.textContent = formatClock(active.startMs, tz, true);
      this.previewTimeEl.classList.remove('hidden');
      if (active.seg.speaker_name) {
        this.previewSpeakerEl.textContent = active.seg.speaker_name;
        this.previewSpeakerEl.classList.remove('hidden');
      } else {
        this.previewSpeakerEl.classList.add('hidden');
      }
      this.previewTextEl.textContent = active.seg.text;
      return;
    }

    this.previewTimeEl.classList.add('hidden');
    this.previewSpeakerEl.classList.add('hidden');
    if (
      playerController.transcriptStatus === 'loading' ||
      playerController.transcriptStatus === 'idle'
    ) {
      this.previewTextEl.textContent = 'Loading transcript…';
    } else if (playerController.transcriptStatus === 'error') {
      this.previewTextEl.textContent = 'Transcript unavailable';
    } else if (playerController.segments.length === 0) {
      this.previewTextEl.textContent = 'No transcript available for this day yet';
    } else {
      this.previewTextEl.textContent = 'Click Show to browse full transcript';
    }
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
    this.maybeAutoExpandForSearch();
    this.segmentById.clear();
    this.segElById.clear();
    this.inTrimSegIds.clear();
    this.visibleSegments = [];
    this.searchMatchedSegs = [];
    this.searchHitCursor = -1;
    this.maxSegDurationMs = 0;
    this.turnBlocks.clear();
    this.highlightedSegId = null;

    // Defer building thousands of transcript DOM nodes while the panel is collapsed.
    if (!this.expanded) {
      this.streamDirty = true;
      if (this.streamRendered) {
        this.renderLit(html``, this.streamEl);
        this.streamRendered = false;
      }
      this.searchBannerEl.classList.add('hidden');
      if (
        playerController.transcriptStatus === 'loading' ||
        playerController.transcriptStatus === 'idle' ||
        playerController.transcriptStatus === 'error'
      ) {
        this.countsEl.textContent = '';
      } else {
        const allSegments = playerController.segments;
        if (allSegments.length === 0) {
          this.countsEl.textContent = '0 segments';
        } else {
          const filterNorm = foldAccentLower(playerController.transcriptFilter.trim());
          if (filterNorm) {
            let matchCount = 0;
            for (const s of allSegments) {
              if (s.normText.includes(filterNorm)) matchCount++;
            }
            this.countsEl.textContent =
              matchCount === 0
                ? `0 / ${allSegments.length} segments`
                : `${matchCount} of ${allSegments.length} matching`;
          } else {
            this.countsEl.textContent = `${allSegments.length} segments`;
          }
        }
      }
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
      this.countsEl.textContent = `0 / ${allSegments.length} segments`;
      this.renderLit(
        html`<div class="tx-empty">No sentences match "${rawFilter}".</div>`,
        this.streamEl,
      );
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
    const highlightQuery = rawFilter || searchHighlight;

    const templates: TemplateResult[] = [];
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
          ? html`<span class="tx-pause-tag" title="Pause before this turn"
              >+${blk.pauseBeforeSec.toFixed(1)}s</span
            >`
          : null;

      const proseTemplates = blk.segments.map((seg, i) => {
        const isActive = seg.item.seg.id === activeId;
        const inTrim = trimActive && seg.item.endMs >= trimStart && seg.item.startMs <= trimEnd;
        if (inTrim) this.inTrimSegIds.add(seg.item.seg.id);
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
            <button type="button" class="tx-ts-btn" data-turn-play=${blk.turnIdx}
              title=${`Play from ${formatClock(blk.startMs, tz, true)}`}>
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

    this.renderLit(html`${templates}`, this.streamEl);
    for (const el of this.streamEl.querySelectorAll<HTMLElement>('.tx-seg')) {
      this.segElById.set(Number(el.dataset.segId), el);
    }
    this.highlightedSegId = activeId;
    this.syncActiveClipPill();
    this.syncPreview();
  }

  private syncPlayback(snap: PlaybackSnapshot): void {
    const nextId = playerController.activeSegmentId;
    const allowScroll =
      this.expanded && playerController.autoFollow && snap.playing && !this.suppressNextAutoScroll;
    this.applyActiveHighlight(nextId, allowScroll, false);
    this.syncPreview();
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
    const parsedHeader = parseFloat(rootStyles.getPropertyValue('--header-height'));
    const headerH = Number.isFinite(parsedHeader) ? parsedHeader : 56;
    const parsedDock = parseFloat(rootStyles.getPropertyValue('--dock-height'));
    const dockH = Number.isFinite(parsedDock) ? parsedDock : 128;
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
    if (this.streamDirty) return;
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
