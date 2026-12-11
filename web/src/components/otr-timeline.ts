import type { ShowBlock, TimelineChunk } from '../api';
import { emit } from '../dom';
import { formatClock } from '../lib/format';
import { createSheet } from '../shared-styles';

export interface TimelineState {
  timezone: string;
  dayStartMs: number;
  dayEndMs: number;
  chunks: TimelineChunk[];
  showBlocks: ShowBlock[];
  playheadMs: number | null;
  zoomed: boolean;
  trimEnabled: boolean;
  trimStartMs: number | null;
  trimEndMs: number | null;
}

const SHOW_COLORS = ['#3b82f6', '#06b6d4', '#8b5cf6', '#10b981', '#ec4899', '#6366f1'];

type DragMode = 'none' | 'seek' | 'trim-start' | 'trim-end' | 'trim-move';

interface ParsedChunk {
  startMs: number;
  endMs: number;
  key: string;
}

interface ParsedShowBlock {
  startMs: number;
  endMs: number;
  key: string;
  showName: string;
}

const timelineSheet = createSheet(`
  :host {
    display: block;
    user-select: none;
    -webkit-user-select: none;
  }
  .wrap {
    position: relative;
    padding-top: 26px;
  }
  .tooltip {
    position: absolute;
    top: 0;
    transform: translateX(-50%);
    background: #0b0e14;
    border: 1px solid #334155;
    color: #f1f5f9;
    padding: 2px 8px;
    border-radius: 6px;
    font-size: 12px;
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
    pointer-events: none;
    opacity: 0;
    transition: opacity 0.1s;
    z-index: 20;
  }
  .tooltip.visible {
    opacity: 1;
  }
  .track {
    position: relative;
    height: 56px;
    background: var(--surface-deep, #0e131d);
    border: 1px solid var(--border, #262f42);
    border-radius: 10px;
    cursor: pointer;
    overflow: visible;
    touch-action: none;
  }
  .track:focus-visible,
  .trim-handle:focus-visible {
    outline: 2px solid var(--accent, #60a5fa);
    outline-offset: 2px;
  }
  .segments {
    position: absolute;
    inset: 0;
    border-radius: 9px;
    overflow: hidden;
  }
  .seg {
    position: absolute;
    top: 8px;
    bottom: 8px;
    border-radius: 3px;
    opacity: 0.85;
    pointer-events: none;
  }
  .playhead {
    position: absolute;
    top: -4px;
    bottom: -4px;
    width: 2px;
    background: var(--text-strong, #f8fafc);
    box-shadow: 0 0 8px rgba(248, 250, 252, 0.8);
    pointer-events: none;
    z-index: 12;
    display: none;
  }
  .playhead::before {
    content: '';
    position: absolute;
    top: -4px;
    left: -4px;
    width: 10px;
    height: 10px;
    border-radius: 999px;
    background: var(--text-strong, #f8fafc);
  }
  .hover-line {
    position: absolute;
    top: 0;
    bottom: 0;
    width: 1px;
    background: rgba(255, 255, 255, 0.35);
    pointer-events: none;
    display: none;
    z-index: 9;
  }
  .trim-box {
    position: absolute;
    top: -2px;
    bottom: -2px;
    background: var(--amber-dim, rgba(245, 158, 11, 0.24));
    border-top: 2px solid var(--amber, #f59e0b);
    border-bottom: 2px solid var(--amber, #f59e0b);
    z-index: 14;
    display: none;
    cursor: grab;
  }
  .trim-box:active {
    cursor: grabbing;
  }
  .trim-handle {
    position: absolute;
    top: -3px;
    bottom: -3px;
    width: 14px;
    background: var(--amber, #f59e0b);
    cursor: ew-resize;
    display: flex;
    align-items: center;
    justify-content: center;
    z-index: 16;
    box-shadow: 0 2px 8px rgba(0, 0, 0, 0.45);
  }
  .trim-handle::after {
    content: '';
    width: 2px;
    height: 18px;
    background: #1c1917;
    border-radius: 1px;
  }
  .trim-left {
    left: -14px;
    border-radius: 6px 0 0 6px;
  }
  .trim-right {
    right: -14px;
    border-radius: 0 6px 6px 0;
  }
  .ticks {
    position: relative;
    height: 22px;
    margin-top: 4px;
    font-size: 11px;
    color: var(--muted, #8c96ad);
    font-variant-numeric: tabular-nums;
  }
  .tick {
    position: absolute;
    transform: translateX(-50%);
    white-space: nowrap;
  }
  .tick::before {
    content: '';
    position: absolute;
    top: -5px;
    left: 50%;
    width: 1px;
    height: 4px;
    background: #334155;
  }
  :host([compact]) .wrap {
    padding-top: 0;
  }
  :host([compact]) .tooltip {
    top: -28px;
    z-index: 30;
  }
  :host([compact]) .track {
    height: 28px;
    border-radius: 7px;
  }
  :host([compact]) .segments {
    border-radius: 6px;
  }
  :host([compact]) .seg {
    top: 4px;
    bottom: 4px;
    border-radius: 2px;
  }
  :host([compact]) .playhead {
    top: -3px;
    bottom: -3px;
  }
  :host([compact]) .playhead::before {
    top: -3px;
    left: -3px;
    width: 8px;
    height: 8px;
  }
  :host([compact]) .trim-handle {
    width: 12px;
  }
  :host([compact]) .trim-handle::after {
    height: 12px;
  }
  :host([compact]) .trim-left {
    left: -12px;
  }
  :host([compact]) .trim-right {
    right: -12px;
  }
  :host([compact]) .ticks {
    height: 16px;
    margin-top: 2px;
    font-size: 10px;
  }
`);

export class OtrTimeline extends HTMLElement {
  private root: ShadowRoot;
  private state: TimelineState = {
    timezone: 'UTC',
    dayStartMs: 0,
    dayEndMs: 86_400_000,
    chunks: [],
    showBlocks: [],
    playheadMs: null,
    zoomed: true,
    trimEnabled: false,
    trimStartMs: null,
    trimEndMs: null,
  };

  private parsedChunks: ParsedChunk[] = [];
  private parsedShowBlocks: ParsedShowBlock[] = [];
  private cachedWindow = { start: 0, end: 86_400_000 };

  private trackEl!: HTMLDivElement;
  private segmentsEl!: HTMLDivElement;
  private ticksEl!: HTMLDivElement;
  private playheadEl!: HTMLDivElement;
  private hoverLineEl!: HTMLDivElement;
  private tooltipEl!: HTMLDivElement;
  private trimBoxEl!: HTMLDivElement;
  private trimLeftEl!: HTMLDivElement;
  private trimRightEl!: HTMLDivElement;

  private dragMode: DragMode = 'none';
  private dragOffsetMs = 0;
  private dragSpanMs = 0;

  constructor() {
    super();
    this.root = this.attachShadow({ mode: 'open' });
    this.root.adoptedStyleSheets = [timelineSheet];
    this.root.innerHTML = `
      <div class="wrap">
        <div class="tooltip"></div>
        <div
          class="track"
          role="slider"
          tabindex="0"
          aria-label="Broadcast timeline"
          aria-valuemin="0"
          aria-valuemax="86400000"
          aria-valuenow="0"
          aria-valuetext="No time selected"
        >
          <div class="segments"></div>
          <div class="hover-line"></div>
          <div class="trim-box">
            <div class="trim-handle trim-left" role="slider" tabindex="0" aria-label="Clip start" title="Drag clip start"></div>
            <div class="trim-handle trim-right" role="slider" tabindex="0" aria-label="Clip end" title="Drag clip end"></div>
          </div>
          <div class="playhead"></div>
        </div>
        <div class="ticks"></div>
      </div>
    `;

    this.trackEl = this.root.querySelector('.track')!;
    this.segmentsEl = this.root.querySelector('.segments')!;
    this.ticksEl = this.root.querySelector('.ticks')!;
    this.playheadEl = this.root.querySelector('.playhead')!;
    this.hoverLineEl = this.root.querySelector('.hover-line')!;
    this.tooltipEl = this.root.querySelector('.tooltip')!;
    this.trimBoxEl = this.root.querySelector('.trim-box')!;
    this.trimLeftEl = this.root.querySelector('.trim-left')!;
    this.trimRightEl = this.root.querySelector('.trim-right')!;

    this.bindEvents();
  }

  public setState(next: Partial<TimelineState>): void {
    const prevChunks = this.state.chunks;
    const prevShowBlocks = this.state.showBlocks;
    const prevZoomed = this.state.zoomed;
    const prevStart = this.state.dayStartMs;
    const prevEnd = this.state.dayEndMs;
    const prevTz = this.state.timezone;
    const prevPlayhead = this.state.playheadMs;
    const prevTrimEnabled = this.state.trimEnabled;
    const prevTrimStart = this.state.trimStartMs;
    const prevTrimEnd = this.state.trimEndMs;

    this.state = { ...this.state, ...next };

    const chunksChanged = this.state.chunks !== prevChunks;
    const showsChanged = this.state.showBlocks !== prevShowBlocks;

    if (chunksChanged) {
      this.parsedChunks = this.state.chunks.map((c) => ({
        startMs: Date.parse(c.started_at_utc),
        endMs: Date.parse(c.ended_at_utc),
        key: c.show_id || c.show_name || 'Recorded Broadcast',
      }));
    }

    if (showsChanged) {
      this.parsedShowBlocks = this.state.showBlocks.map((b) => ({
        startMs: Date.parse(b.started_at_utc),
        endMs: Date.parse(b.ended_at_utc),
        key: b.show_id || b.show_name,
        showName: b.show_name,
      }));
    }

    const windowChanged =
      chunksChanged ||
      this.state.zoomed !== prevZoomed ||
      this.state.dayStartMs !== prevStart ||
      this.state.dayEndMs !== prevEnd;

    if (windowChanged) {
      this.cachedWindow = this.computeViewWindow();
    }

    if (windowChanged || showsChanged || this.state.timezone !== prevTz) {
      this.renderTrack();
    }

    if (windowChanged || this.state.playheadMs !== prevPlayhead) {
      this.renderPlayhead();
    }

    if (
      windowChanged ||
      this.state.trimEnabled !== prevTrimEnabled ||
      this.state.trimStartMs !== prevTrimStart ||
      this.state.trimEndMs !== prevTrimEnd
    ) {
      this.renderTrim();
    }
  }

  private computeViewWindow(): { start: number; end: number } {
    if (!this.state.zoomed || this.parsedChunks.length === 0) {
      return { start: this.state.dayStartMs, end: this.state.dayEndMs };
    }
    let minMs = Infinity;
    let maxMs = -Infinity;
    for (const c of this.parsedChunks) {
      if (c.startMs < minMs) minMs = c.startMs;
      if (c.endMs > maxMs) maxMs = c.endMs;
    }
    if (!Number.isFinite(minMs) || !Number.isFinite(maxMs) || maxMs <= minMs) {
      return { start: this.state.dayStartMs, end: this.state.dayEndMs };
    }
    const pad = Math.max(10 * 60_000, (maxMs - minMs) * 0.03);
    const start = Math.max(this.state.dayStartMs, minMs - pad);
    const end = Math.min(this.state.dayEndMs, maxMs + pad);
    return { start, end: Math.max(end, start + 60_000) };
  }

  private msToPct(ms: number): number {
    const { start, end } = this.cachedWindow;
    return ((ms - start) / (end - start)) * 100;
  }

  private clientXToMs(clientX: number, rect?: DOMRect): number {
    const r = rect ?? this.trackEl.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (clientX - r.left) / Math.max(1, r.width)));
    const { start, end } = this.cachedWindow;
    return Math.round(start + ratio * (end - start));
  }

  private findShowNameAt(ms: number): string {
    for (const b of this.parsedShowBlocks) {
      if (ms >= b.startMs && ms <= b.endMs) {
        return b.showName;
      }
    }
    return '';
  }

  private renderTrack(): void {
    const { start, end } = this.cachedWindow;
    const spanMs = end - start;

    // Assign stable colors to shows.
    const showColorMap = new Map<string, string>();
    let colorIdx = 0;
    for (const b of this.parsedShowBlocks) {
      if (!showColorMap.has(b.key)) {
        showColorMap.set(b.key, SHOW_COLORS[colorIdx % SHOW_COLORS.length]);
        colorIdx++;
      }
    }

    // Merge adjacent chunks (< 10s gap) of the same show for cleaner DOM rendering.
    interface VisualSpan {
      startMs: number;
      endMs: number;
      color: string;
    }
    const spans: VisualSpan[] = [];
    for (const c of this.parsedChunks) {
      const s = Math.max(start, c.startMs);
      const e = Math.min(end, c.endMs);
      if (e <= s) continue;
      const color = showColorMap.get(c.key) || SHOW_COLORS[0];
      const prev = spans[spans.length - 1];
      if (prev && prev.color === color && s - prev.endMs <= 10_000) {
        prev.endMs = Math.max(prev.endMs, e);
      } else {
        spans.push({ startMs: s, endMs: e, color });
      }
    }

    const segFrag = document.createDocumentFragment();
    for (const sp of spans) {
      const leftPct = ((sp.startMs - start) / spanMs) * 100;
      const widthPct = Math.max(0.25, ((sp.endMs - sp.startMs) / spanMs) * 100);
      const div = document.createElement('div');
      div.className = 'seg';
      div.style.left = `${leftPct}%`;
      div.style.width = `${widthPct}%`;
      div.style.background = sp.color;
      segFrag.appendChild(div);
    }
    this.segmentsEl.replaceChildren(segFrag);

    // Render clock ticks.
    const spanHours = spanMs / 3_600_000;
    let stepMin = 60;
    if (spanHours > 16) stepMin = 120;
    else if (spanHours <= 1) stepMin = 10;
    else if (spanHours <= 3) stepMin = 30;

    const stepMs = stepMin * 60_000;
    const firstTick = Math.ceil(start / stepMs) * stepMs;
    const tickFrag = document.createDocumentFragment();
    for (let t = firstTick; t <= end; t += stepMs) {
      const pct = ((t - start) / spanMs) * 100;
      if (pct < 2 || pct > 98) continue;
      const el = document.createElement('span');
      el.className = 'tick';
      el.style.left = `${pct}%`;
      el.textContent = formatClock(t, this.state.timezone, false);
      tickFrag.appendChild(el);
    }
    this.ticksEl.replaceChildren(tickFrag);
    this.trackEl.setAttribute('aria-valuemin', String(Math.round(start)));
    this.trackEl.setAttribute('aria-valuemax', String(Math.round(end)));
  }

  private renderPlayhead(): void {
    if (this.state.playheadMs == null) {
      this.playheadEl.style.display = 'none';
      this.trackEl.setAttribute('aria-valuetext', 'No time selected');
      return;
    }
    this.trackEl.setAttribute('aria-valuenow', String(Math.round(this.state.playheadMs)));
    this.trackEl.setAttribute(
      'aria-valuetext',
      formatClock(this.state.playheadMs, this.state.timezone, true),
    );
    const pct = this.msToPct(this.state.playheadMs);
    if (pct < 0 || pct > 100) {
      this.playheadEl.style.display = 'none';
      return;
    }
    this.playheadEl.style.display = 'block';
    this.playheadEl.style.left = `${pct}%`;
  }

  private renderTrim(): void {
    if (!this.state.trimEnabled || this.state.trimStartMs == null || this.state.trimEndMs == null) {
      this.trimBoxEl.style.display = 'none';
      return;
    }
    const leftPct = Math.max(0, Math.min(100, this.msToPct(this.state.trimStartMs)));
    const rightPct = Math.max(leftPct, Math.min(100, this.msToPct(this.state.trimEndMs)));
    this.trimBoxEl.style.display = 'block';
    this.trimBoxEl.style.left = `${leftPct}%`;
    this.trimBoxEl.style.width = `${Math.max(0.5, rightPct - leftPct)}%`;
    this.trimLeftEl.setAttribute(
      'aria-valuetext',
      formatClock(this.state.trimStartMs, this.state.timezone, true),
    );
    this.trimRightEl.setAttribute(
      'aria-valuetext',
      formatClock(this.state.trimEndMs, this.state.timezone, true),
    );
  }

  private bindEvents(): void {
    const startDrag = (mode: DragMode, e: PointerEvent) => {
      e.stopPropagation();
      e.preventDefault();
      this.dragMode = mode;
      this.trackEl.setPointerCapture(e.pointerId);

      const ms = this.clientXToMs(e.clientX);
      if (mode === 'trim-move' && this.state.trimStartMs != null && this.state.trimEndMs != null) {
        this.dragOffsetMs = ms - this.state.trimStartMs;
        this.dragSpanMs = this.state.trimEndMs - this.state.trimStartMs;
      } else if (mode === 'seek') {
        this.emitSeek(ms);
      }
    };

    this.trimLeftEl.addEventListener('pointerdown', (e) => startDrag('trim-start', e));
    this.trimRightEl.addEventListener('pointerdown', (e) => startDrag('trim-end', e));
    this.trimBoxEl.addEventListener('pointerdown', (e) => {
      if (e.target === this.trimBoxEl) startDrag('trim-move', e);
    });
    this.trackEl.addEventListener('pointerdown', (e) => startDrag('seek', e));

    this.trackEl.addEventListener('pointermove', (e) => {
      const rect = this.trackEl.getBoundingClientRect();
      const ms = this.clientXToMs(e.clientX, rect);
      const relX = Math.max(0, Math.min(rect.width, e.clientX - rect.left));
      this.hoverLineEl.style.display = 'block';
      this.hoverLineEl.style.left = `${relX}px`;

      const show = this.findShowNameAt(ms);
      const clk = formatClock(ms, this.state.timezone, true);
      this.tooltipEl.textContent = show ? `${clk} · ${show}` : clk;
      this.tooltipEl.style.left = `${Math.max(55, Math.min(rect.width - 55, relX))}px`;
      this.tooltipEl.classList.add('visible');

      if (this.dragMode === 'none') return;

      const { start: winStart, end: winEnd } = this.cachedWindow;
      const maxTrimMs = 60 * 60_000;
      const minTrimMs = 5_000;

      if (this.dragMode === 'seek') {
        this.emitSeek(ms);
      } else if (this.dragMode === 'trim-start' && this.state.trimEndMs != null) {
        let nextStart = Math.max(winStart, Math.min(ms, this.state.trimEndMs - minTrimMs));
        if (this.state.trimEndMs - nextStart > maxTrimMs) {
          nextStart = this.state.trimEndMs - maxTrimMs;
        }
        this.emitTrim(nextStart, this.state.trimEndMs);
      } else if (this.dragMode === 'trim-end' && this.state.trimStartMs != null) {
        let nextEnd = Math.min(winEnd, Math.max(ms, this.state.trimStartMs + minTrimMs));
        if (nextEnd - this.state.trimStartMs > maxTrimMs) {
          nextEnd = this.state.trimStartMs + maxTrimMs;
        }
        this.emitTrim(this.state.trimStartMs, nextEnd);
      } else if (this.dragMode === 'trim-move') {
        let nextStart = ms - this.dragOffsetMs;
        nextStart = Math.max(winStart, Math.min(nextStart, winEnd - this.dragSpanMs));
        this.emitTrim(nextStart, nextStart + this.dragSpanMs);
      }
    });

    const endDrag = (e: PointerEvent) => {
      if (this.dragMode !== 'none') {
        this.dragMode = 'none';
        try {
          this.trackEl.releasePointerCapture(e.pointerId);
        } catch {
          // ignore
        }
      }
    };

    this.trackEl.addEventListener('pointerup', endDrag);
    this.trackEl.addEventListener('pointercancel', endDrag);
    this.trackEl.addEventListener('pointerleave', () => {
      if (this.dragMode === 'none') {
        this.hoverLineEl.style.display = 'none';
        this.tooltipEl.classList.remove('visible');
      }
    });

    const onTrimHandleKey = (which: 'start' | 'end', e: KeyboardEvent) => {
      if (this.state.trimStartMs == null || this.state.trimEndMs == null) return;
      const stepMs = e.shiftKey ? 30_000 : 5_000;
      let delta = 0;
      if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') delta = -stepMs;
      else if (e.key === 'ArrowRight' || e.key === 'ArrowUp') delta = stepMs;
      else return;

      e.preventDefault();
      e.stopPropagation();
      const { start: winStart, end: winEnd } = this.cachedWindow;
      const maxTrimMs = 60 * 60_000;
      const minTrimMs = 5_000;

      if (which === 'start') {
        let nextStart = Math.max(
          winStart,
          Math.min(this.state.trimStartMs + delta, this.state.trimEndMs - minTrimMs),
        );
        if (this.state.trimEndMs - nextStart > maxTrimMs)
          nextStart = this.state.trimEndMs - maxTrimMs;
        this.emitTrim(nextStart, this.state.trimEndMs);
      } else {
        let nextEnd = Math.min(
          winEnd,
          Math.max(this.state.trimEndMs + delta, this.state.trimStartMs + minTrimMs),
        );
        if (nextEnd - this.state.trimStartMs > maxTrimMs)
          nextEnd = this.state.trimStartMs + maxTrimMs;
        this.emitTrim(this.state.trimStartMs, nextEnd);
      }
    };

    this.trimLeftEl.addEventListener('keydown', (e) => onTrimHandleKey('start', e));
    this.trimRightEl.addEventListener('keydown', (e) => onTrimHandleKey('end', e));

    this.trackEl.addEventListener('keydown', (e) => {
      if (e.target !== this.trackEl) return;
      const { start: winStart, end: winEnd } = this.cachedWindow;
      const current = this.state.playheadMs ?? winStart;
      let nextMs: number | null = null;

      switch (e.key) {
        case 'ArrowLeft':
        case 'ArrowDown':
          nextMs = current - (e.shiftKey ? 60_000 : 10_000);
          break;
        case 'ArrowRight':
        case 'ArrowUp':
          nextMs = current + (e.shiftKey ? 60_000 : 10_000);
          break;
        case 'PageDown':
          nextMs = current - 5 * 60_000;
          break;
        case 'PageUp':
          nextMs = current + 5 * 60_000;
          break;
        case 'Home':
          nextMs = winStart;
          break;
        case 'End':
          nextMs = winEnd;
          break;
        default:
          return;
      }

      e.preventDefault();
      e.stopPropagation();
      this.emitSeek(Math.max(winStart, Math.min(winEnd, nextMs)));
    });
  }

  private emitSeek(ms: number): void {
    emit(this, 'seek', { ms });
  }

  private emitTrim(startMs: number, endMs: number): void {
    this.state.trimStartMs = startMs;
    this.state.trimEndMs = endMs;
    this.renderTrim();
    emit(this, 'trim-change', { startMs, endMs });
  }
}

customElements.define('otr-timeline', OtrTimeline);
