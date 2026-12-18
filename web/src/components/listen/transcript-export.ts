import { html, render } from 'lit-html';
import { buildTranscriptExportURL, type TimelineResponse } from '../../api';
import { formatClock } from '../../lib/format';
import { playerController } from '../../player-controller';
import type { TranscriptBlock } from '../../transcript-layout';

export type TranscriptExportFormat = 'txt' | 'md' | 'srt' | 'vtt';

export interface ExportScopeOption {
  value: string;
  label: string;
}

export function buildExportScopeOptions(
  timeline: TimelineResponse | null,
  trimEnabled: boolean,
  trimStartMs: number | null,
  trimEndMs: number | null,
): ExportScopeOption[] {
  const opts: ExportScopeOption[] = [{ value: 'day', label: 'Full day' }];

  if (trimEnabled && trimStartMs != null && trimEndMs != null && timeline) {
    const s = formatClock(trimStartMs, timeline.timezone, true);
    const e = formatClock(trimEndMs, timeline.timezone, true);
    opts.push({ value: 'trim', label: `Trim window (${s}–${e})` });
  }

  if (timeline && timeline.show_blocks.length > 0) {
    timeline.show_blocks.forEach((b, idx) => {
      const s = formatClock(Date.parse(b.started_at_utc), timeline.timezone, false);
      const e = formatClock(Date.parse(b.ended_at_utc), timeline.timezone, false);
      opts.push({ value: `show:${idx}`, label: `Show: ${b.show_name} (${s}–${e})` });
    });
  }

  return opts;
}

export function resolveExportURL(
  scope: string,
  format: TranscriptExportFormat,
  timeline: TimelineResponse | null,
  trimStartMs: number | null,
  trimEndMs: number | null,
): string | null {
  if (!timeline) return null;

  if (scope === 'trim' && trimStartMs != null && trimEndMs != null) {
    return buildTranscriptExportURL({
      station: timeline.station.id,
      format,
      startMs: trimStartMs,
      endMs: trimEndMs,
    });
  }

  if (scope.startsWith('show:')) {
    const idx = Number(scope.slice(5));
    const blk = timeline.show_blocks[idx];
    if (!blk) return null;
    return buildTranscriptExportURL({
      station: timeline.station.id,
      format,
      startMs: Date.parse(blk.started_at_utc),
      endMs: Date.parse(blk.ended_at_utc),
    });
  }

  return buildTranscriptExportURL({
    station: timeline.station.id,
    format,
    date: timeline.date,
  });
}

export function populateExportScopes(selectEl: HTMLSelectElement): void {
  const prevVal = selectEl.value;
  const opts = buildExportScopeOptions(
    playerController.timeline,
    playerController.trimEnabled,
    playerController.trimStartMs,
    playerController.trimEndMs,
  );

  render(html`${opts.map((o) => html`<option value=${o.value}>${o.label}</option>`)}`, selectEl);
  if (opts.some((o) => o.value === prevVal)) {
    selectEl.value = prevVal;
  } else if (playerController.trimEnabled) {
    selectEl.value = 'trim';
  }
}

export function triggerExport(selectEl: HTMLSelectElement, format: TranscriptExportFormat): void {
  const scope = selectEl.value || 'day';
  const url = resolveExportURL(
    scope,
    format,
    playerController.timeline,
    playerController.trimStartMs,
    playerController.trimEndMs,
  );
  if (!url) return;

  const a = document.createElement('a');
  a.href = url;
  a.download = '';
  document.body.appendChild(a);
  a.click();
  a.remove();
  playerController.setNotice(`Exporting transcript (.${format})…`);
}

export async function copyTurnQuote(
  root: ShadowRoot,
  blk: Extract<TranscriptBlock, { kind: 'turn' }>,
  btn: HTMLButtonElement,
): Promise<void> {
  const tl = playerController.timeline;
  if (!tl) return;

  // Prefer highlighted text inside this turn if the user selected a specific phrase.
  let quoteText = '';
  const turnEl = btn.closest('.tx-turn');
  const shadowSel = (
    root as ShadowRoot & { getSelection?: () => Selection | null }
  ).getSelection?.();
  const sel = shadowSel || window.getSelection?.();
  if (sel && sel.rangeCount > 0 && turnEl) {
    const raw = sel.toString().trim();
    if (raw && turnEl.contains(sel.anchorNode) && turnEl.contains(sel.focusNode)) {
      quoteText = raw;
    }
  }
  if (!quoteText) {
    quoteText = blk.segments.map((s) => s.displayText).join(' ');
  }

  const showName = blk.segments.find((s) => s.item.seg.show_name)?.item.seg.show_name || '';
  const ok = await playerController.copyQuoteText({
    quote: quoteText,
    stationId: tl.station.id,
    stationName: tl.station.name,
    showName,
    timestampMs: blk.startMs,
    timezone: tl.timezone,
  });
  if (ok) {
    const quoteIc = btn.querySelector<HTMLElement>('[data-ic-quote]');
    const checkIc = btn.querySelector<HTMLElement>('[data-ic-check]');
    btn.classList.add('copied');
    if (quoteIc) quoteIc.hidden = true;
    if (checkIc) checkIc.hidden = false;
    window.setTimeout(() => {
      btn.classList.remove('copied');
      if (quoteIc) quoteIc.hidden = false;
      if (checkIc) checkIc.hidden = true;
    }, 1400);
  }
}
