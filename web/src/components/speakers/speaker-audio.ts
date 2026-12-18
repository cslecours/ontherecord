import { html, type TemplateResult } from 'lit-html';
import type { SpeakerDetail, TranscriptEntity, TranscriptSegment } from '../../api';
import { iconPause, iconPlay } from '../../icons';
import { formatDateISO } from '../../lib/format';
import { playerController } from '../../player-controller';
import { pickOrderedSamples } from './speaker-helpers';

export interface SpeakerAudioHost {
  getTimezone(): string;
  getCachedDetail(speakerId: string): SpeakerDetail | undefined;
  ensureSpeakerDetail(speakerId: string): Promise<SpeakerDetail | null>;
  onChange(): void;
  onError(message: string): void;
}

export interface ActiveSpeakerSample {
  seg: TranscriptSegment | null;
  index: number;
  total: number;
}

/**
 * Manages inline voice sample and mention-occurrence playback for the Speakers view,
 * coordinating with `playerController` and cycling through ranked speaker samples.
 */
export class SpeakerAudioController {
  private readonly host: SpeakerAudioHost;
  private sampleIndexBySpeaker = new Map<string, number>();
  private playingSpeakerId: string | null = null;
  private loadingSampleId: string | null = null;

  constructor(host: SpeakerAudioHost) {
    this.host = host;
  }

  public connect(signal: AbortSignal): void {
    playerController.on(
      'playback',
      (snap) => {
        if (!snap.playing && this.playingSpeakerId && !this.loadingSampleId) {
          this.playingSpeakerId = null;
          this.host.onChange();
        } else if (snap.playing && this.playingSpeakerId) {
          this.host.onChange();
        }
      },
      signal,
    );
  }

  public isPlaying(speakerId: string): boolean {
    return this.playingSpeakerId === speakerId && playerController.getSnapshot().playing;
  }

  public isLoading(speakerId: string): boolean {
    return this.loadingSampleId === speakerId;
  }

  public orderedSamplesFor(speakerId: string): TranscriptSegment[] {
    const detail = this.host.getCachedDetail(speakerId);
    if (!detail) return [];
    return pickOrderedSamples(detail.recent_segments);
  }

  public activeSampleFor(speakerId: string): ActiveSpeakerSample {
    const samples = this.orderedSamplesFor(speakerId);
    if (samples.length === 0) return { seg: null, index: 0, total: 0 };
    const idx = (this.sampleIndexBySpeaker.get(speakerId) ?? 0) % samples.length;
    return { seg: samples[idx], index: idx, total: samples.length };
  }

  public sampleQuoteFor(speakerId: string): string {
    const { seg } = this.activeSampleFor(speakerId);
    if (!seg?.text) return '';
    const txt = seg.text.trim();
    return txt.length > 140 ? `${txt.slice(0, 140)}…` : txt;
  }

  public async toggleSpeakerSample(speakerId: string, stepDelta = 0): Promise<void> {
    if (!speakerId) return;
    if (stepDelta === 0 && this.isPlaying(speakerId)) {
      playerController.togglePlay();
      this.playingSpeakerId = null;
      this.host.onChange();
      return;
    }

    playerController.unlockAudio();

    this.loadingSampleId = speakerId;
    this.playingSpeakerId = speakerId;
    this.host.onChange();
    try {
      const detail = await this.host.ensureSpeakerDetail(speakerId);
      const samples = detail ? pickOrderedSamples(detail.recent_segments) : [];
      if (samples.length === 0) {
        this.playingSpeakerId = null;
        this.host.onError('No audio segment available for this speaker.');
        return;
      }
      const cur = this.sampleIndexBySpeaker.get(speakerId) ?? 0;
      const nextIdx = (cur + stepDelta + samples.length) % samples.length;
      this.sampleIndexBySpeaker.set(speakerId, nextIdx);
      await this.playSegmentInternal(samples[nextIdx]);
    } catch (err) {
      this.playingSpeakerId = null;
      this.host.onError(err instanceof Error ? err.message : 'Could not play voice sample');
    } finally {
      this.loadingSampleId = null;
      this.host.onChange();
    }
  }

  public async playSpecificSegment(speakerId: string, seg: TranscriptSegment): Promise<void> {
    playerController.unlockAudio();
    this.loadingSampleId = speakerId;
    this.playingSpeakerId = speakerId;
    const samples = this.orderedSamplesFor(speakerId);
    const idx = samples.findIndex((s) => s.id === seg.id);
    if (idx >= 0) this.sampleIndexBySpeaker.set(speakerId, idx);
    this.host.onChange();
    try {
      await this.playSegmentInternal(seg);
    } catch (err) {
      this.playingSpeakerId = null;
      this.host.onError(err instanceof Error ? err.message : 'Could not play voice sample');
    } finally {
      this.loadingSampleId = null;
      this.host.onChange();
    }
  }

  public playMentionOccurrence(occ: TranscriptEntity): void {
    const startMs = Date.parse(occ.started_at_utc);
    if (!Number.isFinite(startMs)) return;
    const jumpMs = Math.max(0, startMs - 3_000);
    const dateStr = formatDateISO(jumpMs, this.host.getTimezone());
    const params = new URLSearchParams({
      station: occ.station_id,
      date: dateStr,
      at: new Date(jumpMs).toISOString(),
    });
    if (this.playingSpeakerId) {
      this.playingSpeakerId = null;
      this.host.onChange();
    }
    playerController.unlockAudio();
    void playerController.openFromRouteSearch(params.toString());
  }

  public listenUrlForSegment(seg: TranscriptSegment): string {
    const startMs = Date.parse(seg.started_at_utc);
    const dateStr = formatDateISO(startMs, this.host.getTimezone());
    const params = new URLSearchParams({
      station: seg.station_id,
      date: dateStr,
      at: new Date(Math.max(0, startMs - 300)).toISOString(),
    });
    return `/listen?${params.toString()}`;
  }

  public listenUrlForMention(occ: TranscriptEntity): string {
    const startMs = Date.parse(occ.started_at_utc);
    const jumpMs = Math.max(0, startMs - 3_000);
    const dateStr = formatDateISO(jumpMs, this.host.getTimezone());
    const params = new URLSearchParams({
      station: occ.station_id,
      date: dateStr,
      at: new Date(jumpMs).toISOString(),
    });
    return `/listen?${params.toString()}`;
  }

  private async playSegmentInternal(sample: TranscriptSegment): Promise<void> {
    const startMs = Date.parse(sample.started_at_utc);
    const dateStr = formatDateISO(startMs, this.host.getTimezone());
    const params = new URLSearchParams({
      station: sample.station_id,
      date: dateStr,
      at: new Date(Math.max(0, startMs - 300)).toISOString(),
    });
    await playerController.openFromRouteSearch(params.toString());
  }
}

export function renderSampleControls(
  audio: SpeakerAudioController,
  speakerId: string,
  label: string,
): TemplateResult {
  const isPlaying = audio.isPlaying(speakerId);
  const isLoading = audio.isLoading(speakerId);
  const { index, total } = audio.activeSampleFor(speakerId);
  return html`
    <div class="group">
      <button
        type="button"
        class=${`btn sm ${isPlaying ? 'primary' : ''}`}
        ?disabled=${isLoading || !speakerId}
        title=${isPlaying ? `Pause ${label}` : `Listen to voice sample of ${label}`}
        @click=${() => void audio.toggleSpeakerSample(speakerId, 0)}
      >
        ${isPlaying ? iconPause : iconPlay}
        ${isLoading ? 'Loading…' : isPlaying ? 'Pause' : 'Listen'}
      </button>
      ${
        total > 1
          ? html`
              <button
                type="button"
                class="btn sm"
                ?disabled=${isLoading}
                title="Play another voice sample"
                @click=${() => void audio.toggleSpeakerSample(speakerId, 1)}
              >
                Next (${index + 1}/${total})
              </button>
            `
          : null
      }
    </div>
  `;
}
