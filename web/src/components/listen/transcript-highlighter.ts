import type { IndexedSegment } from '../../transcript-layout';

export interface SafeBandMetrics {
  rectTop: number;
  rectBottom: number;
  viewportHeight: number;
  headerHeight: number;
  dockHeight: number;
  toolbarHeight: number;
  scrollY: number;
}

export interface TrimRangeSnapshot {
  active: boolean;
  start: number;
  end: number;
}

/**
 * Binary-searches sorted visible segments to find all segment IDs overlapping
 * `[trimStart, trimEnd]`, looking back by `maxSegDurationMs` to catch long segments
 * that started before `trimStart`.
 */
export function computeTrimSegmentIds(
  visibleSegments: readonly IndexedSegment[],
  trimStart: number,
  trimEnd: number,
  maxSegDurationMs: number,
): Set<number> {
  const nextIds = new Set<number>();
  if (visibleSegments.length === 0) return nextIds;

  const minCandidateStart = trimStart - maxSegDurationMs;
  let lo = 0;
  let hi = visibleSegments.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (visibleSegments[mid].startMs < minCandidateStart) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }

  for (let i = lo; i < visibleSegments.length; i++) {
    const item = visibleSegments[i];
    if (item.startMs > trimEnd) break;
    if (item.endMs >= trimStart) {
      nextIds.add(item.seg.id);
    }
  }

  return nextIds;
}

/**
 * Computes the target window `scrollY` needed to bring an element into the
 * reading safe band between the sticky header/toolbar and bottom dock.
 * Returns `null` if the element is already comfortably visible and `force` is false.
 */
export function computeSafeBandScrollTarget(m: SafeBandMetrics, force: boolean): number | null {
  const safeTop = m.headerHeight + m.toolbarHeight + 24;
  const safeBottom = Math.max(safeTop + 80, m.viewportHeight - m.dockHeight - 28);

  if (!force && m.rectTop >= safeTop && m.rectBottom <= safeBottom) {
    return null;
  }

  const desiredTop = safeTop + (safeBottom - safeTop) * 0.28;
  return Math.max(0, m.scrollY + m.rectTop - desiredTop);
}

/**
 * Manages imperative high-frequency DOM updates on the rendered transcript stream:
 * active segment highlight toggling, safe-band viewport scrolling, and
 * `requestAnimationFrame`-throttled trim range highlight diffing.
 */
export class TranscriptHighlightController {
  private segElById = new Map<number, HTMLElement>();
  private visibleSegments: readonly IndexedSegment[] = [];
  private maxSegDurationMs = 0;
  private inTrimSegIds = new Set<number>();
  private highlightedSegId: number | null = null;
  private lastTrimKey = '';
  private trimRafId: number | null = null;

  public reset(): void {
    this.segElById.clear();
    this.inTrimSegIds.clear();
    this.visibleSegments = [];
    this.maxSegDurationMs = 0;
    this.highlightedSegId = null;
  }

  public indexRenderedStream(
    streamEl: HTMLElement,
    visibleSegments: readonly IndexedSegment[],
    activeId: number | null,
    initialInTrim: Set<number>,
    trimKey: string,
  ): void {
    this.visibleSegments = visibleSegments;
    let maxDur = 0;
    for (const item of visibleSegments) {
      const dur = item.endMs - item.startMs;
      if (dur > maxDur) maxDur = dur;
    }
    this.maxSegDurationMs = maxDur;
    this.inTrimSegIds = initialInTrim;
    this.lastTrimKey = trimKey;
    this.highlightedSegId = activeId;

    this.segElById.clear();
    for (const el of streamEl.querySelectorAll<HTMLElement>('.tx-seg')) {
      this.segElById.set(Number(el.dataset.segId), el);
    }
  }

  /**
   * Updates the active segment highlight and optionally scrolls it into view.
   * Returns `true` when the active state was updated (or forced), `false` if skipped.
   */
  public applyActiveHighlight(
    nextId: number | null,
    shouldScroll: boolean,
    forceScroll: boolean,
    toolbarEl: HTMLElement,
  ): boolean {
    if (nextId === this.highlightedSegId && !forceScroll) {
      return false;
    }

    if (this.highlightedSegId != null) {
      const prevEl = this.segElById.get(this.highlightedSegId);
      if (prevEl) {
        prevEl.classList.remove('active');
        prevEl.closest('.tx-turn')?.classList.remove('active-turn');
      }
    }

    this.highlightedSegId = nextId;

    if (nextId != null) {
      const nextEl = this.segElById.get(nextId);
      if (nextEl) {
        nextEl.classList.add('active');
        nextEl.closest('.tx-turn')?.classList.add('active-turn');
        if (shouldScroll) {
          this.scrollElementIntoSafeBand(nextEl, true, forceScroll, toolbarEl);
        }
      }
    }

    return true;
  }

  public scrollToSegment(
    segId: number | null,
    smooth: boolean,
    force: boolean,
    toolbarEl: HTMLElement,
  ): void {
    if (segId == null) return;
    const el = this.segElById.get(segId);
    if (el) {
      this.scrollElementIntoSafeBand(el, smooth, force, toolbarEl);
    }
  }

  public scheduleTrimHighlights(
    isStreamDirty: () => boolean,
    getTrim: () => TrimRangeSnapshot,
  ): void {
    if (this.trimRafId != null) return;
    this.trimRafId = window.requestAnimationFrame(() => {
      this.trimRafId = null;
      this.syncTrimHighlights(isStreamDirty(), getTrim());
    });
  }

  public syncTrimHighlights(streamDirty: boolean, trim: TrimRangeSnapshot): void {
    if (streamDirty) return;
    const trimKey = trim.active ? `${trim.start}:${trim.end}` : 'off';

    if (trimKey === this.lastTrimKey) return;
    this.lastTrimKey = trimKey;

    if (!trim.active || this.visibleSegments.length === 0) {
      for (const id of this.inTrimSegIds) {
        this.segElById.get(id)?.classList.remove('in-trim');
      }
      this.inTrimSegIds.clear();
      return;
    }

    const nextIds = computeTrimSegmentIds(
      this.visibleSegments,
      trim.start,
      trim.end,
      this.maxSegDurationMs,
    );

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

  public cancelPendingRaf(): void {
    if (this.trimRafId != null) {
      window.cancelAnimationFrame(this.trimRafId);
      this.trimRafId = null;
    }
  }

  private scrollElementIntoSafeBand(
    el: HTMLElement,
    smooth: boolean,
    force: boolean,
    toolbarEl: HTMLElement,
  ): void {
    const rootStyles = getComputedStyle(document.documentElement);
    const parsedHeader = parseFloat(rootStyles.getPropertyValue('--header-height'));
    const parsedDock = parseFloat(rootStyles.getPropertyValue('--dock-height'));
    const rect = el.getBoundingClientRect();

    const targetY = computeSafeBandScrollTarget(
      {
        rectTop: rect.top,
        rectBottom: rect.bottom,
        viewportHeight: window.innerHeight,
        headerHeight: Number.isFinite(parsedHeader) ? parsedHeader : 56,
        dockHeight: Number.isFinite(parsedDock) ? parsedDock : 128,
        toolbarHeight: toolbarEl.getBoundingClientRect().height || 56,
        scrollY: window.scrollY,
      },
      force,
    );

    if (targetY != null) {
      window.scrollTo({ top: targetY, behavior: smooth ? 'smooth' : 'auto' });
    }
  }
}
