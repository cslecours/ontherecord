import { html } from 'lit-html';
import {
  deleteSpeaker,
  fetchSpeakerDetail,
  fetchSpeakerStats,
  fetchSpeakers,
  fetchStatus,
  mergeSpeaker,
  type Speaker,
  type SpeakerDetail,
  type SpeakerStats,
  type StationView,
  triggerSpeakerBackfill,
  updateSpeaker,
} from '../../api';
import { navigateTo } from '../../dom';
import { iconCheck, iconMic, iconPause, iconPlay, iconSearch, iconTrash } from '../../icons';
import { OtrElement } from '../../lib/element';
import { formatClock, formatDateISO, formatHumanDuration } from '../../lib/format';
import { isAbortError } from '../../lib/http';
import { queryCache, queryKeys } from '../../lib/query';
import { playerController } from '../../player-controller';
import { createSheet, sharedStyles } from '../../shared-styles';
import speakersCSS from './otr-speakers.css?inline';

const speakersSheet = createSheet(speakersCSS);

type NamedFilter = 'all' | 'named' | 'unnamed';
type SortMode = 'recent' | 'speech' | 'name';

export class OtrSpeakers extends OtrElement {
  private stations: StationView[] = [];
  private timezone = 'UTC';
  private speakers: Speaker[] = [];
  private total = 0;
  private stats: SpeakerStats | null = null;
  private statsEnabled = true;
  private loading = false;
  private backfillBusy = false;
  private errMsg = '';
  private infoMsg = '';

  private query = '';
  private namedFilter: NamedFilter = 'all';
  private stationFilter = '';
  private sortMode: SortMode = 'recent';
  private searchTimer: number | null = null;

  private modalEl!: HTMLDialogElement;
  private bodyEl!: HTMLElement;
  private detailCache = new Map<string, SpeakerDetail>();
  private playingSpeakerId: string | null = null;
  private loadingSampleId: string | null = null;
  private rerenderModal: (() => void) | null = null;

  constructor() {
    super([sharedStyles, speakersSheet]);
  }

  protected renderShell(): void {
    this.renderLit(html`
      <div class="stack" id="speakers-body"></div>
      <dialog class="spk-modal" id="spk-modal" aria-label="Manage speaker"></dialog>
    `);
    this.bodyEl = this.$('#speakers-body');
    this.modalEl = this.$<HTMLDialogElement>('#spk-modal');
  }

  protected bindEvents(): void {
    this.renderSpeakers();
  }

  protected onConnect(): void {
    playerController.on(
      'playback',
      (snap) => {
        if (!snap.playing && this.playingSpeakerId && !this.loadingSampleId) {
          this.playingSpeakerId = null;
          this.renderSpeakers();
          this.rerenderModal?.();
        } else if (snap.playing && this.playingSpeakerId) {
          this.renderSpeakers();
          this.rerenderModal?.();
        }
      },
      this.signal,
    );
    void this.init();
  }

  public syncRoute(): void {
    void this.loadAll();
  }

  private async init(): Promise<void> {
    const signal = this.nextRequestSignal('init');
    try {
      const st = await queryCache.fetch(queryKeys.status, fetchStatus, { signal });
      if (!signal.aborted) {
        this.stations = st.Stations || [];
        this.timezone = st.Timezone || 'UTC';
      }
    } catch {
      // Optional station list.
    }
    await this.loadAll();
  }

  private async loadAll(): Promise<void> {
    const signal = this.nextRequestSignal('load');
    this.loading = true;
    this.errMsg = '';
    this.renderSpeakers();

    try {
      const [listRes, statsRes] = await Promise.all([
        fetchSpeakers(
          {
            q: this.query.trim() || undefined,
            named: this.namedFilter,
            station: this.stationFilter || undefined,
            sort: this.sortMode,
            limit: 100,
          },
          signal,
        ),
        fetchSpeakerStats(signal),
      ]);
      if (signal.aborted) return;
      this.speakers = listRes.speakers || [];
      this.total = listRes.total || 0;
      this.stats = statsRes.stats;
      this.statsEnabled = statsRes.enabled;
    } catch (err) {
      if (signal.aborted || isAbortError(err)) return;
      this.errMsg = err instanceof Error ? err.message : 'Failed to load speakers';
    } finally {
      if (!signal.aborted) {
        this.loading = false;
        this.renderSpeakers();
      }
    }
  }

  private async handleBackfill(): Promise<void> {
    this.backfillBusy = true;
    this.infoMsg = '';
    this.errMsg = '';
    this.renderSpeakers();
    try {
      const res = await triggerSpeakerBackfill(this.stationFilter);
      this.infoMsg =
        res.queued > 0
          ? `Queued ${res.queued.toLocaleString()} chunk${res.queued === 1 ? '' : 's'} for speaker diarization.`
          : 'No additional undiarized chunks to queue.';
      await this.loadAll();
    } catch (err) {
      this.errMsg = err instanceof Error ? err.message : 'Backfill failed';
    } finally {
      this.backfillBusy = false;
      this.renderSpeakers();
    }
  }

  private openRenameModal(sp: Speaker): void {
    let modalErr = '';
    const renderModal = () => {
      const onSubmit = async (e: Event) => {
        e.preventDefault();
        const nameInput = this.modalEl.querySelector<HTMLInputElement>('#edit-spk-name');
        const notesInput = this.modalEl.querySelector<HTMLTextAreaElement>('#edit-spk-notes');
        const name = (nameInput?.value || '').trim();
        const notes = (notesInput?.value || '').trim();
        try {
          await updateSpeaker(sp.id, {
            display_name: name,
            notes,
            verified: name !== '',
          });
          this.modalEl.close();
          await this.loadAll();
        } catch (err) {
          modalErr = err instanceof Error ? err.message : 'Update failed';
          renderModal();
        }
      };

      this.renderLit(
        html`
          <h3>Rename ${sp.label}</h3>
          <form @submit=${onSubmit}>
            <div class="spk-field">
              <label for="edit-spk-name">Display name</label>
              <input
                id="edit-spk-name"
                type="text"
                .value=${sp.display_name || ''}
                placeholder="e.g. Marie-Louise Arsenault"
                autocomplete="off"
              />
            </div>
            <div class="spk-field">
              <label for="edit-spk-notes">Notes (role, show, affiliation)</label>
              <textarea id="edit-spk-notes" rows="2" .value=${sp.notes || ''}></textarea>
            </div>
            ${modalErr ? html`<div class="err" role="alert">${modalErr}</div>` : null}
            <div class="spk-modal-actions">
              <button type="button" class="btn sm" @click=${() => this.modalEl.close()}>Cancel</button>
              <button type="submit" class="btn sm primary">Save</button>
            </div>
          </form>
        `,
        this.modalEl,
      );
    };
    renderModal();
    if (!this.modalEl.open) this.modalEl.showModal();
  }

  private async ensureSpeakerDetail(speakerId: string): Promise<SpeakerDetail | null> {
    if (!speakerId) return null;
    const cached = this.detailCache.get(speakerId);
    if (cached) return cached;
    try {
      const detail = await fetchSpeakerDetail(speakerId);
      this.detailCache.set(speakerId, detail);
      return detail;
    } catch {
      return null;
    }
  }

  private sampleQuoteFor(speakerId: string): string {
    const seg = this.detailCache.get(speakerId)?.recent_segments[0];
    if (!seg?.text) return '';
    const txt = seg.text.trim();
    return txt.length > 130 ? `${txt.slice(0, 130)}…` : txt;
  }

  private async openMergeModal(sp: Speaker): Promise<void> {
    let detail: SpeakerDetail | null = this.detailCache.get(sp.id) ?? null;
    let modalErr = '';
    let selectedOtherId = '';
    let keepMainForManual = true;

    if (!detail) {
      this.renderLit(
        html`<h3>Merge ${sp.label}</h3><p class="meta">Loading similar voices…</p>`,
        this.modalEl,
      );
      if (!this.modalEl.open) this.modalEl.showModal();
      detail = await this.ensureSpeakerDetail(sp.id);
    } else if (!this.modalEl.open) {
      this.modalEl.showModal();
    }

    const others = this.speakers.filter((o) => o.id !== sp.id);

    const renderSampleBtn = (speakerId: string, label: string) => {
      const isPlaying =
        this.playingSpeakerId === speakerId && playerController.getSnapshot().playing;
      const isLoading = this.loadingSampleId === speakerId;
      return html`
        <button
          type="button"
          class=${`btn sm ${isPlaying ? 'primary' : ''}`}
          ?disabled=${isLoading || !speakerId}
          title=${isPlaying ? `Pause ${label}` : `Listen to voice sample of ${label}`}
          @click=${() => void this.toggleSpeakerSample(speakerId)}
        >
          ${isPlaying ? iconPause : iconPlay} ${isLoading ? 'Loading…' : isPlaying ? 'Pause' : 'Listen'}
        </button>
      `;
    };

    const closeModal = () => {
      this.rerenderModal = null;
      this.modalEl.close();
    };

    const renderModal = () => {
      const doMerge = async (sourceId: string, targetId: string, keptLabel: string) => {
        if (!sourceId || !targetId || sourceId === targetId) return;
        try {
          await mergeSpeaker(sourceId, targetId);
          this.detailCache.delete(sourceId);
          this.detailCache.delete(targetId);
          closeModal();
          this.infoMsg = `Merged into ${keptLabel}.`;
          await this.loadAll();
        } catch (err) {
          modalErr = err instanceof Error ? err.message : 'Merge failed';
          renderModal();
        }
      };

      const selectedOther = others.find((o) => o.id === selectedOtherId) || null;
      const mainQuote = this.sampleQuoteFor(sp.id);
      const selectedQuote = selectedOtherId ? this.sampleQuoteFor(selectedOtherId) : '';

      const onSubmitManual = (e: Event) => {
        e.preventDefault();
        if (!selectedOther) return;
        if (keepMainForManual) {
          void doMerge(selectedOther.id, sp.id, sp.label);
        } else {
          void doMerge(sp.id, selectedOther.id, selectedOther.label);
        }
      };

      this.renderLit(
        html`
          <h3>Merge speakers</h3>
          <p class="meta">
            Compare voices and choose <strong>which speaker profile to keep</strong>. All segments
            and voiceprints from the other speaker are moved into the kept profile.
          </p>

          <div class="spk-main-sample">
            <div class="spk-main-sample-info">
              <span class="spk-similar-lbl">Selected speaker</span>
              <strong>${sp.label}</strong>
              ${
                mainQuote
                  ? html`<span class="spk-sample-quote"><strong>Listen for:</strong> “${mainQuote}”</span>`
                  : html`<span class="spk-sample-quote">No transcript sample available</span>`
              }
            </div>
            ${renderSampleBtn(sp.id, sp.label)}
          </div>

          ${
            detail && detail.similar.length > 0
              ? html`
                  <div class="spk-similar-list">
                    <span class="spk-similar-lbl">Closest voice matches</span>
                    ${detail.similar.map((sim) => {
                      const candQuote = this.sampleQuoteFor(sim.speaker.id);
                      const preferKeepMain = Boolean(sp.display_name) || !sim.speaker.display_name;
                      return html`
                        <div class="spk-similar-card">
                          <div class="spk-similar-row">
                            <div class="spk-similar-meta">
                              <strong>${sim.speaker.label}</strong>
                              <span class="meta">${Math.round(sim.similarity * 100)}% voice similarity</span>
                            </div>
                            ${renderSampleBtn(sim.speaker.id, sim.speaker.label)}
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
                              @click=${() => void doMerge(sim.speaker.id, sp.id, sp.label)}
                              title=${`Absorb ${sim.speaker.label} into ${sp.label}`}
                            >
                              Keep ${sp.label}
                            </button>
                            <button
                              type="button"
                              class=${`btn sm ${!preferKeepMain ? 'primary' : ''}`}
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
              <label for="merge-target">Or choose any other speaker</label>
              <div class="group">
                <select
                  id="merge-target"
                  style="flex:1;"
                  .value=${selectedOtherId}
                  @change=${(e: Event) => {
                    selectedOtherId = (e.target as HTMLSelectElement).value;
                    const chosen = others.find((o) => o.id === selectedOtherId);
                    keepMainForManual = Boolean(sp.display_name) || !chosen?.display_name;
                    renderModal();
                    if (selectedOtherId && !this.detailCache.has(selectedOtherId)) {
                      void this.ensureSpeakerDetail(selectedOtherId).then(() => {
                        this.rerenderModal?.();
                      });
                    }
                  }}
                >
                  <option value="">Select speaker…</option>
                  ${others.map((o) => html`<option value=${o.id}>${o.label}</option>`)}
                </select>
                ${renderSampleBtn(selectedOtherId, selectedOther?.label || 'selected speaker')}
              </div>
              ${
                selectedOther
                  ? html`
                      <div class="spk-sample-quote" style="margin-top:0.25rem;">
                        ${
                          selectedQuote
                            ? html`<strong>Listen for:</strong> “${selectedQuote}”`
                            : 'Loading sample text…'
                        }
                      </div>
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
                    `
                  : null
              }
            </div>
            ${modalErr ? html`<div class="err" role="alert">${modalErr}</div>` : null}
            <div class="spk-modal-actions">
              <button type="button" class="btn sm" @click=${closeModal}>Cancel</button>
              <button type="submit" class="btn sm primary" ?disabled=${!selectedOther}>
                ${
                  selectedOther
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

    this.rerenderModal = renderModal;
    this.modalEl.addEventListener(
      'close',
      () => {
        this.rerenderModal = null;
      },
      { once: true },
    );
    renderModal();

    if (detail && detail.similar.length > 0) {
      void Promise.all(detail.similar.map((s) => this.ensureSpeakerDetail(s.speaker.id))).then(
        () => {
          this.rerenderModal?.();
        },
      );
    }
  }

  private async toggleSpeakerSample(speakerId: string): Promise<void> {
    if (!speakerId) return;
    if (this.playingSpeakerId === speakerId && playerController.getSnapshot().playing) {
      playerController.togglePlay();
      this.playingSpeakerId = null;
      this.renderSpeakers();
      this.rerenderModal?.();
      return;
    }

    playerController.unlockAudio();

    this.loadingSampleId = speakerId;
    this.playingSpeakerId = speakerId;
    this.renderSpeakers();
    this.rerenderModal?.();
    try {
      const detail = await this.ensureSpeakerDetail(speakerId);
      const sample = detail?.recent_segments[0];
      if (!sample) {
        this.playingSpeakerId = null;
        this.errMsg = 'No audio segment available for this speaker.';
        return;
      }
      const startMs = Date.parse(sample.started_at_utc);
      const dateStr = formatDateISO(startMs, this.timezone);
      const params = new URLSearchParams({
        station: sample.station_id,
        date: dateStr,
        at: new Date(Math.max(0, startMs - 300)).toISOString(),
      });
      await playerController.openFromRouteSearch(params.toString());
    } catch (err) {
      this.playingSpeakerId = null;
      this.errMsg = err instanceof Error ? err.message : 'Could not play voice sample';
    } finally {
      this.loadingSampleId = null;
      this.renderSpeakers();
      this.rerenderModal?.();
    }
  }

  private async handleDelete(sp: Speaker): Promise<void> {
    if (
      !window.confirm(
        `Delete "${sp.label}" and all stored voiceprint embeddings? Transcript text is kept, but speaker tags for this voice will be cleared.`,
      )
    ) {
      return;
    }
    try {
      await deleteSpeaker(sp.id);
      this.infoMsg = `Deleted ${sp.label}.`;
      await this.loadAll();
    } catch (err) {
      this.errMsg = err instanceof Error ? err.message : 'Delete failed';
      this.renderSpeakers();
    }
  }

  private renderSpeakers(): void {
    const st = this.stats;
    const onQueryInput = (e: Event) => {
      this.query = (e.target as HTMLInputElement).value;
      if (this.searchTimer != null) window.clearTimeout(this.searchTimer);
      this.searchTimer = window.setTimeout(() => {
        this.searchTimer = null;
        void this.loadAll();
      }, 200);
    };

    this.renderLit(
      html`
        <section class="card">
          <div class="spk-head">
            <div>
              <h2>${iconMic} Speakers</h2>
              <p class="meta">
                Voices indexed across broadcasts by <code>services/diarizer</code>. Name a speaker
                once and recurring appearances auto-tag.
              </p>
            </div>
            ${
              st
                ? html`
                    <div class="spk-stats">
                      <span class="badge blue">${st.total_speakers.toLocaleString()} speakers</span>
                      <span class="badge">${st.named_speakers.toLocaleString()} named</span>
                      <span class="badge">${st.diarized_chunks.toLocaleString()} chunks diarized</span>
                      ${
                        st.pending_chunks > 0
                          ? html`<span class="badge">${st.pending_chunks.toLocaleString()} pending</span>`
                          : null
                      }
                    </div>
                  `
                : null
            }
          </div>

          ${
            st && st.eligible_chunks > 0
              ? html`
                  <div class="spk-backfill-bar">
                    <span>
                      <strong>${st.eligible_chunks.toLocaleString()}</strong> previously transcribed
                      chunk${st.eligible_chunks === 1 ? '' : 's'} can be diarized without re-running
                      Whisper.
                    </span>
                    <button
                      type="button"
                      class="btn sm primary"
                      ?disabled=${this.backfillBusy || !this.statsEnabled}
                      @click=${() => void this.handleBackfill()}
                    >
                      ${this.backfillBusy ? 'Queueing…' : 'Backfill existing chunks'}
                    </button>
                  </div>
                `
              : null
          }

          <div class="spk-controls">
            <input
              type="search"
              class="spk-search"
              placeholder="Filter speakers by name…"
              .value=${this.query}
              @input=${onQueryInput}
            />
            <div class="preset-group" role="group" aria-label="Filter named status">
              ${(['all', 'named', 'unnamed'] as const).map(
                (mode) => html`
                  <button
                    type="button"
                    class=${`preset-btn ${this.namedFilter === mode ? 'active' : ''}`}
                    @click=${() => {
                      this.namedFilter = mode;
                      void this.loadAll();
                    }}
                  >
                    ${mode === 'all' ? 'All' : mode === 'named' ? 'Named' : 'Unnamed'}
                  </button>
                `,
              )}
            </div>
            <select
              title="Filter by station"
              .value=${this.stationFilter}
              @change=${(e: Event) => {
                this.stationFilter = (e.target as HTMLSelectElement).value;
                void this.loadAll();
              }}
            >
              <option value="">All stations</option>
              ${this.stations.map((s) => html`<option value=${s.ID}>${s.Name}</option>`)}
            </select>
            <select
              title="Sort speakers"
              .value=${this.sortMode}
              @change=${(e: Event) => {
                this.sortMode = (e.target as HTMLSelectElement).value as SortMode;
                void this.loadAll();
              }}
            >
              <option value="recent">Last seen</option>
              <option value="speech">Most airtime</option>
              <option value="name">Name (A–Z)</option>
            </select>
          </div>

          ${this.errMsg ? html`<div class="err" role="alert">${this.errMsg}</div>` : null}
          ${this.infoMsg ? html`<div class="spk-info" role="status">${this.infoMsg}</div>` : null}
        </section>

        <section class="card">
          ${
            this.loading && this.speakers.length === 0
              ? html`<div class="empty-state">Loading speakers…</div>`
              : this.speakers.length === 0
                ? html`
                    <div class="empty-state">
                      No voice-indexed speakers found yet.<br />
                      <span class="meta">
                        Start the <code>diarizer</code> worker (or click Backfill above) to extract
                        speaker voiceprints from transcribed chunks.
                      </span>
                    </div>
                  `
                : html`
                    <div class="spk-summary meta">
                      Showing ${this.speakers.length.toLocaleString()} of
                      ${this.total.toLocaleString()} speakers
                    </div>
                    <div class="spk-list">
                      ${this.speakers.map((sp) => {
                        const lastMs = Date.parse(sp.last_seen_at_utc);
                        const lastText = Number.isFinite(lastMs)
                          ? `${formatDateISO(lastMs, this.timezone)} ${formatClock(lastMs, this.timezone, false)}`
                          : '';
                        return html`
                          <article class="spk-card">
                            <div class="spk-card-main">
                              <div class="spk-card-title">
                                <span class=${`spk-name ${sp.display_name ? 'named' : 'unnamed'}`}>
                                  ${sp.label}
                                </span>
                                ${
                                  sp.verified
                                    ? html`<span class="badge blue" title="Verified name">${iconCheck} Verified</span>`
                                    : null
                                }
                                <span class="meta">
                                  ${formatHumanDuration(Math.round(sp.total_speech_sec))} airtime ·
                                  ${sp.chunk_count || sp.sample_count} chunk${(sp.chunk_count || sp.sample_count) === 1 ? '' : 's'}
                                </span>
                              </div>
                              ${sp.notes ? html`<div class="spk-notes">${sp.notes}</div>` : null}
                              <div class="spk-meta-row meta">
                                ${
                                  sp.top_shows && sp.top_shows.length > 0
                                    ? html`<span>Shows: ${sp.top_shows.join(', ')}</span>`
                                    : null
                                }
                                ${lastText ? html`<span>Last seen: ${lastText}</span>` : null}
                              </div>
                            </div>
                            <div class="spk-card-actions">
                              <button
                                type="button"
                                class=${`btn sm ${this.playingSpeakerId === sp.id && playerController.getSnapshot().playing ? 'primary' : ''}`}
                                ?disabled=${this.loadingSampleId === sp.id}
                                @click=${() => void this.toggleSpeakerSample(sp.id)}
                                title="Play a recent voice sample in the player dock"
                              >
                                ${
                                  this.playingSpeakerId === sp.id &&
                                  playerController.getSnapshot().playing
                                    ? iconPause
                                    : iconPlay
                                }
                                ${
                                  this.loadingSampleId === sp.id
                                    ? 'Loading…'
                                    : this.playingSpeakerId === sp.id &&
                                        playerController.getSnapshot().playing
                                      ? 'Pause'
                                      : 'Sample'
                                }
                              </button>
                              <button
                                type="button"
                                class="btn sm"
                                @click=${() =>
                                  navigateTo(this, `/search?speaker=${encodeURIComponent(sp.id)}`)}
                                title="Browse all transcript appearances"
                              >
                                ${iconSearch} Appearances
                              </button>
                              <button
                                type="button"
                                class="btn sm"
                                @click=${() => this.openRenameModal(sp)}
                              >
                                Rename
                              </button>
                              <button
                                type="button"
                                class="btn sm"
                                @click=${() => void this.openMergeModal(sp)}
                              >
                                Merge
                              </button>
                              <button
                                type="button"
                                class="btn sm danger"
                                title="Delete speaker and voiceprints"
                                aria-label=${`Delete ${sp.label}`}
                                @click=${() => void this.handleDelete(sp)}
                              >
                                ${iconTrash}
                              </button>
                            </div>
                          </article>
                        `;
                      })}
                    </div>
                  `
          }
        </section>
      `,
      this.bodyEl,
    );
  }
}

customElements.define('otr-speakers', OtrSpeakers);
