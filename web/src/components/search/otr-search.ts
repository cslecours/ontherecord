import { html, type TemplateResult } from 'lit-html';
import { live } from 'lit-html/directives/live.js';
import { unsafeHTML } from 'lit-html/directives/unsafe-html.js';
import {
  type EmbeddingStatus,
  fetchEmbeddingStatus,
  fetchSearch,
  fetchSpeakerDetail,
  fetchSpeakers,
  fetchStatus,
  type SearchHit,
  type SearchMode,
  type SearchTimelineBucket,
  type Speaker,
  type StationView,
} from '../../api';
import { sanitizeHeadline } from '../../dom';
import { iconHelp, iconPlay, iconQuote, iconSearch } from '../../icons';
import { computeDatePreset, type DatePreset, detectDatePreset } from '../../lib/editorial';
import { OtrElement } from '../../lib/element';
import { formatClock, formatDateISO } from '../../lib/format';
import { bindHelpPopovers } from '../../lib/help-popover';
import { isAbortError } from '../../lib/http';
import { queryCache, queryKeys } from '../../lib/query';
import { playerController } from '../../player-controller';
import { createSheet, sharedStyles } from '../../shared-styles';
import { sharedResultStyles } from '../shared/shared-result-styles';
import searchCSS from './otr-search.css?inline';

const PAGE_SIZE = 50;

const searchSheet = createSheet(searchCSS);

export class OtrSearch extends OtrElement {
  private stations: StationView[] = [];
  private stationNames = new Map<string, string>();
  private speakers: Speaker[] = [];
  private speakerNames = new Map<string, string>();
  private timezone = 'UTC';
  private hits: SearchHit[] = [];
  private totalMatches = 0;
  private timelineBuckets: SearchTimelineBucket[] = [];
  private bucketInterval: 'hour' | 'day' = 'day';
  private expandedTerms: string[] = [];
  private lastQuery = '';
  private lastSpeaker = '';
  private searchMode: SearchMode = 'hybrid';
  private semanticAvailable = false;
  private embeddingStatus: EmbeddingStatus | null = null;
  private offset = 0;
  private hasMore = false;
  private loading = false;

  private qInput!: HTMLInputElement;
  private stationSelect!: HTMLSelectElement;
  private showSelect!: HTMLSelectElement;
  private speakerSelect!: HTMLSelectElement;
  private fromInput!: HTMLInputElement;
  private toInput!: HTMLInputElement;
  private presetBtns: HTMLButtonElement[] = [];
  private modeGroupEl!: HTMLElement;
  private modeBtns: HTMLButtonElement[] = [];
  private embedHintEl!: HTMLElement;
  private aliasBarEl!: HTMLElement;
  private errEl!: HTMLElement;
  private summaryEl!: HTMLElement;
  private timelineEl!: HTMLElement;
  private resultsEl!: HTMLElement;
  private pagerEl!: HTMLElement;

  constructor() {
    super([sharedStyles, sharedResultStyles, searchSheet]);
  }

  protected renderShell(): void {
    this.renderLit(html`
      <div class="stack">
        <section class="card">
          <div class="head-row">
            <h2>Search Transcripts</h2>
            <details class="help-tip help-tip-inline">
              <summary aria-label="Search help" title="Search help">${iconHelp}</summary>
              <div class="help-tip-body">
                <p>Search ignores accents and casing. Trigram fuzzy matching helps catch close spellings and transcription variations.</p>
                <p>Search Aliases automatically expand a query to configured canonical names and alternate spellings. Any added variants appear below the filters.</p>
              </div>
            </details>
          </div>
          <form class="search-form" id="search-form">
            <input type="search" id="q" class="q-input" placeholder="Person name, quote, or keyword…" autocomplete="off" />
            <select id="station" title="Filter by station"></select>
            <select id="show" title="Filter by show"></select>
            <select id="speaker" title="Filter by speaker"></select>
            <input type="date" id="from" title="From date" />
            <input type="date" id="to" title="To date" />
            <button type="submit" class="btn primary">${iconSearch} Search</button>
          </form>
          <div class="preset-row">
            <div class="preset-controls">
              <div class="preset-group" role="group" aria-label="Quick date presets">
                <button type="button" class="preset-btn" data-preset="today">Today</button>
                <button type="button" class="preset-btn" data-preset="7d">7d</button>
                <button type="button" class="preset-btn" data-preset="30d">30d</button>
                <button type="button" class="preset-btn active" data-preset="all">All</button>
              </div>
              <div class="preset-group hidden" id="mode-group" role="group" aria-label="Search mode">
                <button type="button" class="preset-btn active" data-mode="hybrid" title="Blend keyword + semantic similarity (RRF)">Hybrid</button>
                <button type="button" class="preset-btn" data-mode="keyword" title="Exact, accent-insensitive & fuzzy keyword search">Keyword</button>
                <button type="button" class="preset-btn" data-mode="semantic" title="Concept & paraphrase similarity via pgvector">Semantic</button>
              </div>
            </div>
            <div class="preset-meta">
              <span class="meta" id="embed-hint"></span>
              <span class="meta" id="tz-hint"></span>
            </div>
          </div>
          <div id="alias-bar" class="alias-bar hidden" aria-live="polite"></div>
          <div id="search-error" class="err" style="margin-top:0.5rem;" role="status" aria-live="polite"></div>
        </section>

        <section class="card">
          <div id="summary" class="summary"></div>
          <div id="hit-timeline" class="hit-timeline hidden"></div>
          <div id="results" class="hits"></div>
          <div id="pager" class="pager"></div>
        </section>
      </div>
    `);

    this.qInput = this.$<HTMLInputElement>('#q');
    this.stationSelect = this.$<HTMLSelectElement>('#station');
    this.showSelect = this.$<HTMLSelectElement>('#show');
    this.speakerSelect = this.$<HTMLSelectElement>('#speaker');
    this.renderLit(html`<option value="">All stations</option>`, this.stationSelect);
    this.renderLit(html`<option value="">All shows</option>`, this.showSelect);
    this.renderLit(html`<option value="">All speakers</option>`, this.speakerSelect);
    this.fromInput = this.$<HTMLInputElement>('#from');
    this.toInput = this.$<HTMLInputElement>('#to');
    this.presetBtns = this.$all<HTMLButtonElement>('[data-preset]');
    this.modeGroupEl = this.$('#mode-group');
    this.modeBtns = this.$all<HTMLButtonElement>('[data-mode]');
    this.embedHintEl = this.$('#embed-hint');
    this.aliasBarEl = this.$('#alias-bar');
    this.errEl = this.$('#search-error');
    this.summaryEl = this.$('#summary');
    this.timelineEl = this.$('#hit-timeline');
    this.resultsEl = this.$('#results');
    this.pagerEl = this.$('#pager');
  }

  protected bindEvents(): void {
    this.$('#search-form').addEventListener('submit', (e) => {
      e.preventDefault();
      void this.runSearch(false);
    });

    this.stationSelect.addEventListener('change', () => {
      this.populateShowOptions('');
      if (this.qInput.value.trim() || this.speakerSelect.value) {
        void this.runSearch(false);
      }
    });

    this.showSelect.addEventListener('change', () => {
      if (this.qInput.value.trim() || this.speakerSelect.value) {
        void this.runSearch(false);
      }
    });

    this.speakerSelect.addEventListener('change', () => {
      void this.runSearch(false);
    });

    const onDateManual = () => this.syncPresetHighlight();
    this.fromInput.addEventListener('change', onDateManual);
    this.toInput.addEventListener('change', onDateManual);

    this.root.addEventListener('click', (e) => {
      const target = e.target as HTMLElement | null;
      if (!target) return;

      const presetBtn = target.closest<HTMLButtonElement>('[data-preset]');
      if (presetBtn) {
        const preset = presetBtn.dataset.preset as DatePreset;
        const { from, to } = computeDatePreset(preset, this.timezone);
        this.fromInput.value = from;
        this.toInput.value = to;
        this.syncPresetHighlight();
        if (this.qInput.value.trim() || this.speakerSelect.value) {
          void this.runSearch(false);
        }
        return;
      }

      const modeBtn = target.closest<HTMLButtonElement>('[data-mode]');
      if (modeBtn) {
        const nextMode = modeBtn.dataset.mode as SearchMode;
        if (nextMode !== this.searchMode) {
          this.searchMode = nextMode;
          this.syncModeUI();
          this.syncURL();
          if (this.qInput.value.trim()) {
            void this.runSearch(false);
          }
        }
        return;
      }

      const barBtn = target.closest<HTMLButtonElement>('[data-bucket-date]');
      if (barBtn) {
        const day = barBtn.dataset.bucketDate!;
        this.fromInput.value = day;
        this.toInput.value = day;
        this.syncPresetHighlight();
        void this.runSearch(false);
        return;
      }

      const playBtn = target.closest<HTMLButtonElement>('[data-play-idx]');
      if (playBtn) {
        const hit = this.hits[Number(playBtn.dataset.playIdx)];
        if (!hit) return;
        const startMs = Date.parse(hit.started_at_utc);
        const jumpMs = Math.max(0, startMs - 3_000); // 3s lead-in context
        const dateStr = formatDateISO(jumpMs, this.timezone);
        const params = new URLSearchParams({
          station: hit.station_id,
          date: dateStr,
          at: new Date(jumpMs).toISOString(),
        });
        if (this.lastQuery) {
          params.set('q', this.lastQuery);
        }
        playerController.unlockAudio();
        void playerController.openFromRouteSearch(params.toString());
        return;
      }

      const quoteBtn = target.closest<HTMLButtonElement>('[data-quote-idx]');
      if (quoteBtn) {
        const hit = this.hits[Number(quoteBtn.dataset.quoteIdx)];
        if (!hit) return;
        const stName = this.stationNames.get(hit.station_id) || hit.station_id;
        void playerController.copyQuoteText({
          quote: hit.text,
          stationId: hit.station_id,
          stationName: stName,
          showName: hit.show_name,
          timestampMs: Date.parse(hit.started_at_utc),
          timezone: this.timezone,
        });
        return;
      }

      if (target.closest('#btn-more')) {
        void this.runSearch(true);
      }
    });

    this.renderResults();
  }

  protected onConnect(): void {
    bindHelpPopovers(this.root, this.signal);
    this.loadURLParams();
    void this.init();
  }

  public syncRoute(): void {
    this.loadURLParams();
    const pendingStation = this.stationSelect.dataset.pending || '';
    const pendingShow = this.showSelect.dataset.pending || '';
    const pendingSpeaker = this.speakerSelect.dataset.pending || '';
    this.stationSelect.value = pendingStation;
    this.populateShowOptions(pendingShow);
    this.syncPresetHighlight();
    void this.applyPendingSpeakerAndSearch(pendingSpeaker);
  }

  private async applyPendingSpeakerAndSearch(pendingSpeaker: string): Promise<void> {
    const signal = this.nextRequestSignal('speaker-route');
    await this.ensureSpeakerOption(pendingSpeaker, signal);
    if (signal.aborted) return;
    void this.runSearch(false);
  }

  private renderSpeakerOptions(selectedSpeaker: string): void {
    const hasSelected = !selectedSpeaker || this.speakers.some((sp) => sp.id === selectedSpeaker);
    this.renderLit(
      html`
        <option value="">All speakers</option>
        ${
          !hasSelected
            ? html`<option value=${selectedSpeaker} .selected=${live(true)}>${this.speakerNames.get(selectedSpeaker) || selectedSpeaker}</option>`
            : null
        }
        ${this.speakers.map(
          (sp) =>
            html`<option value=${sp.id} .selected=${live(sp.id === selectedSpeaker)}>${sp.label}</option>`,
        )}
      `,
      this.speakerSelect,
    );
    this.speakerSelect.value = selectedSpeaker;
  }

  private async ensureSpeakerOption(speakerId: string, signal?: AbortSignal): Promise<void> {
    if (!speakerId) {
      this.renderSpeakerOptions('');
      return;
    }
    if (!this.speakers.some((sp) => sp.id === speakerId)) {
      try {
        const detail = await queryCache.fetch(
          queryKeys.speakerDetail(speakerId),
          (s) => fetchSpeakerDetail(speakerId, s),
          { signal, staleTimeMs: 30_000 },
        );
        if (signal?.aborted) return;
        if (detail?.speaker && !this.speakers.some((sp) => sp.id === detail.speaker.id)) {
          this.speakers = [detail.speaker, ...this.speakers];
          this.speakerNames.set(detail.speaker.id, detail.speaker.label);
        }
      } catch (err) {
        if (signal?.aborted || isAbortError(err)) return;
        // Fallback option below preserves the URL speaker filter even if detail lookup fails.
      }
    }
    this.renderSpeakerOptions(speakerId);
  }

  private loadURLParams(): void {
    const p = new URLSearchParams(window.location.search);
    this.qInput.value = p.get('q') || '';
    this.fromInput.value = p.get('from') || '';
    this.toInput.value = p.get('to') || '';
    this.stationSelect.dataset.pending = p.get('station') || '';
    this.showSelect.dataset.pending = p.get('show') || '';
    this.speakerSelect.dataset.pending = p.get('speaker') || '';
    const m = p.get('mode');
    if (m === 'hybrid' || m === 'keyword' || m === 'semantic') {
      this.searchMode = m;
    }
  }

  private async init(): Promise<void> {
    const signal = this.nextRequestSignal('stations');
    try {
      const st = await queryCache.fetch(queryKeys.status, fetchStatus, { signal });
      if (signal.aborted) return;
      this.stations = st.Stations || [];
      this.timezone = st.Timezone || 'UTC';
      this.stationNames.clear();
      for (const s of this.stations) this.stationNames.set(s.ID, s.Name);

      const pendingStation = this.stationSelect.dataset.pending || '';
      const pendingShow = this.showSelect.dataset.pending || '';
      this.renderLit(
        html`
          <option value="">All stations</option>
          ${this.stations.map(
            (s) =>
              html`<option value=${s.ID} .selected=${live(s.ID === pendingStation)}>${s.Name}</option>`,
          )}
        `,
        this.stationSelect,
      );
      this.stationSelect.value = pendingStation;
      this.populateShowOptions(pendingShow);
      this.$('#tz-hint').textContent = this.timezone;
      this.syncPresetHighlight();
    } catch (err) {
      if (signal.aborted || isAbortError(err)) return;
    }

    try {
      const emb = await fetchEmbeddingStatus(signal);
      if (!signal.aborted) {
        this.embeddingStatus = emb;
        this.semanticAvailable = Boolean(emb.enabled && emb.vector_ready);
        if (!this.semanticAvailable && this.searchMode !== 'keyword') {
          this.searchMode = 'keyword';
        }
        this.syncModeUI();
      }
    } catch {
      // Semantic search is optional; keep keyword mode silently.
    }

    const pendingSpeaker = this.speakerSelect.dataset.pending || '';
    try {
      const spkParams = { limit: 200, sort: 'name' as const };
      const spkRes = await queryCache.fetch(
        queryKeys.speakersList(spkParams),
        (s) => fetchSpeakers(spkParams, s),
        { signal, staleTimeMs: 30_000 },
      );
      if (!signal.aborted) {
        this.speakers = spkRes.speakers || [];
        this.speakerNames.clear();
        for (const sp of this.speakers) this.speakerNames.set(sp.id, sp.label);
      }
    } catch {
      // Speakers index is optional.
    }
    if (!signal.aborted) {
      await this.ensureSpeakerOption(pendingSpeaker, signal);
    }
    if (signal.aborted) return;

    if (this.qInput.value.trim() || this.speakerSelect.value) {
      void this.runSearch(false);
    }
  }

  private syncModeUI(): void {
    this.modeGroupEl.classList.toggle('hidden', !this.semanticAvailable);
    for (const btn of this.modeBtns) {
      btn.classList.toggle('active', btn.dataset.mode === this.searchMode);
    }
    const emb = this.embeddingStatus;
    if (emb?.enabled && emb.vector_ready) {
      const totalChunks = emb.embedded_chunks + emb.pending_chunks;
      this.embedHintEl.textContent =
        emb.pending_chunks > 0
          ? `Semantic index: ${emb.embedded_chunks.toLocaleString()}/${totalChunks.toLocaleString()} chunks (${emb.model || 'vector'})`
          : `Semantic index: ${emb.total_windows.toLocaleString()} passages (${emb.model || 'vector'})`;
    } else {
      this.embedHintEl.textContent = '';
    }
  }

  private populateShowOptions(selectedShow: string): void {
    const selectedStation = this.stationSelect.value;
    if (selectedStation) {
      const st = this.stations.find((s) => s.ID === selectedStation);
      const shows = st?.Shows || [];
      this.renderLit(
        html`
          <option value="">All shows</option>
          ${shows.map(
            (sh) =>
              html`<option value=${sh.id} .selected=${live(sh.id === selectedShow)}>${sh.name}</option>`,
          )}
        `,
        this.showSelect,
      );
      this.showSelect.value = selectedShow;
      return;
    }

    // All stations selected: group shows by station, preserving unique show IDs.
    const seen = new Set<string>();
    const groups: TemplateResult[] = [];
    for (const st of this.stations) {
      const shows = (st.Shows || []).filter((sh) => {
        if (seen.has(sh.id)) return false;
        seen.add(sh.id);
        return true;
      });
      if (shows.length === 0) continue;
      groups.push(
        html`<optgroup label=${st.Name}>
          ${shows.map(
            (sh) =>
              html`<option value=${sh.id} .selected=${live(sh.id === selectedShow)}>${sh.name}</option>`,
          )}
        </optgroup>`,
      );
    }
    this.renderLit(html`<option value="">All shows</option>${groups}`, this.showSelect);
    this.showSelect.value = selectedShow;
  }

  private syncPresetHighlight(): void {
    const active = detectDatePreset(this.fromInput.value, this.toInput.value, this.timezone);
    for (const btn of this.presetBtns) {
      btn.classList.toggle('active', btn.dataset.preset === active);
    }
  }

  private syncURL(): void {
    const q = this.qInput.value.trim();
    const station = this.stationSelect.value;
    const show = this.showSelect.value;
    const speaker = this.speakerSelect.value;
    const from = this.fromInput.value;
    const to = this.toInput.value;
    const params = new URLSearchParams();
    if (q) params.set('q', q);
    if (station) params.set('station', station);
    if (show) params.set('show', show);
    if (speaker) params.set('speaker', speaker);
    if (from) params.set('from', from);
    if (to) params.set('to', to);
    if (this.semanticAvailable && this.searchMode !== 'hybrid') {
      params.set('mode', this.searchMode);
    }
    const qs = params.toString();
    window.history.replaceState({}, '', qs ? `/search?${qs}` : '/search');
  }

  private async runSearch(append: boolean): Promise<void> {
    const q = this.qInput.value.trim();
    const station = this.stationSelect.value;
    const show = this.showSelect.value;
    const speaker = this.speakerSelect.value;
    const from = this.fromInput.value;
    const to = this.toInput.value;
    this.errEl.textContent = '';

    if (!q && !speaker) {
      this.hits = [];
      this.totalMatches = 0;
      this.timelineBuckets = [];
      this.expandedTerms = [];
      this.lastQuery = '';
      this.lastSpeaker = '';
      this.hasMore = false;
      this.syncURL();
      this.renderResults();
      return;
    }

    if (!append) {
      this.offset = 0;
      this.hits = [];
      this.totalMatches = 0;
      this.timelineBuckets = [];
      this.expandedTerms = [];
      this.syncURL();
    }

    const signal = this.nextRequestSignal('search');
    this.loading = true;
    this.lastQuery = q;
    this.lastSpeaker = speaker;
    this.renderResults();

    try {
      const res = await fetchSearch(
        {
          q,
          mode: !q ? 'keyword' : this.semanticAvailable ? this.searchMode : 'keyword',
          station: station || undefined,
          show: show || undefined,
          speaker: speaker || undefined,
          from: from || undefined,
          to: to || undefined,
          limit: PAGE_SIZE,
          offset: this.offset,
        },
        signal,
      );
      if (signal.aborted) return;
      this.timezone = res.timezone || this.timezone;
      if (typeof res.semantic_available === 'boolean') {
        this.semanticAvailable = res.semantic_available;
        this.syncModeUI();
      }
      this.expandedTerms = res.expanded_terms || [];
      this.hits = append ? [...this.hits, ...res.hits] : res.hits;
      this.totalMatches = typeof res.total === 'number' ? res.total : this.hits.length;
      if (!append) {
        this.timelineBuckets = res.timeline || [];
        this.bucketInterval = res.bucket_interval || 'day';
      }
      this.offset += res.hits.length;
      this.hasMore = this.hits.length < this.totalMatches && res.hits.length > 0;
    } catch (err) {
      if (signal.aborted || isAbortError(err)) return;
      this.errEl.textContent = `Search error: ${(err as Error).message}`;
    } finally {
      if (!signal.aborted) {
        this.loading = false;
        this.renderResults();
      }
    }
  }

  private renderTimelineStrip(): void {
    if ((!this.lastQuery && !this.lastSpeaker) || this.timelineBuckets.length === 0) {
      this.timelineEl.classList.add('hidden');
      this.renderLit(html``, this.timelineEl);
      return;
    }

    const maxCount = Math.max(1, ...this.timelineBuckets.map((b) => b.count));
    const isHourly = this.bucketInterval === 'hour';
    const firstMs = Date.parse(this.timelineBuckets[0].start_utc);
    const lastMs = Date.parse(this.timelineBuckets[this.timelineBuckets.length - 1].start_utc);

    const firstLabel = isHourly
      ? formatClock(firstMs, this.timezone, false)
      : formatDateISO(firstMs, this.timezone);
    const lastLabel = isHourly
      ? formatClock(lastMs, this.timezone, false)
      : formatDateISO(lastMs, this.timezone);

    const bars = this.timelineBuckets.map((b) => {
      const ms = Date.parse(b.start_utc);
      const dayISO = formatDateISO(ms, this.timezone);
      const label = isHourly ? `${dayISO} ${formatClock(ms, this.timezone, false)}` : dayISO;
      const pct = Math.max(10, Math.round((b.count / maxCount) * 100));
      const tip = `${label} — ${b.count} match${b.count === 1 ? '' : 'es'}${isHourly ? '' : ' (click to filter day)'}`;
      return html`
          <button
            type="button"
            class="hit-bar-btn"
            data-bucket-date=${dayISO}
            title=${tip}
            aria-label=${tip}
          >
            <span class="hit-bar-fill" style=${`height:${pct}%`}></span>
          </button>
        `;
    });

    this.timelineEl.classList.remove('hidden');
    this.renderLit(
      html`
      <div class="hit-timeline-head">
        <span>Timeline hit distribution (${isHourly ? 'hourly' : 'daily'})</span>
        <span>Peak: ${maxCount} match${maxCount === 1 ? '' : 'es'}</span>
      </div>
      <div class="hit-bars">${bars}</div>
      <div class="hit-timeline-axis">
        <span>${firstLabel}</span>
        <span>${lastLabel}</span>
      </div>
    `,
      this.timelineEl,
    );
  }

  private renderResults(): void {
    if (this.expandedTerms.length > 0 && this.lastQuery) {
      this.aliasBarEl.classList.remove('hidden');
      this.renderLit(
        html`<span>Also matching aliases:</span>${this.expandedTerms.map(
          (t) => html`<span class="badge blue">${t}</span>`,
        )}`,
        this.aliasBarEl,
      );
    } else {
      this.aliasBarEl.classList.add('hidden');
      this.renderLit(html``, this.aliasBarEl);
    }

    if (this.loading && this.hits.length === 0) {
      this.summaryEl.textContent = this.lastQuery
        ? `Searching for "${this.lastQuery}"…`
        : 'Loading speaker appearances…';
      this.timelineEl.classList.add('hidden');
      this.renderLit(html``, this.resultsEl);
      this.renderLit(html``, this.pagerEl);
      return;
    }

    if (!this.lastQuery && !this.lastSpeaker) {
      this.summaryEl.textContent = '';
      this.timelineEl.classList.add('hidden');
      this.renderLit(
        html`
        <div class="empty-state">
          Search across transcribed broadcasts by person name, topic, speaker, or quote.<br>
          <span class="meta">Accent-insensitive full-text + fuzzy name matching with ±1 surrounding context.</span>
        </div>
      `,
        this.resultsEl,
      );
      this.renderLit(html``, this.pagerEl);
      return;
    }

    const total = this.totalMatches;
    const countText =
      total > this.hits.length
        ? `Showing ${this.hits.length.toLocaleString()} of ${total.toLocaleString()} matches`
        : `${total.toLocaleString()} match${total === 1 ? '' : 'es'}`;
    const spkLabel = this.lastSpeaker
      ? this.speakerNames.get(this.lastSpeaker) || 'selected speaker'
      : '';
    this.summaryEl.textContent = this.lastQuery
      ? `${countText} for "${this.lastQuery}"${spkLabel ? ` · ${spkLabel}` : ''} (${this.timezone})`
      : `${countText} for ${spkLabel} (${this.timezone})`;
    this.renderTimelineStrip();

    if (this.hits.length === 0) {
      this.renderLit(
        html`<div class="empty-state">
          No matching transcript segments found. Try broadening the date range or removing a filter.
        </div>`,
        this.resultsEl,
      );
      this.renderLit(html``, this.pagerEl);
      return;
    }

    this.renderLit(
      html`${this.hits.map((h, idx) => {
        const startMs = Date.parse(h.started_at_utc);
        const dateStr = formatDateISO(startMs, this.timezone);
        const clockStr = formatClock(startMs, this.timezone, true);
        const stName = this.stationNames.get(h.station_id) || h.station_id;
        return html`
          <article class="hit">
            <div class="hit-head">
              <div class="hit-meta">
                <span class="badge blue">${stName}</span>
                ${h.show_name ? html`<span class="hit-show">${h.show_name}</span>` : null}
                ${h.speaker_name ? html`<span class="badge">${h.speaker_name}</span>` : null}
                <span class="hit-time">${dateStr} ${clockStr}</span>
                ${
                  h.match_type === 'semantic' || h.match_type === 'both'
                    ? html`<span class="badge match-badge ${h.match_type}">
                        ${h.match_type === 'both' ? 'Keyword + Semantic' : 'Semantic'}${
                          typeof h.similarity === 'number' && h.similarity > 0
                            ? ` · ${Math.round(h.similarity * 100)}%`
                            : ''
                        }
                      </span>`
                    : null
                }
              </div>
              <div class="group">
                <button type="button" class="btn sm" data-quote-idx=${idx} title="Copy quote + deep link">${iconQuote} Quote</button>
                <button type="button" class="btn sm primary" data-play-idx=${idx}>${iconPlay} Play here</button>
              </div>
            </div>
            <div class="hit-body">
              ${h.prev_segment ? html`<div class="hit-ctx">… ${h.prev_segment.text}</div>` : null}
              <div class="hit-text">
                ${h.headline ? unsafeHTML(sanitizeHeadline(h.headline)) : h.text}
              </div>
              ${h.next_segment ? html`<div class="hit-ctx">${h.next_segment.text} …</div>` : null}
            </div>
          </article>
        `;
      })}`,
      this.resultsEl,
    );

    this.renderLit(
      this.hasMore
        ? html`<button type="button" class="btn" id="btn-more" ?disabled=${this.loading}>
            ${
              this.loading
                ? 'Loading…'
                : `Load more (${(total - this.hits.length).toLocaleString()} remaining)`
            }
          </button>`
        : html``,
      this.pagerEl,
    );
  }
}

customElements.define('otr-search', OtrSearch);
