import { html, render, type TemplateResult } from 'lit-html';
import {
  type ConsolidateClusterPreview,
  type ConsolidateSpeakersResponse,
  consolidateSpeakers,
} from '../../api';
import { iconClose, iconSparkles } from '../../icons';
import { formatHumanDuration } from '../../lib/format';
import { isAbortError } from '../../lib/http';
import { queryCache, queryKeys } from '../../lib/query';
import type { SpeakerModalContext, SpeakerModalSession } from './speaker-modals';

const MERGE_PRESETS = [
  { value: 0.85, label: '85% Strict' },
  { value: 0.78, label: '78% Recommended' },
  { value: 0.72, label: '72% Balanced' },
  { value: 0.68, label: '68% Aggressive' },
] as const;

const PRUNE_PRESETS = [
  { value: 5, label: '< 5s' },
  { value: 10, label: '< 10s' },
  { value: 15, label: '< 15s' },
  { value: 30, label: '< 30s' },
] as const;

/**
 * Interactive dry-run preview and batch execution workflow for auto-merging
 * duplicate voiceprints and optionally pruning tiny unmatched one-off profiles.
 */
export class SpeakerConsolidateModal implements SpeakerModalSession {
  private readonly ctx: SpeakerModalContext;
  private readonly vectorReady: boolean;

  private mergeDuplicates = true;
  private minSimilarity = 0.78;
  private pruneTiny = false;
  private pruneBelowSpeechSec = 10;

  private preview: ConsolidateSpeakersResponse | null = null;
  private loadingPreview = true;
  private applying = false;
  private modalErr = '';
  private disposed = false;
  private previewAC: AbortController | null = null;

  constructor(ctx: SpeakerModalContext, vectorReady = true) {
    this.ctx = ctx;
    this.vectorReady = vectorReady;
    if (!vectorReady) {
      this.mergeDuplicates = false;
      this.pruneTiny = true;
    }
  }

  public start(): void {
    this.render();
    this.ctx.showDialog();
    void this.loadPreview();
  }

  public cleanup(): void {
    this.disposed = true;
    this.previewAC?.abort();
    this.previewAC = null;
  }

  private buildRequest(dryRun: boolean) {
    return {
      min_similarity: this.minSimilarity,
      merge_duplicates: this.vectorReady && this.mergeDuplicates,
      prune_below_speech_sec: this.pruneTiny ? this.pruneBelowSpeechSec : 0,
      dry_run: dryRun,
      max_preview_clusters: 20,
    };
  }

  private async loadPreview(): Promise<void> {
    this.previewAC?.abort();
    const ac = new AbortController();
    this.previewAC = ac;

    this.loadingPreview = true;
    this.modalErr = '';
    this.render();

    const hostSignal = this.ctx.host.getSignal();
    const signal = AbortSignal.any([hostSignal, ac.signal]);

    try {
      const res = await consolidateSpeakers(this.buildRequest(true), signal);
      if (this.disposed || ac.signal.aborted) return;
      this.preview = res;
    } catch (err) {
      if (this.disposed || ac.signal.aborted || isAbortError(err)) return;
      this.modalErr = err instanceof Error ? err.message : 'Failed to preview speaker cleanup';
    } finally {
      if (!this.disposed && !ac.signal.aborted) {
        this.loadingPreview = false;
        this.render();
      }
    }
  }

  private async applyConsolidation(): Promise<void> {
    if (this.applying || this.loadingPreview) return;
    this.applying = true;
    this.modalErr = '';
    this.render();

    try {
      const res = await consolidateSpeakers(this.buildRequest(false), this.ctx.host.getSignal());
      if (this.disposed) return;

      queryCache.invalidate(queryKeys.speakers);
      this.ctx.host.onSelectionCleared();

      const parts: string[] = [];
      if (res.speakers_merged > 0) {
        parts.push(
          `merged ${res.speakers_merged.toLocaleString()} duplicate${res.speakers_merged === 1 ? '' : 's'} into ${res.clusters_merged.toLocaleString()} profile${res.clusters_merged === 1 ? '' : 's'}`,
        );
      }
      if (res.speakers_pruned > 0) {
        parts.push(
          `pruned ${res.speakers_pruned.toLocaleString()} tiny profile${res.speakers_pruned === 1 ? '' : 's'}`,
        );
      }
      const detail = parts.length > 0 ? parts.join(' and ') : 'no changes needed';
      this.ctx.host.onInfo(
        `Consolidated speakers: ${detail} (${res.total_speakers_after.toLocaleString()} remaining).`,
      );
      this.ctx.close();
      await this.ctx.host.onReload();
    } catch (err) {
      if (this.disposed) return;
      this.modalErr = err instanceof Error ? err.message : 'Consolidation failed';
      this.applying = false;
      this.render();
    }
  }

  private renderClusterRow(c: ConsolidateClusterPreview): TemplateResult {
    const simRange =
      c.min_similarity === c.max_similarity
        ? `${Math.round(c.max_similarity * 100)}%`
        : `${Math.round(c.min_similarity * 100)}–${Math.round(c.max_similarity * 100)}%`;
    const sampleList = c.sample_merged_labels?.join(', ') ?? '';
    const extraCount = Math.max(0, c.merged_count - (c.sample_merged_labels?.length ?? 0));

    return html`
      <div class="spk-cons-cluster">
        <div class="spk-similar-row">
          <div class="spk-cons-cluster-title">
            <strong>${c.target.label}</strong>
            ${c.target.display_name ? html`<span class="badge blue">Named</span>` : null}
          </div>
          <div class="spk-cons-cluster-badges">
            <span class="badge green">+${c.merged_count.toLocaleString()} merged</span>
            <span class="badge">${simRange}</span>
          </div>
        </div>
        <div class="meta">
          ${formatHumanDuration(Math.round(c.target.total_speech_sec))} current +
          ${formatHumanDuration(Math.round(c.merged_speech_sec))} absorbed
        </div>
        ${
          sampleList
            ? html`<div class="meta spk-cons-samples">
                Merging: ${sampleList}${extraCount > 0 ? `, +${extraCount.toLocaleString()} more` : ''}
              </div>`
            : null
        }
      </div>
    `;
  }

  private applyButtonLabel(): string {
    if (this.applying) return 'Consolidating…';
    if (!this.preview) return 'Apply cleanup';
    const merged = this.preview.speakers_merged;
    const pruned = this.preview.speakers_pruned;
    if (merged > 0 && pruned > 0) {
      return `Merge ${merged.toLocaleString()} & prune ${pruned.toLocaleString()}`;
    }
    if (merged > 0) {
      return `Merge ${merged.toLocaleString()} duplicate${merged === 1 ? '' : 's'}`;
    }
    if (pruned > 0) {
      return `Prune ${pruned.toLocaleString()} profile${pruned === 1 ? '' : 's'}`;
    }
    return 'Nothing to clean up';
  }

  public render(): void {
    if (this.disposed) return;

    const p = this.preview;
    const removedCount = p ? p.speakers_merged + p.speakers_pruned : 0;
    const reductionPct =
      p && p.total_speakers_before > 0
        ? Math.round((removedCount / p.total_speakers_before) * 100)
        : 0;
    const canApply =
      !this.loadingPreview &&
      !this.applying &&
      removedCount > 0 &&
      (this.mergeDuplicates || this.pruneTiny);

    render(
      html`
        <div class="spk-modal-head">
          <h3>${iconSparkles} Auto-consolidate speakers</h3>
          <button
            type="button"
            class="spk-icon-btn"
            aria-label="Close"
            ?disabled=${this.applying}
            @click=${() => this.ctx.close()}
          >
            ${iconClose}
          </button>
        </div>
        <p class="meta">
          Batch-merge duplicate voiceprints across your entire speaker catalog in one atomic pass.
          Named speakers are never merged with each other and never pruned.
        </p>

        <div class="spk-cons-options">
          <div class="spk-cons-option">
            <label class="spk-cons-toggle">
              <input
                type="checkbox"
                class="spk-check"
                .checked=${this.vectorReady && this.mergeDuplicates}
                ?disabled=${!this.vectorReady || this.applying}
                @change=${(e: Event) => {
                  this.mergeDuplicates = (e.target as HTMLInputElement).checked;
                  void this.loadPreview();
                }}
              />
              <span>
                <strong>Auto-merge similar voiceprints</strong>
                <span class="meta">
                  Unnamed duplicates fold into the named or highest-airtime matching profile with
                  anchor-guarded clustering to prevent drift.
                </span>
              </span>
            </label>
            ${
              this.vectorReady && this.mergeDuplicates
                ? html`
                    <div class="preset-group" role="group" aria-label="Consolidation similarity threshold">
                      ${MERGE_PRESETS.map(
                        (opt) => html`
                          <button
                            type="button"
                            class=${`preset-btn ${this.minSimilarity === opt.value ? 'active' : ''}`}
                            ?disabled=${this.applying}
                            @click=${() => {
                              if (this.minSimilarity === opt.value) return;
                              this.minSimilarity = opt.value;
                              void this.loadPreview();
                            }}
                          >
                            ${opt.label}
                          </button>
                        `,
                      )}
                    </div>
                  `
                : null
            }
          </div>

          <div class="spk-cons-option">
            <label class="spk-cons-toggle">
              <input
                type="checkbox"
                class="spk-check"
                .checked=${this.pruneTiny}
                ?disabled=${this.applying}
                @change=${(e: Event) => {
                  this.pruneTiny = (e.target as HTMLInputElement).checked;
                  void this.loadPreview();
                }}
              />
              <span>
                <strong>Prune unmatched tiny one-off profiles</strong>
                <span class="meta">
                  After merging, delete leftover unnamed single-chunk profiles below the speech
                  cutoff (e.g. brief ads or callers). Transcript text is kept.
                </span>
              </span>
            </label>
            ${
              this.pruneTiny
                ? html`
                    <div class="preset-group" role="group" aria-label="Prune speech duration cutoff">
                      ${PRUNE_PRESETS.map(
                        (opt) => html`
                          <button
                            type="button"
                            class=${`preset-btn ${this.pruneBelowSpeechSec === opt.value ? 'active' : ''}`}
                            ?disabled=${this.applying}
                            @click=${() => {
                              if (this.pruneBelowSpeechSec === opt.value) return;
                              this.pruneBelowSpeechSec = opt.value;
                              void this.loadPreview();
                            }}
                          >
                            ${opt.label}
                          </button>
                        `,
                      )}
                    </div>
                  `
                : null
            }
          </div>
        </div>

        ${this.modalErr ? html`<div class="err" role="alert">${this.modalErr}</div>` : null}

        ${
          this.loadingPreview
            ? html`<div class="spk-cons-summary"><span class="meta">Analyzing all speaker voiceprints…</span></div>`
            : p
              ? html`
                  <div class="spk-cons-summary" role="status" aria-live="polite">
                    <div class="spk-cons-stats-grid">
                      <div class="spk-cons-stat">
                        <span class="spk-detail-label">Current speakers</span>
                        <strong>${p.total_speakers_before.toLocaleString()}</strong>
                      </div>
                      <div class="spk-cons-stat">
                        <span class="spk-detail-label">After cleanup</span>
                        <strong>${p.total_speakers_after.toLocaleString()}</strong>
                      </div>
                      <div class="spk-cons-stat">
                        <span class="spk-detail-label">Reduction</span>
                        <strong>
                          ${
                            removedCount > 0
                              ? `-${removedCount.toLocaleString()} (${reductionPct}%)`
                              : '0 (0%)'
                          }
                        </strong>
                      </div>
                    </div>
                    <div class="spk-cons-breakdown meta">
                      <span>${p.clusters_merged.toLocaleString()} target cluster${p.clusters_merged === 1 ? '' : 's'}</span>
                      <span>·</span>
                      <span>${p.speakers_merged.toLocaleString()} merged</span>
                      ${
                        this.pruneTiny
                          ? html`<span>·</span><span>${p.speakers_pruned.toLocaleString()} pruned</span>`
                          : null
                      }
                    </div>
                  </div>

                  ${
                    p.preview_clusters.length > 0
                      ? html`
                          <div class="spk-similar-list">
                            <span class="spk-similar-lbl">
                              Largest merge clusters (showing ${p.preview_clusters.length} of
                              ${p.clusters_merged.toLocaleString()})
                            </span>
                            ${p.preview_clusters.map((c) => this.renderClusterRow(c))}
                          </div>
                        `
                      : removedCount === 0
                        ? html`
                            <div class="empty-state">
                              No speakers match these cleanup criteria. Try a lower similarity
                              threshold or enable pruning for tiny one-off profiles.
                            </div>
                          `
                        : null
                  }
                `
              : null
        }

        <div class="spk-modal-actions">
          <button
            type="button"
            class="btn sm"
            ?disabled=${this.applying}
            @click=${() => this.ctx.close()}
          >
            Cancel
          </button>
          <button
            type="button"
            class="btn sm primary"
            ?disabled=${!canApply}
            @click=${() => void this.applyConsolidation()}
          >
            ${iconSparkles} ${this.applyButtonLabel()}
          </button>
        </div>
      `,
      this.ctx.modalEl,
    );
  }
}
