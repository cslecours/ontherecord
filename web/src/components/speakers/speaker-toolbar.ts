import { html, type TemplateResult } from 'lit-html';
import { live } from 'lit-html/directives/live.js';
import type { SpeakerStats, StationShowRef, StationView } from '../../api';
import { iconMerge, iconMic, iconSparkles } from '../../icons';
import { diarizationProgressPct, type NamedFilter, type SortMode } from './speaker-helpers';

export interface SpeakersToolbarProps {
  stats: SpeakerStats | null;
  statsEnabled: boolean;
  duplicateCount: number | null;
  backfillBusy: boolean;
  query: string;
  namedFilter: NamedFilter;
  stationFilter: string;
  showFilter: string;
  minSpeechSec: number;
  sortMode: SortMode;
  stations: readonly StationView[];
  shows: readonly StationShowRef[];
  errMsg: string;
  infoMsg: string;
}

export interface SpeakersToolbarCallbacks {
  onOpenDuplicates(): void;
  onOpenConsolidate(): void;
  onBackfill(): void;
  onQueryInput(value: string): void;
  onNamedFilterChange(mode: NamedFilter): void;
  onStationFilterChange(stationId: string): void;
  onShowFilterChange(showId: string): void;
  onMinSpeechChange(sec: number): void;
  onSortModeChange(mode: SortMode): void;
}

export function renderSpeakersToolbar(
  props: SpeakersToolbarProps,
  cb: SpeakersToolbarCallbacks,
): TemplateResult {
  const {
    stats: st,
    statsEnabled,
    duplicateCount,
    backfillBusy,
    query,
    namedFilter,
    stationFilter,
    showFilter,
    minSpeechSec,
    sortMode,
    stations,
    shows,
    errMsg,
    infoMsg,
  } = props;

  return html`
    <section class="card">
      <div class="spk-head">
        <div>
          <h2>${iconMic} Speakers</h2>
          <p class="meta">
            Voices indexed across broadcasts by <code>services/diarizer</code>. Name a speaker
            once and recurring appearances auto-tag.
          </p>
        </div>
        <div class="spk-head-right">
          ${
            st
              ? html`
                  <div class="spk-stats">
                    <span class="badge blue">${st.total_speakers.toLocaleString()} speakers</span>
                    <span class="badge">${st.named_speakers.toLocaleString()} named</span>
                    <span class="badge">${st.diarized_chunks.toLocaleString()} chunks diarized</span>
                    ${
                      st.pending_chunks > 0
                        ? html`<span class="badge amber">${st.pending_chunks.toLocaleString()} pending</span>`
                        : null
                    }
                    ${
                      st.failed_chunks > 0
                        ? html`<span class="badge red">${st.failed_chunks.toLocaleString()} failed</span>`
                        : null
                    }
                  </div>
                `
              : null
          }
          ${
            st && st.total_speakers >= 2
              ? html`
                  <div class="spk-head-actions">
                    ${
                      st.vector_ready
                        ? html`
                            <button
                              type="button"
                              class="btn sm"
                              @click=${() => cb.onOpenDuplicates()}
                            >
                              ${iconMerge} Review duplicates${
                                duplicateCount != null && duplicateCount > 0
                                  ? ` (${duplicateCount})`
                                  : ''
                              }
                            </button>
                          `
                        : null
                    }
                    <button
                      type="button"
                      class="btn sm primary"
                      @click=${() => cb.onOpenConsolidate()}
                    >
                      ${iconSparkles} Auto-consolidate
                    </button>
                  </div>
                `
              : null
          }
        </div>
      </div>

      ${
        st && !st.vector_ready
          ? html`
              <div class="spk-warn-bar" role="status">
                <code>pgvector</code> is not active on this database — voice similarity matching
                and duplicate detection are disabled.
              </div>
            `
          : null
      }

      ${
        st && st.pending_chunks > 0
          ? html`
              <div class="spk-progress" role="status" aria-live="polite">
                <div class="spk-progress-row">
                  <span>
                    Diarizing chunks…
                    <strong>${st.diarized_chunks.toLocaleString()}</strong> done ·
                    <strong>${st.pending_chunks.toLocaleString()}</strong> pending
                  </span>
                  <span class="meta">${diarizationProgressPct(st)}%</span>
                </div>
                <div class="bar">
                  <div
                    class="fill"
                    style=${`width:${diarizationProgressPct(st)}%`}
                  ></div>
                </div>
              </div>
            `
          : null
      }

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
                  ?disabled=${backfillBusy || !statsEnabled}
                  @click=${() => cb.onBackfill()}
                >
                  ${backfillBusy ? 'Queueing…' : 'Backfill existing chunks'}
                </button>
              </div>
            `
          : null
      }

      <div class="spk-controls">
        <input
          type="search"
          class="spk-search"
          placeholder="Filter speakers by name or #…"
          .value=${query}
          @input=${(e: Event) => cb.onQueryInput((e.target as HTMLInputElement).value)}
        />
        <div class="preset-group" role="group" aria-label="Filter named status">
          ${(['all', 'named', 'unnamed'] as const).map(
            (mode) => html`
              <button
                type="button"
                class=${`preset-btn ${namedFilter === mode ? 'active' : ''}`}
                @click=${() => cb.onNamedFilterChange(mode)}
              >
                ${mode === 'all' ? 'All' : mode === 'named' ? 'Named' : 'Unnamed'}
              </button>
            `,
          )}
        </div>
        <select
          title="Filter by station"
          .value=${live(stationFilter)}
          @change=${(e: Event) => cb.onStationFilterChange((e.target as HTMLSelectElement).value)}
        >
          <option value="">All stations</option>
          ${stations.map(
            (s) =>
              html`<option value=${s.ID} .selected=${live(s.ID === stationFilter)}>
                ${s.Name}
              </option>`,
          )}
        </select>
        ${
          shows.length > 0
            ? html`
                <select
                  title="Filter by show"
                  .value=${live(showFilter)}
                  @change=${(e: Event) =>
                    cb.onShowFilterChange((e.target as HTMLSelectElement).value)}
                >
                  <option value="">All shows</option>
                  ${shows.map(
                    (sh) =>
                      html`<option value=${sh.id} .selected=${live(sh.id === showFilter)}>
                        ${sh.name}
                      </option>`,
                  )}
                </select>
              `
            : null
        }
        <select
          title="Minimum airtime"
          .value=${live(String(minSpeechSec))}
          @change=${(e: Event) =>
            cb.onMinSpeechChange(Number((e.target as HTMLSelectElement).value) || 0)}
        >
          <option value="0">Any airtime</option>
          <option value="15">15s+ airtime</option>
          <option value="60">1m+ airtime</option>
          <option value="300">5m+ airtime</option>
        </select>
        <select
          title="Sort speakers"
          .value=${live(sortMode)}
          @change=${(e: Event) =>
            cb.onSortModeChange((e.target as HTMLSelectElement).value as SortMode)}
        >
          <option value="recent">Last seen</option>
          <option value="speech">Most airtime</option>
          <option value="name">Name (A–Z)</option>
        </select>
      </div>

      ${errMsg ? html`<div class="err" role="alert">${errMsg}</div>` : null}
      ${infoMsg ? html`<div class="spk-info" role="status">${infoMsg}</div>` : null}
    </section>
  `;
}
