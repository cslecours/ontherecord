import { html, type TemplateResult } from 'lit-html';
import type { Speaker } from '../../api';
import {
  iconCheck,
  iconChevronDown,
  iconChevronLeft,
  iconChevronRight,
  iconChevronUp,
  iconEdit,
  iconMerge,
  iconPause,
  iconPlay,
  iconSearch,
  iconTrash,
} from '../../icons';
import { formatClock, formatDateISO, formatHumanDuration } from '../../lib/format';
import type { ActiveSpeakerSample } from './speaker-audio';
import { speakerAvatarTone, speakerInitials } from './speaker-helpers';

export interface SpeakerListAudioState {
  isPlaying(speakerId: string): boolean;
  isLoading(speakerId: string): boolean;
  activeSampleFor(speakerId: string): ActiveSpeakerSample;
  sampleQuoteFor(speakerId: string): string;
}

export interface SpeakersListProps {
  speakers: readonly Speaker[];
  total: number;
  page: number;
  pageSize: number;
  loading: boolean;
  hasActiveFilters: boolean;
  timezone: string;
  stationNames: ReadonlyMap<string, string>;
  selectedIds: ReadonlySet<string>;
  expandedIds: ReadonlySet<string>;
  focusId: string;
  editingSpeakerId: string | null;
  editingNameDraft: string;
  editingBusy: boolean;
  audio: SpeakerListAudioState;
}

export interface SpeakersListCallbacks {
  onBulkMerge(): void;
  onBulkDelete(): void;
  onClearSelection(): void;
  onToggleSelectAll(checked: boolean): void;
  onToggleSelect(speakerId: string, checked: boolean): void;
  onStartInlineRename(sp: Speaker): void;
  onEditingNameInput(value: string): void;
  onCommitInlineRename(sp: Speaker): void;
  onCancelInlineRename(): void;
  onToggleSample(speakerId: string, stepDelta: number): void;
  onOpenMerge(sp: Speaker): void;
  onSearchAppearances(speakerId: string): void;
  onToggleExpand(sp: Speaker): void;
  onDeleteSpeaker(sp: Speaker): void;
  onPageChange(nextPage: number): void;
  renderExpandedDetail(sp: Speaker): TemplateResult;
}

export function renderSpeakersList(
  props: SpeakersListProps,
  cb: SpeakersListCallbacks,
): TemplateResult {
  const { speakers, total, page, pageSize, loading, hasActiveFilters, selectedIds } = props;

  if (loading && speakers.length === 0) {
    return html`<section class="card"><div class="empty-state">Loading speakers…</div></section>`;
  }

  if (speakers.length === 0) {
    return html`
      <section class="card">
        <div class="empty-state">
          No matching speakers found.<br />
          <span class="meta">
            ${
              hasActiveFilters
                ? 'Try adjusting or clearing your filters.'
                : html`Start the <code>diarizer</code> worker (or click Backfill above) to extract speaker voiceprints.`
            }
          </span>
        </div>
      </section>
    `;
  }

  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const rangeStart = total === 0 ? 0 : (page - 1) * pageSize + 1;
  const rangeEnd = Math.min(total, (page - 1) * pageSize + speakers.length);
  const allVisibleSelected = speakers.length > 0 && speakers.every((s) => selectedIds.has(s.id));

  return html`
    <section class="card">
      ${
        selectedIds.size > 0
          ? html`
              <div class="spk-bulk-bar" role="region" aria-label="Bulk speaker actions">
                <strong>
                  ${selectedIds.size} speaker${selectedIds.size === 1 ? '' : 's'} selected
                </strong>
                <div class="group">
                  <button
                    type="button"
                    class="btn sm primary"
                    ?disabled=${selectedIds.size < 2}
                    @click=${() => cb.onBulkMerge()}
                  >
                    ${iconMerge} Merge selected…
                  </button>
                  <button
                    type="button"
                    class="btn sm danger"
                    @click=${() => cb.onBulkDelete()}
                  >
                    ${iconTrash} Delete selected
                  </button>
                  <button
                    type="button"
                    class="btn sm"
                    @click=${() => cb.onClearSelection()}
                  >
                    Clear
                  </button>
                </div>
              </div>
            `
          : null
      }

      <div class="spk-list-bar">
        <label class="spk-select-all">
          <input
            type="checkbox"
            .checked=${allVisibleSelected}
            @change=${(e: Event) => cb.onToggleSelectAll((e.target as HTMLInputElement).checked)}
          />
          <span>
            Showing ${rangeStart.toLocaleString()}–${rangeEnd.toLocaleString()} of
            ${total.toLocaleString()} speakers
          </span>
        </label>
      </div>

      <div class="spk-list">
        ${speakers.map((sp) => renderSpeakerCard(sp, props, cb))}
      </div>

      ${
        totalPages > 1
          ? html`
              <nav class="spk-pagination" aria-label="Speaker list pagination">
                <span class="meta">Page ${page} of ${totalPages}</span>
                <div class="group">
                  <button
                    type="button"
                    class="btn sm"
                    ?disabled=${page <= 1}
                    @click=${() => cb.onPageChange(Math.max(1, page - 1))}
                  >
                    ${iconChevronLeft} Previous
                  </button>
                  <button
                    type="button"
                    class="btn sm"
                    ?disabled=${page >= totalPages}
                    @click=${() => cb.onPageChange(Math.min(totalPages, page + 1))}
                  >
                    Next ${iconChevronRight}
                  </button>
                </div>
              </nav>
            `
          : null
      }
    </section>
  `;
}

function renderSpeakerCard(
  sp: Speaker,
  props: SpeakersListProps,
  cb: SpeakersListCallbacks,
): TemplateResult {
  const {
    timezone,
    stationNames,
    selectedIds,
    expandedIds,
    focusId,
    editingSpeakerId,
    editingNameDraft,
    editingBusy,
    audio,
  } = props;

  const lastMs = Date.parse(sp.last_seen_at_utc);
  const lastText = Number.isFinite(lastMs)
    ? `${formatDateISO(lastMs, timezone)} ${formatClock(lastMs, timezone, false)}`
    : '';
  const isSelected = selectedIds.has(sp.id);
  const isFocused = Boolean(focusId) && focusId === sp.id;
  const isExpanded = expandedIds.has(sp.id);
  const isEditing = editingSpeakerId === sp.id;
  const isPlaying = audio.isPlaying(sp.id);
  const isLoadingSample = audio.isLoading(sp.id);
  const activeSample = audio.activeSampleFor(sp.id);
  const tone = speakerAvatarTone(sp.seq_num);

  return html`
    <article
      data-speaker-id=${sp.id}
      class=${`spk-card ${isSelected ? 'selected' : ''} ${isFocused ? 'focused' : ''}`}
    >
      <div class="spk-card-top">
        <div class="spk-card-left">
          <input
            type="checkbox"
            class="spk-check"
            aria-label=${`Select ${sp.label}`}
            .checked=${isSelected}
            @change=${(e: Event) => cb.onToggleSelect(sp.id, (e.target as HTMLInputElement).checked)}
          />
          <span
            class=${`spk-avatar ${sp.display_name ? `tone-${tone}` : 'unnamed'}`}
            aria-hidden="true"
          >
            ${speakerInitials(sp)}
          </span>
          <div class="spk-card-main">
            <div class="spk-card-title">
              ${
                isEditing
                  ? html`
                      <form
                        class="spk-inline-edit"
                        @submit=${(e: Event) => {
                          e.preventDefault();
                          cb.onCommitInlineRename(sp);
                        }}
                      >
                        <input
                          id="spk-inline-name-input"
                          type="text"
                          placeholder="e.g. Alex Rivera"
                          autocomplete="off"
                          .value=${editingNameDraft}
                          @input=${(e: Event) =>
                            cb.onEditingNameInput((e.target as HTMLInputElement).value)}
                          @keydown=${(e: KeyboardEvent) => {
                            if (e.key === 'Escape') {
                              e.preventDefault();
                              cb.onCancelInlineRename();
                            }
                          }}
                        />
                        <button
                          type="submit"
                          class="btn sm primary"
                          ?disabled=${editingBusy}
                        >
                          ${editingBusy ? 'Saving…' : 'Save'}
                        </button>
                        <button
                          type="button"
                          class="btn sm"
                          @click=${() => cb.onCancelInlineRename()}
                        >
                          Cancel
                        </button>
                      </form>
                    `
                  : html`
                      <span
                        class=${`spk-name ${sp.display_name ? 'named' : 'unnamed'}`}
                        title="Double-click to rename"
                        @dblclick=${() => cb.onStartInlineRename(sp)}
                      >
                        ${sp.label}
                      </span>
                      <button
                        type="button"
                        class="spk-icon-btn"
                        title="Quick rename"
                        aria-label=${`Rename ${sp.label}`}
                        @click=${() => cb.onStartInlineRename(sp)}
                      >
                        ${iconEdit}
                      </button>
                    `
              }
              ${
                sp.verified
                  ? html`<span class="badge blue" title="Verified name">${iconCheck} Verified</span>`
                  : null
              }
              <span class="meta">
                ${formatHumanDuration(Math.round(sp.total_speech_sec))} airtime ·
                ${sp.chunk_count || sp.sample_count}
                chunk${(sp.chunk_count || sp.sample_count) === 1 ? '' : 's'}
              </span>
            </div>
            ${sp.notes ? html`<div class="spk-notes">${sp.notes}</div>` : null}
            <div class="spk-meta-row meta">
              ${
                sp.stations && sp.stations.length > 0
                  ? sp.stations.map(
                      (sid) =>
                        html`<span class="spk-station-pill">${stationNames.get(sid) || sid}</span>`,
                    )
                  : null
              }
              ${
                sp.top_shows && sp.top_shows.length > 0
                  ? html`<span>Shows: ${sp.top_shows.join(', ')}</span>`
                  : null
              }
              ${lastText ? html`<span>Last seen: ${lastText}</span>` : null}
            </div>
          </div>
        </div>

        <div class="spk-card-actions">
          <button
            type="button"
            class=${`btn sm ${isPlaying ? 'primary' : ''}`}
            ?disabled=${isLoadingSample}
            @click=${() => cb.onToggleSample(sp.id, 0)}
            title="Play a clear voice sample in the player dock"
          >
            ${isPlaying ? iconPause : iconPlay}
            ${isLoadingSample ? 'Loading…' : isPlaying ? 'Pause' : 'Sample'}
          </button>
          <button
            type="button"
            class="btn sm"
            @click=${() => cb.onOpenMerge(sp)}
            title="Compare and merge with another speaker"
          >
            ${iconMerge} Merge
          </button>
          <button
            type="button"
            class="btn sm"
            @click=${() => cb.onSearchAppearances(sp.id)}
            title="Browse all transcript appearances"
          >
            ${iconSearch} Appearances
          </button>
          <button
            type="button"
            class="btn sm"
            aria-expanded=${isExpanded}
            title=${isExpanded ? 'Hide speaker details' : 'Show quotes, notes & similar voices'}
            @click=${() => cb.onToggleExpand(sp)}
          >
            ${isExpanded ? iconChevronUp : iconChevronDown}
          </button>
          <button
            type="button"
            class="btn sm danger"
            title="Delete speaker and voiceprints"
            aria-label=${`Delete ${sp.label}`}
            @click=${() => cb.onDeleteSpeaker(sp)}
          >
            ${iconTrash}
          </button>
        </div>
      </div>

      ${
        (isPlaying || isLoadingSample) && activeSample.seg
          ? html`
              <div class="spk-now-playing">
                <span class="spk-now-playing-text">
                  <strong>Sample ${activeSample.index + 1}/${activeSample.total}:</strong>
                  “${audio.sampleQuoteFor(sp.id)}”
                </span>
                ${
                  activeSample.total > 1
                    ? html`
                        <button
                          type="button"
                          class="btn sm"
                          ?disabled=${isLoadingSample}
                          @click=${() => cb.onToggleSample(sp.id, 1)}
                        >
                          Next sample
                        </button>
                      `
                    : null
                }
              </div>
            `
          : null
      }

      ${isExpanded ? cb.renderExpandedDetail(sp) : null}
    </article>
  `;
}
