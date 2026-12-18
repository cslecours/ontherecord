import { html, type TemplateResult } from 'lit-html';
import { live } from 'lit-html/directives/live.js';
import {
  fetchMentionOccurrences,
  fetchMentions,
  fetchSettings,
  fetchStatus,
  fetchStories,
  fetchWatchlistHits,
  type MentionsResponse,
  reindexMentions,
  type StationView,
  type StoriesResponse,
  type TranscriptEntity,
  type WatchlistHit,
} from '../../api';
import { navigateTo } from '../../dom';
import { iconHelp, iconRefresh } from '../../icons';
import { OtrElement } from '../../lib/element';
import { formatDateISO } from '../../lib/format';
import { bindHelpPopovers } from '../../lib/help-popover';
import { isAbortError } from '../../lib/http';
import { queryCache, queryKeys } from '../../lib/query';
import { playerController } from '../../player-controller';
import { createSheet, sharedStyles } from '../../shared-styles';
import { sharedResultStyles } from '../shared/shared-result-styles';
import { renderMentionsEntitiesSection } from './mentions-entities';
import { type HitKindFilter, renderMentionsHitsSection } from './mentions-hits';
import { renderMentionsStoriesSection } from './mentions-stories';
import mentionsCSS from './otr-mentions.css?inline';

const mentionsSheet = createSheet(mentionsCSS);

interface FeedbackState {
  msg: string;
  isErr: boolean;
}

export class OtrMentions extends OtrElement {
  private stations: StationView[] = [];
  private stationNames = new Map<string, string>();
  private timezone = 'UTC';
  private date = '';
  private days = 1;
  private stationFilter = '';
  private typeFilter: '' | 'PERSON' | 'ORG' = '';
  private hitKindFilter: HitKindFilter = '';
  private storyMinStations: 1 | 2 = 2;
  private data: MentionsResponse | null = null;
  private filteredHits: WatchlistHit[] | null = null;
  private storiesData: StoriesResponse | null = null;
  private storiesError = '';
  private expandedStorySpans = new Set<string>();
  private loading = false;
  private loadingHits = false;
  private loadingStories = false;
  private reindexing = false;
  private watchlistRuleCount: number | null = null;
  private feedback: FeedbackState | null = null;

  private expandedKey = '';
  private occurrences = new Map<string, TranscriptEntity[]>();
  private loadingOccKey = '';

  constructor() {
    super([sharedStyles, sharedResultStyles, mentionsSheet]);
  }

  protected onConnect(): void {
    bindHelpPopovers(this.root, this.signal);
    this.renderView();
    void this.init();
  }

  private setFeedback(msg: string, isErr = false): void {
    this.feedback = msg ? { msg, isErr } : null;
    this.renderView();
  }

  private playAt(station: string, startedAtUtc: string): void {
    const startMs = Date.parse(startedAtUtc);
    if (!Number.isFinite(startMs)) return;
    const jumpMs = Math.max(0, startMs - 3_000);
    const dateStr = formatDateISO(jumpMs, this.timezone);
    const params = new URLSearchParams({
      station,
      date: dateStr,
      at: new Date(jumpMs).toISOString(),
    });
    playerController.unlockAudio();
    void playerController.openFromRouteSearch(params.toString());
  }

  private searchEntity(query: string): void {
    const params = new URLSearchParams({ q: query });
    if (this.stationFilter) params.set('station', this.stationFilter);
    navigateTo(this, `/search?${params.toString()}`);
  }

  private handleWindowChange(nextDays: number): void {
    if (!Number.isFinite(nextDays) || nextDays === this.days) return;
    this.days = nextDays;
    this.expandedKey = '';
    this.occurrences.clear();
    void this.loadMentions();
  }

  private handleTypeChange(nextType: '' | 'PERSON' | 'ORG'): void {
    if (nextType === this.typeFilter) return;
    this.typeFilter = nextType;
    this.expandedKey = '';
    this.occurrences.clear();
    void this.loadMentions({ reloadStories: false });
  }

  private handleHitKindChange(nextKind: HitKindFilter): void {
    if (nextKind === this.hitKindFilter) return;
    this.hitKindFilter = nextKind;
    if (!this.hitKindFilter) {
      this.nextRequestSignal('hits');
      this.filteredHits = null;
      this.loadingHits = false;
      this.renderView();
    } else {
      void this.loadFilteredHits();
    }
  }

  private handleStoryScopeChange(nextMin: 1 | 2): void {
    if (this.stationFilter && nextMin > 1) return;
    if (nextMin === this.storyMinStations) return;
    this.storyMinStations = nextMin;
    void this.loadStories();
  }

  private handleToggleStorySpans(storyId: string): void {
    if (this.expandedStorySpans.has(storyId)) {
      this.expandedStorySpans.delete(storyId);
    } else {
      this.expandedStorySpans.add(storyId);
    }
    this.renderView();
  }

  private handleToggleEntity(key: string, norm: string, etype: string): void {
    if (this.expandedKey === key) {
      this.expandedKey = '';
      this.renderView();
      return;
    }
    this.expandedKey = key;
    this.renderView();
    if (!this.occurrences.has(key)) {
      void this.loadOccurrences(key, norm, etype);
    }
  }

  private async init(): Promise<void> {
    const signal = this.nextRequestSignal('stations');
    const [statusResult, settingsResult] = await Promise.allSettled([
      queryCache.fetch(queryKeys.status, fetchStatus, { signal }),
      queryCache.fetch(queryKeys.settings, fetchSettings, { signal, staleTimeMs: 30_000 }),
    ]);
    if (signal.aborted) return;
    if (statusResult.status === 'fulfilled') {
      const st = statusResult.value;
      this.stations = st.Stations || [];
      this.timezone = st.Timezone || 'UTC';
      this.stationNames.clear();
      for (const s of this.stations) this.stationNames.set(s.ID, s.Name);
    }
    if (settingsResult.status === 'fulfilled') {
      this.watchlistRuleCount = (settingsResult.value.watchlist || []).length;
    }

    await this.loadMentions();
  }

  private async loadMentions(opts: { reloadStories?: boolean } = {}): Promise<void> {
    const reloadStories = opts.reloadStories !== false;
    const signal = this.nextRequestSignal('mentions');
    this.loading = true;
    if (reloadStories && this.hitKindFilter) {
      this.filteredHits = null;
      this.loadingHits = true;
    }
    this.renderView();
    if (reloadStories) {
      void this.loadStories();
    }

    try {
      const params = {
        date: this.date || undefined,
        days: this.days,
        station: this.stationFilter || undefined,
        type: this.typeFilter || undefined,
        limit: 60,
      };
      const res = await queryCache.fetch(
        queryKeys.mentions(params),
        (s) => fetchMentions(params, s),
        { signal, staleTimeMs: 20_000 },
      );
      if (signal.aborted) return;
      this.data = res;
      this.timezone = res.timezone || this.timezone;
      if (!this.date && res.date) {
        this.date = res.date;
      }
      if (this.hitKindFilter) {
        if (reloadStories || this.filteredHits === null) {
          void this.loadFilteredHits();
        }
      } else {
        this.filteredHits = null;
      }
      this.feedback = null;
    } catch (err) {
      if (signal.aborted || isAbortError(err)) return;
      this.feedback = { msg: `Failed to load mentions: ${(err as Error).message}`, isErr: true };
    } finally {
      if (!signal.aborted) {
        this.loading = false;
        this.renderView();
      }
    }
  }

  private async loadFilteredHits(): Promise<void> {
    if (!this.hitKindFilter) {
      this.filteredHits = null;
      this.loadingHits = false;
      this.renderView();
      return;
    }
    const signal = this.nextRequestSignal('hits');
    this.loadingHits = true;
    this.renderView();

    try {
      const params = {
        date: this.date || this.data?.date || undefined,
        days: this.days,
        station: this.stationFilter || undefined,
        kind: this.hitKindFilter,
        limit: 100,
      };
      const res = await queryCache.fetch(
        queryKeys.watchlistHits(params),
        (s) => fetchWatchlistHits(params, s),
        { signal, staleTimeMs: 20_000 },
      );
      if (signal.aborted) return;
      this.filteredHits = res.hits || [];
    } catch (err) {
      if (signal.aborted || isAbortError(err)) return;
      this.feedback = {
        msg: `Failed to load watchlist hits: ${(err as Error).message}`,
        isErr: true,
      };
    } finally {
      if (!signal.aborted) {
        this.loadingHits = false;
        this.renderView();
      }
    }
  }

  private async loadStories(): Promise<void> {
    const signal = this.nextRequestSignal('stories');
    this.loadingStories = true;
    this.storiesError = '';
    this.expandedStorySpans.clear();
    this.renderView();

    const minStations = this.stationFilter ? 1 : this.storyMinStations;
    try {
      const params = {
        date: this.date || undefined,
        days: Math.min(this.days, 7),
        station: this.stationFilter || undefined,
        min_stations: minStations,
        limit: 12,
      };
      const res = await queryCache.fetch(
        queryKeys.stories(params),
        (s) => fetchStories(params, s),
        { signal, staleTimeMs: 30_000 },
      );
      if (signal.aborted) return;
      this.storiesData = res;
      this.storiesError = '';
      this.timezone = res.timezone || this.timezone;
    } catch (err) {
      if (signal.aborted || isAbortError(err)) return;
      this.storiesData = null;
      this.storiesError = (err as Error).message || 'Request failed';
    } finally {
      if (!signal.aborted) {
        this.loadingStories = false;
        this.renderView();
      }
    }
  }

  private async loadOccurrences(
    key: string,
    entityNorm: string,
    entityType: string,
  ): Promise<void> {
    const signal = this.nextRequestSignal('occ');
    this.loadingOccKey = key;
    this.renderView();

    try {
      const params = {
        entity: entityNorm,
        type: entityType,
        date: this.date || undefined,
        days: this.days,
        station: this.stationFilter || undefined,
        limit: 50,
      };
      const res = await queryCache.fetch(
        queryKeys.mentionOccurrences(params),
        (s) => fetchMentionOccurrences(params, s),
        { signal, staleTimeMs: 20_000 },
      );
      if (signal.aborted) return;
      this.occurrences.set(key, res.occurrences || []);
    } catch (err) {
      if (signal.aborted || isAbortError(err)) return;
      this.feedback = {
        msg: `Failed to load occurrences: ${(err as Error).message}`,
        isErr: true,
      };
    } finally {
      if (!signal.aborted && this.loadingOccKey === key) {
        this.loadingOccKey = '';
        this.renderView();
      }
    }
  }

  private async runReindex(): Promise<void> {
    if (this.reindexing) return;
    this.reindexing = true;
    this.setFeedback(`Re-indexing entities across the last ${Math.max(this.days, 7)} days…`);
    try {
      const res = await reindexMentions(Math.max(this.days, 7));
      queryCache.invalidate(queryKeys.mentionsRoot);
      this.setFeedback(
        `Re-indexed ${res.chunks_processed} chunk${res.chunks_processed === 1 ? '' : 's'} (${res.entities_extracted} entity mentions extracted).`,
      );
      this.expandedKey = '';
      this.occurrences.clear();
      await this.loadMentions();
    } catch (err) {
      this.setFeedback(`Re-index failed: ${(err as Error).message}`, true);
    } finally {
      this.reindexing = false;
      this.renderView();
    }
  }

  protected render(): TemplateResult {
    const s = this.data?.summary;

    return html`
      <div class="stack">
        <section class="card">
          <div class="filters-row">
            <div class="group">
              <div class="seg-group" role="group" aria-label="Time window">
                ${([1, 3, 7] as const).map(
                  (d) => html`
                    <button
                      type="button"
                      class=${`seg-btn ${this.days === d ? 'active' : ''}`}
                      @click=${() => this.handleWindowChange(d)}
                    >
                      ${d === 1 ? 'Today' : `${d}d`}
                    </button>
                  `,
                )}
              </div>
              <input
                type="date"
                title="End date"
                .value=${live(this.date)}
                @change=${(e: Event) => {
                  this.date = (e.target as HTMLInputElement).value;
                  this.expandedKey = '';
                  this.occurrences.clear();
                  void this.loadMentions();
                }}
              />
              <select
                title="Filter by station"
                .value=${live(this.stationFilter)}
                @change=${(e: Event) => {
                  this.stationFilter = (e.target as HTMLSelectElement).value;
                  this.expandedKey = '';
                  this.occurrences.clear();
                  void this.loadMentions();
                }}
              >
                <option value="">All stations</option>
                ${this.stations.map(
                  (st) =>
                    html`<option value=${st.ID} .selected=${live(st.ID === this.stationFilter)}>
                      ${st.Name}
                    </option>`,
                )}
              </select>
              <div class="seg-group" role="group" aria-label="Entity type">
                ${(
                  [
                    { value: '', label: 'All' },
                    { value: 'PERSON', label: 'People' },
                    { value: 'ORG', label: 'Organizations' },
                  ] as const
                ).map(
                  (t) => html`
                    <button
                      type="button"
                      class=${`seg-btn ${this.typeFilter === t.value ? 'active' : ''}`}
                      @click=${() => this.handleTypeChange(t.value)}
                    >
                      ${t.label}
                    </button>
                  `,
                )}
              </div>
            </div>
            <div class="group">
              <button
                type="button"
                class="btn sm"
                ?disabled=${this.reindexing}
                title="Re-extract entities across recent transcripts using current glossary and aliases"
                @click=${() => void this.runReindex()}
              >
                ${iconRefresh} Re-index
              </button>
              <details class="help-tip help-tip-inline">
                <summary aria-label="Re-index help" title="Re-index help">${iconHelp}</summary>
                <div class="help-tip-body">
                  <p>
                    Re-index scans existing transcripts again with the current Search Aliases,
                    Whisper Glossary, and FR/EN name heuristics. It does not re-run speech-to-text.
                  </p>
                </div>
              </details>
            </div>
          </div>
          <div
            class=${`feedback ${this.feedback ? (this.feedback.isErr ? 'err' : 'ok') : ''}`}
            role="status"
            aria-live="polite"
          >
            ${this.feedback?.msg ?? ''}
          </div>
        </section>

        <section class="card">
          <div class="stats-grid">
            <div><div class="val">${s ? s.total_mentions : '—'}</div><div class="lbl">Total Mentions</div></div>
            <div><div class="val blue">${s ? s.person_count : '—'}</div><div class="lbl">Unique People</div></div>
            <div><div class="val green">${s ? s.org_count : '—'}</div><div class="lbl">Unique Organizations</div></div>
            <div><div class="val amber">${s ? s.watchlist_hits_count : '—'}</div><div class="lbl">Watchlist Hits</div></div>
          </div>
        </section>

        ${renderMentionsHitsSection(
          {
            allHits: this.data?.watchlist_hits || [],
            filteredHits: this.filteredHits,
            hitKindFilter: this.hitKindFilter,
            loadingInitial: this.loading && !this.data,
            loadingHits: this.loadingHits,
            watchlistRuleCount: this.watchlistRuleCount,
            timezone: this.timezone,
            stationNames: this.stationNames,
          },
          {
            onKindChange: (kind) => this.handleHitKindChange(kind),
            onPlayAt: (st, at) => this.playAt(st, at),
            onNavigate: (path) => navigateTo(this, path),
          },
        )}

        ${renderMentionsStoriesSection(
          {
            date: this.date,
            days: this.days,
            timezone: this.timezone,
            stationFilter: this.stationFilter,
            stationNames: this.stationNames,
            storyMinStations: this.storyMinStations,
            loading: this.loadingStories,
            error: this.storiesError,
            data: this.storiesData,
            expandedStorySpans: this.expandedStorySpans,
          },
          {
            onScopeChange: (min) => this.handleStoryScopeChange(min),
            onRetry: () => void this.loadStories(),
            onToggleSpans: (id) => this.handleToggleStorySpans(id),
            onPlayAt: (st, at) => this.playAt(st, at),
            onSearchEntity: (q) => this.searchEntity(q),
          },
        )}

        ${renderMentionsEntitiesSection(
          {
            date: this.date,
            days: this.days,
            timezone: this.timezone,
            stationNames: this.stationNames,
            entities: this.data?.entities || [],
            loadingInitial: this.loading && !this.data,
            expandedKey: this.expandedKey,
            loadingOccKey: this.loadingOccKey,
            occurrences: this.occurrences,
          },
          {
            onToggleEntity: (key, norm, etype) => this.handleToggleEntity(key, norm, etype),
            onPlayAt: (st, at) => this.playAt(st, at),
            onSearchEntity: (q) => this.searchEntity(q),
            onNavigate: (path) => navigateTo(this, path),
          },
        )}
      </div>
    `;
  }
}

customElements.define('otr-mentions', OtrMentions);
