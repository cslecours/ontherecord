import { html } from 'lit-html';
import { live } from 'lit-html/directives/live.js';
import { unsafeHTML } from 'lit-html/directives/unsafe-html.js';
import {
  type EntitySummary,
  fetchMentionOccurrences,
  fetchMentions,
  fetchSettings,
  fetchStatus,
  type MentionsResponse,
  reindexMentions,
  type StationView,
  type TranscriptEntity,
  type WatchlistHit,
} from '../../api';
import { navigateTo } from '../../dom';
import {
  iconBell,
  iconHelp,
  iconMic,
  iconPlay,
  iconRefresh,
  iconSearch,
  iconUsers,
} from '../../icons';
import { OtrElement } from '../../lib/element';
import { formatClock, formatDateISO } from '../../lib/format';
import { bindHelpPopovers } from '../../lib/help-popover';
import { isAbortError } from '../../lib/http';
import { queryCache, queryKeys } from '../../lib/query';
import { playerController } from '../../player-controller';
import { createSheet, sharedStyles } from '../../shared-styles';
import { highlightText } from '../../transcript-layout';
import { sharedResultStyles } from '../shared/shared-result-styles';
import mentionsCSS from './otr-mentions.css?inline';

const mentionsSheet = createSheet(mentionsCSS);

export class OtrMentions extends OtrElement {
  private stations: StationView[] = [];
  private stationNames = new Map<string, string>();
  private timezone = 'UTC';
  private date = '';
  private days = 1;
  private stationFilter = '';
  private typeFilter: '' | 'PERSON' | 'ORG' = '';
  private hitKindFilter: '' | 'term' | 'speaker' | 'semantic' = '';
  private data: MentionsResponse | null = null;
  private loading = false;
  private reindexing = false;
  private watchlistRuleCount: number | null = null;

  private expandedKey = '';
  private occurrences = new Map<string, TranscriptEntity[]>();
  private loadingOccKey = '';

  private dateInput!: HTMLInputElement;
  private stationSelect!: HTMLSelectElement;
  private reindexBtn!: HTMLButtonElement;
  private feedbackEl!: HTMLElement;
  private statsEl!: HTMLElement;
  private hitsCountEl!: HTMLElement;
  private hitsEl!: HTMLElement;
  private entitiesTitleEl!: HTMLElement;
  private entitiesEl!: HTMLElement;

  constructor() {
    super([sharedStyles, sharedResultStyles, mentionsSheet]);
  }

  protected renderShell(): void {
    this.renderLit(html`
      <div class="stack">
        <section class="card">
          <div class="filters-row">
            <div class="group">
              <div class="seg-group" id="window-group" role="group" aria-label="Time window">
                <button type="button" class="seg-btn active" data-days="1">Today</button>
                <button type="button" class="seg-btn" data-days="3">3d</button>
                <button type="button" class="seg-btn" data-days="7">7d</button>
              </div>
              <input type="date" id="date-input" title="End date" />
              <select id="station-select" title="Filter by station"></select>
              <div class="seg-group" id="type-group" role="group" aria-label="Entity type">
                <button type="button" class="seg-btn active" data-type="">All</button>
                <button type="button" class="seg-btn" data-type="PERSON">People</button>
                <button type="button" class="seg-btn" data-type="ORG">Organizations</button>
              </div>
            </div>
            <div class="group">
              <button type="button" class="btn sm" id="btn-reindex" title="Re-extract entities across recent transcripts using current glossary and aliases">${iconRefresh} Re-index</button>
              <details class="help-tip help-tip-inline">
                <summary aria-label="Re-index help" title="Re-index help">${iconHelp}</summary>
                <div class="help-tip-body">
                  <p>Re-index scans existing transcripts again with the current Search Aliases, Whisper Glossary, and FR/EN name heuristics. It does not re-run speech-to-text.</p>
                </div>
              </details>
            </div>
          </div>
          <div id="feedback" class="feedback" role="status" aria-live="polite"></div>
        </section>

        <section class="card">
          <div class="stats-grid" id="stats-grid"></div>
        </section>

        <section class="card">
          <div class="head-row">
            <div class="group">
              <h2 class="title-icon">${iconBell} Watchlist Hits (<span id="hits-count">0</span>)</h2>
              <details class="help-tip help-tip-inline">
                <summary aria-label="Watchlist cooldown help" title="Watchlist cooldown help">${iconHelp}</summary>
                <div class="help-tip-body">
                  <p>Every matching segment is logged. The cooldown suppresses repeat email alerts for the same rule and station; it does not hide Mentions or stop hit logging.</p>
                </div>
              </details>
            </div>
            <div class="group">
              <div class="seg-group" id="hit-kind-group" role="group" aria-label="Watchlist match type">
                <button type="button" class="seg-btn active" data-hit-kind="">All</button>
                <button type="button" class="seg-btn" data-hit-kind="term">Keyword</button>
                <button type="button" class="seg-btn" data-hit-kind="speaker">Voice</button>
                <button type="button" class="seg-btn" data-hit-kind="semantic">Semantic</button>
              </div>
              <a class="btn sm" href="/settings?tab=intel" data-nav="/settings?tab=intel">Manage Rules</a>
            </div>
          </div>
          <div id="hits-list" class="hits-list"></div>
        </section>

        <section class="card">
          <div class="head-row">
            <div class="group">
              <h2 class="title-icon">${iconUsers} <span id="entities-title">Mentioned Today</span></h2>
              <details class="help-tip help-tip-inline">
                <summary aria-label="Entity extraction help" title="Entity extraction help">${iconHelp}</summary>
                <div class="help-tip-body">
                  <p>Entities are matched in priority order: configured Search Aliases, Whisper Glossary terms, then FR/EN name and acronym heuristics. Overlapping matches prefer the configured terms.</p>
                </div>
              </details>
            </div>
            <span class="meta">Click any person or organization to inspect timestamps &amp; jump to audio</span>
          </div>
          <div id="entities-list" class="entity-list"></div>
        </section>
      </div>
    `);

    this.dateInput = this.$<HTMLInputElement>('#date-input');
    this.stationSelect = this.$<HTMLSelectElement>('#station-select');
    this.reindexBtn = this.$<HTMLButtonElement>('#btn-reindex');
    this.feedbackEl = this.$('#feedback');
    this.statsEl = this.$('#stats-grid');
    this.renderLit(html`<option value="">All stations</option>`, this.stationSelect);
    this.renderLit(
      html`
        <div><div class="val">—</div><div class="lbl">Total Mentions</div></div>
        <div><div class="val blue">—</div><div class="lbl">Unique People</div></div>
        <div><div class="val green">—</div><div class="lbl">Unique Organizations</div></div>
        <div><div class="val amber">—</div><div class="lbl">Watchlist Hits</div></div>
      `,
      this.statsEl,
    );
    this.hitsCountEl = this.$('#hits-count');
    this.hitsEl = this.$('#hits-list');
    this.entitiesTitleEl = this.$('#entities-title');
    this.entitiesEl = this.$('#entities-list');
  }

  protected bindEvents(): void {
    this.$('#window-group').addEventListener('click', (e) => {
      const btn = (e.target as HTMLElement | null)?.closest<HTMLButtonElement>('[data-days]');
      if (!btn) return;
      const nextDays = Number(btn.dataset.days);
      if (!Number.isFinite(nextDays) || nextDays === this.days) return;
      this.days = nextDays;
      this.syncFilterButtons();
      this.expandedKey = '';
      this.occurrences.clear();
      void this.loadMentions();
    });

    this.$('#type-group').addEventListener('click', (e) => {
      const btn = (e.target as HTMLElement | null)?.closest<HTMLButtonElement>('[data-type]');
      if (!btn) return;
      const nextType = (btn.dataset.type || '') as '' | 'PERSON' | 'ORG';
      if (nextType === this.typeFilter) return;
      this.typeFilter = nextType;
      this.syncFilterButtons();
      this.expandedKey = '';
      this.occurrences.clear();
      void this.loadMentions();
    });

    this.$('#hit-kind-group').addEventListener('click', (e) => {
      const btn = (e.target as HTMLElement | null)?.closest<HTMLButtonElement>('[data-hit-kind]');
      if (!btn) return;
      const nextKind = (btn.dataset.hitKind || '') as '' | 'term' | 'speaker' | 'semantic';
      if (nextKind === this.hitKindFilter) return;
      this.hitKindFilter = nextKind;
      for (const b of this.root.querySelectorAll<HTMLButtonElement>('[data-hit-kind]')) {
        b.classList.toggle('active', (b.dataset.hitKind || '') === this.hitKindFilter);
      }
      this.renderHits();
    });

    this.dateInput.addEventListener('change', () => {
      this.date = this.dateInput.value;
      this.expandedKey = '';
      this.occurrences.clear();
      void this.loadMentions();
    });

    this.stationSelect.addEventListener('change', () => {
      this.stationFilter = this.stationSelect.value;
      this.expandedKey = '';
      this.occurrences.clear();
      void this.loadMentions();
    });

    this.reindexBtn.addEventListener('click', () => {
      void this.runReindex();
    });

    this.root.addEventListener('click', (e) => {
      const target = e.target as HTMLElement | null;
      if (!target) return;

      const navLink = target.closest<HTMLElement>('[data-nav]');
      if (navLink) {
        e.preventDefault();
        navigateTo(this, navLink.dataset.nav!);
        return;
      }

      const playBtn = target.closest<HTMLButtonElement>('[data-play-station]');
      if (playBtn) {
        const station = playBtn.dataset.playStation!;
        const startMs = Date.parse(playBtn.dataset.playAt!);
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
        return;
      }

      const searchBtn = target.closest<HTMLButtonElement>('[data-search-entity]');
      if (searchBtn) {
        const q = searchBtn.dataset.searchEntity!;
        const params = new URLSearchParams({ q });
        if (this.stationFilter) params.set('station', this.stationFilter);
        navigateTo(this, `/search?${params.toString()}`);
        return;
      }

      const toggleBtn = target.closest<HTMLButtonElement>('[data-entity-key]');
      if (toggleBtn) {
        const key = toggleBtn.dataset.entityKey!;
        if (this.expandedKey === key) {
          this.expandedKey = '';
          this.renderEntities();
        } else {
          this.expandedKey = key;
          const norm = toggleBtn.dataset.entityNorm!;
          const etype = toggleBtn.dataset.entityType!;
          this.renderEntities();
          if (!this.occurrences.has(key)) {
            void this.loadOccurrences(key, norm, etype);
          }
        }
      }
    });
  }

  protected onConnect(): void {
    bindHelpPopovers(this.root, this.signal);
    this.syncFilterButtons();
    void this.init();
  }

  private syncFilterButtons(): void {
    for (const btn of this.$all<HTMLButtonElement>('#window-group [data-days]')) {
      btn.classList.toggle('active', Number(btn.dataset.days) === this.days);
    }
    for (const btn of this.$all<HTMLButtonElement>('#type-group [data-type]')) {
      btn.classList.toggle('active', (btn.dataset.type || '') === this.typeFilter);
    }
  }

  private setFeedback(msg: string, isErr = false): void {
    this.feedbackEl.className = `feedback ${msg ? (isErr ? 'err' : 'ok') : ''}`;
    this.feedbackEl.textContent = msg;
  }

  private async init(): Promise<void> {
    const signal = this.nextRequestSignal('stations');
    const [statusResult, settingsResult] = await Promise.allSettled([
      queryCache.fetch(queryKeys.status, fetchStatus, { signal }),
      fetchSettings(signal),
    ]);
    if (signal.aborted) return;
    if (statusResult.status === 'fulfilled') {
      const st = statusResult.value;
      this.stations = st.Stations || [];
      this.timezone = st.Timezone || 'UTC';
      this.stationNames.clear();
      for (const s of this.stations) this.stationNames.set(s.ID, s.Name);
      this.renderLit(
        html`
          <option value="">All stations</option>
          ${this.stations.map(
            (s) =>
              html`<option value=${s.ID} .selected=${live(s.ID === this.stationFilter)}>${s.Name}</option>`,
          )}
        `,
        this.stationSelect,
      );
      this.stationSelect.value = this.stationFilter;
    }
    if (settingsResult.status === 'fulfilled') {
      this.watchlistRuleCount = (settingsResult.value.watchlist || []).length;
    }

    await this.loadMentions();
  }

  private async loadMentions(): Promise<void> {
    const signal = this.nextRequestSignal('mentions');
    this.loading = true;
    this.renderAll();

    try {
      const res = await fetchMentions(
        {
          date: this.date || undefined,
          days: this.days,
          station: this.stationFilter || undefined,
          type: this.typeFilter || undefined,
          limit: 60,
        },
        signal,
      );
      if (signal.aborted) return;
      this.data = res;
      this.timezone = res.timezone || this.timezone;
      if (!this.date && res.date) {
        this.date = res.date;
        this.dateInput.value = res.date;
      }
      this.setFeedback('');
    } catch (err) {
      if (signal.aborted || isAbortError(err)) return;
      this.setFeedback(`Failed to load mentions: ${(err as Error).message}`, true);
    } finally {
      if (!signal.aborted) {
        this.loading = false;
        this.renderAll();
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
    this.renderEntities();

    try {
      const res = await fetchMentionOccurrences(
        {
          entity: entityNorm,
          type: entityType,
          date: this.date || undefined,
          days: this.days,
          station: this.stationFilter || undefined,
          limit: 50,
        },
        signal,
      );
      if (signal.aborted) return;
      this.occurrences.set(key, res.occurrences || []);
    } catch (err) {
      if (signal.aborted || isAbortError(err)) return;
      this.setFeedback(`Failed to load occurrences: ${(err as Error).message}`, true);
    } finally {
      if (!signal.aborted && this.loadingOccKey === key) {
        this.loadingOccKey = '';
        this.renderEntities();
      }
    }
  }

  private async runReindex(): Promise<void> {
    if (this.reindexing) return;
    this.reindexing = true;
    this.reindexBtn.disabled = true;
    this.setFeedback(`Re-indexing entities across the last ${Math.max(this.days, 7)} days…`);
    try {
      const res = await reindexMentions(Math.max(this.days, 7));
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
      this.reindexBtn.disabled = false;
    }
  }

  private renderAll(): void {
    this.renderStats();
    this.renderHits();
    this.renderEntities();
  }

  private renderStats(): void {
    const s = this.data?.summary;
    this.renderLit(
      html`
      <div><div class="val">${s ? s.total_mentions : '—'}</div><div class="lbl">Total Mentions</div></div>
      <div><div class="val blue">${s ? s.person_count : '—'}</div><div class="lbl">Unique People</div></div>
      <div><div class="val green">${s ? s.org_count : '—'}</div><div class="lbl">Unique Organizations</div></div>
      <div><div class="val amber">${s ? s.watchlist_hits_count : '—'}</div><div class="lbl">Watchlist Hits</div></div>
    `,
      this.statsEl,
    );
  }

  private renderHits(): void {
    const allHits: WatchlistHit[] = this.data?.watchlist_hits || [];
    const hits = this.hitKindFilter
      ? allHits.filter((h) => (h.match_kind || 'term') === this.hitKindFilter)
      : allHits;
    this.hitsCountEl.textContent =
      this.hitKindFilter && hits.length !== allHits.length
        ? `${hits.length} / ${allHits.length}`
        : String(hits.length);

    if (this.loading && !this.data) {
      this.renderLit(html`<div class="meta">Loading watchlist hits…</div>`, this.hitsEl);
      return;
    }

    if (allHits.length === 0) {
      this.renderLit(
        this.watchlistRuleCount === 0
          ? html`
            <div class="empty-guide">
              <div class="empty-guide-copy">
                <span class="empty-guide-title">No watchlist rules yet</span>
                <span class="empty-guide-desc">Example: track “Example Authority” and “outage” with a 30-minute email cooldown. Add the example as a draft in Settings, then save it when ready.</span>
              </div>
              <a class="btn sm primary" href="/settings?tab=intel&example=watchlist" data-nav="/settings?tab=intel&example=watchlist">Add example rule</a>
            </div>
          `
          : html`
            <div class="empty-inline">
              <span>No watchlist hits in this window. Add tracked keywords, speakers, or semantic concepts in Settings to log hits and trigger SMTPS alerts.</span>
              <a class="btn sm" href="/settings?tab=intel" data-nav="/settings?tab=intel">Configure Watchlist</a>
            </div>
          `,
        this.hitsEl,
      );
      return;
    }

    if (hits.length === 0) {
      this.renderLit(
        html`<div class="empty-inline"><span>No ${this.hitKindFilter} watchlist hits in this window.</span></div>`,
        this.hitsEl,
      );
      return;
    }

    this.renderLit(
      html`${hits.map((h) => {
        const startMs = Date.parse(h.started_at_utc);
        const dateStr = formatDateISO(startMs, this.timezone);
        const clockStr = formatClock(startMs, this.timezone, true);
        const stName = this.stationNames.get(h.station_id) || h.station_id;
        const kind = h.match_kind || 'term';
        const scorePct = h.match_score ? Math.round(h.match_score * 100) : 0;

        let kindBadge = html`<span class="badge muted">Keyword</span>`;
        if (kind === 'speaker') {
          kindBadge = h.speaker_id
            ? html`<a
                class="badge voice-pill"
                href=${`/speakers?id=${encodeURIComponent(h.speaker_id)}`}
                data-nav=${`/speakers?id=${encodeURIComponent(h.speaker_id)}`}
                title="Open voice profile"
              >${iconMic} Voice: ${h.matched_term}${scorePct > 0 ? ` · ${scorePct}%` : ''}</a>`
            : html`<span class="badge voice-pill">${iconMic} Voice: ${h.matched_term}</span>`;
        } else if (kind === 'semantic') {
          kindBadge = html`<span class="badge green" title=${`Concept: ${h.matched_term}`}>Semantic${scorePct > 0 ? ` ${scorePct}%` : ''}</span>`;
        }

        return html`
          <article class="hit-card">
            <div class="hit-head">
              <div class="hit-meta">
                <span class="badge amber">${h.rule_name}</span>
                ${kindBadge}
                <span class="badge blue">${stName}</span>
                ${h.show_name ? html`<span class="hit-show">${h.show_name}</span>` : null}
                <span class="hit-time">${dateStr} ${clockStr}</span>
                <span class="badge ${h.notified ? 'green' : 'muted'}">${h.notified ? 'Emailed' : 'Logged'}</span>
              </div>
              <button
                type="button"
                class="btn sm primary"
                data-play-station=${h.station_id}
                data-play-at=${h.started_at_utc}
              >${iconPlay} Play</button>
            </div>
            <div class="hit-text">
              ${kind === 'term' ? unsafeHTML(highlightText(h.snippet, h.matched_term)) : h.snippet}
            </div>
          </article>
        `;
      })}`,
      this.hitsEl,
    );
  }

  private renderEntities(): void {
    this.entitiesTitleEl.textContent =
      this.days === 1
        ? `Mentioned on ${this.date || 'Today'}`
        : `Mentioned (Last ${this.days} Days)`;

    const entities: EntitySummary[] = this.data?.entities || [];
    if (this.loading && !this.data) {
      this.renderLit(html`<div class="empty-state">Loading mentions…</div>`, this.entitiesEl);
      return;
    }

    if (entities.length === 0) {
      this.renderLit(
        html`
        <div class="empty-state">
          No entity mentions found in this window.<br>
          <span class="meta">Transcribed chunks extract mentions automatically, or click <strong>Re-index</strong> above to scan existing transcripts.</span>
        </div>
      `,
        this.entitiesEl,
      );
      return;
    }

    const maxCount = Math.max(1, ...entities.map((e) => e.mention_count));

    this.renderLit(
      html`${entities.map((ent) => {
        const key = `${ent.entity_norm}|${ent.entity_type}`;
        const expanded = this.expandedKey === key;
        const pct = Math.max(6, Math.round((ent.mention_count / maxCount) * 100));
        const badgeTone = ent.entity_type === 'PERSON' ? 'blue' : 'green';
        const badgeLabel = ent.entity_type === 'PERSON' ? 'Person' : 'Org';
        const lastMs = Date.parse(ent.last_seen_utc);
        const lastClock = formatClock(lastMs, this.timezone, false);
        const stBadges = (ent.stations || []).map(
          (id) => html`<span class="badge muted">${this.stationNames.get(id) || id}</span>`,
        );

        let occPanel = null;
        if (expanded) {
          const items = this.occurrences.get(key);
          const occBody =
            this.loadingOccKey === key || !items
              ? html`<div class="meta">Loading occurrences…</div>`
              : items.length === 0
                ? html`<div class="meta">No occurrences found.</div>`
                : html`${items.map((o) => {
                    const ms = Date.parse(o.started_at_utc);
                    const d = formatDateISO(ms, this.timezone);
                    const c = formatClock(ms, this.timezone, true);
                    const stName = this.stationNames.get(o.station_id) || o.station_id;
                    return html`
                      <div class="occ-item">
                        <div class="hit-head">
                          <div class="hit-meta">
                            <span class="badge blue">${stName}</span>
                            ${o.show_name ? html`<span class="hit-show">${o.show_name}</span>` : null}
                            <span class="hit-time">${d} ${c}</span>
                            <span class="badge muted">${o.source}</span>
                          </div>
                          <button
                            type="button"
                            class="btn sm primary"
                            data-play-station=${o.station_id}
                            data-play-at=${o.started_at_utc}
                          >${iconPlay} Play</button>
                        </div>
                        <div class="hit-text">${unsafeHTML(highlightText(o.snippet, ent.entity_text))}</div>
                      </div>
                    `;
                  })}`;

          occPanel = html`
            <div class="occ-panel">
              <div class="occ-actions">
                <span class="meta">Showing timestamped mentions in current window</span>
                <div class="group">
                  ${
                    ent.linked_speaker_id
                      ? html`<a
                          class="btn sm primary"
                          href=${`/speakers?id=${encodeURIComponent(ent.linked_speaker_id)}`}
                          data-nav=${`/speakers?id=${encodeURIComponent(ent.linked_speaker_id)}`}
                          title=${`Open voice profile for ${ent.linked_speaker_label || ent.entity_text}`}
                        >${iconMic} Voice Profile</a>`
                      : null
                  }
                  <button type="button" class="btn sm" data-search-entity=${ent.entity_text}>${iconSearch} Search all history</button>
                </div>
              </div>
              ${occBody}
            </div>
          `;
        }

        return html`
          <article class=${`entity-row ${expanded ? 'expanded' : ''}`}>
            <button
              type="button"
              class="entity-summary"
              aria-expanded=${expanded ? 'true' : 'false'}
              data-entity-key=${key}
              data-entity-norm=${ent.entity_norm}
              data-entity-type=${ent.entity_type}
            >
              <div class="entity-top">
                <div class="entity-name-wrap">
                  <span class="badge ${badgeTone}">${badgeLabel}</span>
                  <span class="entity-name">${ent.entity_text}</span>
                  ${
                    ent.linked_speaker_id
                      ? html`<span class="badge voice-pill" title=${`Linked to voice profile: ${ent.linked_speaker_label || ent.entity_text}`}>${iconMic} Voice</span>`
                      : null
                  }
                </div>
                <div class="entity-stations">
                  ${stBadges}
                  <span class="meta">Last ${lastClock}</span>
                </div>
              </div>
              <div class="entity-bar-row">
                <div class="bar"><div class="fill ${ent.entity_type === 'ORG' ? 'green' : ''}" style=${`width:${pct}%`}></div></div>
                <span class="entity-count">${ent.mention_count} mention${ent.mention_count === 1 ? '' : 's'}</span>
              </div>
              ${ent.sample_snippet ? html`<div class="entity-snippet">${ent.sample_snippet}</div>` : null}
            </button>
            ${occPanel}
          </article>
        `;
      })}`,
      this.entitiesEl,
    );
  }
}

customElements.define('otr-mentions', OtrMentions);
