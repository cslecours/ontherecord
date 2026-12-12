import { formatClock, formatDateISO } from './format';

export interface QuoteCitationInput {
  quote: string;
  stationId: string;
  stationName: string;
  showName?: string;
  timestampMs: number;
  timezone: string;
  origin: string;
}

/**
 * Formats a 1-click editorial quote citation:
 * "<quote>" — Station, Show, HH:MM
 * <deep-link>
 */
export function formatQuoteCitation(input: QuoteCitationInput): string {
  const cleanQuote = input.quote.replace(/\s+/g, ' ').trim();
  const timeStr = formatClock(input.timestampMs, input.timezone, false);
  const dateStr = formatDateISO(input.timestampMs, input.timezone);

  const metaParts = [input.stationName.trim() || input.stationId];
  const show = (input.showName || '').trim();
  if (show) metaParts.push(show);
  metaParts.push(timeStr);

  const url = new URL('/listen', input.origin);
  url.searchParams.set('station', input.stationId);
  url.searchParams.set('date', dateStr);
  url.searchParams.set('at', new Date(input.timestampMs).toISOString());

  return `"${cleanQuote}" — ${metaParts.join(', ')}\n${url.toString()}`;
}

export type DatePreset = 'today' | '7d' | '30d' | 'all';

/**
 * Computes inclusive YYYY-MM-DD from/to bounds in the given IANA timezone.
 */
export function computeDatePreset(
  preset: DatePreset,
  timezone: string,
  nowMs: number = Date.now(),
): { from: string; to: string } {
  if (preset === 'all') {
    return { from: '', to: '' };
  }
  const today = formatDateISO(nowMs, timezone);
  if (preset === 'today') {
    return { from: today, to: today };
  }
  const daysBack = preset === '7d' ? 6 : 29;
  const [y, m, d] = today.split('-').map(Number);
  const from = new Date(Date.UTC(y, m - 1, d - daysBack)).toISOString().slice(0, 10);
  return { from, to: today };
}

/**
 * Detects which date preset (if any) matches the current from/to date inputs.
 */
export function detectDatePreset(
  from: string,
  to: string,
  timezone: string,
  nowMs: number = Date.now(),
): DatePreset | null {
  if (!from && !to) return 'all';
  for (const p of ['today', '7d', '30d'] as const) {
    const range = computeDatePreset(p, timezone, nowMs);
    if (range.from === from && range.to === to) return p;
  }
  return null;
}

/** Splits a comma-separated tags input into trimmed, unique tags. */
export function parseTagsInput(raw: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of raw.split(',')) {
    const clean = part.trim();
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
  }
  return out;
}
