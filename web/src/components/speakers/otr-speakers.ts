import { html, type TemplateResult } from 'lit-html';
import { live } from 'lit-html/directives/live.js';
import {
  fetchSpeakerDetail,
  fetchSpeakerDuplicates,
  fetchSpeakerStats,
  fetchSpeakers,
  fetchStatus,
  type Speaker,
  type SpeakerDetail,
  type SpeakerStats,
  type StationShowRef,
  type StationView,
  triggerSpeakerBackfill,
  updateSpeaker,
} from '../../api';
import { navigateTo } from '../../dom';
import {
  iconCheck,
  iconChevronDown,
  iconChevronLeft,
  iconChevronRight,
  iconChevronUp,
  iconEdit,
  iconMerge,
  iconMic,
  iconPause,
  iconPlay,
  iconSearch,
  iconTrash,
} from '../../icons';
import { OtrElement } from '../../lib/element';
import { formatClock, formatDateISO, formatHumanDuration } from '../../lib/format';
import { isAbortError } from '../../lib/http';
import { queryCache, queryKeys } from '../../lib/query';
import { playerController } from '../../player-controller';
import { createSheet, sharedStyles } from '../../shared-styles';
import speakersCSS from './otr-speakers.css?inline';
import { SpeakerAudioController } from './speaker-audio';
import { ENTITY_LINK_DISABLED, renderSpeakerDetailView } from './speaker-detail-view';
import {
  buildSpeakersQuery,
  diarizationProgressPct,
  type NamedFilter,
  parseSpeakersQuery,
  type SortMode,
  speakerAvatarTone,
  speakerInitials,
} from './speaker-helpers';
import { SpeakerModalController } from './speaker-modals';

const speakersSheet = createSheet(speakersCSS);
const PAGE_SIZE = 50;

export class OtrSpeakers extends OtrElement {
  private stations: StationView[] = [];
  private stationNames = new Map<string, string>();
  private timezone = 'UTC';
  private speakers: Speaker[] = [];
  private total = 0;
  private stats: SpeakerStats | null = null;
  private statsEnabled = true;
  private duplicateCount: number | null = null;
  private loading = false;
  private backfillBusy = false;
  private errMsg = '';
  private infoMsg = '';

  private query = '';
  private namedFilter: NamedFilter = 'all';
  private stationFilter = '';
  private showFilter = '';
  private minSpeechSec = 0;
  private sortMode: SortMode = 'recent';
  private page = 1;
  private focusId = '';
  private pendingScrollFocusId = '';
  private searchTimer: number | null = null;
  private stopStatsPoll: (() => void) | null = null;

  private modalEl!: HTMLDialogElement;
  private loadingDetailIds = new Set<string>();
  private expandedIds = new Set<string>();
  private selectedIds = new Set<string>();

  private editingSpeakerId: string | null = null;
  private editingNameDraft = '';
  private editingBusy = false;
  private notesSavingId: string | null = null;
  private linkSavingId: string | null = null;

  private readonly audio: SpeakerAudioController;
  private modals!: SpeakerModalController;

  constructor() {
    super([sharedStyles, speakersSheet]);
    this.audio = new SpeakerAudioController({
      getTimezone: () => this.timezone,
      getCachedDetail: (id) => this.getCachedDetail(id),
      ensureSpeakerDetail: (id) => this.ensureSpeakerDetail(id),
      onChange: () => {
        this.renderView();
        this.modals?.rerender();
      },
      onError: (msg) => {
        this.errMsg = msg;
      },
    });
  }

  protected bindEvents(): void {
    this.modalEl = this.$<HTMLDialogElement>('#spk-modal');
    this.modals = new SpeakerModalController(this.modalEl, this.audio, {
      getSignal: () => this.signal,
      getCachedDetail: (id) => this.getCachedDetail(id),
      ensureSpeakerDetail: (id) => this.ensureSpeakerDetail(id),
      onSpeakersRemoved: (ids) => this.handleSpeakersRemoved(ids),
      onSelectionCleared: () => {
        this.selectedIds.clear();
      },
      onDuplicateCountChange: (count) => {
        this.duplicateCount = count;
      },
      onInfo: (msg) => {
        this.infoMsg = msg;
      },
      onReload: () => this.loadAll(),
    });
  }

  protected onConnect(): void {
    this.signal.addEventListener('abort', () => {
      if (this.searchTimer != null) {
        window.clearTimeout(this.searchTimer);
        this.searchTimer = null;
      }
      this.stopStatsPolling();
      this.modals?.dispose();
    });

    this.audio.connect(this.signal);
    this.applyQueryFromURL();
    void this.init();
  }

  public syncRoute(): void {
    this.applyQueryFromURL();
    void this.loadAll();
  }

  private handleSpeakersRemoved(ids: string[]): void {
    let focusCleared = false;
    for (const id of ids) {
      this.selectedIds.delete(id);
      this.expandedIds.delete(id);
      if (this.focusId === id) {
        this.clearFocus();
        focusCleared = true;
      }
    }
    if (focusCleared) {
      this.pushFilterURL();
    }
  }

  private applyQueryFromURL(): void {
    const parsed = parseSpeakersQuery(window.location.search);
    this.query = parsed.q;
    this.namedFilter = parsed.named;
    this.stationFilter = parsed.station;
    this.showFilter = parsed.show;
    this.minSpeechSec = parsed.minSpeechSec;
    this.sortMode = parsed.sort;
    this.page = parsed.page;
    this.focusId = parsed.focusId || '';
    this.pendingScrollFocusId = this.focusId;
    if (this.focusId) {
      this.expandedIds.add(this.focusId);
    }
  }

  private clearFocus(): void {
    this.focusId = '';
    this.pendingScrollFocusId = '';
  }

  private scrollFocusedCardIntoView(speakerId: string): void {
    window.requestAnimationFrame(() => {
      const card = this.$opt<HTMLElement>(`[data-speaker-id="${CSS.escape(speakerId)}"]`);
      card?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    });
  }

  private pushFilterURL(): void {
    const qs = buildSpeakersQuery({
      q: this.query,
      named: this.namedFilter,
      station: this.stationFilter,
      show: this.showFilter,
      minSpeechSec: this.minSpeechSec,
      sort: this.sortMode,
      page: this.page,
      focusId: this.focusId,
    });
    const next = qs ? `/speakers?${qs}` : '/speakers';
    if (`${window.location.pathname}${window.location.search}` !== next) {
      window.history.replaceState({}, '', next);
    }
  }

  private async init(): Promise<void> {
    const signal = this.nextRequestSignal('init');
    try {
      const st = await queryCache.fetch(queryKeys.status, fetchStatus, { signal });
      if (!signal.aborted) {
        this.stations = st.Stations || [];
        this.stationNames.clear();
        for (const s of this.stations) this.stationNames.set(s.ID, s.Name);
        this.timezone = st.Timezone || 'UTC';
      }
    } catch {
      // Optional station list.
    }
    await this.loadAll();
  }

  private availableShows(): StationShowRef[] {
    const seen = new Map<string, StationShowRef>();
    for (const st of this.stations) {
      if (this.stationFilter && st.ID !== this.stationFilter) continue;
      for (const sh of st.Shows || []) {
        if (!seen.has(sh.id)) seen.set(sh.id, sh);
      }
    }
    return [...seen.values()].sort((a, b) => a.name.localeCompare(b.name));
  }

  private async loadAll(): Promise<void> {
    const signal = this.nextRequestSignal('load');
    this.loading = true;
    this.errMsg = '';
    this.renderView();

    try {
      const offset = (this.page - 1) * PAGE_SIZE;
      const listParams = {
        q: this.query.trim() || undefined,
        named: this.namedFilter,
        station: this.stationFilter || undefined,
        show: this.showFilter || undefined,
        min_speech_sec: this.minSpeechSec > 0 ? this.minSpeechSec : undefined,
        sort: this.sortMode,
        limit: PAGE_SIZE,
        offset,
      };
      const [listRes, statsRes] = await Promise.all([
        queryCache.fetch(queryKeys.speakersList(listParams), (s) => fetchSpeakers(listParams, s), {
          signal,
          staleTimeMs: 15_000,
        }),
        queryCache.fetch(queryKeys.speakerStats, fetchSpeakerStats, {
          signal,
          staleTimeMs: 15_000,
        }),
      ]);
      if (signal.aborted) return;
      this.speakers = listRes.speakers || [];
      this.total = listRes.total || 0;
      this.stats = statsRes.stats;
      this.statsEnabled = statsRes.enabled;

      if (this.focusId) {
        this.expandedIds.add(this.focusId);
        const focusedDetail = await this.ensureSpeakerDetail(this.focusId);
        if (!signal.aborted) {
          if (focusedDetail) {
            const alreadyListed = this.speakers.some((s) => s.id === this.focusId);
            if (!alreadyListed) {
              this.speakers = [focusedDetail.speaker, ...this.speakers];
            }
          } else {
            this.clearFocus();
            this.pushFilterURL();
          }
        }
      }

      // Drop selections for speakers no longer on this page.
      const visibleIds = new Set(this.speakers.map((s) => s.id));
      for (const id of [...this.selectedIds]) {
        if (!visibleIds.has(id)) this.selectedIds.delete(id);
      }
      this.refreshExpandedDetails();

      if (this.stats.pending_chunks > 0) {
        this.startStatsPolling();
      } else {
        this.stopStatsPolling();
      }

      if (this.stats.vector_ready && this.stats.total_speakers >= 2) {
        void this.refreshDuplicateCount();
      } else {
        this.duplicateCount = 0;
      }
    } catch (err) {
      if (signal.aborted || isAbortError(err)) return;
      this.errMsg = err instanceof Error ? err.message : 'Failed to load speakers';
    } finally {
      if (!signal.aborted) {
        this.loading = false;
        this.renderView();
        if (this.pendingScrollFocusId) {
          const targetId = this.pendingScrollFocusId;
          this.pendingScrollFocusId = '';
          this.scrollFocusedCardIntoView(targetId);
        }
      }
    }
  }

  private async refreshDuplicateCount(): Promise<void> {
    try {
      const dupParams = { min_similarity: 0.65, limit: 25 };
      const res = await queryCache.fetch(
        queryKeys.speakerDuplicates(dupParams),
        (s) => fetchSpeakerDuplicates(dupParams, s),
        { signal: this.signal, staleTimeMs: 30_000 },
      );
      if (this.signal.aborted) return;
      this.duplicateCount = res.count;
      this.renderView();
    } catch {
      // Non-fatal badge count.
    }
  }

  private startStatsPolling(): void {
    if (this.stopStatsPoll) return;
    this.stopStatsPoll = this.startPolling(() => this.pollStats(), 5_000);
  }

  private stopStatsPolling(): void {
    this.stopStatsPoll?.();
    this.stopStatsPoll = null;
  }

  private async pollStats(): Promise<void> {
    try {
      const res = await queryCache.refetch(queryKeys.speakerStats, fetchSpeakerStats, {
        signal: this.signal,
      });
      if (this.signal.aborted) return;
      const prevDiarized = this.stats?.diarized_chunks ?? 0;
      this.stats = res.stats;
      this.statsEnabled = res.enabled;
      if (res.stats.pending_chunks === 0) {
        this.stopStatsPolling();
        if (res.stats.diarized_chunks !== prevDiarized) {
          queryCache.invalidate(queryKeys.speakers);
          await this.loadAll();
          return;
        }
      }
      this.renderView();
    } catch {
      // Ignore transient poll errors.
    }
  }

  private async handleBackfill(): Promise<void> {
    this.backfillBusy = true;
    this.infoMsg = '';
    this.errMsg = '';
    this.renderView();
    try {
      const res = await triggerSpeakerBackfill(this.stationFilter);
      queryCache.invalidate(queryKeys.speakers);
      queryCache.invalidate(queryKeys.jobs);
      this.infoMsg =
        res.queued > 0
          ? `Queued ${res.queued.toLocaleString()} chunk${res.queued === 1 ? '' : 's'} for speaker diarization.`
          : 'No additional undiarized chunks to queue.';
      await this.loadAll();
    } catch (err) {
      this.errMsg = err instanceof Error ? err.message : 'Backfill failed';
    } finally {
      this.backfillBusy = false;
      this.renderView();
    }
  }

  private getCachedDetail(speakerId: string): SpeakerDetail | undefined {
    return queryCache.get<SpeakerDetail>(queryKeys.speakerDetail(speakerId));
  }

  private refreshExpandedDetails(): void {
    for (const id of this.expandedIds) {
      if (!this.getCachedDetail(id) && !this.loadingDetailIds.has(id)) {
        this.loadingDetailIds.add(id);
        void this.ensureSpeakerDetail(id).finally(() => {
          this.loadingDetailIds.delete(id);
          this.renderView();
        });
      }
    }
  }

  private async ensureSpeakerDetail(
    speakerId: string,
    force = false,
  ): Promise<SpeakerDetail | null> {
    if (!speakerId) return null;
    try {
      const key = queryKeys.speakerDetail(speakerId);
      const queryFn = (signal: AbortSignal) => fetchSpeakerDetail(speakerId, signal);
      return force
        ? await queryCache.refetch(key, queryFn, { signal: this.signal, staleTimeMs: 30_000 })
        : await queryCache.fetch(key, queryFn, { signal: this.signal, staleTimeMs: 30_000 });
    } catch {
      return null;
    }
  }

  private startInlineRename(sp: Speaker): void {
    this.editingSpeakerId = sp.id;
    this.editingNameDraft = sp.display_name || '';
    this.editingBusy = false;
    this.renderView();
    queueMicrotask(() => {
      const input = this.$opt<HTMLInputElement>('#spk-inline-name-input');
      input?.focus();
      input?.select();
    });
  }

  private cancelInlineRename(): void {
    this.editingSpeakerId = null;
    this.editingNameDraft = '';
    this.editingBusy = false;
    this.renderView();
  }

  private async commitInlineRename(sp: Speaker): Promise<void> {
    if (this.editingBusy) return;
    const nextName = this.editingNameDraft.trim();
    if (nextName === (sp.display_name || '')) {
      this.cancelInlineRename();
      return;
    }
    this.editingBusy = true;
    this.errMsg = '';
    this.renderView();
    try {
      const updated = await updateSpeaker(sp.id, {
        display_name: nextName,
        notes: sp.notes || '',
        verified: nextName !== '',
      });
      queryCache.invalidate(queryKeys.speakers);
      this.speakers = this.speakers.map((item) =>
        item.id === sp.id
          ? {
              ...item,
              display_name: updated.display_name,
              label: updated.label,
              verified: updated.verified,
            }
          : item,
      );
      this.editingSpeakerId = null;
      this.editingNameDraft = '';
      playerController.syncSpeakerRename(updated.id, updated.label);
      this.infoMsg = nextName ? `Renamed to ${updated.label}.` : `Cleared name (${updated.label}).`;
      this.refreshExpandedDetails();
      void this.pollStats();
    } catch (err) {
      this.errMsg = err instanceof Error ? err.message : 'Rename failed';
    } finally {
      this.editingBusy = false;
      this.renderView();
    }
  }

  private async saveSpeakerNotes(sp: Speaker, notes: string): Promise<void> {
    this.notesSavingId = sp.id;
    this.errMsg = '';
    this.renderView();
    try {
      const updated = await updateSpeaker(sp.id, {
        display_name: sp.display_name || '',
        notes: notes.trim(),
        verified: sp.verified,
      });
      queryCache.invalidate(queryKeys.speakers);
      this.speakers = this.speakers.map((item) =>
        item.id === sp.id ? { ...item, notes: updated.notes } : item,
      );
      this.refreshExpandedDetails();
      this.infoMsg = `Saved notes for ${sp.label}.`;
    } catch (err) {
      this.errMsg = err instanceof Error ? err.message : 'Failed to save notes';
    } finally {
      this.notesSavingId = null;
      this.renderView();
    }
  }

  private async saveSpeakerEntityLink(sp: Speaker, rawEntity: string): Promise<void> {
    this.linkSavingId = sp.id;
    this.errMsg = '';
    this.renderView();
    try {
      const updated = await updateSpeaker(sp.id, {
        display_name: sp.display_name || '',
        notes: sp.notes || '',
        verified: sp.verified,
        linked_entity_norm: rawEntity.trim(),
      });
      queryCache.invalidate(queryKeys.speakers);
      this.speakers = this.speakers.map((item) =>
        item.id === sp.id ? { ...item, linked_entity_norm: updated.linked_entity_norm } : item,
      );
      await this.ensureSpeakerDetail(sp.id);
      this.refreshExpandedDetails();
      this.infoMsg =
        updated.linked_entity_norm === ENTITY_LINK_DISABLED
          ? `Disabled mention auto-matching for ${sp.label}.`
          : updated.linked_entity_norm
            ? `Linked ${sp.label} to mentions of “${updated.linked_entity_norm}”.`
            : `Reset mention link for ${sp.label} to automatic matching.`;
    } catch (err) {
      this.errMsg = err instanceof Error ? err.message : 'Failed to update mention link';
    } finally {
      this.linkSavingId = null;
      this.renderView();
    }
  }

  private toggleExpand(sp: Speaker): void {
    if (this.expandedIds.has(sp.id)) {
      this.expandedIds.delete(sp.id);
      this.renderView();
      return;
    }
    this.expandedIds.add(sp.id);
    if (!this.getCachedDetail(sp.id)) {
      this.loadingDetailIds.add(sp.id);
    }
    this.renderView();
    void this.ensureSpeakerDetail(sp.id).finally(() => {
      this.loadingDetailIds.delete(sp.id);
      this.renderView();
    });
  }

  private renderExpandedDetail(sp: Speaker) {
    return renderSpeakerDetailView(
      {
        speaker: sp,
        detail: this.getCachedDetail(sp.id),
        isLoading: this.loadingDetailIds.has(sp.id),
        timezone: this.timezone,
        stationNames: this.stationNames,
        notesSaving: this.notesSavingId === sp.id,
        linkSaving: this.linkSavingId === sp.id,
      },
      {
        onSaveNotes: (speaker, notes) => void this.saveSpeakerNotes(speaker, notes),
        onSaveEntityLink: (speaker, rawEntity) =>
          void this.saveSpeakerEntityLink(speaker, rawEntity),
        onCompareSpeaker: (speaker, other) => void this.modals.openMergeModal(speaker, other),
        onPlaySegment: (speakerId, seg) => void this.audio.playSpecificSegment(speakerId, seg),
        onOpenSegmentListen: (seg) => navigateTo(this, this.audio.listenUrlForSegment(seg)),
        onPlayMention: (occ) => this.audio.playMentionOccurrence(occ),
        onOpenMentionListen: (occ) => navigateTo(this, this.audio.listenUrlForMention(occ)),
        onSearchSpeaker: (speakerId) =>
          navigateTo(this, `/search?speaker=${encodeURIComponent(speakerId)}`),
        onSearchMentions: (query) => navigateTo(this, `/search?q=${encodeURIComponent(query)}`),
      },
    );
  }

  protected override render(): TemplateResult {
    const st = this.stats;
    const shows = this.availableShows();
    const totalPages = Math.max(1, Math.ceil(this.total / PAGE_SIZE));
    const rangeStart = this.total === 0 ? 0 : (this.page - 1) * PAGE_SIZE + 1;
    const rangeEnd = Math.min(this.total, (this.page - 1) * PAGE_SIZE + this.speakers.length);
    const allVisibleSelected =
      this.speakers.length > 0 && this.speakers.every((s) => this.selectedIds.has(s.id));

    const updateFilter = (fn: () => void) => {
      fn();
      this.clearFocus();
      this.page = 1;
      this.pushFilterURL();
      void this.loadAll();
    };

    const onQueryInput = (e: Event) => {
      this.query = (e.target as HTMLInputElement).value;
      if (this.searchTimer != null) window.clearTimeout(this.searchTimer);
      this.searchTimer = window.setTimeout(() => {
        this.searchTimer = null;
        this.clearFocus();
        this.page = 1;
        this.pushFilterURL();
        void this.loadAll();
      }, 200);
    };

    return html`
      <div class="stack">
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
                st?.vector_ready && st.total_speakers >= 2
                  ? html`
                      <button
                        type="button"
                        class="btn sm"
                        @click=${() => void this.modals.openDuplicatesModal()}
                      >
                        ${iconMerge} Review duplicates${
                          this.duplicateCount != null && this.duplicateCount > 0
                            ? ` (${this.duplicateCount})`
                            : ''
                        }
                      </button>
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
              placeholder="Filter speakers by name or #…"
              .value=${this.query}
              @input=${onQueryInput}
            />
            <div class="preset-group" role="group" aria-label="Filter named status">
              ${(['all', 'named', 'unnamed'] as const).map(
                (mode) => html`
                  <button
                    type="button"
                    class=${`preset-btn ${this.namedFilter === mode ? 'active' : ''}`}
                    @click=${() =>
                      updateFilter(() => {
                        this.namedFilter = mode;
                      })}
                  >
                    ${mode === 'all' ? 'All' : mode === 'named' ? 'Named' : 'Unnamed'}
                  </button>
                `,
              )}
            </div>
            <select
              title="Filter by station"
              .value=${live(this.stationFilter)}
              @change=${(e: Event) => {
                const nextStation = (e.target as HTMLSelectElement).value;
                updateFilter(() => {
                  this.stationFilter = nextStation;
                  if (
                    this.showFilter &&
                    !this.availableShows().some((sh) => sh.id === this.showFilter)
                  ) {
                    this.showFilter = '';
                  }
                });
              }}
            >
              <option value="">All stations</option>
              ${this.stations.map(
                (s) =>
                  html`<option value=${s.ID} .selected=${live(s.ID === this.stationFilter)}>
                    ${s.Name}
                  </option>`,
              )}
            </select>
            ${
              shows.length > 0
                ? html`
                    <select
                      title="Filter by show"
                      .value=${live(this.showFilter)}
                      @change=${(e: Event) => {
                        const val = (e.target as HTMLSelectElement).value;
                        updateFilter(() => {
                          this.showFilter = val;
                        });
                      }}
                    >
                      <option value="">All shows</option>
                      ${shows.map(
                        (sh) =>
                          html`<option value=${sh.id} .selected=${live(sh.id === this.showFilter)}>
                            ${sh.name}
                          </option>`,
                      )}
                    </select>
                  `
                : null
            }
            <select
              title="Minimum airtime"
              .value=${live(String(this.minSpeechSec))}
              @change=${(e: Event) => {
                const val = Number((e.target as HTMLSelectElement).value) || 0;
                updateFilter(() => {
                  this.minSpeechSec = val;
                });
              }}
            >
              <option value="0">Any airtime</option>
              <option value="15">15s+ airtime</option>
              <option value="60">1m+ airtime</option>
              <option value="300">5m+ airtime</option>
            </select>
            <select
              title="Sort speakers"
              .value=${live(this.sortMode)}
              @change=${(e: Event) => {
                const val = (e.target as HTMLSelectElement).value as SortMode;
                updateFilter(() => {
                  this.sortMode = val;
                });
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
                      No matching speakers found.<br />
                      <span class="meta">
                        ${
                          this.query ||
                          this.namedFilter !== 'all' ||
                          this.stationFilter ||
                          this.showFilter ||
                          this.minSpeechSec > 0
                            ? 'Try adjusting or clearing your filters.'
                            : html`Start the <code>diarizer</code> worker (or click Backfill above) to extract speaker voiceprints.`
                        }
                      </span>
                    </div>
                  `
                : html`
                    ${
                      this.selectedIds.size > 0
                        ? html`
                            <div class="spk-bulk-bar" role="region" aria-label="Bulk speaker actions">
                              <strong>
                                ${this.selectedIds.size} speaker${this.selectedIds.size === 1 ? '' : 's'} selected
                              </strong>
                              <div class="group">
                                <button
                                  type="button"
                                  class="btn sm primary"
                                  ?disabled=${this.selectedIds.size < 2}
                                  @click=${() =>
                                    this.modals.openBulkMergeModal(
                                      this.speakers.filter((s) => this.selectedIds.has(s.id)),
                                    )}
                                >
                                  ${iconMerge} Merge selected…
                                </button>
                                <button
                                  type="button"
                                  class="btn sm danger"
                                  @click=${() =>
                                    this.modals.openConfirmDeleteModal(
                                      this.speakers.filter((s) => this.selectedIds.has(s.id)),
                                    )}
                                >
                                  ${iconTrash} Delete selected
                                </button>
                                <button
                                  type="button"
                                  class="btn sm"
                                  @click=${() => {
                                    this.selectedIds.clear();
                                    this.renderView();
                                  }}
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
                          @change=${(e: Event) => {
                            const checked = (e.target as HTMLInputElement).checked;
                            if (checked) {
                              for (const s of this.speakers) this.selectedIds.add(s.id);
                            } else {
                              for (const s of this.speakers) this.selectedIds.delete(s.id);
                            }
                            this.renderView();
                          }}
                        />
                        <span>
                          Showing ${rangeStart.toLocaleString()}–${rangeEnd.toLocaleString()} of
                          ${this.total.toLocaleString()} speakers
                        </span>
                      </label>
                    </div>

                    <div class="spk-list">
                      ${this.speakers.map((sp) => {
                        const lastMs = Date.parse(sp.last_seen_at_utc);
                        const lastText = Number.isFinite(lastMs)
                          ? `${formatDateISO(lastMs, this.timezone)} ${formatClock(lastMs, this.timezone, false)}`
                          : '';
                        const isSelected = this.selectedIds.has(sp.id);
                        const isFocused = Boolean(this.focusId) && this.focusId === sp.id;
                        const isExpanded = this.expandedIds.has(sp.id);
                        const isEditing = this.editingSpeakerId === sp.id;
                        const isPlaying = this.audio.isPlaying(sp.id);
                        const isLoadingSample = this.audio.isLoading(sp.id);
                        const activeSample = this.audio.activeSampleFor(sp.id);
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
                                  @change=${(e: Event) => {
                                    if ((e.target as HTMLInputElement).checked) {
                                      this.selectedIds.add(sp.id);
                                    } else {
                                      this.selectedIds.delete(sp.id);
                                    }
                                    this.renderView();
                                  }}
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
                                                void this.commitInlineRename(sp);
                                              }}
                                            >
                                              <input
                                                id="spk-inline-name-input"
                                                type="text"
                                                placeholder="e.g. Alex Rivera"
                                                autocomplete="off"
                                                .value=${this.editingNameDraft}
                                                @input=${(e: Event) => {
                                                  this.editingNameDraft = (
                                                    e.target as HTMLInputElement
                                                  ).value;
                                                }}
                                                @keydown=${(e: KeyboardEvent) => {
                                                  if (e.key === 'Escape') {
                                                    e.preventDefault();
                                                    this.cancelInlineRename();
                                                  }
                                                }}
                                              />
                                              <button
                                                type="submit"
                                                class="btn sm primary"
                                                ?disabled=${this.editingBusy}
                                              >
                                                ${this.editingBusy ? 'Saving…' : 'Save'}
                                              </button>
                                              <button
                                                type="button"
                                                class="btn sm"
                                                @click=${() => this.cancelInlineRename()}
                                              >
                                                Cancel
                                              </button>
                                            </form>
                                          `
                                        : html`
                                            <span
                                              class=${`spk-name ${sp.display_name ? 'named' : 'unnamed'}`}
                                              title="Double-click to rename"
                                              @dblclick=${() => this.startInlineRename(sp)}
                                            >
                                              ${sp.label}
                                            </span>
                                            <button
                                              type="button"
                                              class="spk-icon-btn"
                                              title="Quick rename"
                                              aria-label=${`Rename ${sp.label}`}
                                              @click=${() => this.startInlineRename(sp)}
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
                                      ${sp.chunk_count || sp.sample_count} chunk${(sp.chunk_count || sp.sample_count) === 1 ? '' : 's'}
                                    </span>
                                  </div>
                                  ${sp.notes ? html`<div class="spk-notes">${sp.notes}</div>` : null}
                                  <div class="spk-meta-row meta">
                                    ${
                                      sp.stations && sp.stations.length > 0
                                        ? sp.stations.map(
                                            (sid) =>
                                              html`<span class="spk-station-pill">${this.stationNames.get(sid) || sid}</span>`,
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
                                  @click=${() => void this.audio.toggleSpeakerSample(sp.id, 0)}
                                  title="Play a clear voice sample in the player dock"
                                >
                                  ${isPlaying ? iconPause : iconPlay}
                                  ${isLoadingSample ? 'Loading…' : isPlaying ? 'Pause' : 'Sample'}
                                </button>
                                <button
                                  type="button"
                                  class="btn sm"
                                  @click=${() => void this.modals.openMergeModal(sp)}
                                  title="Compare and merge with another speaker"
                                >
                                  ${iconMerge} Merge
                                </button>
                                <button
                                  type="button"
                                  class="btn sm"
                                  @click=${() =>
                                    navigateTo(
                                      this,
                                      `/search?speaker=${encodeURIComponent(sp.id)}`,
                                    )}
                                  title="Browse all transcript appearances"
                                >
                                  ${iconSearch} Appearances
                                </button>
                                <button
                                  type="button"
                                  class="btn sm"
                                  aria-expanded=${isExpanded}
                                  title=${isExpanded ? 'Hide speaker details' : 'Show quotes, notes & similar voices'}
                                  @click=${() => this.toggleExpand(sp)}
                                >
                                  ${isExpanded ? iconChevronUp : iconChevronDown}
                                </button>
                                <button
                                  type="button"
                                  class="btn sm danger"
                                  title="Delete speaker and voiceprints"
                                  aria-label=${`Delete ${sp.label}`}
                                  @click=${() => this.modals.openConfirmDeleteModal([sp])}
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
                                        “${this.audio.sampleQuoteFor(sp.id)}”
                                      </span>
                                      ${
                                        activeSample.total > 1
                                          ? html`
                                              <button
                                                type="button"
                                                class="btn sm"
                                                ?disabled=${isLoadingSample}
                                                @click=${() =>
                                                  void this.audio.toggleSpeakerSample(sp.id, 1)}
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

                            ${isExpanded ? this.renderExpandedDetail(sp) : null}
                          </article>
                        `;
                      })}
                    </div>

                    ${
                      totalPages > 1
                        ? html`
                            <nav class="spk-pagination" aria-label="Speaker list pagination">
                              <span class="meta">
                                Page ${this.page} of ${totalPages}
                              </span>
                              <div class="group">
                                <button
                                  type="button"
                                  class="btn sm"
                                  ?disabled=${this.page <= 1}
                                  @click=${() => {
                                    this.clearFocus();
                                    this.page = Math.max(1, this.page - 1);
                                    this.pushFilterURL();
                                    void this.loadAll();
                                  }}
                                >
                                  ${iconChevronLeft} Previous
                                </button>
                                <button
                                  type="button"
                                  class="btn sm"
                                  ?disabled=${this.page >= totalPages}
                                  @click=${() => {
                                    this.clearFocus();
                                    this.page = Math.min(totalPages, this.page + 1);
                                    this.pushFilterURL();
                                    void this.loadAll();
                                  }}
                                >
                                  Next ${iconChevronRight}
                                </button>
                              </div>
                            </nav>
                          `
                        : null
                    }
                  `
          }
        </section>
      </div>
      <dialog class="spk-modal" id="spk-modal" aria-label="Manage speaker"></dialog>
    `;
  }
}

customElements.define('otr-speakers', OtrSpeakers);
