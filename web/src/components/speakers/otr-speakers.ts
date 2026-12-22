import { html, type TemplateResult } from 'lit-html';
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
import { withBase } from '../../lib/base';
import { OtrElement } from '../../lib/element';
import { isAbortError } from '../../lib/http';
import { queryCache, queryKeys } from '../../lib/query';
import { playerController } from '../../player-controller';
import { createSheet, sharedStyles } from '../../shared-styles';
import speakersCSS from './otr-speakers.css?inline';
import { SpeakerAudioController } from './speaker-audio';
import { ENTITY_LINK_DISABLED, renderSpeakerDetailView } from './speaker-detail-view';
import {
  buildSpeakersQuery,
  type NamedFilter,
  parseSpeakersQuery,
  type SortMode,
} from './speaker-helpers';
import { renderSpeakersList } from './speaker-list-view';
import { SpeakerModalController } from './speaker-modals';
import { renderSpeakersToolbar } from './speaker-toolbar';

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
    const next = withBase(qs ? `/speakers?${qs}` : '/speakers');
    if (`${window.location.pathname}${window.location.search}` !== next) {
      window.history.replaceState({}, '', next);
    }
  }

  private updateFilter(fn: () => void): void {
    fn();
    this.clearFocus();
    this.page = 1;
    this.pushFilterURL();
    void this.loadAll();
  }

  private handleQueryInput(value: string): void {
    this.query = value;
    if (this.searchTimer != null) window.clearTimeout(this.searchTimer);
    this.searchTimer = window.setTimeout(() => {
      this.searchTimer = null;
      this.clearFocus();
      this.page = 1;
      this.pushFilterURL();
      void this.loadAll();
    }, 200);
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

  private renderExpandedDetail(sp: Speaker): TemplateResult {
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
    const hasActiveFilters = Boolean(
      this.query ||
        this.namedFilter !== 'all' ||
        this.stationFilter ||
        this.showFilter ||
        this.minSpeechSec > 0,
    );

    return html`
      <div class="stack">
        ${renderSpeakersToolbar(
          {
            stats: this.stats,
            statsEnabled: this.statsEnabled,
            duplicateCount: this.duplicateCount,
            backfillBusy: this.backfillBusy,
            query: this.query,
            namedFilter: this.namedFilter,
            stationFilter: this.stationFilter,
            showFilter: this.showFilter,
            minSpeechSec: this.minSpeechSec,
            sortMode: this.sortMode,
            stations: this.stations,
            shows: this.availableShows(),
            errMsg: this.errMsg,
            infoMsg: this.infoMsg,
          },
          {
            onOpenDuplicates: () => void this.modals.openDuplicatesModal(),
            onOpenConsolidate: () =>
              void this.modals.openConsolidateModal(this.stats?.vector_ready ?? true),
            onBackfill: () => void this.handleBackfill(),
            onQueryInput: (val) => this.handleQueryInput(val),
            onNamedFilterChange: (mode) =>
              this.updateFilter(() => {
                this.namedFilter = mode;
              }),
            onStationFilterChange: (nextStation) =>
              this.updateFilter(() => {
                this.stationFilter = nextStation;
                if (
                  this.showFilter &&
                  !this.availableShows().some((sh) => sh.id === this.showFilter)
                ) {
                  this.showFilter = '';
                }
              }),
            onShowFilterChange: (showId) =>
              this.updateFilter(() => {
                this.showFilter = showId;
              }),
            onMinSpeechChange: (sec) =>
              this.updateFilter(() => {
                this.minSpeechSec = sec;
              }),
            onSortModeChange: (mode) =>
              this.updateFilter(() => {
                this.sortMode = mode;
              }),
          },
        )}

        ${renderSpeakersList(
          {
            speakers: this.speakers,
            total: this.total,
            page: this.page,
            pageSize: PAGE_SIZE,
            loading: this.loading,
            hasActiveFilters,
            timezone: this.timezone,
            stationNames: this.stationNames,
            selectedIds: this.selectedIds,
            expandedIds: this.expandedIds,
            focusId: this.focusId,
            editingSpeakerId: this.editingSpeakerId,
            editingNameDraft: this.editingNameDraft,
            editingBusy: this.editingBusy,
            audio: this.audio,
          },
          {
            onBulkMerge: () =>
              this.modals.openBulkMergeModal(
                this.speakers.filter((s) => this.selectedIds.has(s.id)),
              ),
            onBulkDelete: () =>
              this.modals.openConfirmDeleteModal(
                this.speakers.filter((s) => this.selectedIds.has(s.id)),
              ),
            onClearSelection: () => {
              this.selectedIds.clear();
              this.renderView();
            },
            onToggleSelectAll: (checked) => {
              if (checked) {
                for (const s of this.speakers) this.selectedIds.add(s.id);
              } else {
                for (const s of this.speakers) this.selectedIds.delete(s.id);
              }
              this.renderView();
            },
            onToggleSelect: (id, checked) => {
              if (checked) {
                this.selectedIds.add(id);
              } else {
                this.selectedIds.delete(id);
              }
              this.renderView();
            },
            onStartInlineRename: (sp) => this.startInlineRename(sp),
            onEditingNameInput: (val) => {
              this.editingNameDraft = val;
            },
            onCommitInlineRename: (sp) => void this.commitInlineRename(sp),
            onCancelInlineRename: () => this.cancelInlineRename(),
            onToggleSample: (id, stepDelta) => void this.audio.toggleSpeakerSample(id, stepDelta),
            onOpenMerge: (sp) => void this.modals.openMergeModal(sp),
            onSearchAppearances: (id) =>
              navigateTo(this, `/search?speaker=${encodeURIComponent(id)}`),
            onToggleExpand: (sp) => this.toggleExpand(sp),
            onDeleteSpeaker: (sp) => this.modals.openConfirmDeleteModal([sp]),
            onPageChange: (nextPage) => {
              this.clearFocus();
              this.page = nextPage;
              this.pushFilterURL();
              void this.loadAll();
            },
            renderExpandedDetail: (sp) => this.renderExpandedDetail(sp),
          },
        )}
      </div>
      <dialog class="spk-modal" id="spk-modal" aria-label="Manage speaker"></dialog>
    `;
  }
}

customElements.define('otr-speakers', OtrSpeakers);
