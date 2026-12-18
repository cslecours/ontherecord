import { html, render } from 'lit-html';
import {
  bulkDeleteSpeakers,
  deleteSpeaker,
  fetchSpeakerDuplicates,
  fetchSpeakers,
  mergeSpeaker,
  type Speaker,
  type SpeakerDetail,
  type SpeakerDuplicatePair,
} from '../../api';
import { iconClose, iconTrash } from '../../icons';
import { formatHumanDuration } from '../../lib/format';
import { queryCache, queryKeys } from '../../lib/query';
import { playerController } from '../../player-controller';
import { renderSampleControls, type SpeakerAudioController } from './speaker-audio';

export interface SpeakerModalHost {
  getSignal(): AbortSignal;
  getCachedDetail(speakerId: string): SpeakerDetail | undefined;
  ensureSpeakerDetail(speakerId: string): Promise<SpeakerDetail | null>;
  onSpeakersRemoved(ids: string[]): void;
  onSelectionCleared(): void;
  onDuplicateCountChange(count: number): void;
  onInfo(message: string): void;
  onReload(): Promise<void>;
}

/**
 * Coordinates the 4 speaker management modal workflows (merge, review duplicates,
 * bulk merge, and delete confirmation) along with native dialog & key-suspension lifecycle.
 */
export class SpeakerModalController {
  private readonly modalEl: HTMLDialogElement;
  private readonly audio: SpeakerAudioController;
  private readonly host: SpeakerModalHost;
  private rerenderFn: (() => void) | null = null;
  private onCloseCleanup: (() => void) | null = null;
  private keysSuspended = false;

  constructor(modalEl: HTMLDialogElement, audio: SpeakerAudioController, host: SpeakerModalHost) {
    this.modalEl = modalEl;
    this.audio = audio;
    this.host = host;

    this.modalEl.addEventListener('close', () => {
      this.releaseGlobalKeys();
      this.rerenderFn = null;
      const cleanup = this.onCloseCleanup;
      this.onCloseCleanup = null;
      cleanup?.();
    });
  }

  public rerender(): void {
    this.rerenderFn?.();
  }

  public close(): void {
    this.rerenderFn = null;
    if (this.modalEl.open) {
      this.modalEl.close();
    } else {
      this.releaseGlobalKeys();
      const cleanup = this.onCloseCleanup;
      this.onCloseCleanup = null;
      cleanup?.();
    }
  }

  public dispose(): void {
    this.onCloseCleanup = null;
    this.rerenderFn = null;
    if (this.modalEl.open) {
      this.modalEl.close();
    }
    this.releaseGlobalKeys();
  }

  private showDialog(): void {
    if (!this.modalEl.open) {
      this.modalEl.showModal();
    }
    if (!this.keysSuspended) {
      this.keysSuspended = true;
      playerController.setGlobalKeysSuspended(true);
    }
  }

  private releaseGlobalKeys(): void {
    if (this.keysSuspended) {
      this.keysSuspended = false;
      playerController.setGlobalKeysSuspended(false);
    }
  }

  public async openMergeModal(sp: Speaker, preselectedOther?: Speaker): Promise<void> {
    let detail: SpeakerDetail | null = this.host.getCachedDetail(sp.id) ?? null;
    let modalErr = '';
    let selectedOther: Speaker | null = preselectedOther ?? null;
    let keepMainForManual = selectedOther
      ? Boolean(sp.display_name) || !selectedOther.display_name
      : true;
    let pickerQuery = '';
    let pickerResults: Speaker[] = [];
    let pickerLoading = false;
    let pickerTimer: number | null = null;
    let mergeBusy = false;

    if (!detail) {
      render(
        html`<h3>Merge ${sp.label}</h3><p class="meta">Loading similar voices…</p>`,
        this.modalEl,
      );
      this.showDialog();
      detail = await this.host.ensureSpeakerDetail(sp.id);
    } else {
      this.showDialog();
    }

    const searchCandidates = async (q: string) => {
      pickerLoading = true;
      renderModal();
      try {
        const searchParams = {
          q: q.trim() || undefined,
          sort: (q.trim() ? 'name' : 'speech') as 'name' | 'speech',
          limit: 20,
        };
        const res = await queryCache.fetch(
          queryKeys.speakersList(searchParams),
          (s) => fetchSpeakers(searchParams, s),
          { signal: this.host.getSignal(), staleTimeMs: 15_000 },
        );
        pickerResults = (res.speakers || []).filter((o) => o.id !== sp.id);
      } catch {
        pickerResults = [];
      } finally {
        pickerLoading = false;
        this.rerender();
      }
    };

    const doMerge = async (sourceId: string, targetId: string, keptLabel: string) => {
      if (!sourceId || !targetId || sourceId === targetId || mergeBusy) return;
      mergeBusy = true;
      modalErr = '';
      renderModal();
      try {
        await mergeSpeaker(sourceId, targetId);
        playerController.syncSpeakerMerge(sourceId, targetId, keptLabel);
        queryCache.invalidate(queryKeys.speakers);
        this.host.onSpeakersRemoved([sourceId]);
        this.close();
        this.host.onInfo(`Merged into ${keptLabel}.`);
        await this.host.onReload();
      } catch (err) {
        modalErr = err instanceof Error ? err.message : 'Merge failed';
        mergeBusy = false;
        renderModal();
      }
    };

    const renderModal = () => {
      const mainQuote = this.audio.sampleQuoteFor(sp.id);
      const selectedQuote = selectedOther ? this.audio.sampleQuoteFor(selectedOther.id) : '';
      const absorbedNotes = selectedOther && (keepMainForManual ? selectedOther.notes : sp.notes);

      const onPickerInput = (e: Event) => {
        pickerQuery = (e.target as HTMLInputElement).value;
        if (pickerTimer != null) window.clearTimeout(pickerTimer);
        pickerTimer = window.setTimeout(() => {
          pickerTimer = null;
          void searchCandidates(pickerQuery);
        }, 200);
      };

      const onSubmitManual = (e: Event) => {
        e.preventDefault();
        if (!selectedOther) return;
        if (keepMainForManual) {
          void doMerge(selectedOther.id, sp.id, sp.label);
        } else {
          void doMerge(sp.id, selectedOther.id, selectedOther.label);
        }
      };

      render(
        html`
          <div class="spk-modal-head">
            <h3>Merge speakers</h3>
            <button type="button" class="spk-icon-btn" aria-label="Close" @click=${() => this.close()}>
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
                ${sp.chunk_count || sp.sample_count} chunk${(sp.chunk_count || sp.sample_count) === 1 ? '' : 's'}
              </span>
              ${sp.notes ? html`<span class="meta">Notes: ${sp.notes}</span>` : null}
              ${
                mainQuote
                  ? html`<span class="spk-sample-quote"><strong>Listen for:</strong> “${mainQuote}”</span>`
                  : html`<span class="spk-sample-quote">No transcript sample available</span>`
              }
            </div>
            ${renderSampleControls(this.audio, sp.id, sp.label)}
          </div>

          ${
            detail && detail.similar.length > 0
              ? html`
                  <div class="spk-similar-list">
                    <span class="spk-similar-lbl">Closest voice matches</span>
                    ${detail.similar.map((sim) => {
                      const candQuote = this.audio.sampleQuoteFor(sim.speaker.id);
                      const preferKeepMain = Boolean(sp.display_name) || !sim.speaker.display_name;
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
                            ${renderSampleControls(this.audio, sim.speaker.id, sim.speaker.label)}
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
                              ?disabled=${mergeBusy}
                              @click=${() => void doMerge(sim.speaker.id, sp.id, sp.label)}
                              title=${`Absorb ${sim.speaker.label} into ${sp.label}`}
                            >
                              Keep ${sp.label}
                            </button>
                            <button
                              type="button"
                              class=${`btn sm ${!preferKeepMain ? 'primary' : ''}`}
                              ?disabled=${mergeBusy}
                              @click=${() => void doMerge(sp.id, sim.speaker.id, sim.speaker.label)}
                              title=${`Absorb ${sp.label} into ${sim.speaker.label}`}
                            >
                              Keep ${sim.speaker.label}
                            </button>
                          </div>
                        </div>
                      `;
                    })}
                  </div>
                `
              : null
          }

          <form @submit=${onSubmitManual}>
            <div class="spk-field">
              <label for="merge-search">Or search any speaker in the catalog</label>
              <input
                id="merge-search"
                type="search"
                placeholder="Search by name or Speaker #…"
                .value=${pickerQuery}
                @input=${onPickerInput}
                autocomplete="off"
              />
              <div class="spk-picker-results" role="listbox" aria-label="Speaker search results">
                ${
                  pickerLoading
                    ? html`<span class="meta" style="padding:var(--space-1);">Searching…</span>`
                    : pickerResults.length === 0
                      ? html`<span class="meta" style="padding:var(--space-1);">No matching speakers.</span>`
                      : pickerResults.map(
                          (cand) => html`
                            <button
                              type="button"
                              role="option"
                              aria-selected=${selectedOther?.id === cand.id}
                              class=${`spk-picker-item ${selectedOther?.id === cand.id ? 'selected' : ''}`}
                              @click=${() => {
                                selectedOther = cand;
                                keepMainForManual = Boolean(sp.display_name) || !cand.display_name;
                                renderModal();
                                if (!this.host.getCachedDetail(cand.id)) {
                                  void this.host.ensureSpeakerDetail(cand.id).then(() => {
                                    this.rerender();
                                  });
                                }
                              }}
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

              ${
                selectedOther
                  ? html`
                      <div class="spk-similar-card" style="margin-top:var(--space-2);">
                        <div class="spk-similar-row">
                          <div class="spk-similar-meta">
                            <strong>${selectedOther.label}</strong>
                            <span class="meta">
                              ${formatHumanDuration(Math.round(selectedOther.total_speech_sec))} airtime ·
                              ${selectedOther.chunk_count || selectedOther.sample_count} chunk${(selectedOther.chunk_count || selectedOther.sample_count) === 1 ? '' : 's'}
                            </span>
                          </div>
                          ${renderSampleControls(this.audio, selectedOther.id, selectedOther.label)}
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
                            class=${`preset-btn ${keepMainForManual ? 'active' : ''}`}
                            @click=${() => {
                              keepMainForManual = true;
                              renderModal();
                            }}
                          >
                            Keep ${sp.label}
                          </button>
                          <button
                            type="button"
                            class=${`preset-btn ${!keepMainForManual ? 'active' : ''}`}
                            @click=${() => {
                              keepMainForManual = false;
                              renderModal();
                            }}
                          >
                            Keep ${selectedOther.label}
                          </button>
                        </div>
                      </div>
                    `
                  : null
              }
            </div>
            ${modalErr ? html`<div class="err" role="alert">${modalErr}</div>` : null}
            <div class="spk-modal-actions">
              <button type="button" class="btn sm" @click=${() => this.close()}>Cancel</button>
              <button type="submit" class="btn sm primary" ?disabled=${!selectedOther || mergeBusy}>
                ${
                  mergeBusy
                    ? 'Merging…'
                    : selectedOther
                      ? `Merge & keep ${keepMainForManual ? sp.label : selectedOther.label}`
                      : 'Merge'
                }
              </button>
            </div>
          </form>
        `,
        this.modalEl,
      );
    };

    this.rerenderFn = renderModal;
    this.onCloseCleanup = () => {
      if (pickerTimer != null) window.clearTimeout(pickerTimer);
    };
    renderModal();
    void searchCandidates('');

    if (selectedOther && !this.host.getCachedDetail(selectedOther.id)) {
      void this.host.ensureSpeakerDetail(selectedOther.id).then(() => this.rerender());
    }
    if (detail && detail.similar.length > 0) {
      void Promise.all(detail.similar.map((s) => this.host.ensureSpeakerDetail(s.speaker.id))).then(
        () => this.rerender(),
      );
    }
  }

  public async openDuplicatesModal(): Promise<void> {
    let minSimilarity = 0.65;
    let pairs: SpeakerDuplicatePair[] = [];
    let skippedKeys = new Set<string>();
    let loading = true;
    let busyKey = '';
    let modalErr = '';
    let changed = false;

    const pairKey = (p: SpeakerDuplicatePair) => `${p.speaker_a.id}:${p.speaker_b.id}`;

    const preloadPairDetails = () => {
      const preloadIds = new Set<string>();
      for (const p of pairs.slice(0, 6)) {
        preloadIds.add(p.speaker_a.id);
        preloadIds.add(p.speaker_b.id);
      }
      void Promise.all([...preloadIds].map((id) => this.host.ensureSpeakerDetail(id))).then(() =>
        this.rerender(),
      );
    };

    const loadPairs = async () => {
      loading = true;
      modalErr = '';
      renderModal();
      try {
        const dupParams = { min_similarity: minSimilarity, limit: 25 };
        const res = await queryCache.fetch(
          queryKeys.speakerDuplicates(dupParams),
          (s) => fetchSpeakerDuplicates(dupParams, s),
          { signal: this.host.getSignal(), staleTimeMs: 30_000 },
        );
        pairs = res.pairs || [];
        this.host.onDuplicateCountChange(pairs.length);
        preloadPairDetails();
      } catch (err) {
        modalErr = err instanceof Error ? err.message : 'Failed to load duplicate speakers';
      } finally {
        loading = false;
        this.rerender();
      }
    };

    const mergePair = async (p: SpeakerDuplicatePair, source: Speaker, target: Speaker) => {
      busyKey = pairKey(p);
      modalErr = '';
      renderModal();
      try {
        await mergeSpeaker(source.id, target.id);
        playerController.syncSpeakerMerge(source.id, target.id, target.label);
        queryCache.invalidate(queryKeys.speakers);
        this.host.onSpeakersRemoved([source.id]);
        pairs = pairs.filter(
          (item) => item.speaker_a.id !== source.id && item.speaker_b.id !== source.id,
        );
        this.host.onDuplicateCountChange(pairs.length);
        changed = true;
        this.host.onInfo(`Merged ${source.label} into ${target.label}.`);
        preloadPairDetails();
      } catch (err) {
        modalErr = err instanceof Error ? err.message : 'Merge failed';
      } finally {
        busyKey = '';
        this.rerender();
      }
    };

    const renderModal = () => {
      const visible = pairs.filter((p) => !skippedKeys.has(pairKey(p)));
      render(
        html`
          <div class="spk-modal-head">
            <h3>Review possible duplicates</h3>
            <button type="button" class="spk-icon-btn" aria-label="Close" @click=${() => this.close()}>
              ${iconClose}
            </button>
          </div>
          <p class="meta">
            Speaker pairs with similar voiceprints. Listen to both voices and keep one profile, or
            skip pairs that are distinct people.
          </p>

          <div class="spk-dup-toolbar">
            <div class="preset-group" role="group" aria-label="Minimum voice similarity">
              ${([0.65, 0.75, 0.85] as const).map(
                (thr) => html`
                  <button
                    type="button"
                    class=${`preset-btn ${minSimilarity === thr ? 'active' : ''}`}
                    @click=${() => {
                      minSimilarity = thr;
                      skippedKeys = new Set();
                      void loadPairs();
                    }}
                  >
                    ${Math.round(thr * 100)}%+
                  </button>
                `,
              )}
            </div>
            <span class="meta">${visible.length} pair${visible.length === 1 ? '' : 's'}</span>
          </div>

          ${modalErr ? html`<div class="err" role="alert">${modalErr}</div>` : null}

          ${
            loading
              ? html`<p class="meta">Scanning voiceprints…</p>`
              : visible.length === 0
                ? html`<div class="empty-state">No duplicate pairs above ${Math.round(minSimilarity * 100)}% similarity.</div>`
                : html`
                    <div class="spk-similar-list">
                      ${visible.map((p) => {
                        const key = pairKey(p);
                        const isBusy = busyKey === key;
                        const quoteA = this.audio.sampleQuoteFor(p.speaker_a.id);
                        const quoteB = this.audio.sampleQuoteFor(p.speaker_b.id);
                        const preferA =
                          Boolean(p.speaker_a.display_name) ||
                          (!p.speaker_b.display_name &&
                            p.speaker_a.total_speech_sec >= p.speaker_b.total_speech_sec);
                        return html`
                          <div class="spk-similar-card">
                            <div class="spk-similar-row">
                              <span class="badge blue">${Math.round(p.similarity * 100)}% match</span>
                              <button
                                type="button"
                                class="btn sm"
                                ?disabled=${isBusy}
                                @click=${() => {
                                  skippedKeys.add(key);
                                  renderModal();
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
                                ${
                                  quoteA
                                    ? html`<span class="spk-sample-quote">“${quoteA}”</span>`
                                    : null
                                }
                                ${renderSampleControls(this.audio, p.speaker_a.id, p.speaker_a.label)}
                              </div>
                              <div class="spk-dup-side">
                                <strong>${p.speaker_b.label}</strong>
                                <span class="meta">
                                  ${formatHumanDuration(Math.round(p.speaker_b.total_speech_sec))} ·
                                  ${p.speaker_b.chunk_count || p.speaker_b.sample_count} chunks
                                </span>
                                ${
                                  quoteB
                                    ? html`<span class="spk-sample-quote">“${quoteB}”</span>`
                                    : null
                                }
                                ${renderSampleControls(this.audio, p.speaker_b.id, p.speaker_b.label)}
                              </div>
                            </div>
                            <div class="spk-merge-dir-row">
                              <button
                                type="button"
                                class=${`btn sm ${preferA ? 'primary' : ''}`}
                                ?disabled=${isBusy}
                                @click=${() => void mergePair(p, p.speaker_b, p.speaker_a)}
                              >
                                Keep ${p.speaker_a.label}
                              </button>
                              <button
                                type="button"
                                class=${`btn sm ${!preferA ? 'primary' : ''}`}
                                ?disabled=${isBusy}
                                @click=${() => void mergePair(p, p.speaker_a, p.speaker_b)}
                              >
                                Keep ${p.speaker_b.label}
                              </button>
                            </div>
                          </div>
                        `;
                      })}
                    </div>
                  `
          }

          <div class="spk-modal-actions">
            <button type="button" class="btn sm primary" @click=${() => this.close()}>
              Done
            </button>
          </div>
        `,
        this.modalEl,
      );
    };

    this.rerenderFn = renderModal;
    this.onCloseCleanup = () => {
      if (changed) void this.host.onReload();
    };
    renderModal();
    this.showDialog();
    void loadPairs();
  }

  public openBulkMergeModal(selected: Speaker[]): void {
    if (selected.length < 2) return;
    // Default to the first named speaker, or the one with the most airtime.
    const defaultTarget =
      selected.find((s) => Boolean(s.display_name)) ||
      [...selected].sort((a, b) => b.total_speech_sec - a.total_speech_sec)[0];
    let targetId = defaultTarget.id;
    let busy = false;
    let modalErr = '';

    const renderModal = () => {
      const target = selected.find((s) => s.id === targetId) || selected[0];
      const onSubmit = async (e: Event) => {
        e.preventDefault();
        if (busy) return;
        busy = true;
        modalErr = '';
        renderModal();
        try {
          const sources = selected.filter((s) => s.id !== target.id);
          for (const src of sources) {
            await mergeSpeaker(src.id, target.id);
            playerController.syncSpeakerMerge(src.id, target.id, target.label);
            this.host.onSpeakersRemoved([src.id]);
          }
          queryCache.invalidate(queryKeys.speakers);
          this.host.onSelectionCleared();
          this.close();
          this.host.onInfo(
            `Merged ${sources.length} speaker${sources.length === 1 ? '' : 's'} into ${target.label}.`,
          );
          await this.host.onReload();
        } catch (err) {
          modalErr = err instanceof Error ? err.message : 'Bulk merge failed';
          busy = false;
          renderModal();
        }
      };

      render(
        html`
          <div class="spk-modal-head">
            <h3>Merge ${selected.length} selected speakers</h3>
            <button type="button" class="spk-icon-btn" aria-label="Close" @click=${() => this.close()}>
              ${iconClose}
            </button>
          </div>
          <p class="meta">
            Choose which speaker profile to keep. All segments, voiceprints, and notes from the
            other ${selected.length - 1} speaker${selected.length - 1 === 1 ? '' : 's'} will be
            merged into it.
          </p>
          <form @submit=${onSubmit}>
            <div class="spk-field">
              <label for="bulk-merge-target">Speaker profile to keep</label>
              <select
                id="bulk-merge-target"
                .value=${targetId}
                @change=${(e: Event) => {
                  targetId = (e.target as HTMLSelectElement).value;
                  renderModal();
                }}
              >
                ${selected.map(
                  (s) =>
                    html`<option value=${s.id}>
                      ${s.label} (${formatHumanDuration(Math.round(s.total_speech_sec))})
                    </option>`,
                )}
              </select>
            </div>
            ${modalErr ? html`<div class="err" role="alert">${modalErr}</div>` : null}
            <div class="spk-modal-actions">
              <button type="button" class="btn sm" @click=${() => this.close()}>Cancel</button>
              <button type="submit" class="btn sm primary" ?disabled=${busy}>
                ${busy ? 'Merging…' : `Merge into ${target.label}`}
              </button>
            </div>
          </form>
        `,
        this.modalEl,
      );
    };

    this.rerenderFn = renderModal;
    this.onCloseCleanup = null;
    renderModal();
    this.showDialog();
  }

  public openConfirmDeleteModal(targets: Speaker[]): void {
    if (targets.length === 0) return;
    let busy = false;
    let modalErr = '';

    const renderModal = () => {
      const isBulk = targets.length > 1;
      const title = isBulk ? `Delete ${targets.length} speakers?` : `Delete ${targets[0].label}?`;
      const onConfirm = async () => {
        if (busy) return;
        busy = true;
        modalErr = '';
        renderModal();
        try {
          if (isBulk) {
            const ids = targets.map((t) => t.id);
            const res = await bulkDeleteSpeakers(ids);
            queryCache.invalidate(queryKeys.speakers);
            this.host.onSpeakersRemoved(ids);
            this.host.onInfo(`Deleted ${res.deleted} speaker${res.deleted === 1 ? '' : 's'}.`);
          } else {
            await deleteSpeaker(targets[0].id);
            queryCache.invalidate(queryKeys.speakers);
            this.host.onSpeakersRemoved([targets[0].id]);
            this.host.onInfo(`Deleted ${targets[0].label}.`);
          }
          this.close();
          await this.host.onReload();
        } catch (err) {
          modalErr = err instanceof Error ? err.message : 'Delete failed';
          busy = false;
          renderModal();
        }
      };

      render(
        html`
          <div class="spk-modal-head">
            <h3>${title}</h3>
            <button type="button" class="spk-icon-btn" aria-label="Close" @click=${() => this.close()}>
              ${iconClose}
            </button>
          </div>
          <p class="meta">
            All stored voiceprint embeddings for
            ${isBulk ? `these ${targets.length} speakers` : `"${targets[0].label}"`} will be
            removed. Transcript text is kept, but speaker tags for
            ${isBulk ? 'these voices' : 'this voice'} will be cleared.
          </p>
          ${modalErr ? html`<div class="err" role="alert">${modalErr}</div>` : null}
          <div class="spk-modal-actions">
            <button type="button" class="btn sm" @click=${() => this.close()}>Cancel</button>
            <button type="button" class="btn sm danger" ?disabled=${busy} @click=${() => void onConfirm()}>
              ${iconTrash} ${busy ? 'Deleting…' : isBulk ? `Delete ${targets.length}` : 'Delete'}
            </button>
          </div>
        `,
        this.modalEl,
      );
    };

    this.rerenderFn = renderModal;
    this.onCloseCleanup = null;
    renderModal();
    this.showDialog();
  }
}
