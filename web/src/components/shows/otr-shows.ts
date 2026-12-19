import { html, type TemplateResult } from 'lit-html';
import {
  fetchShowDetail,
  fetchShowsCatalog,
  type ShowDetailResponse,
  type ShowEpisode,
  type ShowSummary,
  type ShowsCatalogResponse,
} from '../../api';
import { navigateTo } from '../../dom';
import { appPathname } from '../../lib/base';
import { OtrElement } from '../../lib/element';
import { isAbortError } from '../../lib/http';
import { queryCache, queryKeys } from '../../lib/query';
import { playerController } from '../../player-controller';
import { createSheet, sharedStyles } from '../../shared-styles';
import showsCSS from './otr-shows.css?inline';
import { renderShowsCatalogView } from './shows-catalog-view';
import { type EpisodeSortOrder, renderShowDetailView } from './shows-detail-view';
import {
  episodeKey,
  findPlayingEpisodeKey,
  listenEpisodePath,
  parseShowsPath,
  type ShowRouteTarget,
  showPath,
} from './shows-helpers';

const showsSheet = createSheet(showsCSS);

export class OtrShows extends OtrElement {
  // Catalog state
  private catalog: ShowsCatalogResponse | null = null;
  private catalogLoading = false;
  private catalogError = '';
  private stationFilter = '';
  private searchQuery = '';

  // Detail state
  private activeTarget: ShowRouteTarget | null = null;
  private detail: ShowDetailResponse | null = null;
  private detailLoading = false;
  private detailError = '';
  private episodeSort: EpisodeSortOrder = 'newest';
  private episodeFilter = '';

  // Playback highlight state
  private playingEpisodeKey = '';

  constructor() {
    super([sharedStyles, showsSheet]);
  }

  protected onConnect(): void {
    playerController.on(
      'playback',
      () => {
        const nextKey = this.computePlayingEpisodeKey();
        if (nextKey !== this.playingEpisodeKey) {
          this.playingEpisodeKey = nextKey;
          this.renderView();
        }
      },
      this.signal,
    );
    this.syncRoute();
  }

  public syncRoute(): void {
    const target = parseShowsPath(appPathname());
    this.activeTarget = target;
    if (target) {
      this.episodeFilter = '';
      this.episodeSort = 'newest';
      void this.loadDetail(target.stationId, target.showKey);
    } else {
      void this.loadCatalog();
    }
    this.renderView();
  }

  private computePlayingEpisodeKey(): string {
    const episodes = this.activeTarget
      ? this.detail?.episodes || []
      : this.catalog?.recent_episodes || [];
    return findPlayingEpisodeKey(
      episodes,
      playerController.selectedStation,
      playerController.getSnapshot(),
    );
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
    this.renderView();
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
        this.renderView();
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
    this.renderView();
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
        this.renderView();
      }
    }
  }

  private playEpisode(ep: ShowEpisode): void {
    if (this.playingEpisodeKey === episodeKey(ep) && playerController.getSnapshot().playing) {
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

  protected override render(): TemplateResult {
    return html`
      <div class="stack">
        ${
          this.activeTarget
            ? renderShowDetailView(
                {
                  detail: this.detail,
                  loading: this.detailLoading,
                  error: this.detailError,
                  episodeFilter: this.episodeFilter,
                  episodeSort: this.episodeSort,
                  playingEpisodeKey: this.playingEpisodeKey,
                },
                {
                  onBack: () => navigateTo(this, '/shows'),
                  onEpisodeFilterChange: (filter) => {
                    this.episodeFilter = filter;
                    this.renderView();
                  },
                  onEpisodeSortChange: (sort) => {
                    this.episodeSort = sort;
                    this.renderView();
                  },
                  onPlayEpisode: (ep) => this.playEpisode(ep),
                  onListenLive: (stationId) => this.listenLive(stationId),
                  onSearchInShow: (stationId, showId) => {
                    const params = new URLSearchParams({ station: stationId });
                    if (showId) params.set('show', showId);
                    navigateTo(this, `/search?${params.toString()}`);
                  },
                  onOpenEpisodeListen: (ep) => navigateTo(this, listenEpisodePath(ep)),
                },
              )
            : renderShowsCatalogView(
                {
                  catalog: this.catalog,
                  loading: this.catalogLoading,
                  error: this.catalogError,
                  stationFilter: this.stationFilter,
                  searchQuery: this.searchQuery,
                  playingEpisodeKey: this.playingEpisodeKey,
                },
                {
                  onRetry: () => void this.loadCatalog(),
                  onStationFilterChange: (stationId) => {
                    this.stationFilter = stationId;
                    this.renderView();
                  },
                  onSearchQueryChange: (query) => {
                    this.searchQuery = query;
                    this.renderView();
                  },
                  onPlayEpisode: (ep) => this.playEpisode(ep),
                  onPlayLatestOfShow: (show) => this.playLatestOfShow(show),
                  onListenLive: (stationId) => this.listenLive(stationId),
                  onOpenShow: (stationId, showKey) =>
                    navigateTo(this, showPath(stationId, showKey)),
                  onOpenEpisodeListen: (ep) => navigateTo(this, listenEpisodePath(ep)),
                },
              )
        }
      </div>
    `;
  }
}

customElements.define('otr-shows', OtrShows);
