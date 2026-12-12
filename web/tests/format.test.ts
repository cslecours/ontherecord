import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  formatBytes,
  formatClock,
  formatDateISO,
  formatDateTimeShort,
  formatDuration,
  formatHumanDuration,
  formatTimeHover,
  resolveLocalTimeMs,
} from '../src/lib/format';

describe('duration and byte formatters', () => {
  it('formats playback durations', () => {
    assert.equal(formatDuration(0), '00:00');
    assert.equal(formatDuration(65), '01:05');
    assert.equal(formatDuration(3661), '1:01:01');
    assert.equal(formatDuration(-5), '00:00');
  });

  it('formats human durations', () => {
    assert.equal(formatHumanDuration(undefined), '—');
    assert.equal(formatHumanDuration(0), '—');
    assert.equal(formatHumanDuration(42), '42s');
    assert.equal(formatHumanDuration(125), '2m 5s');
    assert.equal(formatHumanDuration(7380), '2h 3m');
    assert.equal(formatHumanDuration(90000), '1d 1h');
  });

  it('formats binary byte sizes', () => {
    assert.equal(formatBytes(512), '512 B');
    assert.equal(formatBytes(1536), '1.5 KiB');
    assert.equal(formatBytes(2.5 * 1024 * 1024), '2.5 MiB');
    assert.equal(formatBytes(1.25 * 1024 * 1024 * 1024), '1.25 GiB');
  });
});

describe('date/time formatters and DST-safe resolution', () => {
  it('formats clock and ISO date in target timezone', () => {
    const ms = Date.parse('2026-01-15T19:30:05Z');
    assert.equal(formatClock(ms, 'America/Toronto', true), '14:30:05');
    assert.equal(formatClock(ms, 'America/Toronto', false), '14:30');
    assert.equal(formatDateISO(ms, 'America/Toronto'), '2026-01-15');
    assert.equal(
      formatDateTimeShort('2026-01-15T19:30:05Z', 'America/Toronto'),
      '2026-01-15 14:30:05',
    );
    assert.equal(formatDateTimeShort('not-a-date', 'UTC'), '—');
    assert.equal(formatDateTimeShort(undefined, 'UTC'), '—');
  });

  it('resolves local wall-clock times accurately on standard days', () => {
    const ms = resolveLocalTimeMs('2026-01-15', 14, 30, 'America/Toronto');
    assert.equal(ms, Date.parse('2026-01-15T19:30:00Z'));
  });

  it('resolves local wall-clock times across spring-forward DST (America/Toronto 2026-03-08)', () => {
    const beforeDst = resolveLocalTimeMs('2026-03-08', 1, 30, 'America/Toronto');
    assert.equal(beforeDst, Date.parse('2026-03-08T06:30:00Z'));

    const justAfterDst = resolveLocalTimeMs('2026-03-08', 3, 30, 'America/Toronto');
    assert.equal(justAfterDst, Date.parse('2026-03-08T07:30:00Z'));

    const afternoon = resolveLocalTimeMs('2026-03-08', 14, 0, 'America/Toronto');
    assert.equal(afternoon, Date.parse('2026-03-08T18:00:00Z'));
    assert.equal(formatClock(afternoon!, 'America/Toronto', false), '14:00');
  });

  it('resolves local wall-clock times across fall-back DST (America/Toronto 2026-11-01)', () => {
    const justAfterFallback = resolveLocalTimeMs('2026-11-01', 2, 30, 'America/Toronto');
    assert.equal(justAfterFallback, Date.parse('2026-11-01T07:30:00Z'));

    const afternoon = resolveLocalTimeMs('2026-11-01', 14, 0, 'America/Toronto');
    assert.equal(afternoon, Date.parse('2026-11-01T19:00:00Z'));
    assert.equal(formatClock(afternoon!, 'America/Toronto', false), '14:00');
  });

  it('formats local and UTC hover timestamps', () => {
    const ms = Date.parse('2026-01-15T19:30:05Z');
    const info = formatTimeHover(ms, 'America/Toronto');
    assert.equal(info.utc, '2026-01-15T19:30:05Z');
    assert.match(info.local, /^2026-01-15 14:30:05 /);
    assert.ok(info.text.includes('Local: 2026-01-15 14:30:05'));
    assert.ok(info.text.includes('UTC: 2026-01-15T19:30:05Z'));
  });

  it('returns null for invalid inputs', () => {
    assert.equal(resolveLocalTimeMs('bad', 10, 0, 'UTC'), null);
    assert.equal(resolveLocalTimeMs('2026-01-01', Number.NaN, 0, 'UTC'), null);
  });
});
