import { html, type TemplateResult } from 'lit-html';
import { live } from 'lit-html/directives/live.js';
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
import { renderHeadline } from '../../dom';
import { iconHelp, iconPlay, iconQuote, iconSearch } from '../../icons';
import { withBase } from '../../lib/base';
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

const DATE_PRESETS: ReadonlyArray<{ id: DatePreset; label: string }> = [
  { id: 'today', label: 'Today' },
  { id: '7d', label: '7d' },
  { id: '30d', label: '30d' },
  { id: 'all', label: 'All' },
];

const SEARCH_MODES: ReadonlyArray<{ id: SearchMode; label: string; title: string }> = [
  { id: 'hybrid', label: 'Hybrid', title: 'Blend keyword + semantic similarity (RRF)' },
  { id: 'keyword', label: 'Keyword', title: 'Exact, accent-insensitive & fuzzy keyword search' },
  { id: 'semantic', label: 'Semantic', title: 'Concept & paraphrase similarity via pgvector' },
];

export class OtrSearch extends OtrElement {
  private stations: StationView[] = [];
  private stationNames = new Map<string, string>();
  private speakers: Speaker[] = [];
  private speakerNames = new Map<string, string>();
  private timezone = 'UTC';
  private timezoneLoaded = false;

  private query = '';
  private stationFilter = '';
  private showFilter = '';
  private speakerFilter = '';
  private fromDate = '';
  private toDate = '';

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
  private errorMsg = '';

  constructor() {
    super([sharedStyles, sharedResultStyles, searchSheet]);
  }

  protected onConnect(): void {
    bindHelpPopovers(this.root, this.signal);
    this.loadURLParams();
    this.renderView();
    void this.init();
  }

  public syncRoute(): void {
    this.loadURLParams();
    this.renderView();
    void this.applyPendingSpeakerAndSearch(this.speakerFilter);
  }

  private async applyPendingSpeakerAndSearch(pendingSpeaker: string): Promise<void> {
    const signal = this.nextRequestSignal('speaker-route');
    await this.ensureSpeakerOption(pendingSpeaker, signal);
    if (signal.aborted) return;
    void this.runSearch(false);
  }

  private async ensureSpeakerOption(speakerId: string, signal?: AbortSignal): Promise<void> {
    if (!speakerId) {
      this.renderView();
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
        // Fallback option in render() preserves the URL speaker filter even if detail lookup fails.
      }
    }
    this.renderView();
  }

  private loadURLParams(): void {
    const p = new URLSearchParams(window.location.search);
    this.query = p.get('q') || '';
    this.fromDate = p.get('from') || '';
    this.toDate = p.get('to') || '';
    this.stationFilter = p.get('station') || '';
    this.showFilter = p.get('show') || '';
    this.speakerFilter = p.get('speaker') || '';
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
      this.timezoneLoaded = true;
      this.stationNames.clear();
      for (const s of this.stations) this.stationNames.set(s.ID, s.Name);
      this.renderView();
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
        this.renderView();
      }
    } catch {
      // Semantic search is optional; keep keyword mode silently.
    }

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
      await this.ensureSpeakerOption(this.speakerFilter, signal);
    }
    if (signal.aborted) return;

    if (this.query.trim() || this.speakerFilter) {
      void this.runSearch(false);
    }
  }

  private syncURL(): void {
    const q = this.query.trim();
    const params = new URLSearchParams();
    if (q) params.set('q', q);
    if (this.stationFilter) params.set('station', this.stationFilter);
    if (this.showFilter) params.set('show', this.showFilter);
    if (this.speakerFilter) params.set('speaker', this.speakerFilter);
    if (this.fromDate) params.set('from', this.fromDate);
    if (this.toDate) params.set('to', this.toDate);
    if (this.semanticAvailable && this.searchMode !== 'hybrid') {
      params.set('mode', this.searchMode);
    }
    const qs = params.toString();
    window.history.replaceState({}, '', withBase(qs ? `/search?${qs}` : '/search'));
  }

  private async runSearch(append: boolean): Promise<void> {
    const q = this.query.trim();
    const station = this.stationFilter;
    const show = this.showFilter;
    const speaker = this.speakerFilter;
    const from = this.fromDate;
    const to = this.toDate;
    this.errorMsg = '';

    if (!q && !speaker) {
      this.hits = [];
      this.totalMatches = 0;
      this.timelineBuckets = [];
      this.expandedTerms = [];
      this.lastQuery = '';
      this.lastSpeaker = '';
      this.hasMore = false;
      this.syncURL();
      this.renderView();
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
    this.renderView();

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
      this.errorMsg = `Search error: ${(err as Error).message}`;
    } finally {
      if (!signal.aborted) {
        this.loading = false;
        this.renderView();
      }
    }
  }

  private applyDatePreset(preset: DatePreset): void {
    const { from, to } = computeDatePreset(preset, this.timezone);
    this.fromDate = from;
    this.toDate = to;
    this.renderView();
    if (this.query.trim() || this.speakerFilter) {
      void this.runSearch(false);
    }
  }

  private setSearchMode(nextMode: SearchMode): void {
    if (nextMode === this.searchMode) return;
    this.searchMode = nextMode;
    this.syncURL();
    this.renderView();
    if (this.query.trim()) {
      void this.runSearch(false);
    }
  }

  private filterBucketDay(day: string): void {
    this.fromDate = day;
    this.toDate = day;
    this.renderView();
    void this.runSearch(false);
  }

  private playHit(hit: SearchHit): void {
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
  }

  private copyHitQuote(hit: SearchHit): void {
    const stName = this.stationNames.get(hit.station_id) || hit.station_id;
    void playerController.copyQuoteText({
      quote: hit.text,
      stationId: hit.station_id,
      stationName: stName,
      showName: hit.show_name,
      timestampMs: Date.parse(hit.started_at_utc),
      timezone: this.timezone,
    });
  }

  private renderShowOptions(): TemplateResult {
    if (this.stationFilter) {
      const st = this.stations.find((s) => s.ID === this.stationFilter);
      const shows = st?.Shows || [];
      return html`
        <option value="">All shows</option>
        ${shows.map(
          (sh) =>
            html`<option value=${sh.id} .selected=${live(sh.id === this.showFilter)}>
              ${sh.name}
            </option>`,
        )}
      `;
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
              html`<option value=${sh.id} .selected=${live(sh.id === this.showFilter)}>
                ${sh.name}
              </option>`,
          )}
        </optgroup>`,
      );
    }
    return html`<option value="">All shows</option>${groups}`;
  }

  private renderSpeakerOptions(): TemplateResult {
    const selected = this.speakerFilter;
    const hasSelected = !selected || this.speakers.some((sp) => sp.id === selected);
    return html`
      <option value="">All speakers</option>
      ${
        !hasSelected
          ? html`<option value=${selected} .selected=${live(true)}>
              ${this.speakerNames.get(selected) || selected}
            </option>`
          : null
      }
      ${this.speakers.map(
        (sp) =>
          html`<option value=${sp.id} .selected=${live(sp.id === selected)}>${sp.label}</option>`,
      )}
    `;
  }

  private renderTimelineStrip(): TemplateResult | null {
    if ((!this.lastQuery && !this.lastSpeaker) || this.timelineBuckets.length === 0) {
      return null;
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

    return html`
      <div class="hit-timeline">
        <div class="hit-timeline-head">
          <span>Timeline hit distribution (${isHourly ? 'hourly' : 'daily'})</span>
          <span>Peak: ${maxCount} match${maxCount === 1 ? '' : 'es'}</span>
        </div>
        <div class="hit-bars">
          ${this.timelineBuckets.map((b) => {
            const ms = Date.parse(b.start_utc);
            const dayISO = formatDateISO(ms, this.timezone);
            const label = isHourly ? `${dayISO} ${formatClock(ms, this.timezone, false)}` : dayISO;
            const pct = Math.max(10, Math.round((b.count / maxCount) * 100));
            const tip = `${label} — ${b.count} match${b.count === 1 ? '' : 'es'}${isHourly ? '' : ' (click to filter day)'}`;
            return html`
              <button
                type="button"
                class="hit-bar-btn"
                title=${tip}
                aria-label=${tip}
                @click=${() => this.filterBucketDay(dayISO)}
              >
                <span class="hit-bar-fill" style=${`height:${pct}%`}></span>
              </button>
            `;
          })}
        </div>
        <div class="hit-timeline-axis">
          <span>${firstLabel}</span>
          <span>${lastLabel}</span>
        </div>
      </div>
    `;
  }

  private renderHitCard(h: SearchHit): TemplateResult {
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
            <button
              type="button"
              class="btn sm"
              title="Copy quote + deep link"
              @click=${() => this.copyHitQuote(h)}
            >
              ${iconQuote} Quote
            </button>
            <button type="button" class="btn sm primary" @click=${() => this.playHit(h)}>
              ${iconPlay} Play here
            </button>
          </div>
        </div>
        <div class="hit-body">
          ${h.prev_segment ? html`<div class="hit-ctx">… ${h.prev_segment.text}</div>` : null}
          <div class="hit-text">
            ${h.headline ? renderHeadline(h.headline) : h.text}
          </div>
          ${h.next_segment ? html`<div class="hit-ctx">${h.next_segment.text} …</div>` : null}
        </div>
      </article>
    `;
  }

  protected override render(): TemplateResult {
    const activePreset = detectDatePreset(this.fromDate, this.toDate, this.timezone);
    const emb = this.embeddingStatus;
    const embedHint =
      emb?.enabled && emb.vector_ready
        ? emb.pending_chunks > 0
          ? `Semantic index: ${emb.embedded_chunks.toLocaleString()}/${(emb.embedded_chunks + emb.pending_chunks).toLocaleString()} chunks (${emb.model || 'vector'})`
          : `Semantic index: ${emb.total_windows.toLocaleString()} passages (${emb.model || 'vector'})`
        : '';

    let summaryText = '';
    let showTimeline = false;
    let resultsBody: TemplateResult;
    let pagerBody: TemplateResult | null = null;

    if (this.loading && this.hits.length === 0) {
      summaryText = this.lastQuery
        ? `Searching for "${this.lastQuery}"…`
        : 'Loading speaker appearances…';
      resultsBody = html``;
    } else if (!this.lastQuery && !this.lastSpeaker) {
      resultsBody = html`
        <div class="empty-state">
          Search across transcribed broadcasts by person name, topic, speaker, or quote.<br />
          <span class="meta">Accent-insensitive full-text + fuzzy name matching with ±1 surrounding context.</span>
        </div>
      `;
    } else {
      const total = this.totalMatches;
      const countText =
        total > this.hits.length
          ? `Showing ${this.hits.length.toLocaleString()} of ${total.toLocaleString()} matches`
          : `${total.toLocaleString()} match${total === 1 ? '' : 'es'}`;
      const spkLabel = this.lastSpeaker
        ? this.speakerNames.get(this.lastSpeaker) || 'selected speaker'
        : '';
      summaryText = this.lastQuery
        ? `${countText} for "${this.lastQuery}"${spkLabel ? ` · ${spkLabel}` : ''} (${this.timezone})`
        : `${countText} for ${spkLabel} (${this.timezone})`;
      showTimeline = true;

      if (this.hits.length === 0) {
        resultsBody = html`<div class="empty-state">
          No matching transcript segments found. Try broadening the date range or removing a filter.
        </div>`;
      } else {
        resultsBody = html`${this.hits.map((h) => this.renderHitCard(h))}`;
        if (this.hasMore) {
          pagerBody = html`<button
            type="button"
            class="btn"
            ?disabled=${this.loading}
            @click=${() => void this.runSearch(true)}
          >
            ${
              this.loading
                ? 'Loading…'
                : `Load more (${(total - this.hits.length).toLocaleString()} remaining)`
            }
          </button>`;
        }
      }
    }

    return html`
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
          <form
            class="search-form"
            @submit=${(e: Event) => {
              e.preventDefault();
              void this.runSearch(false);
            }}
          >
            <input
              type="search"
              class="q-input"
              placeholder="Person name, quote, or keyword…"
              autocomplete="off"
              .value=${live(this.query)}
              @input=${(e: Event) => {
                this.query = (e.target as HTMLInputElement).value;
              }}
            />
            <select
              title="Filter by station"
              .value=${live(this.stationFilter)}
              @change=${(e: Event) => {
                this.stationFilter = (e.target as HTMLSelectElement).value;
                this.showFilter = '';
                this.renderView();
                if (this.query.trim() || this.speakerFilter) {
                  void this.runSearch(false);
                }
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
            <select
              title="Filter by show"
              .value=${live(this.showFilter)}
              @change=${(e: Event) => {
                this.showFilter = (e.target as HTMLSelectElement).value;
                if (this.query.trim() || this.speakerFilter) {
                  void this.runSearch(false);
                }
              }}
            >
              ${this.renderShowOptions()}
            </select>
            <select
              title="Filter by speaker"
              .value=${live(this.speakerFilter)}
              @change=${(e: Event) => {
                this.speakerFilter = (e.target as HTMLSelectElement).value;
                void this.runSearch(false);
              }}
            >
              ${this.renderSpeakerOptions()}
            </select>
            <input
              type="date"
              title="From date"
              .value=${live(this.fromDate)}
              @change=${(e: Event) => {
                this.fromDate = (e.target as HTMLInputElement).value;
                this.renderView();
              }}
            />
            <input
              type="date"
              title="To date"
              .value=${live(this.toDate)}
              @change=${(e: Event) => {
                this.toDate = (e.target as HTMLInputElement).value;
                this.renderView();
              }}
            />
            <button type="submit" class="btn primary">${iconSearch} Search</button>
          </form>
          <div class="preset-row">
            <div class="preset-controls">
              <div class="preset-group" role="group" aria-label="Quick date presets">
                ${DATE_PRESETS.map(
                  (p) => html`
                    <button
                      type="button"
                      class=${`preset-btn ${activePreset === p.id ? 'active' : ''}`}
                      @click=${() => this.applyDatePreset(p.id)}
                    >
                      ${p.label}
                    </button>
                  `,
                )}
              </div>
              ${
                this.semanticAvailable
                  ? html`
                      <div class="preset-group" role="group" aria-label="Search mode">
                        ${SEARCH_MODES.map(
                          (m) => html`
                            <button
                              type="button"
                              class=${`preset-btn ${this.searchMode === m.id ? 'active' : ''}`}
                              title=${m.title}
                              @click=${() => this.setSearchMode(m.id)}
                            >
                              ${m.label}
                            </button>
                          `,
                        )}
                      </div>
                    `
                  : null
              }
            </div>
            <div class="preset-meta">
              ${embedHint ? html`<span class="meta">${embedHint}</span>` : null}
              ${this.timezoneLoaded ? html`<span class="meta">${this.timezone}</span>` : null}
            </div>
          </div>
          ${
            this.expandedTerms.length > 0 && this.lastQuery
              ? html`
                  <div class="alias-bar" aria-live="polite">
                    <span>Also matching aliases:</span>
                    ${this.expandedTerms.map((t) => html`<span class="badge blue">${t}</span>`)}
                  </div>
                `
              : null
          }
          ${
            this.errorMsg
              ? html`<div class="err" style="margin-top:0.5rem;" role="status" aria-live="polite">${this.errorMsg}</div>`
              : null
          }
        </section>

        <section class="card">
          ${summaryText ? html`<div class="summary">${summaryText}</div>` : null}
          ${showTimeline ? this.renderTimelineStrip() : null}
          <div class="hits">${resultsBody}</div>
          ${pagerBody ? html`<div class="pager">${pagerBody}</div>` : null}
        </section>
      </div>
    `;
  }
}

customElements.define('otr-search', OtrSearch);
