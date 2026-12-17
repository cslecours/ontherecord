import type { Speaker, SpeakerStats, TranscriptSegment } from '../../api/types';

export type NamedFilter = 'all' | 'named' | 'unnamed';
export type SortMode = 'recent' | 'speech' | 'name';

export interface SpeakersFilterState {
  q: string;
  named: NamedFilter;
  station: string;
  show: string;
  minSpeechSec: number;
  sort: SortMode;
  page: number;
  focusId?: string;
}

export const DEFAULT_SPEAKERS_FILTER: SpeakersFilterState = {
  q: '',
  named: 'all',
  station: '',
  show: '',
  minSpeechSec: 0,
  sort: 'recent',
  page: 1,
  focusId: '',
};

export function segmentDurationSec(seg: TranscriptSegment): number {
  const start = Date.parse(seg.started_at_utc);
  const end = Date.parse(seg.ended_at_utc);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) {
    return 0;
  }
  return (end - start) / 1000;
}

/**
 * Rank candidate voice samples so clear, identifiable speech plays first
 * (preferring segments >= 2.5s and higher speaker confidence over short blips),
 * while keeping all segments available for cycling.
 */
export function pickOrderedSamples(segments: TranscriptSegment[]): TranscriptSegment[] {
  if (!segments || segments.length <= 1) return segments ? [...segments] : [];
  return [...segments].sort((a, b) => {
    const durA = segmentDurationSec(a);
    const durB = segmentDurationSec(b);
    const clearA = durA >= 2.5 && (a.text || '').trim().length >= 20 ? 1 : 0;
    const clearB = durB >= 2.5 && (b.text || '').trim().length >= 20 ? 1 : 0;
    if (clearA !== clearB) return clearB - clearA;

    const confA = a.speaker_confidence ?? 0;
    const confB = b.speaker_confidence ?? 0;
    if (Math.abs(confA - confB) >= 0.05) return confB - confA;

    if (Math.abs(durA - durB) >= 1.5) return durB - durA;

    return Date.parse(b.started_at_utc) - Date.parse(a.started_at_utc);
  });
}

export function speakerAvatarTone(seqNum: number): number {
  const n = Math.abs(Math.trunc(seqNum || 1));
  return ((n - 1) % 6) + 1;
}

export function speakerInitials(sp: Pick<Speaker, 'display_name' | 'seq_num'>): string {
  const name = (sp.display_name || '').trim();
  if (name) {
    const parts = name.split(/\s+/).filter(Boolean);
    if (parts.length >= 2) {
      return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
    }
    return name.slice(0, 2).toUpperCase();
  }
  return sp.seq_num > 0 ? `#${sp.seq_num}` : '?';
}

export function parseSpeakersQuery(search: string): SpeakersFilterState {
  const p = new URLSearchParams(search);
  const rawNamed = p.get('named');
  const named: NamedFilter = rawNamed === 'named' || rawNamed === 'unnamed' ? rawNamed : 'all';

  const rawSort = p.get('sort');
  const sort: SortMode = rawSort === 'speech' || rawSort === 'name' ? rawSort : 'recent';

  const minSpeechRaw = Number(p.get('min_speech') || '0');
  const minSpeechSec = Number.isFinite(minSpeechRaw) && minSpeechRaw > 0 ? minSpeechRaw : 0;

  const pageRaw = Number.parseInt(p.get('page') || '1', 10);
  const page = Number.isFinite(pageRaw) && pageRaw >= 1 ? pageRaw : 1;

  const focusId = (p.get('id') || '').trim();

  return {
    q: p.get('q') || '',
    named,
    station: p.get('station') || '',
    show: p.get('show') || '',
    minSpeechSec,
    sort,
    page,
    focusId,
  };
}

export function buildSpeakersQuery(state: SpeakersFilterState): string {
  const p = new URLSearchParams();
  if (state.focusId?.trim()) p.set('id', state.focusId.trim());
  if (state.q.trim()) p.set('q', state.q.trim());
  if (state.named !== 'all') p.set('named', state.named);
  if (state.station) p.set('station', state.station);
  if (state.show) p.set('show', state.show);
  if (state.minSpeechSec > 0) p.set('min_speech', String(state.minSpeechSec));
  if (state.sort !== 'recent') p.set('sort', state.sort);
  if (state.page > 1) p.set('page', String(state.page));
  return p.toString();
}

export function diarizationProgressPct(stats: SpeakerStats | null): number {
  if (!stats) return 0;
  const total = stats.diarized_chunks + stats.pending_chunks;
  if (total <= 0) return 0;
  return Math.max(0, Math.min(100, Math.round((stats.diarized_chunks / total) * 100)));
}
