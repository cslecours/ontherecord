import { html, render, type TemplateResult } from 'lit-html';
import {
  fetchSpeakers,
  mergeSpeaker,
  type Speaker,
  type SpeakerDetail,
} from '../../api';
import { iconClose } from '../../icons';
import { formatHumanDuration } from '../../lib/format';
import { queryCache, queryKeys } from '../../lib/query';
import { playerController } from '../../player-controller';
import { renderSampleControls } from './speaker-audio';
import type { SpeakerModalContext, SpeakerModalSession } from './speaker-modals';

function preferKeepMainSpeaker(main: Speaker, other: Speaker): boolean {
  return Boolean(main.display_name) || !other.display_name;
}

/**
 * Interactive workflow for merging a speaker with either a closest voice match
 * or a manually searched speaker from the catalog.
 */
export class SpeakerMergeModal implements SpeakerModalSession {
  private readonly ctx: SpeakerModalContext;
  private readonly sp: Speaker;
  private detail: SpeakerDetail | null;
  private modalErr = '';
  private selectedOther: Speaker | null;
  private keepMainForManual: boolean;
  private pickerQuery = '';
  private pickerResults: Speaker[] = [];
  private pickerLoading = false;
  private pickerTimer: number | null = null;
  private mergeBusy = false;
  private disposed = false;

  constructor(ctx: SpeakerModalContext, sp: Speaker, preselectedOther?: Speaker) {
    this.ctx = ctx;
    this.sp = sp;
    this.detail = ctx.host.getCachedDetail(sp.id) ?? null;
    this.selectedOther = preselectedOther ?? null;
    this.keepMainForManual = this.selectedOther
      ? preferKeepMainSpeaker(sp, this.selectedOther)
      : true;
  }

  public async start(): Promise<void> {
    if (!this.detail) {
      render(
        html`<h3>Merge ${this.sp.label}</h3><p class="meta">Loading similar voices…</p>`,
        this.ctx.modalEl,
      );
      this.ctx.showDialog();
      this.detail = await this.ctx.host.ensureSpeakerDetail(this.sp.id);
      if (this.disposed) return;
    } else {
      this.ctx.showDialog();
    }

    this.render();
    void this.searchCandidates('');

    if (this.selectedOther && !this.ctx.host.getCachedDetail(this.selectedOther.id)) {
      void this.ctx.host.ensureSpeakerDetail(this.selectedOther.id).then(() => {
        this.ctx.rerender();
      });
    }
    if (this.detail && this.detail.similar.length > 0) {
      void Promise.all(
        this.detail.similar.map((s) => this.ctx.host.ensureSpeakerDetail(s.speaker.id)),
      ).then(() => this.ctx.rerender());
    }
  }

  public cleanup(): void {
    this.disposed = true;
    if (this.pickerTimer != null) {
      window.clearTimeout(this.pickerTimer);
      this.pickerTimer = null;
    }
  }

  private async searchCandidates(q: string): Promise<void> {
    this.pickerLoading = true;
    this.render();
    try {
      const searchParams = {
        q: q.trim() || undefined,
        sort: (q.trim() ? 'name' : 'speech') as 'name' | 'speech',
        limit: 20,
      };
      const res = await queryCache.fetch(
        queryKeys.speakersList(searchParams),
        (s) => fetchSpeakers(searchParams, s),
        { signal: this.ctx.host.getSignal(), staleTimeMs: 15_000 },
      );
      if (this.disposed) return;
      this.pickerResults = (res.speakers || []).filter((o) => o.id !== this.sp.id);
    } catch {
      if (this.disposed) return;
      this.pickerResults = [];
    } finally {
      if (!this.disposed) {
        this.pickerLoading = false;
        this.ctx.rerender();
      }
    }
  }

  private async doMerge(sourceId: string, targetId: string, keptLabel: string): Promise<void> {
    if (!sourceId || !targetId || sourceId === targetId || this.mergeBusy) return;
    this.mergeBusy = true;
    this.modalErr = '';
    this.render();
    try {
      await mergeSpeaker(sourceId, targetId);
      playerController.syncSpeakerMerge(sourceId, targetId, keptLabel);
      queryCache.invalidate(queryKeys.speakers);
      this.ctx.host.onSpeakersRemoved([sourceId]);
      this.ctx.close();
      this.ctx.host.onInfo(`Merged into ${keptLabel}.`);
      await this.ctx.host.onReload();
    } catch (err) {
      if (this.disposed) return;
      this.modalErr = err instanceof Error ? err.message : 'Merge failed';
      this.mergeBusy = false;
      this.render();
    }
  }

  private handlePickerInput(e: Event): void {
    this.pickerQuery = (e.target as HTMLInputElement).value;
    if (this.pickerTimer != null) window.clearTimeout(this.pickerTimer);
    this.pickerTimer = window.setTimeout(() => {
      this.pickerTimer = null;
      void this.searchCandidates(this.pickerQuery);
    }, 200);
  }

  private handleSubmitManual(e: Event): void {
    e.preventDefault();
    if (!this.selectedOther) return;
    if (this.keepMainForManual) {
      void this.doMerge(this.selectedOther.id, this.sp.id, this.sp.label);
    } else {
      void this.doMerge(this.sp.id, this.selectedOther.id, this.selectedOther.label);
    }
  }

  private selectManualCandidate(cand: Speaker): void {
    this.selectedOther = cand;
    this.keepMainForManual = preferKeepMainSpeaker(this.sp, cand);
    this.render();
    if (!this.ctx.host.getCachedDetail(cand.id)) {
      void this.ctx.host.ensureSpeakerDetail(cand.id).then(() => {
        this.ctx.rerender();
      });
    }
  }

  private renderSimilarList(): TemplateResult | null {
    if (!this.detail || this.detail.similar.length === 0) return null;
    const sp = this.sp;
    return html`
      <div class="spk-similar-list">
        <span class="spk-similar-lbl">Closest voice matches</span>
        ${this.detail.similar.map((sim) => {
          const candQuote = this.ctx.audio.sampleQuoteFor(sim.speaker.id);
          const preferKeepMain = preferKeepMainSpeaker(sp, sim.speaker);
          return html`
            <div class="spk-similar-card">
              <div class="spk-similar-row">
                <div class="spk-similar-meta">
                  <strong>${sim.speaker.label}</strong>
                  <span class="meta">
                    ${Math.round(sim.similarity * 100)}% voice similarity ·
                    ${formatHumanDuration(Math.round(sim.speaker.total_speech_sec))} airtime
                  </span>
                </div>
                ${renderSampleControls(this.ctx.audio, sim.speaker.id, sim.speaker.label)}
              </div>
              ${
                candQuote
                  ? html`<div class="spk-sample-quote"><strong>Listen for:</strong> “${candQuote}”</div>`
                  : html`<div class="spk-sample-quote">Loading sample text…</div>`
              }
              <div class="spk-merge-dir-row">
                <button
                  type="button"
                  class=${`btn sm ${preferKeepMain ? 'primary' : ''}`}
                  ?disabled=${this.mergeBusy}
                  @click=${() => void this.doMerge(sim.speaker.id, sp.id, sp.label)}
                  title=${`Absorb ${sim.speaker.label} into ${sp.label}`}
                >
                  Keep ${sp.label}
                </button>
                <button
                  type="button"
                  class=${`btn sm ${!preferKeepMain ? 'primary' : ''}`}
                  ?disabled=${this.mergeBusy}
                  @click=${() => void this.doMerge(sp.id, sim.speaker.id, sim.speaker.label)}
                  title=${`Absorb ${sp.label} into ${sim.speaker.label}`}
                >
                  Keep ${sim.speaker.label}
                </button>
              </div>
            </div>
          `;
        })}
      </div>
    `;
  }

  private renderSelectedPreview(): TemplateResult | null {
    const selectedOther = this.selectedOther;
    if (!selectedOther) return null;
    const sp = this.sp;
    const selectedQuote = this.ctx.audio.sampleQuoteFor(selectedOther.id);
    const absorbedNotes = this.keepMainForManual ? selectedOther.notes : sp.notes;
    const chunkCount = selectedOther.chunk_count || selectedOther.sample_count;

    return html`
      <div class="spk-similar-card" style="margin-top:var(--space-2);">
        <div class="spk-similar-row">
          <div class="spk-similar-meta">
            <strong>${selectedOther.label}</strong>
            <span class="meta">
              ${formatHumanDuration(Math.round(selectedOther.total_speech_sec))} airtime ·
              ${chunkCount} chunk${chunkCount === 1 ? '' : 's'}
            </span>
          </div>
          ${renderSampleControls(this.ctx.audio, selectedOther.id, selectedOther.label)}
        </div>
        <div class="spk-sample-quote">
          ${
            selectedQuote
              ? html`<strong>Listen for:</strong> “${selectedQuote}”`
              : 'Loading sample text…'
          }
        </div>
        ${
          absorbedNotes
            ? html`<div class="meta">Notes from the absorbed speaker will be preserved.</div>`
            : null
        }
        <div class="spk-dir-picker" role="group" aria-label="Choose speaker to keep">
          <button
            type="button"
            class=${`preset-btn ${this.keepMainForManual ? 'active' : ''}`}
            @click=${() => {
              this.keepMainForManual = true;
              this.render();
            }}
          >
            Keep ${sp.label}
          </button>
          <button
            type="button"
            class=${`preset-btn ${!this.keepMainForManual ? 'active' : ''}`}
            @click=${() => {
              this.keepMainForManual = false;
              this.render();
            }}
          >
            Keep ${selectedOther.label}
          </button>
        </div>
      </div>
    `;
  }

  public render(): void {
    if (this.disposed) return;
    const sp = this.sp;
    const mainQuote = this.ctx.audio.sampleQuoteFor(sp.id);
    const mainChunkCount = sp.chunk_count || sp.sample_count;

    render(
      html`
        <div class="spk-modal-head">
          <h3>Merge speakers</h3>
          <button type="button" class="spk-icon-btn" aria-label="Close" @click=${() => this.ctx.close()}>
            ${iconClose}
          </button>
        </div>
        <p class="meta">
          Compare voices and choose <strong>which speaker profile to keep</strong>. Segments,
          voiceprints, and notes from the absorbed profile are preserved in the kept profile.
        </p>

        <div class="spk-main-sample">
          <div class="spk-main-sample-info">
            <span class="spk-similar-lbl">Selected speaker</span>
            <strong>${sp.label}</strong>
            <span class="meta">
              ${formatHumanDuration(Math.round(sp.total_speech_sec))} airtime ·
              ${mainChunkCount} chunk${mainChunkCount === 1 ? '' : 's'}
            </span>
            ${sp.notes ? html`<span class="meta">Notes: ${sp.notes}</span>` : null}
            ${
              mainQuote
                ? html`<span class="spk-sample-quote"><strong>Listen for:</strong> “${mainQuote}”</span>`
                : html`<span class="spk-sample-quote">No transcript sample available</span>`
            }
          </div>
          ${renderSampleControls(this.ctx.audio, sp.id, sp.label)}
        </div>

        ${this.renderSimilarList()}

        <form @submit=${(e: Event) => this.handleSubmitManual(e)}>
          <div class="spk-field">
            <label for="merge-search">Or search any speaker in the catalog</label>
            <input
              id="merge-search"
              type="search"
              placeholder="Search by name or Speaker #…"
              .value=${this.pickerQuery}
              @input=${(e: Event) => this.handlePickerInput(e)}
              autocomplete="off"
            />
            <div class="spk-picker-results" role="listbox" aria-label="Speaker search results">
              ${
                this.pickerLoading
                  ? html`<span class="meta" style="padding:var(--space-1);">Searching…</span>`
                  : this.pickerResults.length === 0
                    ? html`<span class="meta" style="padding:var(--space-1);">No matching speakers.</span>`
                    : this.pickerResults.map(
                        (cand) => html`
                          <button
                            type="button"
                            role="option"
                            aria-selected=${this.selectedOther?.id === cand.id}
                            class=${`spk-picker-item ${this.selectedOther?.id === cand.id ? 'selected' : ''}`}
                            @click=${() => this.selectManualCandidate(cand)}
                          >
                            <span>
                              <strong>${cand.label}</strong>
                              ${cand.notes ? html` <span class="meta">— ${cand.notes}</span>` : null}
                            </span>
                            <span class="meta">
                              ${formatHumanDuration(Math.round(cand.total_speech_sec))}
                            </span>
                          </button>
                        `,
                      )
              }
            </div>

            ${this.renderSelectedPreview()}
          </div>
          ${this.modalErr ? html`<div class="err" role="alert">${this.modalErr}</div>` : null}
          <div class="spk-modal-actions">
            <button type="button" class="btn sm" @click=${() => this.ctx.close()}>Cancel</button>
            <button type="submit" class="btn sm primary" ?disabled=${!this.selectedOther || this.mergeBusy}>
              ${
                this.mergeBusy
                  ? 'Merging…'
                  : this.selectedOther
                    ? `Merge & keep ${this.keepMainForManual ? sp.label : this.selectedOther.label}`
                    : 'Merge'
              }
            </button>
          </div>
        </form>
      `,
      this.ctx.modalEl,
    );
  }
}
