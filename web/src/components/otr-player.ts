import { formatClock, formatHumanDuration, type StationView, type TimelineResponse } from '../api';
import type { PlaybackSnapshot } from '../audio-engine';
import { esc } from '../dom';
import { iconLocate, iconTranscript } from '../icons';
import { playerController, type LocateSegmentDetail } from '../player-controller';
import { createSheet, sharedStyles } from '../shared-styles';
import {
  buildTranscriptBlocks,
  foldAccentLower,
  highlightText,
  type IndexedSegment,
  type TranscriptBlock,
} from '../transcript-layout';

const playerViewSheet = createSheet(`
  .controls-card {
    display: grid;
    gap: 0.75rem;
  }
  .controls-top {
    display: flex;
    flex-wrap: wrap;
    justify-content: space-between;
    align-items: center;
    gap: 0.75rem;
  }
  .station-bar {
    display: flex;
    flex-wrap: wrap;
    gap: 0.45rem;
  }
  .station-pill {
    display: inline-flex;
    align-items: center;
    gap: 0.42rem;
    background: var(--surface-2, #1b2230);
    border: 1px solid var(--border, #262f42);
    border-radius: 999px;
    padding: 0.38rem 0.8rem;
    cursor: pointer;
    font: inherit;
    font-size: 0.85rem;
    font-weight: 500;
    color: var(--text, #e8ecf5);
    transition: border-color 0.12s, background 0.12s;
  }
  .station-pill:hover { border-color: #3b4c6e; }
  .station-pill.active {
    background: rgba(96, 165, 250, 0.18);
    border-color: #60a5fa;
    color: #fff;
  }
  .dot { width: 8px; height: 8px; border-radius: 999px; background: #475569; }
  .dot.rec { background: #22c55e; box-shadow: 0 0 6px #22c55e; }

  .date-controls {
    display: flex;
    flex-wrap: wrap;
    gap: 0.42rem;
    align-items: center;
  }
  .shows-bar {
    display: flex;
    flex-wrap: wrap;
    gap: 0.4rem;
    padding-top: 0.65rem;
    border-top: 1px solid rgba(38, 47, 66, 0.7);
  }
  .shows-bar:empty { display: none; }
  .show-pill {
    background: #101520;
    border: 1px solid #262f42;
    border-radius: 8px;
    padding: 0.28rem 0.62rem;
    font: inherit;
    font-size: 0.78rem;
    color: #cbd5e1;
    cursor: pointer;
    transition: border-color 0.12s, color 0.12s;
  }
  .show-pill:hover { border-color: #60a5fa; color: #fff; }

  .tx-card {
    padding: 0;
    overflow: visible;
  }
  .tx-toolbar {
    position: sticky;
    top: var(--header-height, 56px);
    z-index: 20;
    display: flex;
    flex-wrap: wrap;
    justify-content: space-between;
    align-items: center;
    gap: 0.6rem;
    padding: 0.8rem 1.2rem;
    background: rgba(20, 25, 35, 0.96);
    backdrop-filter: blur(10px);
    -webkit-backdrop-filter: blur(10px);
    border-bottom: 1px solid var(--border, #262f42);
    border-radius: 12px 12px 0 0;
  }
  .tx-title-wrap {
    display: flex;
    align-items: center;
    gap: 0.55rem;
  }
  .tx-toolbar h2 {
    margin: 0;
    display: inline-flex;
    align-items: center;
    gap: 0.4rem;
  }
  .tx-toolbar h2 svg { width: 15px; height: 15px; }
  .tx-counts {
    font-size: 0.78rem;
    color: var(--muted, #8c96ad);
    font-variant-numeric: tabular-nums;
  }

  .tx-clip-pill {
    display: inline-flex;
    align-items: center;
    gap: 0.35rem;
    background: #0e131d;
    border: 1px solid #262f42;
    border-radius: 8px;
    padding: 0.18rem 0.45rem;
    font-size: 0.75rem;
    color: var(--muted, #8c96ad);
    font-variant-numeric: tabular-nums;
  }
  .tx-clip-pill.hidden { display: none; }

  .tx-chip {
    background: #1b2230;
    border: 1px solid #2e3b52;
    color: #fbbf24;
    border-radius: 5px;
    padding: 0.12rem 0.38rem;
    font: inherit;
    font-size: 0.7rem;
    font-weight: 700;
    cursor: pointer;
    line-height: 1.25;
  }
  .tx-chip:hover {
    background: rgba(245, 158, 11, 0.22);
    border-color: #f59e0b;
  }

  .tx-stream {
    padding: 1rem 1.25rem 1.4rem;
  }
  .tx-empty {
    padding: 2.2rem 1rem;
    text-align: center;
    color: var(--muted, #8c96ad);
    font-size: 0.9rem;
  }

  .tx-show-divider {
    display: flex;
    align-items: center;
    gap: 0.75rem;
    margin: 1.45rem 0 0.85rem;
    color: #93c5fd;
    font-size: 0.78rem;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.06em;
  }
  .tx-show-divider:first-child { margin-top: 0.15rem; }
  .tx-show-divider::after {
    content: '';
    flex: 1;
    height: 1px;
    background: rgba(96, 165, 250, 0.24);
  }
  .tx-show-time {
    font-weight: 600;
    color: var(--muted, #8c96ad);
    font-variant-numeric: tabular-nums;
  }

  .tx-break-divider {
    display: flex;
    align-items: center;
    gap: 0.75rem;
    margin: 1.15rem 0;
    color: #64748b;
    font-size: 0.75rem;
    font-variant-numeric: tabular-nums;
  }
  .tx-break-divider::before,
  .tx-break-divider::after {
    content: '';
    flex: 1;
    height: 1px;
    background: rgba(71, 85, 105, 0.38);
  }

  .tx-turn {
    display: grid;
    grid-template-columns: 84px minmax(0, 1fr);
    gap: 0.9rem;
    padding: 0.65rem 0.95rem 0.65rem 0.85rem;
    border-radius: 0 9px 9px 0;
    border-left: 3px solid transparent;
    transition: background 0.14s, border-color 0.14s;
    content-visibility: auto;
    contain-intrinsic-size: auto 96px;
  }
  .tx-turn.turn-change {
    margin-top: 0.68rem;
  }
  .tx-turn.turn-cont {
    margin-top: 0.18rem;
    padding-top: 0.42rem;
    padding-bottom: 0.45rem;
  }
  .tx-turn:first-child { margin-top: 0; }

  .tx-turn.band-0 {
    border-left-color: rgba(96, 165, 250, 0.58);
    background: rgba(96, 165, 250, 0.03);
  }
  .tx-turn.band-0.turn-cont {
    border-left-color: rgba(96, 165, 250, 0.26);
  }
  .tx-turn.band-1 {
    border-left-color: rgba(52, 211, 153, 0.58);
    background: rgba(52, 211, 153, 0.04);
  }
  .tx-turn.band-1.turn-cont {
    border-left-color: rgba(52, 211, 153, 0.26);
  }
  .tx-turn.active-turn {
    background: rgba(96, 165, 250, 0.09);
  }
  .tx-turn.band-1.active-turn {
    background: rgba(52, 211, 153, 0.1);
  }

  .tx-gutter {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 0.28rem;
    padding-top: 0.16rem;
    user-select: none;
  }
  .tx-ts-btn {
    display: inline-flex;
    align-items: center;
    gap: 0.35rem;
    background: transparent;
    border: none;
    padding: 0;
    cursor: pointer;
    font: inherit;
    font-size: 0.78rem;
    font-variant-numeric: tabular-nums;
    color: var(--muted, #8c96ad);
    line-height: 1.3;
  }
  .tx-ts-btn:hover { color: #e8ecf5; }
  .tx-turn.active-turn .tx-ts-btn {
    color: #93c5fd;
    font-weight: 700;
  }
  .tx-turn.band-1.active-turn .tx-ts-btn {
    color: #6ee7b7;
  }
  .turn-dot {
    width: 6px;
    height: 6px;
    border-radius: 999px;
    flex-shrink: 0;
  }
  .band-0 .turn-dot { background: #60a5fa; }
  .band-1 .turn-dot { background: #34d399; }
  .turn-cont .turn-dot { opacity: 0.3; }

  .tx-pause-tag {
    font-size: 0.68rem;
    color: #64748b;
    font-variant-numeric: tabular-nums;
    padding-left: 0.72rem;
  }
  .tx-turn-actions {
    display: inline-flex;
    gap: 0.22rem;
    padding-left: 0.65rem;
    opacity: 0;
    transition: opacity 0.12s;
  }
  .tx-turn:hover .tx-turn-actions,
  .tx-turn.active-turn .tx-turn-actions,
  .tx-turn:focus-within .tx-turn-actions {
    opacity: 1;
  }

  .tx-prose {
    margin: 0;
    max-width: 74ch;
    font-size: 0.97rem;
    line-height: 1.72;
    color: #e2e8f0;
    letter-spacing: 0.005em;
  }
  .tx-dash {
    font-weight: 700;
    margin-right: 0.28rem;
  }
  .band-0 .tx-dash { color: #60a5fa; }
  .band-1 .tx-dash { color: #34d399; }

  .tx-seg {
    cursor: pointer;
    border-radius: 4px;
    padding: 0.08rem 0.12rem;
    margin: -0.08rem -0.06rem;
    transition: background 0.1s, color 0.1s;
    -webkit-box-decoration-break: clone;
    box-decoration-break: clone;
  }
  .tx-seg:hover {
    background: rgba(96, 165, 250, 0.15);
    color: #f8fafc;
  }
  .tx-seg.in-trim {
    background: rgba(245, 158, 11, 0.16);
    border-bottom: 1px solid rgba(245, 158, 11, 0.55);
  }
  .tx-seg.active {
    background: rgba(96, 165, 250, 0.3);
    color: #ffffff;
    box-shadow: 0 0 0 2px rgba(96, 165, 250, 0.22);
  }
  .band-1 .tx-seg.active {
    background: rgba(52, 211, 153, 0.26);
    box-shadow: 0 0 0 2px rgba(52, 211, 153, 0.22);
  }

  .tx-legend {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.85rem;
    padding: 0.45rem 1.25rem;
    border-bottom: 1px solid rgba(38, 47, 66, 0.55);
    background: #101520;
    font-size: 0.75rem;
    color: var(--muted, #8c96ad);
  }
  .legend-item {
    display: inline-flex;
    align-items: center;
    gap: 0.35rem;
  }
  .legend-swatch {
    width: 10px;
    height: 10px;
    border-radius: 2px;
  }
  .legend-swatch.a { background: rgba(96, 165, 250, 0.75); }
  .legend-swatch.b { background: rgba(52, 211, 153, 0.75); }

  @media (max-width: 680px) {
    .tx-turn {
      grid-template-columns: 1fr;
      gap: 0.3rem;
      padding: 0.6rem 0.75rem;
    }
    .tx-gutter {
      flex-direction: row;
      align-items: center;
      flex-wrap: wrap;
      gap: 0.5rem;
      padding-top: 0;
    }
    .tx-pause-tag, .tx-turn-actions { padding-left: 0; }
    .tx-turn-actions { opacity: 1; }
    .tx-stream { padding: 0.75rem 0.8rem 1.1rem; }
    .tx-toolbar { padding: 0.65rem 0.8rem; }
  }
`);

export class OtrPlayer extends HTMLElement {
  private root: ShadowRoot;
  private initialized = false;
  private segmentById = new Map<number, IndexedSegment>();
  private segElById = new Map<number, HTMLElement>();
  private visibleSegments: IndexedSegment[] = [];
  private maxSegDurationMs = 0;
  private inTrimSegIds = new Set<number>();
  private turnBlocks = new Map<number, Extract<TranscriptBlock, { kind: 'turn' }>>();
  private highlightedSegId: number | null = null;
  private suppressNextAutoScroll = false;
  private lastTrimKey = '';
  private lastStationsRef: StationView[] | null = null;
  private lastSelectedStation = '';
  private lastTimelineRef: TimelineResponse | null = null;
  private filterTimer: number | null = null;
  private trimRafId: number | null = null;

  private stationBarEl!: HTMLElement;
  private dateSelectEl!: HTMLSelectElement;
  private showsBarEl!: HTMLElement;
  private toolbarEl!: HTMLElement;
  private followBtn!: HTMLButtonElement;
  private filterInput!: HTMLInputElement;
  private activeClipPill!: HTMLElement;
  private activeClipTs!: HTMLElement;
  private streamEl!: HTMLElement;
  private countsEl!: HTMLElement;

  private onState = () => this.syncAll();
  private onTrim = () => this.scheduleTrimHighlights();
  private onTranscript = () => this.renderTranscript();
  private onPlayback = (e: Event) => this.syncPlayback((e as CustomEvent<PlaybackSnapshot>).detail);
  private onLocate = (e: Event) => {
    const { segmentId, smooth } = (e as CustomEvent<LocateSegmentDetail>).detail;
    this.scrollToSegment(segmentId ?? playerController.activeSegmentId, smooth, true);
  };

  constructor() {
    super();
    this.root = this.attachShadow({ mode: 'open' });
    this.root.adoptedStyleSheets = [sharedStyles, playerViewSheet];
  }

  connectedCallback(): void {
    if (!this.initialized) {
      this.renderShell();
      this.bindEvents();
      this.initialized = true;
    }
    playerController.addEventListener('state', this.onState);
    playerController.addEventListener('trim', this.onTrim);
    playerController.addEventListener('transcript', this.onTranscript);
    playerController.addEventListener('playback', this.onPlayback);
    playerController.addEventListener('locate-segment', this.onLocate);

    this.syncAll();
    this.renderTranscript();
    // Highlight current active segment passively WITHOUT scrolling on load.
    this.applyActiveHighlight(playerController.activeSegmentId, false, false);
  }

  disconnectedCallback(): void {
    playerController.removeEventListener('state', this.onState);
    playerController.removeEventListener('trim', this.onTrim);
    playerController.removeEventListener('transcript', this.onTranscript);
    playerController.removeEventListener('playback', this.onPlayback);
    playerController.removeEventListener('locate-segment', this.onLocate);
    if (this.filterTimer != null) {
      window.clearTimeout(this.filterTimer);
      this.filterTimer = null;
    }
    if (this.trimRafId != null) {
      window.cancelAnimationFrame(this.trimRafId);
      this.trimRafId = null;
    }
  }

  private renderShell(): void {
    this.root.innerHTML = `
      <div class="stack">
        <section class="card controls-card">
          <div class="controls-top">
            <div class="station-bar" id="station-bar"></div>
            <div class="date-controls">
              <button class="btn sm" id="btn-prev-day">← Prev</button>
              <select id="date-select" title="Recorded date"></select>
              <button class="btn sm" id="btn-next-day">Next →</button>
              <input type="time" id="jump-time" title="Jump to local HH:MM" />
              <button class="btn sm" id="btn-jump-time">Go</button>
            </div>
          </div>
          <div class="shows-bar" id="shows-bar"></div>
        </section>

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
      </div>
    `;

    this.stationBarEl = this.root.querySelector<HTMLElement>('#station-bar')!;
    this.dateSelectEl = this.root.querySelector<HTMLSelectElement>('#date-select')!;
    this.showsBarEl = this.root.querySelector<HTMLElement>('#shows-bar')!;
    this.toolbarEl = this.root.querySelector<HTMLElement>('#tx-toolbar')!;
    this.followBtn = this.root.querySelector<HTMLButtonElement>('#btn-tx-follow')!;
    this.filterInput = this.root.querySelector<HTMLInputElement>('#tx-filter')!;
    this.activeClipPill = this.root.querySelector<HTMLElement>('#tx-active-clip')!;
    this.activeClipTs = this.root.querySelector<HTMLElement>('#tx-active-ts')!;
    this.streamEl = this.root.querySelector<HTMLElement>('#tx-stream')!;
    this.countsEl = this.root.querySelector<HTMLElement>('#tx-counts')!;
  }

  private bindEvents(): void {
    this.root.querySelector('#station-bar')!.addEventListener('click', (e) => {
      const btn = (e.target as HTMLElement | null)?.closest<HTMLButtonElement>('[data-station]');
      if (!btn) return;
      const id = btn.dataset.station!;
      if (id !== playerController.selectedStation) {
        void playerController.loadTimeline(id, playerController.selectedDate || undefined);
      }
    });

    this.root.querySelector('#shows-bar')!.addEventListener('click', (e) => {
      const btn = (e.target as HTMLElement | null)?.closest<HTMLButtonElement>('[data-show-idx]');
      if (!btn) return;
      const blk = playerController.timeline?.show_blocks[Number(btn.dataset.showIdx)];
      if (blk) {
        playerController.seek(Date.parse(blk.started_at_utc), true, { locate: true });
      }
    });

    this.root.querySelector('#date-select')!.addEventListener('change', (e) => {
      void playerController.loadTimeline(
        playerController.selectedStation,
        (e.target as HTMLSelectElement).value,
      );
    });
    this.root.querySelector('#btn-prev-day')!.addEventListener('click', () => playerController.stepDate(-1));
    this.root.querySelector('#btn-next-day')!.addEventListener('click', () => playerController.stepDate(1));
    this.root.querySelector('#btn-jump-time')!.addEventListener('click', () => {
      const raw = this.root.querySelector<HTMLInputElement>('#jump-time')!.value;
      if (!raw) return;
      const [hh, mm] = raw.split(':').map(Number);
      playerController.jumpToLocalTime(hh, mm);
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

    this.root.querySelector('#btn-locate')!.addEventListener('click', () => {
      playerController.locatePlayhead();
    });

    this.root.querySelector('#btn-tx-follow')!.addEventListener('click', () => {
      playerController.setAutoFollow(!playerController.autoFollow);
    });

    this.root.querySelector('#btn-active-in')!.addEventListener('click', () => {
      const seg = playerController.getActiveSegment();
      if (seg) playerController.snapTrimToRange('start', seg.startMs, seg.endMs);
    });
    this.root.querySelector('#btn-active-out')!.addEventListener('click', () => {
      const seg = playerController.getActiveSegment();
      if (seg) playerController.snapTrimToRange('end', seg.startMs, seg.endMs);
    });

    this.root.querySelector('#tx-stream')!.addEventListener('click', (e) => {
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
        if (blk) {
          this.suppressNextAutoScroll = true;
          try {
            playerController.seek(blk.startMs, true);
          } finally {
            this.suppressNextAutoScroll = false;
          }
        }
        return;
      }

      const segEl = target.closest<HTMLElement>('.tx-seg');
      if (segEl) {
        const item = this.segmentById.get(Number(segEl.dataset.segId));
        if (item) {
          this.suppressNextAutoScroll = true;
          try {
            playerController.seek(item.startMs, true);
          } finally {
            this.suppressNextAutoScroll = false;
          }
        }
      }
    });
  }

  private syncAll(): void {
    if (
      this.lastStationsRef !== playerController.stations ||
      this.lastSelectedStation !== playerController.selectedStation
    ) {
      this.lastStationsRef = playerController.stations;
      this.lastSelectedStation = playerController.selectedStation;
      this.renderStations();
    }

    if (this.lastTimelineRef !== playerController.timeline) {
      this.lastTimelineRef = playerController.timeline;
      this.renderDateControls();
      this.renderShowPills();
    }

    this.syncToolbarControls();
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

  private renderStations(): void {
    this.stationBarEl.innerHTML = playerController.stations
      .map(
        (st) =>
          `<button class="station-pill ${st.ID === playerController.selectedStation ? 'active' : ''}" data-station="${esc(st.ID)}">
            <span class="dot ${st.State?.status === 'recording' ? 'rec' : ''}"></span>
            <span>${esc(st.Name)}</span>
          </button>`,
      )
      .join('');
  }

  private renderDateControls(): void {
    const tl = playerController.timeline;
    if (!tl) return;
    const dates = Array.from(new Set([...tl.available_dates, tl.date])).sort().reverse();
    this.dateSelectEl.innerHTML = dates
      .map((d) => `<option value="${esc(d)}" ${d === tl.date ? 'selected' : ''}>${esc(d)}</option>`)
      .join('');
  }

  private renderShowPills(): void {
    const tl = playerController.timeline;
    if (!tl || tl.show_blocks.length === 0) {
      this.showsBarEl.innerHTML = '';
      return;
    }
    this.showsBarEl.innerHTML = tl.show_blocks
      .map((b, i) => {
        const s = formatClock(Date.parse(b.started_at_utc), tl.timezone, false);
        const e = formatClock(Date.parse(b.ended_at_utc), tl.timezone, false);
        return `<button class="show-pill" data-show-idx="${i}">${esc(b.show_name)} (${s}–${e})</button>`;
      })
      .join('');
  }

  private renderTranscript(): void {
    this.segmentById.clear();
    this.segElById.clear();
    this.inTrimSegIds.clear();
    this.visibleSegments = [];
    this.maxSegDurationMs = 0;
    this.turnBlocks.clear();
    this.highlightedSegId = null;

    if (playerController.transcriptStatus === 'loading' || playerController.transcriptStatus === 'idle') {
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
          const cls = ['tx-seg', isActive ? 'active' : '', inTrim ? 'in-trim' : ''].filter(Boolean).join(' ');
          const tsLabel = formatClock(seg.item.startMs, tz, true);
          const dashPrefix = i === 0 && blk.hasDialogueDash ? `<span class="tx-dash" aria-hidden="true">—</span>` : '';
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

  private applyActiveHighlight(nextId: number | null, shouldScroll: boolean, forceScroll: boolean): void {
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

customElements.define('otr-player', OtrPlayer);
