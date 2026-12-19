import { html, nothing, type TemplateResult } from 'lit-html';
import type { ShowEpisode, ShowStationRow, ShowSummary, ShowsCatalogResponse } from '../../api';
import {
  iconChevronLeft,
  iconChevronRight,
  iconPause,
  iconPlay,
  iconRadio,
  iconSearch,
  iconShows,
  iconTranscript,
} from '../../icons';
import { formatClock, formatDateLong, formatHumanDuration } from '../../lib/format';
import {
  episodeKey,
  formatSchedule,
  hashTone,
  pickFeaturedShow,
  renderTranscriptBadge,
  scrollCarouselTrack,
  showMonogram,
} from './shows-helpers';

export interface ShowsCatalogViewProps {
  catalog: ShowsCatalogResponse | null;
  loading: boolean;
  error: string;
  stationFilter: string;
  searchQuery: string;
  playingEpisodeKey: string;
}

export interface ShowsCatalogViewCallbacks {
  onRetry(): void;
  onStationFilterChange(stationId: string): void;
  onSearchQueryChange(query: string): void;
  onPlayEpisode(ep: ShowEpisode): void;
  onPlayLatestOfShow(show: ShowSummary): void;
  onListenLive(stationId: string): void;
  onOpenShow(stationId: string, showKey: string): void;
  onOpenEpisodeListen(ep: ShowEpisode): void;
}

export function renderShowsCatalogView(
  props: ShowsCatalogViewProps,
  cb: ShowsCatalogViewCallbacks,
): TemplateResult {
  const { catalog, loading, error, stationFilter, searchQuery, playingEpisodeKey } = props;

  if (loading) {
    return html`<section class="card empty-box"><p class="meta">Loading shows catalog…</p></section>`;
  }

  if (error) {
    return html`
      <section class="card empty-box">
        <p class="meta">${error}</p>
        <button type="button" class="btn sm primary" @click=${() => cb.onRetry()}>Retry</button>
      </section>
    `;
  }

  const tz = catalog?.timezone || 'UTC';
  const allStations = catalog?.stations || [];
  const q = searchQuery.trim().toLowerCase();

  const filteredStations = allStations
    .filter((st) => !stationFilter || st.id === stationFilter)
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
    if (stationFilter && ep.station_id !== stationFilter) return false;
    if (q) {
      return `${ep.show_name} ${ep.station_name} ${ep.preview_text || ''}`
        .toLowerCase()
        .includes(q);
    }
    return true;
  });

  const featured = !q && !stationFilter ? pickFeaturedShow(allStations) : null;
  const useGrid = Boolean(q || stationFilter || filteredStations.length === 1);

  return html`
    ${featured ? renderHeroBillboard(featured, tz, cb) : nothing}

    <section class="filter-bar" aria-label="Filter shows">
      <div class="station-pills">
        <button
          type="button"
          class="station-pill ${stationFilter === '' ? 'active' : ''}"
          @click=${() => cb.onStationFilterChange('')}
        >
          All Stations
        </button>
        ${allStations.map(
          (st) => html`
            <button
              type="button"
              class="station-pill ${stationFilter === st.id ? 'active' : ''}"
              @click=${() => cb.onStationFilterChange(st.id)}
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
          .value=${searchQuery}
          @input=${(e: Event) => cb.onSearchQueryChange((e.target as HTMLInputElement).value)}
        />
      </div>
    </section>

    ${recentEpisodes.length > 0 ? renderRecentShelf(recentEpisodes, tz, playingEpisodeKey, cb) : nothing}

    ${
      filteredStations.length === 0
        ? html`
            <section class="card empty-box">
              ${iconShows}
              <strong>No shows found</strong>
              <span class="meta">
                ${
                  q
                    ? `No shows match "${searchQuery}".`
                    : 'Configure shows in Settings or wait for recordings to appear.'
                }
              </span>
            </section>
          `
        : filteredStations.map((st) => renderStationShelf(st, tz, useGrid, cb))
    }
  `;
}

function renderHeroBillboard(
  show: ShowSummary,
  tz: string,
  cb: ShowsCatalogViewCallbacks,
): TemplateResult {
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
                  @click=${() => cb.onListenLive(show.station_id)}
                >
                  ${iconRadio} Listen Live
                </button>
              `
            : show.episode_count > 0
              ? html`
                  <button
                    type="button"
                    class="btn primary"
                    @click=${() => cb.onPlayLatestOfShow(show)}
                  >
                    ${iconPlay} Play Latest Episode
                  </button>
                `
              : nothing
        }
        <button
          type="button"
          class="btn"
          @click=${() => cb.onOpenShow(show.station_id, show.show_key)}
        >
          ${iconShows} Browse All Episodes
        </button>
      </div>
    </section>
  `;
}

function renderRecentShelf(
  episodes: ShowEpisode[],
  tz: string,
  playingEpisodeKey: string,
  cb: ShowsCatalogViewCallbacks,
): TemplateResult {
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
            @click=${(e: Event) => scrollCarouselTrack(e.currentTarget as HTMLElement, -1)}
          >
            ${iconChevronLeft}
          </button>
          <button
            type="button"
            class="carousel-btn"
            aria-label="Scroll right"
            @click=${(e: Event) => scrollCarouselTrack(e.currentTarget as HTMLElement, 1)}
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
          const isPlaying = playingEpisodeKey === episodeKey(ep);
          return html`
            <article class="recent-card">
              <button
                type="button"
                class="recent-art art-tone-${tone}"
                title="Play episode"
                @click=${() => cb.onPlayEpisode(ep)}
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
                  @click=${() => cb.onOpenShow(ep.station_id, ep.show_key)}
                >
                  ${ep.show_name}
                </button>
                ${
                  ep.preview_text
                    ? html`<p class="recent-preview">${ep.preview_text}</p>`
                    : html`<p class="recent-preview">Click to play or browse all episodes of ${ep.show_name}.</p>`
                }
                <div class="recent-foot">
                  ${renderTranscriptBadge(ep)}
                  <button
                    type="button"
                    class="btn sm"
                    @click=${() => cb.onOpenEpisodeListen(ep)}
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

function renderStationShelf(
  st: ShowStationRow,
  tz: string,
  useGrid: boolean,
  cb: ShowsCatalogViewCallbacks,
): TemplateResult {
  return html`
    <section class="shelf" aria-label=${st.name}>
      <div class="shelf-head">
        <div class="shelf-title-wrap">
          <h2 class="shelf-title">${st.name}</h2>
          <span class="badge muted">${st.shows.length} ${st.shows.length === 1 ? 'show' : 'shows'}</span>
          ${st.status === 'recording' ? html`<span class="badge green">Recording</span>` : nothing}
        </div>
        ${
          !useGrid
            ? html`
                <div class="shelf-controls">
                  <button
                    type="button"
                    class="carousel-btn"
                    aria-label="Scroll left"
                    @click=${(e: Event) => scrollCarouselTrack(e.currentTarget as HTMLElement, -1)}
                  >
                    ${iconChevronLeft}
                  </button>
                  <button
                    type="button"
                    class="carousel-btn"
                    aria-label="Scroll right"
                    @click=${(e: Event) => scrollCarouselTrack(e.currentTarget as HTMLElement, 1)}
                  >
                    ${iconChevronRight}
                  </button>
                </div>
              `
            : nothing
        }
      </div>
      <div class=${useGrid ? 'poster-grid' : 'carousel-track'}>
        ${st.shows.map((show) => renderShowPoster(show, tz, cb))}
      </div>
    </section>
  `;
}

function renderShowPoster(
  show: ShowSummary,
  tz: string,
  cb: ShowsCatalogViewCallbacks,
): TemplateResult {
  const tone = hashTone(`${show.station_id}:${show.show_key}`);
  const latestStr = show.latest_episode_at_utc
    ? formatDateLong(Date.parse(show.latest_episode_at_utc), tz)
    : 'No episodes yet';
  return html`
    <button
      type="button"
      class="show-card"
      @click=${() => cb.onOpenShow(show.station_id, show.show_key)}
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
