import { html, render, type TemplateResult } from 'lit-html';
import {
  fetchSpeakerDuplicates,
  mergeSpeaker,
  type Speaker,
  type SpeakerDuplicatePair,
} from '../../api';
import { iconClose, iconSparkles } from '../../icons';
import { formatHumanDuration } from '../../lib/format';
import { queryCache, queryKeys } from '../../lib/query';
import { playerController } from '../../player-controller';
import { renderSampleControls } from './speaker-audio';
import type { SpeakerModalContext, SpeakerModalSession } from './speaker-modals';

const SIMILARITY_THRESHOLDS = [0.65, 0.75, 0.85] as const;

function duplicatePairKey(p: SpeakerDuplicatePair): string {
  return `${p.speaker_a.id}:${p.speaker_b.id}`;
}

/**
 * Interactive workflow for scanning and resolving possible duplicate speaker
 * voiceprint pairs with adjustable similarity thresholds and inline audio review.
 */
export class SpeakerDuplicatesModal implements SpeakerModalSession {
  private readonly ctx: SpeakerModalContext;
  private minSimilarity = 0.65;
  private pairs: SpeakerDuplicatePair[] = [];
  private skippedKeys = new Set<string>();
  private loading = true;
  private busyKey = '';
  private modalErr = '';
  private changed = false;
  private disposed = false;

  constructor(ctx: SpeakerModalContext) {
    this.ctx = ctx;
  }

  public start(): void {
    this.render();
    this.ctx.showDialog();
    void this.loadPairs();
  }

  public cleanup(opts?: { disposing?: boolean }): void {
    this.disposed = true;
    if (this.changed && !opts?.disposing) {
      void this.ctx.host.onReload();
    }
  }

  private preloadPairDetails(): void {
    const preloadIds = new Set<string>();
    for (const p of this.pairs.slice(0, 6)) {
      preloadIds.add(p.speaker_a.id);
      preloadIds.add(p.speaker_b.id);
    }
    void Promise.all([...preloadIds].map((id) => this.ctx.host.ensureSpeakerDetail(id))).then(() =>
      this.ctx.rerender(),
    );
  }

  private async loadPairs(): Promise<void> {
    this.loading = true;
    this.modalErr = '';
    this.render();
    try {
      const dupParams = { min_similarity: this.minSimilarity, limit: 25 };
      const res = await queryCache.fetch(
        queryKeys.speakerDuplicates(dupParams),
        (s) => fetchSpeakerDuplicates(dupParams, s),
        { signal: this.ctx.host.getSignal(), staleTimeMs: 30_000 },
      );
      if (this.disposed) return;
      this.pairs = res.pairs || [];
      this.ctx.host.onDuplicateCountChange(this.pairs.length);
      this.preloadPairDetails();
    } catch (err) {
      if (this.disposed) return;
      this.modalErr = err instanceof Error ? err.message : 'Failed to load duplicate speakers';
    } finally {
      if (!this.disposed) {
        this.loading = false;
        this.ctx.rerender();
      }
    }
  }

  private async mergePair(
    p: SpeakerDuplicatePair,
    source: Speaker,
    target: Speaker,
  ): Promise<void> {
    this.busyKey = duplicatePairKey(p);
    this.modalErr = '';
    this.render();
    try {
      await mergeSpeaker(source.id, target.id);
      playerController.syncSpeakerMerge(source.id, target.id, target.label);
      queryCache.invalidate(queryKeys.speakers);
      this.ctx.host.onSpeakersRemoved([source.id]);
      this.pairs = this.pairs.filter(
        (item) => item.speaker_a.id !== source.id && item.speaker_b.id !== source.id,
      );
      this.ctx.host.onDuplicateCountChange(this.pairs.length);
      this.changed = true;
      this.ctx.host.onInfo(`Merged ${source.label} into ${target.label}.`);
      this.preloadPairDetails();
    } catch (err) {
      if (this.disposed) return;
      this.modalErr = err instanceof Error ? err.message : 'Merge failed';
    } finally {
      if (!this.disposed) {
        this.busyKey = '';
        this.ctx.rerender();
      }
    }
  }

  private renderPairCard(p: SpeakerDuplicatePair): TemplateResult {
    const key = duplicatePairKey(p);
    const isBusy = this.busyKey === key;
    const quoteA = this.ctx.audio.sampleQuoteFor(p.speaker_a.id);
    const quoteB = this.ctx.audio.sampleQuoteFor(p.speaker_b.id);
    const preferA =
      Boolean(p.speaker_a.display_name) ||
      (!p.speaker_b.display_name && p.speaker_a.total_speech_sec >= p.speaker_b.total_speech_sec);

    return html`
      <div class="spk-similar-card">
        <div class="spk-similar-row">
          <span class="badge blue">${Math.round(p.similarity * 100)}% match</span>
          <button
            type="button"
            class="btn sm"
            ?disabled=${isBusy}
            @click=${() => {
              this.skippedKeys.add(key);
              this.render();
            }}
          >
            Skip
          </button>
        </div>
        <div class="spk-dup-pair">
          <div class="spk-dup-side">
            <strong>${p.speaker_a.label}</strong>
            <span class="meta">
              ${formatHumanDuration(Math.round(p.speaker_a.total_speech_sec))} ·
              ${p.speaker_a.chunk_count || p.speaker_a.sample_count} chunks
            </span>
            ${quoteA ? html`<span class="spk-sample-quote">“${quoteA}”</span>` : null}
            ${renderSampleControls(this.ctx.audio, p.speaker_a.id, p.speaker_a.label)}
          </div>
          <div class="spk-dup-side">
            <strong>${p.speaker_b.label}</strong>
            <span class="meta">
              ${formatHumanDuration(Math.round(p.speaker_b.total_speech_sec))} ·
              ${p.speaker_b.chunk_count || p.speaker_b.sample_count} chunks
            </span>
            ${quoteB ? html`<span class="spk-sample-quote">“${quoteB}”</span>` : null}
            ${renderSampleControls(this.ctx.audio, p.speaker_b.id, p.speaker_b.label)}
          </div>
        </div>
        <div class="spk-merge-dir-row">
          <button
            type="button"
            class=${`btn sm ${preferA ? 'primary' : ''}`}
            ?disabled=${isBusy}
            @click=${() => void this.mergePair(p, p.speaker_b, p.speaker_a)}
          >
            Keep ${p.speaker_a.label}
          </button>
          <button
            type="button"
            class=${`btn sm ${!preferA ? 'primary' : ''}`}
            ?disabled=${isBusy}
            @click=${() => void this.mergePair(p, p.speaker_a, p.speaker_b)}
          >
            Keep ${p.speaker_b.label}
          </button>
        </div>
      </div>
    `;
  }

  public render(): void {
    if (this.disposed) return;
    const visible = this.pairs.filter((p) => !this.skippedKeys.has(duplicatePairKey(p)));

    render(
      html`
        <div class="spk-modal-head">
          <h3>Review possible duplicates</h3>
          <button type="button" class="spk-icon-btn" aria-label="Close" @click=${() => this.ctx.close()}>
            ${iconClose}
          </button>
        </div>
        <p class="meta">
          Speaker pairs with similar voiceprints. Listen to both voices and keep one profile, or
          skip pairs that are distinct people.
        </p>

        <div class="spk-dup-toolbar">
          <div class="preset-group" role="group" aria-label="Minimum voice similarity">
            ${SIMILARITY_THRESHOLDS.map(
              (thr) => html`
                <button
                  type="button"
                  class=${`preset-btn ${this.minSimilarity === thr ? 'active' : ''}`}
                  @click=${() => {
                    this.minSimilarity = thr;
                    this.skippedKeys = new Set();
                    void this.loadPairs();
                  }}
                >
                  ${Math.round(thr * 100)}%+
                </button>
              `,
            )}
          </div>
          <div class="spk-dup-toolbar-right">
            <span class="meta">${visible.length} pair${visible.length === 1 ? '' : 's'}</span>
            <button
              type="button"
              class="btn sm"
              @click=${() => this.ctx.openConsolidate()}
            >
              ${iconSparkles} Auto-consolidate…
            </button>
          </div>
        </div>

        ${this.modalErr ? html`<div class="err" role="alert">${this.modalErr}</div>` : null}

        ${
          this.loading
            ? html`<p class="meta">Scanning voiceprints…</p>`
            : visible.length === 0
              ? html`<div class="empty-state">No duplicate pairs above ${Math.round(this.minSimilarity * 100)}% similarity.</div>`
              : html`
                  <div class="spk-similar-list">
                    ${visible.map((p) => this.renderPairCard(p))}
                  </div>
                `
        }

        <div class="spk-modal-actions">
          <button type="button" class="btn sm primary" @click=${() => this.ctx.close()}>
            Done
          </button>
        </div>
      `,
      this.ctx.modalEl,
    );
  }
}
