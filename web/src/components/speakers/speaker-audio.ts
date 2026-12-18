import { html, type TemplateResult } from 'lit-html';
import type { SpeakerDetail, TranscriptEntity, TranscriptSegment } from '../../api';
import { iconPause, iconPlay } from '../../icons';
import { buildListenPath, InlineDvrPlayer, type ListenTarget } from '../../lib/inline-audio';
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
  private readonly dvr: InlineDvrPlayer;
  private sampleIndexBySpeaker = new Map<string, number>();

  constructor(host: SpeakerAudioHost) {
    this.host = host;
    this.dvr = new InlineDvrPlayer({
      onChange: () => this.host.onChange(),
      onError: (msg) => this.host.onError(msg),
    });
  }

  public connect(signal: AbortSignal): void {
    this.dvr.connect(signal);
  }

  public isPlaying(speakerId: string): boolean {
    return this.dvr.isPlaying(speakerId);
  }

  public isLoading(speakerId: string): boolean {
    return this.dvr.isLoading(speakerId);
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
    if (stepDelta === 0 && this.dvr.pauseIfPlaying(speakerId)) {
      return;
    }

    await this.dvr.play(
      speakerId,
      async () => {
        const detail = await this.host.ensureSpeakerDetail(speakerId);
        const samples = detail ? pickOrderedSamples(detail.recent_segments) : [];
        if (samples.length === 0) {
          this.host.onError('No audio segment available for this speaker.');
          return null;
        }
        const cur = this.sampleIndexBySpeaker.get(speakerId) ?? 0;
        const nextIdx = (cur + stepDelta + samples.length) % samples.length;
        this.sampleIndexBySpeaker.set(speakerId, nextIdx);
        return this.targetForSegment(samples[nextIdx]);
      },
      'Could not play voice sample',
    );
  }

  public async playSpecificSegment(speakerId: string, seg: TranscriptSegment): Promise<void> {
    const samples = this.orderedSamplesFor(speakerId);
    const idx = samples.findIndex((s) => s.id === seg.id);
    if (idx >= 0) this.sampleIndexBySpeaker.set(speakerId, idx);
    await this.dvr.play(speakerId, () => this.targetForSegment(seg), 'Could not play voice sample');
  }

  public playMentionOccurrence(occ: TranscriptEntity): void {
    const target = this.targetForMention(occ);
    if (!target) return;
    this.dvr.playDetached(target);
  }

  public listenUrlForSegment(seg: TranscriptSegment): string {
    return buildListenPath(this.targetForSegment(seg));
  }

  public listenUrlForMention(occ: TranscriptEntity): string {
    const startMs = Date.parse(occ.started_at_utc);
    return buildListenPath({
      stationId: occ.station_id,
      timestampMs: startMs,
      timezone: this.host.getTimezone(),
      leadInMs: 3_000,
    });
  }

  private targetForSegment(seg: TranscriptSegment): ListenTarget {
    return {
      stationId: seg.station_id,
      timestampMs: Date.parse(seg.started_at_utc),
      timezone: this.host.getTimezone(),
      leadInMs: 300,
    };
  }

  private targetForMention(occ: TranscriptEntity): ListenTarget | null {
    const startMs = Date.parse(occ.started_at_utc);
    if (!Number.isFinite(startMs)) return null;
    return {
      stationId: occ.station_id,
      timestampMs: startMs,
      timezone: this.host.getTimezone(),
      leadInMs: 3_000,
    };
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
