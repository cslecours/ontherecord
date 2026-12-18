import { html, nothing } from 'lit-html';
import {
  fetchShowDetail,
  fetchShowsCatalog,
  type ShowDetailResponse,
  type ShowEpisode,
  type ShowStationRow,
  type ShowSummary,
  type ShowsCatalogResponse,
} from '../../api';
import { navigateTo } from '../../dom';
import {
  iconArrowLeft,
  iconChevronLeft,
  iconChevronRight,
  iconPause,
  iconPlay,
  iconRadio,
  iconSearch,
  iconShows,
  iconTranscript,
} from '../../icons';
import { OtrElement } from '../../lib/element';
import { formatBytes, formatClock, formatDateLong, formatHumanDuration } from '../../lib/format';
import { isAbortError } from '../../lib/http';
import { queryCache, queryKeys } from '../../lib/query';
import { playerController } from '../../player-controller';
import { createSheet, sharedStyles } from '../../shared-styles';
import showsCSS from './otr-shows.css?inline';

const showsSheet = createSheet(showsCSS);

const DAY_LABELS: Record<string, string> = {
  mon: 'Mon',
  tue: 'Tue',
  wed: 'Wed',
  thu: 'Thu',
  fri: 'Fri',
  sat: 'Sat',
  sun: 'Sun',
};

function hashTone(seed: string): number {
  let h = 0;
  for (let i = 0; i < seed.length; i++) {
    h = (h * 31 + seed.charCodeAt(i)) >>> 0;
  }
  return (h % 6) + 1;
}

function showMonogram(name: string): string {
  const words = name
    .trim()
    .split(/\s+/)
    .filter((w) => w.length > 0 && !/^(le|la|les|de|du|des|the|of|and|et|à|au)$/i.test(w));
  if (words.length === 0) return name.slice(0, 2).toUpperCase() || 'TV';
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
  return (words[0][0] + words[1][0]).toUpperCase();
}

function formatSchedule(show: ShowSummary): string {
  const days = show.schedule_days || [];
  let dayStr = '';
  if (days.length === 7) {
    dayStr = 'Daily';
  } else if (
    days.length === 5 &&
    ['mon', 'tue', 'wed', 'thu', 'fri'].every((d) => days.includes(d))
  ) {
    dayStr = 'Mon–Fri';
  } else if (days.length === 2 && days.includes('sat') && days.includes('sun')) {
    dayStr = 'Weekends';
  } else if (days.length > 0) {
    dayStr = days.map((d) => DAY_LABELS[d.toLowerCase()] || d).join(', ');
  }
  const timeStr =
    show.schedule_start && show.schedule_end ? `${show.schedule_start}–${show.schedule_end}` : '';
  if (dayStr && timeStr) return `${dayStr} · ${timeStr}`;
  return dayStr || timeStr || 'On-demand archive';
}

function parseShowsPath(pathname: string): { stationId: string; showKey: string } | null {
  const trimmed = pathname.replace(/\/+$/, '');
  const parts = trimmed.split('/').filter(Boolean);
  if (parts[0] === 'shows' && parts.length >= 3) {
    return {
      stationId: decodeURIComponent(parts[1]),
      showKey: decodeURIComponent(parts.slice(2).join('/')),
    };
  }
  return null;
}

function showPath(stationId: string, showKey: string): string {
  return `/shows/${encodeURIComponent(stationId)}/${encodeURIComponent(showKey)}`;
}

function listenEpisodePath(ep: ShowEpisode): string {
  const params = new URLSearchParams({
    station: ep.station_id,
    date: ep.date,
    at: ep.started_at_utc,
  });
  return `/listen?${params.toString()}`;
}

function transcriptBadge(ep: ShowEpisode) {
  if (ep.transcript_status === 'done') {
    return html`<span class="badge green">Transcribed</span>`;
  }
  if (ep.transcript_status === 'partial') {
    return html`<span class="badge amber">Partial (${ep.transcribed_chunks}/${ep.chunk_count})</span>`;
  }
  return html`<span class="badge muted">Pending transcript</span>`;
}

export class OtrShows extends OtrElement {
  private bodyEl!: HTMLElement;

  // Catalog state
  private catalog: ShowsCatalogResponse | null = null;
  private catalogLoading = false;
  private catalogError = '';
  private stationFilter = '';
  private searchQuery = '';

  // Detail state
  private activeTarget: { stationId: string; showKey: string } | null = null;
  private detail: ShowDetailResponse | null = null;
  private detailLoading = false;
  private detailError = '';
  private episodeSort: 'newest' | 'oldest' = 'newest';
  private episodeFilter = '';

  // Playback highlight state
  private playingEpisodeKey = '';

  constructor() {
    super([sharedStyles, showsSheet]);
  }

  protected renderShell(): void {
    this.renderLit(html`<div class="stack" id="shows-body"></div>`);
    this.bodyEl = this.$('#shows-body');
  }

  protected bindEvents(): void {
    this.renderContent();
  }

  protected onConnect(): void {
    playerController.on(
      'playback',
      () => {
        const nextKey = this.computePlayingEpisodeKey();
        if (nextKey !== this.playingEpisodeKey) {
          this.playingEpisodeKey = nextKey;
          this.renderContent();
        }
      },
      this.signal,
    );
    this.syncRoute();
  }

  public syncRoute(): void {
    const target = parseShowsPath(window.location.pathname);
    this.activeTarget = target;
    if (target) {
      this.episodeFilter = '';
      this.episodeSort = 'newest';
      void this.loadDetail(target.stationId, target.showKey);
    } else {
      void this.loadCatalog();
    }
    this.renderContent();
  }

  private computePlayingEpisodeKey(): string {
    const snap = playerController.getSnapshot();
    if (!snap.playing || snap.mode === 'live' || snap.playheadMs == null) return '';
    const st = playerController.selectedStation;
    const episodes = this.activeTarget
      ? this.detail?.episodes || []
      : this.catalog?.recent_episodes || [];
    for (const ep of episodes) {
      if (ep.station_id !== st) continue;
      const startMs = Date.parse(ep.started_at_utc);
      const endMs = Date.parse(ep.ended_at_utc);
      if (snap.playheadMs >= startMs - 2000 && snap.playheadMs <= endMs + 2000) {
        return `${ep.station_id}|${ep.started_at_utc}`;
      }
    }
    return '';
  }

  private async loadCatalog(): Promise<void> {
    const signal = this.nextRequestSignal('catalog');
    const key = queryKeys.showsCatalog();
    const cached = queryCache.get<ShowsCatalogResponse>(key);
    if (cached) {
      this.catalog = cached;
      this.playingEpisodeKey = this.computePlayingEpisodeKey();
    }
    this.catalogLoading = !this.catalog;
    this.catalogError = '';
    this.renderContent();
    try {
      const data = await queryCache.fetch(key, (s) => fetchShowsCatalog({}, s), {
        signal,
        staleTimeMs: 30_000,
      });
      if (signal.aborted) return;
      this.catalog = data;
      this.playingEpisodeKey = this.computePlayingEpisodeKey();
    } catch (err) {
      if (signal.aborted || isAbortError(err)) return;
      this.catalogError = err instanceof Error ? err.message : 'Failed to load shows';
    } finally {
      if (!signal.aborted) {
        this.catalogLoading = false;
        this.renderContent();
      }
    }
  }

  private async loadDetail(stationId: string, showKey: string): Promise<void> {
    const signal = this.nextRequestSignal('detail');
    const params = { limit: 250 };
    const key = queryKeys.showDetail(stationId, showKey, params);
    const cached = queryCache.get<ShowDetailResponse>(key);
    this.detail = cached ?? null;
    this.detailLoading = !cached;
    this.detailError = '';
    this.renderContent();
    try {
      const data = await queryCache.fetch(
        key,
        (s) => fetchShowDetail(stationId, showKey, params, s),
        { signal, staleTimeMs: 30_000 },
      );
      if (signal.aborted) return;
      this.detail = data;
      this.playingEpisodeKey = this.computePlayingEpisodeKey();
    } catch (err) {
      if (signal.aborted || isAbortError(err)) return;
      this.detailError = err instanceof Error ? err.message : 'Failed to load show episodes';
    } finally {
      if (!signal.aborted) {
        this.detailLoading = false;
        this.renderContent();
      }
    }
  }

  private playEpisode(ep: ShowEpisode): void {
    const key = `${ep.station_id}|${ep.started_at_utc}`;
    if (this.playingEpisodeKey === key && playerController.getSnapshot().playing) {
      playerController.togglePlay();
      return;
    }
    playerController.unlockAudio();
    const startMs = Date.parse(ep.started_at_utc);
    void playerController.loadTimeline(ep.station_id, ep.date, {
      initialAtMs: Number.isNaN(startMs) ? undefined : startMs,
      autoPlay: true,
      locateAfterLoad: true,
    });
  }

  private playLatestOfShow(show: ShowSummary): void {
    if (!show.latest_episode_at_utc || !show.latest_episode_date) {
      navigateTo(this, showPath(show.station_id, show.show_key));
      return;
    }
    playerController.unlockAudio();
    const startMs = Date.parse(show.latest_episode_at_utc);
    void playerController.loadTimeline(show.station_id, show.latest_episode_date, {
      initialAtMs: Number.isNaN(startMs) ? undefined : startMs,
      autoPlay: true,
      locateAfterLoad: true,
    });
  }

  private listenLive(stationId: string): void {
    playerController.unlockAudio();
    playerController.startLive(stationId);
  }

  private scrollCarousel(btn: HTMLElement, dir: -1 | 1): void {
    const shelf = btn.closest('.shelf');
    const track = shelf?.querySelector<HTMLElement>('.carousel-track');
    if (!track) return;
    const step = Math.max(260, Math.round(track.clientWidth * 0.78));
    track.scrollBy({ left: dir * step, behavior: 'smooth' });
  }

  private renderContent(): void {
    if (this.activeTarget) {
      this.renderDetailView();
    } else {
      this.renderCatalogView();
    }
  }

  // ── Catalog View (Netflix Home) ──

  private pickFeaturedShow(stations: ShowStationRow[]): ShowSummary | null {
    const all: ShowSummary[] = [];
    for (const st of stations) {
      for (const sh of st.shows) all.push(sh);
    }
    if (all.length === 0) return null;
    const liveShow = all.find((s) => s.is_live);
    if (liveShow) return liveShow;
    let best = all[0];
    let bestMs = best.latest_episode_at_utc ? Date.parse(best.latest_episode_at_utc) : -1;
    for (const sh of all.slice(1)) {
      const ms = sh.latest_episode_at_utc ? Date.parse(sh.latest_episode_at_utc) : -1;
      if (ms > bestMs) {
        best = sh;
        bestMs = ms;
      }
    }
    return best;
  }

  private renderCatalogView(): void {
    if (this.catalogLoading) {
      this.renderLit(
        html`<section class="card empty-box"><p class="meta">Loading shows catalog…</p></section>`,
        this.bodyEl,
      );
      return;
    }

    if (this.catalogError) {
      this.renderLit(
        html`
          <section class="card empty-box">
            <p class="meta">${this.catalogError}</p>
            <button type="button" class="btn sm primary" @click=${() => void this.loadCatalog()}>Retry</button>
          </section>
        `,
        this.bodyEl,
      );
      return;
    }

    const catalog = this.catalog;
    const tz = catalog?.timezone || 'UTC';
    const allStations = catalog?.stations || [];
    const q = this.searchQuery.trim().toLowerCase();

    const filteredStations = allStations
      .filter((st) => !this.stationFilter || st.id === this.stationFilter)
      .map((st) => ({
        ...st,
        shows: q
          ? st.shows.filter((sh) =>
              `${sh.show_name} ${sh.station_name} ${sh.show_id || ''}`.toLowerCase().includes(q),
            )
          : st.shows,
      }))
      .filter((st) => st.shows.length > 0);

    const recentEpisodes = (catalog?.recent_episodes || []).filter((ep) => {
      if (this.stationFilter && ep.station_id !== this.stationFilter) return false;
      if (q) {
        return `${ep.show_name} ${ep.station_name} ${ep.preview_text || ''}`
          .toLowerCase()
          .includes(q);
      }
      return true;
    });

    const featured = !q && !this.stationFilter ? this.pickFeaturedShow(allStations) : null;
    const useGrid = Boolean(q || this.stationFilter || filteredStations.length === 1);

    this.renderLit(
      html`
        ${featured ? this.renderHeroBillboard(featured, tz) : nothing}

        <section class="filter-bar" aria-label="Filter shows">
          <div class="station-pills">
            <button
              type="button"
              class="station-pill ${this.stationFilter === '' ? 'active' : ''}"
              @click=${() => {
                this.stationFilter = '';
                this.renderContent();
              }}
            >
              All Stations
            </button>
            ${allStations.map(
              (st) => html`
                <button
                  type="button"
                  class="station-pill ${this.stationFilter === st.id ? 'active' : ''}"
                  @click=${() => {
                    this.stationFilter = st.id;
                    this.renderContent();
                  }}
                >
                  ${st.name}
                  <span class="meta">${st.shows.length}</span>
                </button>
              `,
            )}
          </div>
          <div class="search-wrap">
            ${iconSearch}
            <input
              type="search"
              placeholder="Filter shows…"
              aria-label="Filter shows"
              .value=${this.searchQuery}
              @input=${(e: Event) => {
                this.searchQuery = (e.target as HTMLInputElement).value;
                this.renderContent();
              }}
            />
          </div>
        </section>

        ${recentEpisodes.length > 0 ? this.renderRecentShelf(recentEpisodes, tz) : nothing}

        ${
          filteredStations.length === 0
            ? html`
                <section class="card empty-box">
                  ${iconShows}
                  <strong>No shows found</strong>
                  <span class="meta">
                    ${
                      q
                        ? `No shows match "${this.searchQuery}".`
                        : 'Configure shows in Settings or wait for recordings to appear.'
                    }
                  </span>
                </section>
              `
            : filteredStations.map((st) => this.renderStationShelf(st, tz, useGrid))
        }
      `,
      this.bodyEl,
    );
  }

  private renderHeroBillboard(show: ShowSummary, tz: string) {
    const tone = hashTone(`${show.station_id}:${show.show_key}`);
    const latestStr = show.latest_episode_at_utc
      ? formatDateLong(Date.parse(show.latest_episode_at_utc), tz)
      : '';
    return html`
      <section class="hero art-tone-${tone} tone-${tone}" aria-label="Featured show">
        <span class="hero-watermark" aria-hidden="true">${showMonogram(show.show_name)}</span>
        <div class="hero-kicker">
          ${
            show.is_live
              ? html`<span class="live-pill"><span class="live-dot" aria-hidden="true"></span>On Air Now</span>`
              : html`<span class="badge blue">Featured Show</span>`
          }
          <span class="badge muted">${show.station_name}</span>
        </div>
        <h1 class="hero-title">${show.show_name}</h1>
        <div class="hero-meta">
          <span>${formatSchedule(show)}</span>
          <span>${show.episode_count} ${show.episode_count === 1 ? 'episode' : 'episodes'}</span>
          ${
            show.total_duration_sec > 0
              ? html`<span>${formatHumanDuration(show.total_duration_sec)} archived</span>`
              : nothing
          }
          ${latestStr ? html`<span>Latest: ${latestStr}</span>` : nothing}
        </div>
        <div class="hero-actions">
          ${
            show.is_live
              ? html`
                  <button
                    type="button"
                    class="btn primary"
                    @click=${() => this.listenLive(show.station_id)}
                  >
                    ${iconRadio} Listen Live
                  </button>
                `
              : show.episode_count > 0
                ? html`
                    <button
                      type="button"
                      class="btn primary"
                      @click=${() => this.playLatestOfShow(show)}
                    >
                      ${iconPlay} Play Latest Episode
                    </button>
                  `
                : nothing
          }
          <button
            type="button"
            class="btn"
            @click=${() => navigateTo(this, showPath(show.station_id, show.show_key))}
          >
            ${iconShows} Browse All Episodes
          </button>
        </div>
      </section>
    `;
  }

  private renderRecentShelf(episodes: ShowEpisode[], tz: string) {
    return html`
      <section class="shelf" aria-label="Recently aired episodes">
        <div class="shelf-head">
          <div class="shelf-title-wrap">
            <h2 class="shelf-title">Recently Aired</h2>
            <span class="badge muted">${episodes.length}</span>
          </div>
          <div class="shelf-controls">
            <button
              type="button"
              class="carousel-btn"
              aria-label="Scroll left"
              @click=${(e: Event) => this.scrollCarousel(e.currentTarget as HTMLElement, -1)}
            >
              ${iconChevronLeft}
            </button>
            <button
              type="button"
              class="carousel-btn"
              aria-label="Scroll right"
              @click=${(e: Event) => this.scrollCarousel(e.currentTarget as HTMLElement, 1)}
            >
              ${iconChevronRight}
            </button>
          </div>
        </div>
        <div class="carousel-track">
          ${episodes.map((ep) => {
            const tone = hashTone(`${ep.station_id}:${ep.show_key}`);
            const startMs = Date.parse(ep.started_at_utc);
            const endMs = Date.parse(ep.ended_at_utc);
            const isPlaying = this.playingEpisodeKey === `${ep.station_id}|${ep.started_at_utc}`;
            return html`
              <article class="recent-card">
                <button
                  type="button"
                  class="recent-art art-tone-${tone}"
                  title="Play episode"
                  @click=${() => this.playEpisode(ep)}
                >
                  <span class="show-art-stripe stripe-tone-${tone}" aria-hidden="true"></span>
                  <div class="show-art-top">
                    <span class="show-art-station">${ep.station_name}</span>
                    <span class="ep-count-pill">${formatHumanDuration(ep.duration_sec)}</span>
                  </div>
                  <div class="show-art-bottom">
                    <span class="ep-count-pill">
                      ${ep.date} · ${formatClock(startMs, tz, false)}–${formatClock(endMs, tz, false)}
                    </span>
                    <span class="play-badge" aria-hidden="true">
                      ${isPlaying ? iconPause : iconPlay}
                    </span>
                  </div>
                </button>
                <div class="recent-body">
                  <button
                    type="button"
                    class="recent-show-link"
                    @click=${() => navigateTo(this, showPath(ep.station_id, ep.show_key))}
                  >
                    ${ep.show_name}
                  </button>
                  ${
                    ep.preview_text
                      ? html`<p class="recent-preview">${ep.preview_text}</p>`
                      : html`<p class="recent-preview">Click to play or browse all episodes of ${ep.show_name}.</p>`
                  }
                  <div class="recent-foot">
                    ${transcriptBadge(ep)}
                    <button
                      type="button"
                      class="btn sm"
                      @click=${() => navigateTo(this, listenEpisodePath(ep))}
                    >
                      ${iconTranscript} Open
                    </button>
                  </div>
                </div>
              </article>
            `;
          })}
        </div>
      </section>
    `;
  }

  private renderStationShelf(st: ShowStationRow, tz: string, useGrid: boolean) {
    return html`
      <section class="shelf" aria-label=${st.name}>
        <div class="shelf-head">
          <div class="shelf-title-wrap">
            <h2 class="shelf-title">${st.name}</h2>
            <span class="badge muted">${st.shows.length} ${st.shows.length === 1 ? 'show' : 'shows'}</span>
            ${
              st.status === 'recording' ? html`<span class="badge green">Recording</span>` : nothing
            }
          </div>
          ${
            !useGrid
              ? html`
                  <div class="shelf-controls">
                    <button
                      type="button"
                      class="carousel-btn"
                      aria-label="Scroll left"
                      @click=${(e: Event) => this.scrollCarousel(e.currentTarget as HTMLElement, -1)}
                    >
                      ${iconChevronLeft}
                    </button>
                    <button
                      type="button"
                      class="carousel-btn"
                      aria-label="Scroll right"
                      @click=${(e: Event) => this.scrollCarousel(e.currentTarget as HTMLElement, 1)}
                    >
                      ${iconChevronRight}
                    </button>
                  </div>
                `
              : nothing
          }
        </div>
        <div class=${useGrid ? 'poster-grid' : 'carousel-track'}>
          ${st.shows.map((show) => this.renderShowPoster(show, tz))}
        </div>
      </section>
    `;
  }

  private renderShowPoster(show: ShowSummary, tz: string) {
    const tone = hashTone(`${show.station_id}:${show.show_key}`);
    const latestStr = show.latest_episode_at_utc
      ? formatDateLong(Date.parse(show.latest_episode_at_utc), tz)
      : 'No episodes yet';
    return html`
      <button
        type="button"
        class="show-card"
        @click=${() => navigateTo(this, showPath(show.station_id, show.show_key))}
      >
        <div class="show-art art-tone-${tone}">
          <span class="show-art-stripe stripe-tone-${tone}" aria-hidden="true"></span>
          <span class="show-monogram" aria-hidden="true">${showMonogram(show.show_name)}</span>
          <div class="show-art-top">
            <span class="show-art-station">${show.station_name}</span>
            ${
              show.is_live
                ? html`<span class="live-pill"><span class="live-dot" aria-hidden="true"></span>Live</span>`
                : nothing
            }
          </div>
          <div class="show-art-bottom">
            <span class="ep-count-pill">
              ${show.episode_count} ${show.episode_count === 1 ? 'episode' : 'episodes'}
            </span>
            <span class="play-badge" aria-hidden="true">${iconPlay}</span>
          </div>
        </div>
        <div class="show-card-body">
          <div class="show-card-title">${show.show_name}</div>
          <div class="show-card-sub">
            <span>${formatSchedule(show)}</span>
          </div>
          <div class="show-card-sub">
            <span>${latestStr}</span>
          </div>
        </div>
      </button>
    `;
  }

  // ── Show Detail & Episodes View ──

  private renderDetailView(): void {
    if (this.detailLoading) {
      this.renderLit(
        html`
          <div class="back-row">
            <button type="button" class="btn sm" @click=${() => navigateTo(this, '/shows')}>
              ${iconArrowLeft} All Shows
            </button>
          </div>
          <section class="card empty-box"><p class="meta">Loading episodes…</p></section>
        `,
        this.bodyEl,
      );
      return;
    }

    if (this.detailError || !this.detail) {
      this.renderLit(
        html`
          <div class="back-row">
            <button type="button" class="btn sm" @click=${() => navigateTo(this, '/shows')}>
              ${iconArrowLeft} All Shows
            </button>
          </div>
          <section class="card empty-box">
            <strong>Could not load show</strong>
            <span class="meta">${this.detailError || 'Show not found.'}</span>
          </section>
        `,
        this.bodyEl,
      );
      return;
    }

    const { show, timezone: tz, episodes } = this.detail;
    const tone = hashTone(`${show.station_id}:${show.show_key}`);
    const pctTranscribed =
      show.total_chunks > 0 ? Math.round((show.transcribed_chunks / show.total_chunks) * 100) : 0;

    const filterQ = this.episodeFilter.trim().toLowerCase();
    let visibleEpisodes = episodes.filter((ep) => {
      if (!filterQ) return true;
      return `${ep.date} ${ep.preview_text || ''} #${ep.episode_number}`
        .toLowerCase()
        .includes(filterQ);
    });
    if (this.episodeSort === 'oldest') {
      visibleEpisodes = [...visibleEpisodes].reverse();
    }

    const searchShowParams = new URLSearchParams({ station: show.station_id });
    if (show.show_id) searchShowParams.set('show', show.show_id);

    this.renderLit(
      html`
        <div class="back-row">
          <button type="button" class="btn sm" @click=${() => navigateTo(this, '/shows')}>
            ${iconArrowLeft} All Shows
          </button>
        </div>

        <section class="hero art-tone-${tone} tone-${tone}">
          <span class="hero-watermark" aria-hidden="true">${showMonogram(show.show_name)}</span>
          <div class="hero-kicker">
            <span class="badge blue">${show.station_name}</span>
            ${
              show.is_live
                ? html`<span class="live-pill"><span class="live-dot" aria-hidden="true"></span>On Air Now</span>`
                : nothing
            }
          </div>
          <h1 class="hero-title">${show.show_name}</h1>
          <div class="hero-meta">
            <span>${formatSchedule(show)}</span>
          </div>
          <div class="detail-stats">
            <span class="stat-chip"><strong>${show.episode_count}</strong> ${show.episode_count === 1 ? 'episode' : 'episodes'}</span>
            ${
              show.total_duration_sec > 0
                ? html`<span class="stat-chip"><strong>${formatHumanDuration(show.total_duration_sec)}</strong> recorded</span>`
                : nothing
            }
            ${
              show.total_chunks > 0
                ? html`<span class="stat-chip"><strong>${pctTranscribed}%</strong> transcribed</span>`
                : nothing
            }
          </div>
          <div class="hero-actions">
            ${
              episodes.length > 0
                ? html`
                    <button
                      type="button"
                      class="btn primary"
                      @click=${() => this.playEpisode(episodes[0])}
                    >
                      ${iconPlay} Play Latest Episode
                    </button>
                  `
                : nothing
            }
            ${
              show.is_live
                ? html`
                    <button
                      type="button"
                      class="btn"
                      @click=${() => this.listenLive(show.station_id)}
                    >
                      ${iconRadio} Listen Live
                    </button>
                  `
                : nothing
            }
            <button
              type="button"
              class="btn"
              @click=${() => navigateTo(this, `/search?${searchShowParams.toString()}`)}
            >
              ${iconSearch} Search in Show
            </button>
          </div>
        </section>

        <section class="card">
          <div class="episodes-toolbar">
            <div class="shelf-title-wrap">
              <h2>Episodes</h2>
              <span class="badge muted">${visibleEpisodes.length}</span>
            </div>
            <div class="episodes-toolbar-right">
              <div class="search-wrap">
                ${iconSearch}
                <input
                  type="search"
                  placeholder="Filter by date or preview…"
                  aria-label="Filter episodes"
                  .value=${this.episodeFilter}
                  @input=${(e: Event) => {
                    this.episodeFilter = (e.target as HTMLInputElement).value;
                    this.renderContent();
                  }}
                />
              </div>
              <select
                aria-label="Sort episodes"
                .value=${this.episodeSort}
                @change=${(e: Event) => {
                  this.episodeSort = (e.target as HTMLSelectElement).value as 'newest' | 'oldest';
                  this.renderContent();
                }}
              >
                <option value="newest">Newest first</option>
                <option value="oldest">Oldest first</option>
              </select>
            </div>
          </div>

          ${
            visibleEpisodes.length === 0
              ? html`
                  <div class="empty-box">
                    <strong>No episodes recorded yet</strong>
                    <span class="meta">
                      ${
                        filterQ
                          ? `No episodes match "${this.episodeFilter}".`
                          : 'Episodes will appear here automatically once chunks are recorded for this show.'
                      }
                    </span>
                  </div>
                `
              : html`
                  <div class="episode-list">
                    ${visibleEpisodes.map((ep) => this.renderEpisodeRow(ep, tz, tone))}
                  </div>
                `
          }
        </section>
      `,
      this.bodyEl,
    );
  }

  private renderEpisodeRow(ep: ShowEpisode, tz: string, tone: number) {
    const startMs = Date.parse(ep.started_at_utc);
    const endMs = Date.parse(ep.ended_at_utc);
    const isPlaying = this.playingEpisodeKey === `${ep.station_id}|${ep.started_at_utc}`;
    const timeRange = `${formatClock(startMs, tz, false)}–${formatClock(endMs, tz, false)}`;

    return html`
      <article class="episode-row ${isPlaying ? 'playing' : ''}">
        <div class="ep-num">${ep.episode_number}</div>
        <button
          type="button"
          class="ep-thumb art-tone-${tone}"
          aria-label="Play episode ${ep.episode_number}"
          @click=${() => this.playEpisode(ep)}
        >
          <span class="show-art-stripe stripe-tone-${tone}" aria-hidden="true"></span>
          <span class="ep-thumb-date">${ep.date}</span>
          <span class="ep-thumb-dur">${formatHumanDuration(ep.duration_sec)}</span>
          <span class="ep-thumb-play" aria-hidden="true">
            ${isPlaying ? iconPause : iconPlay}
          </span>
        </button>
        <div class="ep-info">
          <div class="ep-title-line">
            <span class="ep-title">${formatDateLong(startMs, tz)} · ${timeRange}</span>
            ${isPlaying ? html`<span class="badge blue">Playing</span>` : nothing}
          </div>
          <div class="ep-meta">
            <span>${formatHumanDuration(ep.duration_sec)}</span>
            <span>${ep.chunk_count} ${ep.chunk_count === 1 ? 'chunk' : 'chunks'}</span>
            <span>${formatBytes(ep.size_bytes)}</span>
            ${transcriptBadge(ep)}
          </div>
          ${ep.preview_text ? html`<p class="ep-preview">${ep.preview_text}</p>` : nothing}
        </div>
        <div class="ep-actions">
          <button
            type="button"
            class="btn sm ${isPlaying ? 'active' : 'primary'}"
            @click=${() => this.playEpisode(ep)}
          >
            ${isPlaying ? iconPause : iconPlay}
            ${isPlaying ? 'Pause' : 'Play'}
          </button>
          <button
            type="button"
            class="btn sm"
            title="Open episode in Listen view with full transcript"
            @click=${() => navigateTo(this, listenEpisodePath(ep))}
          >
            ${iconTranscript} Transcript
          </button>
        </div>
      </article>
    `;
  }
}

customElements.define('otr-shows', OtrShows);
