import type { WorkerNode } from '../../api';

export interface BadgeSpec {
  tone: string;
  label: string;
}

export function workerBadge(w: Pick<WorkerNode, 'online' | 'state'>): BadgeSpec {
  if (!w.online) {
    return { tone: 'muted', label: w.state === 'stopped' ? 'stopped' : 'offline' };
  }
  switch (w.state) {
    case 'working':
      return { tone: 'green', label: 'working' };
    case 'idle':
      return { tone: 'blue', label: 'idle' };
    case 'starting':
      return { tone: 'blue', label: 'starting' };
    case 'blackout':
      return { tone: 'amber', label: 'blackout' };
    case 'load_throttled':
      return { tone: 'amber', label: 'load throttled' };
    default:
      return { tone: 'muted', label: w.state || 'unknown' };
  }
}

export function workerRoleBadge(w: Pick<WorkerNode, 'backend' | 'device'>): BadgeSpec {
  if (w.backend === 'embedder') return { tone: 'blue', label: 'embedder' };
  if (w.backend === 'diarizer') return { tone: 'amber', label: 'diarizer' };
  const hw = [w.backend, w.device].filter(Boolean).join(' · ') || 'transcriber';
  return { tone: 'muted', label: hw };
}

export function statusBadge(status?: string): string {
  switch (status) {
    case 'done':
      return 'green';
    case 'processing':
      return 'amber';
    case 'pending':
      return 'blue';
    case 'failed':
      return 'red';
    default:
      return 'muted';
  }
}

export function formatRelativeAge(iso: string, nowMs: number): string {
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return '—';
  const sec = Math.max(0, Math.round((nowMs - ms) / 1000));
  if (sec < 10) return 'just now';
  if (sec < 60) return `${sec}s ago`;
  if (sec < 3600) return `${Math.floor(sec / 60)}m ago`;
  if (sec < 86400) return `${Math.floor(sec / 3600)}h ago`;
  return `${Math.floor(sec / 86400)}d ago`;
}

export function stagePct(done: number, total: number): number {
  if (total <= 0) return 0;
  return Math.max(0, Math.min(100, (done / total) * 100));
}
