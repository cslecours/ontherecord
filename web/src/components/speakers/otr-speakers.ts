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
import { iconCheck, iconMic, iconPlay, iconSearch, iconTrash } from '../../icons';
import { OtrElement } from '../../lib/element';
import { formatClock, formatDateISO, formatHumanDuration } from '../../lib/format';
import { isAbortError } from '../../lib/http';
import { queryCache, queryKeys } from '../../lib/query';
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

  private async openMergeModal(sp: Speaker): Promise<void> {
    let detail: SpeakerDetail | null = null;
    let modalErr = '';
    this.renderLit(
      html`<h3>Merge ${sp.label}</h3><p class="meta">Loading similar voices…</p>`,
      this.modalEl,
    );
    if (!this.modalEl.open) this.modalEl.showModal();

    try {
      detail = await fetchSpeakerDetail(sp.id);
    } catch {
      detail = null;
    }

    const others = this.speakers.filter((o) => o.id !== sp.id);
    const renderModal = () => {
      const doMerge = async (targetId: string) => {
        if (!targetId) return;
        try {
          await mergeSpeaker(sp.id, targetId);
          this.modalEl.close();
          this.infoMsg = `Merged ${sp.label} into target speaker.`;
          await this.loadAll();
        } catch (err) {
          modalErr = err instanceof Error ? err.message : 'Merge failed';
          renderModal();
        }
      };

      const onSubmit = (e: Event) => {
        e.preventDefault();
        const sel = this.modalEl.querySelector<HTMLSelectElement>('#merge-target');
        void doMerge((sel?.value || '').trim());
      };

      this.renderLit(
        html`
          <h3>Merge ${sp.label} into…</h3>
          <p class="meta">
            All segments and voiceprints from <strong>${sp.label}</strong> will be moved into the
            target speaker and combined to improve future recognition.
          </p>
          ${
            detail && detail.similar.length > 0
              ? html`
                  <div class="spk-similar-list">
                    <span class="spk-similar-lbl">Closest voice matches</span>
                    ${detail.similar.map(
                      (sim) => html`
                        <div class="spk-similar-row">
                          <div>
                            <strong>${sim.speaker.label}</strong>
                            <span class="meta"> · ${Math.round(sim.similarity * 100)}% voice similarity</span>
                          </div>
                          <button
                            type="button"
                            class="btn sm primary"
                            @click=${() => void doMerge(sim.speaker.id)}
                          >
                            Merge here
                          </button>
                        </div>
                      `,
                    )}
                  </div>
                `
              : null
          }
          <form @submit=${onSubmit}>
            <div class="spk-field">
              <label for="merge-target">Or choose any speaker</label>
              <select id="merge-target">
                <option value="">Select target speaker…</option>
                ${others.map((o) => html`<option value=${o.id}>${o.label}</option>`)}
              </select>
            </div>
            ${modalErr ? html`<div class="err" role="alert">${modalErr}</div>` : null}
            <div class="spk-modal-actions">
              <button type="button" class="btn sm" @click=${() => this.modalEl.close()}>Cancel</button>
              <button type="submit" class="btn sm primary">Merge</button>
            </div>
          </form>
        `,
        this.modalEl,
      );
    };
    renderModal();
  }

  private async handlePlaySample(sp: Speaker): Promise<void> {
    try {
      const detail = await fetchSpeakerDetail(sp.id);
      const sample = detail.recent_segments[0];
      if (!sample) {
        navigateTo(this, `/search?speaker=${encodeURIComponent(sp.id)}`);
        return;
      }
      const startMs = Date.parse(sample.started_at_utc);
      const dateStr = formatDateISO(startMs, this.timezone);
      const params = new URLSearchParams({
        station: sample.station_id,
        date: dateStr,
        at: new Date(Math.max(0, startMs - 1_500)).toISOString(),
      });
      navigateTo(this, `/listen?${params.toString()}`);
    } catch {
      navigateTo(this, `/search?speaker=${encodeURIComponent(sp.id)}`);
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
                                class="btn sm"
                                @click=${() => void this.handlePlaySample(sp)}
                                title="Jump to a recent clip of this speaker"
                              >
                                ${iconPlay} Sample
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
