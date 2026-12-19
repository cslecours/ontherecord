import { html, nothing, type TemplateResult } from 'lit-html';
import type { ShowDetailResponse, ShowEpisode } from '../../api';
import {
  iconArrowLeft,
  iconPause,
  iconPlay,
  iconRadio,
  iconSearch,
  iconTranscript,
} from '../../icons';
import { formatBytes, formatClock, formatDateLong, formatHumanDuration } from '../../lib/format';
import {
  episodeKey,
  formatSchedule,
  hashTone,
  renderTranscriptBadge,
  showMonogram,
} from './shows-helpers';

export type EpisodeSortOrder = 'newest' | 'oldest';

export interface ShowDetailViewProps {
  detail: ShowDetailResponse | null;
  loading: boolean;
  error: string;
  episodeFilter: string;
  episodeSort: EpisodeSortOrder;
  playingEpisodeKey: string;
}

export interface ShowDetailViewCallbacks {
  onBack(): void;
  onEpisodeFilterChange(filter: string): void;
  onEpisodeSortChange(sort: EpisodeSortOrder): void;
  onPlayEpisode(ep: ShowEpisode): void;
  onListenLive(stationId: string): void;
  onSearchInShow(stationId: string, showId?: string): void;
  onOpenEpisodeListen(ep: ShowEpisode): void;
}

export function renderShowDetailView(
  props: ShowDetailViewProps,
  cb: ShowDetailViewCallbacks,
): TemplateResult {
  const { detail, loading, error, episodeFilter, episodeSort, playingEpisodeKey } = props;

  if (loading) {
    return html`
      <div class="back-row">
        <button type="button" class="btn sm" @click=${() => cb.onBack()}>
          ${iconArrowLeft} All Shows
        </button>
      </div>
      <section class="card empty-box"><p class="meta">Loading episodes…</p></section>
    `;
  }

  if (error || !detail) {
    return html`
      <div class="back-row">
        <button type="button" class="btn sm" @click=${() => cb.onBack()}>
          ${iconArrowLeft} All Shows
        </button>
      </div>
      <section class="card empty-box">
        <strong>Could not load show</strong>
        <span class="meta">${error || 'Show not found.'}</span>
      </section>
    `;
  }

  const { show, timezone: tz, episodes } = detail;
  const tone = hashTone(`${show.station_id}:${show.show_key}`);
  const pctTranscribed =
    show.total_chunks > 0 ? Math.round((show.transcribed_chunks / show.total_chunks) * 100) : 0;

  const filterQ = episodeFilter.trim().toLowerCase();
  let visibleEpisodes = episodes.filter((ep) => {
    if (!filterQ) return true;
    return `${ep.date} ${ep.preview_text || ''} #${ep.episode_number}`
      .toLowerCase()
      .includes(filterQ);
  });
  if (episodeSort === 'oldest') {
    visibleEpisodes = [...visibleEpisodes].reverse();
  }

  return html`
    <div class="back-row">
      <button type="button" class="btn sm" @click=${() => cb.onBack()}>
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
                  @click=${() => cb.onPlayEpisode(episodes[0])}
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
                  @click=${() => cb.onListenLive(show.station_id)}
                >
                  ${iconRadio} Listen Live
                </button>
              `
            : nothing
        }
        <button
          type="button"
          class="btn"
          @click=${() => cb.onSearchInShow(show.station_id, show.show_id)}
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
              .value=${episodeFilter}
              @input=${(e: Event) => cb.onEpisodeFilterChange((e.target as HTMLInputElement).value)}
            />
          </div>
          <select
            aria-label="Sort episodes"
            .value=${episodeSort}
            @change=${(e: Event) =>
              cb.onEpisodeSortChange((e.target as HTMLSelectElement).value as EpisodeSortOrder)}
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
                      ? `No episodes match "${episodeFilter}".`
                      : 'Episodes will appear here automatically once chunks are recorded for this show.'
                  }
                </span>
              </div>
            `
          : html`
              <div class="episode-list">
                ${visibleEpisodes.map((ep) =>
                  renderEpisodeRow(ep, tz, tone, playingEpisodeKey, cb),
                )}
              </div>
            `
      }
    </section>
  `;
}

function renderEpisodeRow(
  ep: ShowEpisode,
  tz: string,
  tone: number,
  playingEpisodeKey: string,
  cb: ShowDetailViewCallbacks,
): TemplateResult {
  const startMs = Date.parse(ep.started_at_utc);
  const endMs = Date.parse(ep.ended_at_utc);
  const isPlaying = playingEpisodeKey === episodeKey(ep);
  const timeRange = `${formatClock(startMs, tz, false)}–${formatClock(endMs, tz, false)}`;

  return html`
    <article class="episode-row ${isPlaying ? 'playing' : ''}">
      <div class="ep-num">${ep.episode_number}</div>
      <button
        type="button"
        class="ep-thumb art-tone-${tone}"
        aria-label="Play episode ${ep.episode_number}"
        @click=${() => cb.onPlayEpisode(ep)}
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
          ${renderTranscriptBadge(ep)}
        </div>
        ${ep.preview_text ? html`<p class="ep-preview">${ep.preview_text}</p>` : nothing}
      </div>
      <div class="ep-actions">
        <button
          type="button"
          class="btn sm ${isPlaying ? 'active' : 'primary'}"
          @click=${() => cb.onPlayEpisode(ep)}
        >
          ${isPlaying ? iconPause : iconPlay}
          ${isPlaying ? 'Pause' : 'Play'}
        </button>
        <button
          type="button"
          class="btn sm"
          title="Open episode in Listen view with full transcript"
          @click=${() => cb.onOpenEpisodeListen(ep)}
        >
          ${iconTranscript} Transcript
        </button>
      </div>
    </article>
  `;
}
