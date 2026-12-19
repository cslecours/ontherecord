import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  formatRelativeAge,
  stagePct,
  statusBadge,
  workerBadge,
  workerRoleBadge,
} from '../src/components/system/jobs-helpers';

describe('workerBadge and workerRoleBadge', () => {
  it('classifies offline, stopped, and active worker states', () => {
    assert.deepEqual(workerBadge({ online: false, state: 'idle' }), {
      tone: 'muted',
      label: 'offline',
    });
    assert.deepEqual(workerBadge({ online: false, state: 'stopped' }), {
      tone: 'muted',
      label: 'stopped',
    });
    assert.deepEqual(workerBadge({ online: true, state: 'working' }), {
      tone: 'green',
      label: 'working',
    });
    assert.deepEqual(workerBadge({ online: true, state: 'load_throttled' }), {
      tone: 'amber',
      label: 'load throttled',
    });
    assert.deepEqual(workerBadge({ online: true, state: 'blackout' }), {
      tone: 'amber',
      label: 'blackout',
    });
    assert.deepEqual(workerBadge({ online: true, state: '' }), {
      tone: 'muted',
      label: 'unknown',
    });
  });

  it('derives role badges for embedder, diarizer, and transcriber backends', () => {
    assert.deepEqual(workerRoleBadge({ backend: 'embedder', device: 'cpu' }), {
      tone: 'blue',
      label: 'embedder',
    });
    assert.deepEqual(workerRoleBadge({ backend: 'diarizer', device: 'cpu' }), {
      tone: 'amber',
      label: 'diarizer',
    });
    assert.deepEqual(workerRoleBadge({ backend: 'mlx', device: 'mps' }), {
      tone: 'muted',
      label: 'mlx · mps',
    });
    assert.deepEqual(workerRoleBadge({ backend: '', device: '' }), {
      tone: 'muted',
      label: 'transcriber',
    });
  });
});

describe('statusBadge, formatRelativeAge, and stagePct', () => {
  it('maps job statuses to badge tones', () => {
    assert.equal(statusBadge('done'), 'green');
    assert.equal(statusBadge('processing'), 'amber');
    assert.equal(statusBadge('pending'), 'blue');
    assert.equal(statusBadge('failed'), 'red');
    assert.equal(statusBadge(undefined), 'muted');
  });

  it('formats relative timestamps across second, minute, hour, and day ranges', () => {
    const now = Date.parse('2026-12-18T12:00:00Z');
    assert.equal(formatRelativeAge('not-a-date', now), '—');
    assert.equal(formatRelativeAge('2026-12-18T11:59:55Z', now), 'just now');
    assert.equal(formatRelativeAge('2026-12-18T11:59:30Z', now), '30s ago');
    assert.equal(formatRelativeAge('2026-12-18T11:45:00Z', now), '15m ago');
    assert.equal(formatRelativeAge('2026-12-18T09:00:00Z', now), '3h ago');
    assert.equal(formatRelativeAge('2026-12-16T12:00:00Z', now), '2d ago');
  });

  it('clamps stage percentages cleanly', () => {
    assert.equal(stagePct(0, 0), 0);
    assert.equal(stagePct(5, 10), 50);
    assert.equal(stagePct(15, 10), 100);
    assert.equal(stagePct(-2, 10), 0);
  });
});
