import { html } from 'lit-html';
import { unsafeHTML } from 'lit-html/directives/unsafe-html.js';
import {
  bulkDeleteSpeakers,
  deleteSpeaker,
  fetchSpeakerDetail,
  fetchSpeakerDuplicates,
  fetchSpeakerStats,
  fetchSpeakers,
  fetchStatus,
  mergeSpeaker,
  type Speaker,
  type SpeakerDetail,
  type SpeakerDuplicatePair,
  type SpeakerStats,
  type StationShowRef,
  type StationView,
  type TranscriptEntity,
  type TranscriptSegment,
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
  iconClose,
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
import { highlightText } from '../../transcript-layout';
import speakersCSS from './otr-speakers.css?inline';
import {
  buildSpeakersQuery,
  diarizationProgressPct,
  type NamedFilter,
  parseSpeakersQuery,
  pickOrderedSamples,
  type SortMode,
  segmentDurationSec,
  speakerAvatarTone,
  speakerInitials,
} from './speaker-helpers';

const speakersSheet = createSheet(speakersCSS);
const PAGE_SIZE = 50;
const ENTITY_LINK_DISABLED = '-';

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
  private bodyEl!: HTMLElement;
  private loadingDetailIds = new Set<string>();
  private expandedIds = new Set<string>();
  private selectedIds = new Set<string>();
  private sampleIndexBySpeaker = new Map<string, number>();

  private editingSpeakerId: string | null = null;
  private editingNameDraft = '';
  private editingBusy = false;
  private notesSavingId: string | null = null;
  private linkSavingId: string | null = null;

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
    this.signal.addEventListener('abort', () => {
      if (this.searchTimer != null) {
        window.clearTimeout(this.searchTimer);
        this.searchTimer = null;
      }
      this.stopStatsPolling();
    });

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
    this.applyQueryFromURL();
    void this.init();
  }

  public syncRoute(): void {
    this.applyQueryFromURL();
    void this.loadAll();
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
      const card = this.bodyEl.querySelector<HTMLElement>(
        `[data-speaker-id="${CSS.escape(speakerId)}"]`,
      );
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
    this.renderSpeakers();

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
        this.renderSpeakers();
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
      this.renderSpeakers();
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
      this.renderSpeakers();
    } catch {
      // Ignore transient poll errors.
    }
  }

  private async handleBackfill(): Promise<void> {
    this.backfillBusy = true;
    this.infoMsg = '';
    this.errMsg = '';
    this.renderSpeakers();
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
      this.renderSpeakers();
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
          this.renderSpeakers();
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

  private orderedSamplesFor(speakerId: string): TranscriptSegment[] {
    const detail = this.getCachedDetail(speakerId);
    if (!detail) return [];
    return pickOrderedSamples(detail.recent_segments);
  }

  private activeSampleFor(speakerId: string): {
    seg: TranscriptSegment | null;
    index: number;
    total: number;
  } {
    const samples = this.orderedSamplesFor(speakerId);
    if (samples.length === 0) return { seg: null, index: 0, total: 0 };
    const idx = (this.sampleIndexBySpeaker.get(speakerId) ?? 0) % samples.length;
    return { seg: samples[idx], index: idx, total: samples.length };
  }

  private sampleQuoteFor(speakerId: string): string {
    const { seg } = this.activeSampleFor(speakerId);
    if (!seg?.text) return '';
    const txt = seg.text.trim();
    return txt.length > 140 ? `${txt.slice(0, 140)}…` : txt;
  }

  private async toggleSpeakerSample(speakerId: string, stepDelta = 0): Promise<void> {
    if (!speakerId) return;
    if (
      stepDelta === 0 &&
      this.playingSpeakerId === speakerId &&
      playerController.getSnapshot().playing
    ) {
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
      const samples = detail ? pickOrderedSamples(detail.recent_segments) : [];
      if (samples.length === 0) {
        this.playingSpeakerId = null;
        this.errMsg = 'No audio segment available for this speaker.';
        return;
      }
      const cur = this.sampleIndexBySpeaker.get(speakerId) ?? 0;
      const nextIdx = (cur + stepDelta + samples.length) % samples.length;
      this.sampleIndexBySpeaker.set(speakerId, nextIdx);
      await this.playSegmentInternal(samples[nextIdx]);
    } catch (err) {
      this.playingSpeakerId = null;
      this.errMsg = err instanceof Error ? err.message : 'Could not play voice sample';
    } finally {
      this.loadingSampleId = null;
      this.renderSpeakers();
      this.rerenderModal?.();
    }
  }

  private async playSpecificSegment(speakerId: string, seg: TranscriptSegment): Promise<void> {
    playerController.unlockAudio();
    this.loadingSampleId = speakerId;
    this.playingSpeakerId = speakerId;
    const samples = this.orderedSamplesFor(speakerId);
    const idx = samples.findIndex((s) => s.id === seg.id);
    if (idx >= 0) this.sampleIndexBySpeaker.set(speakerId, idx);
    this.renderSpeakers();
    try {
      await this.playSegmentInternal(seg);
    } catch (err) {
      this.playingSpeakerId = null;
      this.errMsg = err instanceof Error ? err.message : 'Could not play voice sample';
    } finally {
      this.loadingSampleId = null;
      this.renderSpeakers();
    }
  }

  private async playSegmentInternal(sample: TranscriptSegment): Promise<void> {
    const startMs = Date.parse(sample.started_at_utc);
    const dateStr = formatDateISO(startMs, this.timezone);
    const params = new URLSearchParams({
      station: sample.station_id,
      date: dateStr,
      at: new Date(Math.max(0, startMs - 300)).toISOString(),
    });
    await playerController.openFromRouteSearch(params.toString());
  }

  private listenUrlForSegment(seg: TranscriptSegment): string {
    const startMs = Date.parse(seg.started_at_utc);
    const dateStr = formatDateISO(startMs, this.timezone);
    const params = new URLSearchParams({
      station: seg.station_id,
      date: dateStr,
      at: new Date(Math.max(0, startMs - 300)).toISOString(),
    });
    return `/listen?${params.toString()}`;
  }

  private startInlineRename(sp: Speaker): void {
    this.editingSpeakerId = sp.id;
    this.editingNameDraft = sp.display_name || '';
    this.editingBusy = false;
    this.renderSpeakers();
    queueMicrotask(() => {
      const input = this.bodyEl.querySelector<HTMLInputElement>('#spk-inline-name-input');
      input?.focus();
      input?.select();
    });
  }

  private cancelInlineRename(): void {
    this.editingSpeakerId = null;
    this.editingNameDraft = '';
    this.editingBusy = false;
    this.renderSpeakers();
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
    this.renderSpeakers();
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
      this.renderSpeakers();
    }
  }

  private async saveSpeakerNotes(sp: Speaker, notes: string): Promise<void> {
    this.notesSavingId = sp.id;
    this.errMsg = '';
    this.renderSpeakers();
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
      this.renderSpeakers();
    }
  }

  private async saveSpeakerEntityLink(sp: Speaker, rawEntity: string): Promise<void> {
    this.linkSavingId = sp.id;
    this.errMsg = '';
    this.renderSpeakers();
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
      this.renderSpeakers();
    }
  }

  private playMentionOccurrence(occ: TranscriptEntity): void {
    const startMs = Date.parse(occ.started_at_utc);
    if (!Number.isFinite(startMs)) return;
    const jumpMs = Math.max(0, startMs - 3_000);
    const dateStr = formatDateISO(jumpMs, this.timezone);
    const params = new URLSearchParams({
      station: occ.station_id,
      date: dateStr,
      at: new Date(jumpMs).toISOString(),
    });
    playerController.unlockAudio();
    void playerController.openFromRouteSearch(params.toString());
  }

  private listenUrlForMention(occ: TranscriptEntity): string {
    const startMs = Date.parse(occ.started_at_utc);
    const jumpMs = Math.max(0, startMs - 3_000);
    const dateStr = formatDateISO(jumpMs, this.timezone);
    const params = new URLSearchParams({
      station: occ.station_id,
      date: dateStr,
      at: new Date(jumpMs).toISOString(),
    });
    return `/listen?${params.toString()}`;
  }

  private toggleExpand(sp: Speaker): void {
    if (this.expandedIds.has(sp.id)) {
      this.expandedIds.delete(sp.id);
      this.renderSpeakers();
      return;
    }
    this.expandedIds.add(sp.id);
    if (!this.getCachedDetail(sp.id)) {
      this.loadingDetailIds.add(sp.id);
    }
    this.renderSpeakers();
    void this.ensureSpeakerDetail(sp.id).finally(() => {
      this.loadingDetailIds.delete(sp.id);
      this.renderSpeakers();
    });
  }

  private closeModal(): void {
    this.rerenderModal = null;
    if (this.modalEl.open) this.modalEl.close();
  }

  private renderSampleControls(speakerId: string, label: string) {
    const isPlaying = this.playingSpeakerId === speakerId && playerController.getSnapshot().playing;
    const isLoading = this.loadingSampleId === speakerId;
    const { index, total } = this.activeSampleFor(speakerId);
    return html`
      <div class="group">
        <button
          type="button"
          class=${`btn sm ${isPlaying ? 'primary' : ''}`}
          ?disabled=${isLoading || !speakerId}
          title=${isPlaying ? `Pause ${label}` : `Listen to voice sample of ${label}`}
          @click=${() => void this.toggleSpeakerSample(speakerId, 0)}
        >
          ${isPlaying ? iconPause : iconPlay}
          ${isLoading ? 'Loading…' : isPlaying ? 'Pause' : 'Listen'}
        </button>
        ${
          total > 1
            ? html`
                <button
                  type="button"
                  class="btn sm"
                  ?disabled=${isLoading}
                  title="Play another voice sample"
                  @click=${() => void this.toggleSpeakerSample(speakerId, 1)}
                >
                  Next (${index + 1}/${total})
                </button>
              `
            : null
        }
      </div>
    `;
  }

  private async openMergeModal(sp: Speaker, preselectedOther?: Speaker): Promise<void> {
    let detail: SpeakerDetail | null = this.getCachedDetail(sp.id) ?? null;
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
      this.renderLit(
        html`<h3>Merge ${sp.label}</h3><p class="meta">Loading similar voices…</p>`,
        this.modalEl,
      );
      if (!this.modalEl.open) this.modalEl.showModal();
      detail = await this.ensureSpeakerDetail(sp.id);
    } else if (!this.modalEl.open) {
      this.modalEl.showModal();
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
          { signal: this.signal, staleTimeMs: 15_000 },
        );
        pickerResults = (res.speakers || []).filter((o) => o.id !== sp.id);
      } catch {
        pickerResults = [];
      } finally {
        pickerLoading = false;
        this.rerenderModal?.();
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
        this.selectedIds.delete(sourceId);
        this.expandedIds.delete(sourceId);
        if (this.focusId === sourceId) {
          this.clearFocus();
          this.pushFilterURL();
        }
        this.closeModal();
        this.infoMsg = `Merged into ${keptLabel}.`;
        await this.loadAll();
      } catch (err) {
        modalErr = err instanceof Error ? err.message : 'Merge failed';
        mergeBusy = false;
        renderModal();
      }
    };

    const renderModal = () => {
      const mainQuote = this.sampleQuoteFor(sp.id);
      const selectedQuote = selectedOther ? this.sampleQuoteFor(selectedOther.id) : '';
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

      this.renderLit(
        html`
          <div class="spk-modal-head">
            <h3>Merge speakers</h3>
            <button type="button" class="spk-icon-btn" aria-label="Close" @click=${() => this.closeModal()}>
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
            ${this.renderSampleControls(sp.id, sp.label)}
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
                              <span class="meta">
                                ${Math.round(sim.similarity * 100)}% voice similarity ·
                                ${formatHumanDuration(Math.round(sim.speaker.total_speech_sec))} airtime
                              </span>
                            </div>
                            ${this.renderSampleControls(sim.speaker.id, sim.speaker.label)}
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
                                if (!this.getCachedDetail(cand.id)) {
                                  void this.ensureSpeakerDetail(cand.id).then(() => {
                                    this.rerenderModal?.();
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
                          ${this.renderSampleControls(selectedOther.id, selectedOther.label)}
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
              <button type="button" class="btn sm" @click=${() => this.closeModal()}>Cancel</button>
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

    this.rerenderModal = renderModal;
    this.modalEl.addEventListener(
      'close',
      () => {
        if (pickerTimer != null) window.clearTimeout(pickerTimer);
        this.rerenderModal = null;
      },
      { once: true },
    );
    renderModal();
    void searchCandidates('');

    if (selectedOther && !this.getCachedDetail(selectedOther.id)) {
      void this.ensureSpeakerDetail(selectedOther.id).then(() => this.rerenderModal?.());
    }
    if (detail && detail.similar.length > 0) {
      void Promise.all(detail.similar.map((s) => this.ensureSpeakerDetail(s.speaker.id))).then(() =>
        this.rerenderModal?.(),
      );
    }
  }

  private async openDuplicatesModal(): Promise<void> {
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
      void Promise.all([...preloadIds].map((id) => this.ensureSpeakerDetail(id))).then(() =>
        this.rerenderModal?.(),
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
          { signal: this.signal, staleTimeMs: 30_000 },
        );
        pairs = res.pairs || [];
        this.duplicateCount = pairs.length;
        // Preload details for first 6 pairs so quotes render quickly.
        preloadPairDetails();
      } catch (err) {
        modalErr = err instanceof Error ? err.message : 'Failed to load duplicate speakers';
      } finally {
        loading = false;
        this.rerenderModal?.();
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
        if (this.focusId === source.id) {
          this.clearFocus();
          this.pushFilterURL();
        }
        pairs = pairs.filter(
          (item) => item.speaker_a.id !== source.id && item.speaker_b.id !== source.id,
        );
        this.duplicateCount = pairs.length;
        changed = true;
        this.infoMsg = `Merged ${source.label} into ${target.label}.`;
        preloadPairDetails();
      } catch (err) {
        modalErr = err instanceof Error ? err.message : 'Merge failed';
      } finally {
        busyKey = '';
        this.rerenderModal?.();
      }
    };

    const renderModal = () => {
      const visible = pairs.filter((p) => !skippedKeys.has(pairKey(p)));
      this.renderLit(
        html`
          <div class="spk-modal-head">
            <h3>Review possible duplicates</h3>
            <button type="button" class="spk-icon-btn" aria-label="Close" @click=${() => this.closeModal()}>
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
                        const quoteA = this.sampleQuoteFor(p.speaker_a.id);
                        const quoteB = this.sampleQuoteFor(p.speaker_b.id);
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
                                ${this.renderSampleControls(p.speaker_a.id, p.speaker_a.label)}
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
                                ${this.renderSampleControls(p.speaker_b.id, p.speaker_b.label)}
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
            <button type="button" class="btn sm primary" @click=${() => this.closeModal()}>
              Done
            </button>
          </div>
        `,
        this.modalEl,
      );
    };

    this.rerenderModal = renderModal;
    this.modalEl.addEventListener(
      'close',
      () => {
        this.rerenderModal = null;
        if (changed) void this.loadAll();
      },
      { once: true },
    );
    renderModal();
    if (!this.modalEl.open) this.modalEl.showModal();
    void loadPairs();
  }

  private openBulkMergeModal(): void {
    const selected = this.speakers.filter((s) => this.selectedIds.has(s.id));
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
            if (this.focusId === src.id) {
              this.clearFocus();
              this.pushFilterURL();
            }
          }
          queryCache.invalidate(queryKeys.speakers);
          this.selectedIds.clear();
          this.closeModal();
          this.infoMsg = `Merged ${sources.length} speaker${sources.length === 1 ? '' : 's'} into ${target.label}.`;
          await this.loadAll();
        } catch (err) {
          modalErr = err instanceof Error ? err.message : 'Bulk merge failed';
          busy = false;
          renderModal();
        }
      };

      this.renderLit(
        html`
          <div class="spk-modal-head">
            <h3>Merge ${selected.length} selected speakers</h3>
            <button type="button" class="spk-icon-btn" aria-label="Close" @click=${() => this.closeModal()}>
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
              <button type="button" class="btn sm" @click=${() => this.closeModal()}>Cancel</button>
              <button type="submit" class="btn sm primary" ?disabled=${busy}>
                ${busy ? 'Merging…' : `Merge into ${target.label}`}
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
    if (!this.modalEl.open) this.modalEl.showModal();
  }

  private openConfirmDeleteModal(targets: Speaker[]): void {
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
            for (const id of ids) {
              this.selectedIds.delete(id);
              this.expandedIds.delete(id);
              if (this.focusId === id) {
                this.clearFocus();
                this.pushFilterURL();
              }
            }
            this.infoMsg = `Deleted ${res.deleted} speaker${res.deleted === 1 ? '' : 's'}.`;
          } else {
            await deleteSpeaker(targets[0].id);
            queryCache.invalidate(queryKeys.speakers);
            this.selectedIds.delete(targets[0].id);
            this.expandedIds.delete(targets[0].id);
            if (this.focusId === targets[0].id) {
              this.clearFocus();
              this.pushFilterURL();
            }
            this.infoMsg = `Deleted ${targets[0].label}.`;
          }
          this.closeModal();
          await this.loadAll();
        } catch (err) {
          modalErr = err instanceof Error ? err.message : 'Delete failed';
          busy = false;
          renderModal();
        }
      };

      this.renderLit(
        html`
          <div class="spk-modal-head">
            <h3>${title}</h3>
            <button type="button" class="spk-icon-btn" aria-label="Close" @click=${() => this.closeModal()}>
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
            <button type="button" class="btn sm" @click=${() => this.closeModal()}>Cancel</button>
            <button type="button" class="btn sm danger" ?disabled=${busy} @click=${() => void onConfirm()}>
              ${iconTrash} ${busy ? 'Deleting…' : isBulk ? `Delete ${targets.length}` : 'Delete'}
            </button>
          </div>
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
    if (!this.modalEl.open) this.modalEl.showModal();
  }

  private renderExpandedDetail(sp: Speaker) {
    const isLoading = this.loadingDetailIds.has(sp.id);
    const detail = this.getCachedDetail(sp.id);
    if (isLoading && !detail) {
      return html`<div class="spk-detail"><span class="meta">Loading speaker profile…</span></div>`;
    }
    if (!detail) {
      return html`<div class="spk-detail"><span class="meta">Could not load speaker details.</span></div>`;
    }
    const samples = pickOrderedSamples(detail.recent_segments).slice(0, 5);
    const showBreakdown = detail.show_breakdown || [];
    const maxShowSec = Math.max(1, ...showBreakdown.map((s) => s.speech_sec || 0));
    const mentions = detail.mentions;
    const recentMentions = mentions?.recent_mentions || [];
    const firstMs = Date.parse(sp.first_seen_at_utc);
    const firstText = Number.isFinite(firstMs)
      ? `${formatDateISO(firstMs, this.timezone)} ${formatClock(firstMs, this.timezone, false)}`
      : '';
    const notesFormId = `spk-notes-${sp.id}`;
    const linkFormId = `spk-link-${sp.id}`;

    const onNotesSubmit = (e: Event) => {
      e.preventDefault();
      const form = e.target as HTMLFormElement;
      const ta = form.querySelector<HTMLTextAreaElement>('textarea');
      void this.saveSpeakerNotes(sp, ta?.value || '');
    };

    const onLinkSubmit = (e: Event) => {
      e.preventDefault();
      const form = e.target as HTMLFormElement;
      const input = form.querySelector<HTMLInputElement>('input[name="linked_entity"]');
      void this.saveSpeakerEntityLink(sp, input?.value || '');
    };

    return html`
      <div class="spk-detail">
        <div class="spk-detail-grid">
          <div class="spk-detail-box">
            <span class="spk-detail-label">Profile & Notes</span>
            <div class="spk-meta-row meta">
              ${firstText ? html`<span>First seen: ${firstText}</span>` : null}
              <span>${sp.sample_count} voiceprint sample${sp.sample_count === 1 ? '' : 's'}</span>
              ${sp.embedding_model ? html`<code>${sp.embedding_model}</code>` : null}
            </div>
            <form id=${notesFormId} @submit=${onNotesSubmit}>
              <textarea
                rows="2"
                style="width:100%;"
                placeholder="Role, show, affiliation…"
                .value=${sp.notes || ''}
              ></textarea>
              <div class="group" style="margin-top:var(--space-1-5);justify-content:flex-end;">
                <button
                  type="submit"
                  class="btn sm"
                  ?disabled=${this.notesSavingId === sp.id}
                >
                  ${this.notesSavingId === sp.id ? 'Saving…' : 'Save notes'}
                </button>
              </div>
            </form>
          </div>

          <div class="spk-detail-box">
            <span class="spk-detail-label">
              Closest voice matches (${detail.similar.length})
            </span>
            ${
              detail.similar.length === 0
                ? html`<span class="meta">No similar voiceprints detected.</span>`
                : html`
                    <div class="spk-quote-list">
                      ${detail.similar.slice(0, 4).map(
                        (sim) => html`
                          <div class="spk-quote-row">
                            <div class="spk-quote-body">
                              <strong>${sim.speaker.label}</strong>
                              <span class="spk-quote-meta">
                                ${Math.round(sim.similarity * 100)}% similarity ·
                                ${formatHumanDuration(Math.round(sim.speaker.total_speech_sec))}
                              </span>
                            </div>
                            <button
                              type="button"
                              class="btn sm"
                              @click=${() => void this.openMergeModal(sp, sim.speaker)}
                            >
                              ${iconMerge} Compare
                            </button>
                          </div>
                        `,
                      )}
                    </div>
                  `
            }
          </div>
        </div>

        ${
          showBreakdown.length > 0
            ? html`
                <div class="spk-detail-box">
                  <div class="spk-detail-head">
                    <span class="spk-detail-label">Airtime by show (${showBreakdown.length})</span>
                    <button
                      type="button"
                      class="btn sm"
                      @click=${() => navigateTo(this, `/search?speaker=${encodeURIComponent(sp.id)}`)}
                    >
                      ${iconSearch} Search everything they said
                    </button>
                  </div>
                  <div class="spk-show-bars">
                    ${showBreakdown.slice(0, 6).map((row) => {
                      const pct = Math.max(4, Math.round((row.speech_sec / maxShowSec) * 100));
                      const stName = this.stationNames.get(row.station_id) || row.station_id;
                      const showLabel = row.show_name || row.show_id || 'Unscheduled';
                      return html`
                        <div class="spk-show-row">
                          <div class="spk-show-row-top">
                            <span class="spk-show-title">
                              <strong>${showLabel}</strong>
                              <span class="meta">· ${stName}</span>
                            </span>
                            <span class="meta">
                              ${formatHumanDuration(Math.round(row.speech_sec))} · ${row.segment_count} seg${row.segment_count === 1 ? '' : 's'}
                            </span>
                          </div>
                          <div class="spk-show-track">
                            <div class="spk-show-fill" style=${`width:${pct}%`}></div>
                          </div>
                        </div>
                      `;
                    })}
                  </div>
                </div>
              `
            : null
        }

        <div class="spk-detail-box">
          <div class="spk-detail-head">
            <span class="spk-detail-label">Voice samples (${samples.length})</span>
            ${
              showBreakdown.length === 0
                ? html`
                    <button
                      type="button"
                      class="btn sm"
                      @click=${() => navigateTo(this, `/search?speaker=${encodeURIComponent(sp.id)}`)}
                    >
                      ${iconSearch} Search everything they said
                    </button>
                  `
                : null
            }
          </div>
          ${
            samples.length === 0
              ? html`<span class="meta">No recent transcript segments available.</span>`
              : html`
                  <div class="spk-quote-list">
                    ${samples.map((seg) => {
                      const ms = Date.parse(seg.started_at_utc);
                      const ts = Number.isFinite(ms)
                        ? `${formatDateISO(ms, this.timezone)} ${formatClock(ms, this.timezone, false)}`
                        : '';
                      const dur = Math.round(segmentDurationSec(seg));
                      const stName = this.stationNames.get(seg.station_id) || seg.station_id;
                      return html`
                        <div class="spk-quote-row">
                          <div class="spk-quote-body">
                            <span class="spk-quote-meta">
                              ${ts}${stName ? ` · ${stName}` : ''}${seg.show_name ? ` · ${seg.show_name}` : ''}${dur > 0 ? ` · ${dur}s` : ''}
                            </span>
                            <span class="spk-quote-text">“${seg.text}”</span>
                          </div>
                          <div class="group">
                            <button
                              type="button"
                              class="btn sm"
                              title="Play this clip in the player dock"
                              @click=${() => void this.playSpecificSegment(sp.id, seg)}
                            >
                              ${iconPlay}
                            </button>
                            <button
                              type="button"
                              class="btn sm"
                              title="Open in Listen view"
                              @click=${() => navigateTo(this, this.listenUrlForSegment(seg))}
                            >
                              Listen
                            </button>
                          </div>
                        </div>
                      `;
                    })}
                  </div>
                `
          }
        </div>

        <div class="spk-detail-box">
          <div class="spk-detail-head">
            <div class="group">
              <span class="spk-detail-label">
                Mentioned on air${mentions ? ` (${mentions.total_mentions.toLocaleString()} total · ${mentions.mentions_30d.toLocaleString()} in 30d)` : ''}
              </span>
            </div>
            ${
              mentions?.entity_text || mentions?.entity_norm
                ? html`
                    <button
                      type="button"
                      class="btn sm"
                      @click=${() =>
                        navigateTo(
                          this,
                          `/search?q=${encodeURIComponent(mentions.entity_text || mentions.entity_norm || sp.display_name)}`,
                        )}
                    >
                      ${iconSearch} Search mentions
                    </button>
                  `
                : null
            }
          </div>

          <form id=${linkFormId} class="spk-link-form" @submit=${onLinkSubmit}>
            <input
              type="text"
              name="linked_entity"
              placeholder=${
                sp.linked_entity_norm === ENTITY_LINK_DISABLED
                  ? 'Mention auto-matching disabled (enter an entity to link…)'
                  : sp.display_name
                    ? `Auto-matched to “${sp.display_name}” (override entity…)`
                    : 'Name speaker or enter a mention entity to link…'
              }
              .value=${sp.linked_entity_norm && sp.linked_entity_norm !== ENTITY_LINK_DISABLED ? sp.linked_entity_norm : ''}
            />
            <button
              type="submit"
              class="btn sm"
              ?disabled=${this.linkSavingId === sp.id}
            >
              ${this.linkSavingId === sp.id ? 'Linking…' : 'Link entity'}
            </button>
            ${
              sp.linked_entity_norm
                ? html`
                    <button
                      type="button"
                      class="btn sm"
                      title="Reset to automatic name/alias mention matching"
                      ?disabled=${this.linkSavingId === sp.id}
                      @click=${() => void this.saveSpeakerEntityLink(sp, '')}
                    >
                      Auto
                    </button>
                  `
                : null
            }
            ${
              sp.linked_entity_norm !== ENTITY_LINK_DISABLED &&
              (sp.display_name || sp.linked_entity_norm)
                ? html`
                    <button
                      type="button"
                      class="btn sm"
                      title="Disable automatic mention matching for this speaker"
                      ?disabled=${this.linkSavingId === sp.id}
                      @click=${() => void this.saveSpeakerEntityLink(sp, ENTITY_LINK_DISABLED)}
                    >
                      Unlink
                    </button>
                  `
                : null
            }
          </form>

          ${
            !mentions
              ? html`<span class="meta">${
                  sp.linked_entity_norm === ENTITY_LINK_DISABLED
                    ? 'Auto-matching is disabled for this speaker. Click Auto or enter an entity above to re-enable mentions.'
                    : 'Name this speaker (or set an explicit linked entity above) to see when other broadcasts talk about them.'
                }</span>`
              : recentMentions.length === 0
                ? html`<span class="meta">No on-air mentions recorded for “${mentions.entity_text || mentions.entity_norm}” yet.</span>`
                : html`
                    <div class="spk-quote-list">
                      ${recentMentions.slice(0, 6).map((occ) => {
                        const ms = Date.parse(occ.started_at_utc);
                        const ts = Number.isFinite(ms)
                          ? `${formatDateISO(ms, this.timezone)} ${formatClock(ms, this.timezone, false)}`
                          : '';
                        const stName = this.stationNames.get(occ.station_id) || occ.station_id;
                        return html`
                          <div class="spk-quote-row">
                            <div class="spk-quote-body">
                              <span class="spk-quote-meta">
                                ${ts}${stName ? ` · ${stName}` : ''}${occ.show_name ? ` · ${occ.show_name}` : ''}
                              </span>
                              <span class="spk-quote-text">${unsafeHTML(highlightText(occ.snippet, occ.entity_text))}</span>
                            </div>
                            <div class="group">
                              <button
                                type="button"
                                class="btn sm"
                                title="Play mention in the player dock"
                                @click=${() => this.playMentionOccurrence(occ)}
                              >
                                ${iconPlay}
                              </button>
                              <button
                                type="button"
                                class="btn sm"
                                title="Open in Listen view"
                                @click=${() => navigateTo(this, this.listenUrlForMention(occ))}
                              >
                                Listen
                              </button>
                            </div>
                          </div>
                        `;
                      })}
                    </div>
                  `
          }
        </div>
      </div>
    `;
  }

  private renderSpeakers(): void {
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
                        @click=${() => void this.openDuplicatesModal()}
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
              .value=${this.stationFilter}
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
              ${this.stations.map((s) => html`<option value=${s.ID}>${s.Name}</option>`)}
            </select>
            ${
              shows.length > 0
                ? html`
                    <select
                      title="Filter by show"
                      .value=${this.showFilter}
                      @change=${(e: Event) => {
                        const val = (e.target as HTMLSelectElement).value;
                        updateFilter(() => {
                          this.showFilter = val;
                        });
                      }}
                    >
                      <option value="">All shows</option>
                      ${shows.map((sh) => html`<option value=${sh.id}>${sh.name}</option>`)}
                    </select>
                  `
                : null
            }
            <select
              title="Minimum airtime"
              .value=${String(this.minSpeechSec)}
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
              .value=${this.sortMode}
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
                                  @click=${() => this.openBulkMergeModal()}
                                >
                                  ${iconMerge} Merge selected…
                                </button>
                                <button
                                  type="button"
                                  class="btn sm danger"
                                  @click=${() =>
                                    this.openConfirmDeleteModal(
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
                                    this.renderSpeakers();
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
                            this.renderSpeakers();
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
                        const isPlaying =
                          this.playingSpeakerId === sp.id && playerController.getSnapshot().playing;
                        const isLoadingSample = this.loadingSampleId === sp.id;
                        const activeSample = this.activeSampleFor(sp.id);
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
                                    this.renderSpeakers();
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
                                  @click=${() => void this.toggleSpeakerSample(sp.id, 0)}
                                  title="Play a clear voice sample in the player dock"
                                >
                                  ${isPlaying ? iconPause : iconPlay}
                                  ${isLoadingSample ? 'Loading…' : isPlaying ? 'Pause' : 'Sample'}
                                </button>
                                <button
                                  type="button"
                                  class="btn sm"
                                  @click=${() => void this.openMergeModal(sp)}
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
                                  @click=${() => this.openConfirmDeleteModal([sp])}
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
                                        “${this.sampleQuoteFor(sp.id)}”
                                      </span>
                                      ${
                                        activeSample.total > 1
                                          ? html`
                                              <button
                                                type="button"
                                                class="btn sm"
                                                ?disabled=${isLoadingSample}
                                                @click=${() => void this.toggleSpeakerSample(sp.id, 1)}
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
      `,
      this.bodyEl,
    );
  }
}

customElements.define('otr-speakers', OtrSpeakers);
