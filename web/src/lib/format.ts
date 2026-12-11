// Cached date/time, duration, and byte formatting utilities.

const clockFormatterCache = new Map<string, Intl.DateTimeFormat>();
const dateLongFormatterCache = new Map<string, Intl.DateTimeFormat>();
const dateISOFormatterCache = new Map<string, Intl.DateTimeFormat>();

function getCachedFormatter(
  cache: Map<string, Intl.DateTimeFormat>,
  key: string,
  create: () => Intl.DateTimeFormat,
): Intl.DateTimeFormat {
  let fmt = cache.get(key);
  if (!fmt) {
    fmt = create();
    cache.set(key, fmt);
  }
  return fmt;
}

export function formatClock(ms: number, tz: string, withSeconds = true): string {
  const key = `${tz}:${withSeconds ? 's' : 'm'}`;
  const fmt = getCachedFormatter(
    clockFormatterCache,
    key,
    () =>
      new Intl.DateTimeFormat('en-CA', {
        timeZone: tz,
        hour: '2-digit',
        minute: '2-digit',
        second: withSeconds ? '2-digit' : undefined,
        hour12: false,
      }),
  );
  return fmt.format(ms);
}

export function formatDateLong(ms: number, tz: string): string {
  const fmt = getCachedFormatter(
    dateLongFormatterCache,
    tz,
    () =>
      new Intl.DateTimeFormat('en-CA', {
        timeZone: tz,
        weekday: 'short',
        year: 'numeric',
        month: 'short',
        day: 'numeric',
        timeZoneName: 'short',
      }),
  );
  return fmt.format(ms);
}

export function formatDateISO(ms: number, tz: string): string {
  const fmt = getCachedFormatter(
    dateISOFormatterCache,
    tz,
    () =>
      new Intl.DateTimeFormat('en-CA', {
        timeZone: tz,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      }),
  );
  return fmt.format(ms);
}

export function formatDateTimeShort(iso: string | undefined, tz: string): string {
  if (!iso) return '—';
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return '—';
  return `${formatDateISO(ms, tz)} ${formatClock(ms, tz)}`;
}

export function formatDuration(totalSec: number): string {
  const s = Math.max(0, Math.round(totalSec));
  const hrs = Math.floor(s / 3600);
  const mins = Math.floor((s % 3600) / 60);
  const secs = s % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  if (hrs > 0) return `${hrs}:${pad(mins)}:${pad(secs)}`;
  return `${pad(mins)}:${pad(secs)}`;
}

export function formatHumanDuration(totalSec: number | undefined): string {
  if (!totalSec || totalSec <= 0) return '—';
  const s = Math.round(totalSec);
  const days = Math.floor(s / 86400);
  const hrs = Math.floor((s % 86400) / 3600);
  const mins = Math.floor((s % 3600) / 60);
  const secs = s % 60;
  if (days > 0) return `${days}d ${hrs}h`;
  if (hrs > 0) return `${hrs}h ${mins}m`;
  if (mins > 0) return `${mins}m ${secs}s`;
  return `${secs}s`;
}

export function formatBytes(bytes: number): string {
  const kb = 1024;
  const mb = kb * 1024;
  const gb = mb * 1024;
  if (bytes >= gb) return `${(bytes / gb).toFixed(2)} GiB`;
  if (bytes >= mb) return `${(bytes / mb).toFixed(1)} MiB`;
  if (bytes >= kb) return `${(bytes / kb).toFixed(1)} KiB`;
  return `${bytes} B`;
}
