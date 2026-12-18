import { html, type TemplateResult } from 'lit-html';
import { live } from 'lit-html/directives/live.js';
import {
  buildSavedClipAudioURL,
  deleteClip,
  fetchClipById,
  fetchClips,
  fetchStatus,
  type SavedClip,
  type StationView,
  updateClip,
} from '../../api';
import { navigateTo } from '../../dom';
import {
  iconBookmark,
  iconDownload,
  iconEdit,
  iconLink,
  iconPause,
  iconPlay,
  iconQuote,
  iconSearch,
  iconTrash,
} from '../../icons';
import { parseTagsInput } from '../../lib/editorial';
import { OtrElement } from '../../lib/element';
import { formatClock, formatDateISO, formatDuration } from '../../lib/format';
import { isAbortError } from '../../lib/http';
import { queryCache, queryKeys } from '../../lib/query';
import { playerController } from '../../player-controller';
import { createSheet, sharedStyles } from '../../shared-styles';
import clipsCSS from './otr-clips.css?inline';

const clipsSheet = createSheet(clipsCSS);

interface ClipEditDraft {
  title: string;
  tags: string;
  notes: string;
  excerpt: string;
}

export class OtrClips extends OtrElement {
  private stations: StationView[] = [];
  private stationNames = new Map<string, string>();
  private timezone = 'UTC';
  private clips: SavedClip[] = [];
  private availableTags: string[] = [];
  private query = '';
  private stationFilter = '';
  private activeTag = '';
  private detailClipId: string | null = null;
  private detailAudioAvailable = true;
  private editingId: string | null = null;
  private editDraft: ClipEditDraft | null = null;
  private deletingId: string | null = null;
  private loading = false;
  private errorMsg = '';

  // Single inline <audio> element shared across clip cards so only one clip plays at a time.
  private inlineAudio = new Audio();
  private playingClipId: string | null = null;
  private inlinePlaying = false;
  private inlineCurrentSec = 0;
  private inlineDurationSec = 0;
  private pausedByExternal = false;

  constructor() {
    super([sharedStyles, clipsSheet]);
    this.inlineAudio.preload = 'none';
  }

  protected bindEvents(): void {
    this.inlineAudio.addEventListener('play', () => {
      this.pausedByExternal = false;
      this.inlinePlaying = true;
      this.renderView();
      this.syncInlineMediaSession();
    });
    this.inlineAudio.addEventListener('pause', () => {
      this.inlinePlaying = false;
      this.renderView();
      if (this.pausedByExternal) {
        this.pausedByExternal = false;
      } else if (this.playingClipId) {
        this.syncInlineMediaSession();
      }
    });
    this.inlineAudio.addEventListener('ended', () => {
      this.inlinePlaying = false;
      this.inlineCurrentSec = 0;
      this.renderView();
      playerController.releaseExternalMediaSession();
    });
    this.inlineAudio.addEventListener('timeupdate', () => {
      this.inlineCurrentSec = this.inlineAudio.currentTime || 0;
      if (Number.isFinite(this.inlineAudio.duration) && this.inlineAudio.duration > 0) {
        this.inlineDurationSec = this.inlineAudio.duration;
      }
      this.renderView();
      if (this.inlinePlaying) {
        this.syncInlineMediaSession();
      }
    });
    this.inlineAudio.addEventListener('error', () => {
      this.inlinePlaying = false;
      this.renderView();
      playerController.releaseExternalMediaSession();
      playerController.setNotice('Clip audio unavailable for inline playback.');
    });
  }

  protected onConnect(): void {
    playerController.on(
      'external-pause',
      () => {
        if (this.inlinePlaying) {
          this.pausedByExternal = true;
          this.inlineAudio.pause();
        }
      },
      this.signal,
    );
    void this.init();
  }

  protected onDisconnect(): void {
    this.stopInlineAudio();
  }

  public syncRoute(): void {
    const nextDetail = this.parseDetailClipId();
    if (nextDetail !== this.detailClipId) {
      this.detailClipId = nextDetail;
      this.editingId = null;
      this.editDraft = null;
      this.deletingId = null;
      this.stopInlineAudio();
      void this.loadCurrentView();
    }
  }

  private parseDetailClipId(): string | null {
    const m = window.location.pathname.match(/^\/clips\/([^/]+)\/?$/);
    return m ? decodeURIComponent(m[1]) : null;
  }

  private async init(): Promise<void> {
    this.detailClipId = this.parseDetailClipId();
    const signal = this.nextRequestSignal('stations');
    try {
      const st = await queryCache.fetch(queryKeys.status, fetchStatus, { signal });
      if (signal.aborted) return;
      this.stations = st.Stations || [];
      this.timezone = st.Timezone || this.timezone;
      this.stationNames.clear();
      for (const s of this.stations) this.stationNames.set(s.ID, s.Name);
      this.renderView();
    } catch (err) {
      if (signal.aborted || isAbortError(err)) return;
    }
    await this.loadCurrentView();
  }

  private async loadCurrentView(): Promise<void> {
    if (this.detailClipId) {
      await this.loadDetail(this.detailClipId);
    } else {
      await this.loadList();
    }
  }

  private async loadDetail(id: string): Promise<void> {
    const signal = this.nextRequestSignal('clips');
    this.loading = true;
    this.errorMsg = '';
    this.renderView();
    try {
      const res = await queryCache.fetch(queryKeys.clipDetail(id), (s) => fetchClipById(id, s), {
        signal,
        staleTimeMs: 20_000,
      });
      if (signal.aborted) return;
      this.timezone = res.timezone || this.timezone;
      this.clips = [res.clip];
      this.detailAudioAvailable = res.audio_available;
    } catch (err) {
      if (signal.aborted || isAbortError(err)) return;
      this.clips = [];
      this.errorMsg = `Could not load clip: ${(err as Error).message}`;
    } finally {
      if (!signal.aborted) {
        this.loading = false;
        this.renderView();
      }
    }
  }

  private async loadList(): Promise<void> {
    const signal = this.nextRequestSignal('clips');
    this.loading = true;
    this.errorMsg = '';
    this.renderView();
    try {
      const params = {
        q: this.query.trim() || undefined,
        station: this.stationFilter || undefined,
        tag: this.activeTag || undefined,
      };
      const res = await queryCache.fetch(queryKeys.clips(params), (s) => fetchClips(params, s), {
        signal,
        staleTimeMs: 20_000,
      });
      if (signal.aborted) return;
      this.timezone = res.timezone || this.timezone;
      this.clips = res.clips || [];
      this.availableTags = res.tags || [];
      this.detailAudioAvailable = true;
    } catch (err) {
      if (signal.aborted || isAbortError(err)) return;
      this.errorMsg = `Failed to load clips: ${(err as Error).message}`;
    } finally {
      if (!signal.aborted) {
        this.loading = false;
        this.renderView();
      }
    }
  }

  private toggleTagFilter(nextTag: string): void {
    this.activeTag = this.activeTag === nextTag ? '' : nextTag;
    if (this.detailClipId) {
      navigateTo(this, '/clips');
    } else {
      void this.loadList();
    }
  }

  private toggleEdit(clip: SavedClip): void {
    if (this.editingId === clip.id) {
      this.editingId = null;
      this.editDraft = null;
    } else {
      this.editingId = clip.id;
      this.editDraft = {
        title: clip.title,
        tags: (clip.tags || []).join(', '),
        notes: clip.notes || '',
        excerpt: clip.transcript_excerpt || '',
      };
      this.deletingId = null;
    }
    this.renderView();
  }

  private openInListen(clip: SavedClip): void {
    this.stopInlineAudio();
    const startMs = Date.parse(clip.started_at_utc);
    const params = new URLSearchParams({
      station: clip.station_id,
      date: formatDateISO(startMs, this.timezone),
      at: clip.started_at_utc,
    });
    navigateTo(this, `/listen?${params.toString()}`);
  }

  private copyQuote(clip: SavedClip): void {
    const quote = (clip.transcript_excerpt || clip.title).trim();
    void playerController.copyQuoteText({
      quote,
      stationId: clip.station_id,
      stationName: clip.station_name || this.stationNames.get(clip.station_id) || clip.station_id,
      showName: clip.show_name,
      timestampMs: Date.parse(clip.started_at_utc),
      timezone: this.timezone,
    });
  }

  protected override render(): TemplateResult {
    const detailSubtitle =
      this.detailClipId && this.clips[0]?.id === this.detailClipId
        ? `Permalink · /clips/${this.clips[0].id}`
        : '';

    let summaryText: string;
    let listBody: TemplateResult;
    if (this.loading && this.clips.length === 0) {
      summaryText = 'Loading saved clips…';
      listBody = html``;
    } else if (this.clips.length === 0) {
      summaryText = this.detailClipId ? 'Clip not found' : '0 saved clips';
      listBody = this.detailClipId
        ? html`<div class="empty">This saved clip could not be found or was deleted.</div>`
        : html`<div class="empty">
            No saved clips yet.<br /><span class="meta"
              >Open <strong>Listen</strong>, trim a range in the player dock, and click
              <strong>Save</strong> to build your quote library.</span
            >
          </div>`;
    } else {
      summaryText = this.detailClipId
        ? `Saved clip (${this.timezone})`
        : `${this.clips.length} saved clip${this.clips.length === 1 ? '' : 's'} (${this.timezone})`;
      listBody = html`${this.clips.map((c) => this.renderClipCard(c))}`;
    }

    return html`
      <div class="stack">
        ${
          this.detailClipId
            ? html`
                <section class="card" id="detail-bar">
                  <div class="head-row" style="margin-bottom:0;">
                    <div class="group">
                      <button
                        type="button"
                        class="btn sm"
                        @click=${() => navigateTo(this, '/clips')}
                      >
                        ← All Saved Clips
                      </button>
                      ${detailSubtitle ? html`<span class="meta">${detailSubtitle}</span>` : null}
                    </div>
                    <button
                      type="button"
                      class="btn sm"
                      @click=${() => {
                        if (this.detailClipId) void this.copyPermalink(this.detailClipId);
                      }}
                    >
                      ${iconLink} Copy Permalink
                    </button>
                  </div>
                  ${
                    this.errorMsg
                      ? html`<div class="err" style="margin-top:0.5rem;" role="status" aria-live="polite">${this.errorMsg}</div>`
                      : null
                  }
                </section>
              `
            : html`
                <section class="card" id="filters-card">
                  <h2>${iconBookmark} Saved Clips &amp; Quote Library</h2>
                  <form
                    class="clips-filters"
                    @submit=${(e: Event) => {
                      e.preventDefault();
                      void this.loadList();
                    }}
                  >
                    <input
                      type="search"
                      placeholder="Filter by title, quote, notes, or tag…"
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
                        void this.loadList();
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
                    <button type="submit" class="btn primary">${iconSearch} Filter</button>
                  </form>
                  ${
                    this.availableTags.length > 0
                      ? html`
                          <div class="tag-bar">
                            <button
                              type="button"
                              class=${`tag-chip ${this.activeTag === '' ? 'active' : ''}`}
                              @click=${() => this.toggleTagFilter('')}
                            >
                              All tags
                            </button>
                            ${this.availableTags.map(
                              (t) => html`
                                <button
                                  type="button"
                                  class=${`tag-chip ${this.activeTag.toLowerCase() === t.toLowerCase() ? 'active' : ''}`}
                                  @click=${() => this.toggleTagFilter(t)}
                                >
                                  #${t}
                                </button>
                              `,
                            )}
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
              `
        }

        <section class="card">
          <div class="clips-summary">${summaryText}</div>
          <div class="clips-list">${listBody}</div>
        </section>
      </div>
    `;
  }

  private renderClipCard(c: SavedClip): TemplateResult {
    const startMs = Date.parse(c.started_at_utc);
    const endMs = Date.parse(c.ended_at_utc);
    const dateStr = formatDateISO(startMs, this.timezone);
    const rangeStr = `${formatClock(startMs, this.timezone, true)}–${formatClock(endMs, this.timezone, true)}`;
    const durStr = formatDuration(c.duration_sec);
    const stName = c.station_name || this.stationNames.get(c.station_id) || c.station_id;
    const oggURL = buildSavedClipAudioURL(c.id, 'ogg', true);
    const mp3URL = buildSavedClipAudioURL(c.id, 'mp3', true);
    const isEditing = this.editingId === c.id && this.editDraft !== null;
    const draft = isEditing ? this.editDraft! : null;
    const isDeleting = this.deletingId === c.id;
    const audioUnavailable = this.detailClipId === c.id && !this.detailAudioAvailable;
    const isCurrent = this.playingClipId === c.id;
    const isPlaying = isCurrent && this.inlinePlaying;
    const playerDur =
      isCurrent && this.inlineDurationSec > 0 ? this.inlineDurationSec : c.duration_sec;
    const playerCur = isCurrent ? this.inlineCurrentSec : 0;
    const playerPct = playerDur > 0 ? Math.min(100, (playerCur / playerDur) * 100) : 0;

    return html`
      <article
        class=${`clip-card ${this.detailClipId === c.id ? 'focused' : ''}`}
        data-clip-id=${c.id}
      >
        <div class="clip-head">
          <div class="clip-title-wrap">
            <h3 class="clip-title">
              <a
                class="clip-title-link"
                href=${`/clips/${c.id}`}
                @click=${(e: Event) => {
                  e.preventDefault();
                  navigateTo(this, `/clips/${c.id}`);
                }}
              >${c.title}</a>
            </h3>
            <div class="clip-meta">
              <span class="badge blue">${stName}</span>
              ${c.show_name ? html`<span class="clip-show">${c.show_name}</span>` : null}
              <span>${dateStr} · ${rangeStr}</span>
              <span class="badge muted">${durStr}</span>
              ${audioUnavailable ? html`<span class="badge amber">Audio expired</span>` : null}
            </div>
          </div>
          <div class="group">
            <button
              type="button"
              class="btn sm"
              title="Open in Listen DVR"
              @click=${() => this.openInListen(c)}
            >
              ${iconPlay} Listen
            </button>
            <button
              type="button"
              class="btn sm"
              title="Copy quote + deep link"
              @click=${() => this.copyQuote(c)}
            >
              ${iconQuote} Quote
            </button>
            <button
              type="button"
              class="btn sm"
              title="Copy permalink"
              @click=${() => void this.copyPermalink(c.id)}
            >
              ${iconLink} Link
            </button>
          </div>
        </div>

        ${
          c.tags && c.tags.length > 0
            ? html`<div class="clip-tags">
              ${c.tags.map(
                (t) => html`<button
                  type="button"
                  class=${`tag-chip ${this.activeTag.toLowerCase() === t.toLowerCase() ? 'active' : ''}`}
                  @click=${() => this.toggleTagFilter(t)}
                >#${t}</button>`,
              )}
            </div>`
            : null
        }

        ${
          c.transcript_excerpt
            ? html`<blockquote class="clip-excerpt">${c.transcript_excerpt}</blockquote>`
            : null
        }
        ${c.notes ? html`<p class="clip-notes">${c.notes}</p>` : null}

        ${
          audioUnavailable
            ? null
            : html`
          <div class="clip-player" data-player-id=${c.id}>
            <button
              type="button"
              class="btn sm primary"
              @click=${() => this.toggleInlinePlay(c.id)}
            >
              ${isPlaying ? iconPause : iconPlay}
              <span>${isPlaying ? 'Pause' : 'Play'}</span>
            </button>
            <div
              class="clip-scrubber"
              role="progressbar"
              aria-label="Clip playback progress"
              @click=${(e: MouseEvent) => {
                const scrub = e.currentTarget as HTMLElement;
                const rect = scrub.getBoundingClientRect();
                const ratio = Math.max(
                  0,
                  Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width)),
                );
                this.seekInlineClip(c.id, ratio);
              }}
            >
              <div class="clip-scrubber-fill" style=${`width:${playerPct.toFixed(1)}%`}></div>
            </div>
            <span class="clip-clock">
              ${formatDuration(playerCur)} / ${formatDuration(playerDur)}
            </span>
          </div>
        `
        }

        ${
          draft
            ? html`
              <form
                class="clip-edit-form"
                @submit=${(e: Event) => {
                  e.preventDefault();
                  void this.submitEdit(c.id);
                }}
              >
                <label>Title
                  <input
                    type="text"
                    name="title"
                    .value=${live(draft.title)}
                    @input=${(e: Event) => {
                      if (this.editDraft) {
                        this.editDraft.title = (e.target as HTMLInputElement).value;
                      }
                    }}
                    required
                  />
                </label>
                <label>Tags (comma-separated)
                  <input
                    type="text"
                    name="tags"
                    .value=${live(draft.tags)}
                    @input=${(e: Event) => {
                      if (this.editDraft) {
                        this.editDraft.tags = (e.target as HTMLInputElement).value;
                      }
                    }}
                    placeholder="politics, quote, energy"
                  />
                </label>
                <label>Notes
                  <textarea
                    name="notes"
                    placeholder="Context, verification notes, speaker…"
                    .value=${live(draft.notes)}
                    @input=${(e: Event) => {
                      if (this.editDraft) {
                        this.editDraft.notes = (e.target as HTMLTextAreaElement).value;
                      }
                    }}
                  ></textarea>
                </label>
                <label>Transcript excerpt
                  <textarea
                    name="excerpt"
                    .value=${live(draft.excerpt)}
                    @input=${(e: Event) => {
                      if (this.editDraft) {
                        this.editDraft.excerpt = (e.target as HTMLTextAreaElement).value;
                      }
                    }}
                  ></textarea>
                </label>
                <div class="group">
                  <button type="submit" class="btn sm primary">Save changes</button>
                  <button
                    type="button"
                    class="btn sm"
                    @click=${() => {
                      this.editingId = null;
                      this.editDraft = null;
                      this.renderView();
                    }}
                  >
                    Cancel
                  </button>
                </div>
              </form>
            `
            : null
        }

        <div class="clip-actions">
          <div class="group">
            ${
              audioUnavailable
                ? null
                : html`
                  <a class="btn sm" href=${oggURL} download>${iconDownload} .ogg</a>
                  <a class="btn sm amber" href=${mp3URL} download>${iconDownload} .mp3</a>
                `
            }
          </div>
          <div class="group">
            <button type="button" class="btn sm" @click=${() => this.toggleEdit(c)}>
              ${iconEdit} ${isEditing ? 'Close' : 'Edit'}
            </button>
            ${
              isDeleting
                ? html`
                  <button
                    type="button"
                    class="btn sm danger"
                    @click=${() => void this.confirmDelete(c.id)}
                  >
                    Confirm delete
                  </button>
                  <button
                    type="button"
                    class="btn sm"
                    @click=${() => {
                      this.deletingId = null;
                      this.renderView();
                    }}
                  >
                    Cancel
                  </button>
                `
                : html`<button
                    type="button"
                    class="btn sm danger"
                    @click=${() => {
                      this.deletingId = c.id;
                      this.renderView();
                    }}
                  >
                    ${iconTrash} Delete
                  </button>`
            }
          </div>
        </div>
      </article>
    `;
  }

  private toggleInlinePlay(id: string): void {
    const clip = this.clips.find((c) => c.id === id);
    if (!clip) return;

    if (this.playingClipId === id && this.inlinePlaying) {
      this.inlineAudio.pause();
      return;
    }

    playerController.pauseForExternalPlayback();
    if (this.playingClipId !== id) {
      this.playingClipId = id;
      this.inlineCurrentSec = 0;
      this.inlineDurationSec = clip.duration_sec;
      this.inlineAudio.src = buildSavedClipAudioURL(id, 'ogg', false);
      this.inlineAudio.load();
    }
    void this.inlineAudio.play().catch(() => {});
    this.renderView();
  }

  private seekInlineClip(id: string, ratio: number): void {
    const clip = this.clips.find((c) => c.id === id);
    if (!clip) return;
    if (this.playingClipId !== id) {
      this.toggleInlinePlay(id);
    }
    const dur =
      Number.isFinite(this.inlineAudio.duration) && this.inlineAudio.duration > 0
        ? this.inlineAudio.duration
        : clip.duration_sec;
    if (dur > 0) {
      try {
        const nextTime = ratio * dur;
        this.inlineAudio.currentTime = nextTime;
        this.inlineCurrentSec = nextTime;
        this.renderView();
      } catch {
        // ignore if metadata not ready yet
      }
    }
  }

  private syncInlineMediaSession(): void {
    if (!this.playingClipId) return;
    const clip = this.clips.find((c) => c.id === this.playingClipId);
    if (!clip) return;
    const stationName =
      clip.station_name || this.stationNames.get(clip.station_id) || clip.station_id;
    const artist = clip.show_name ? `${stationName} · ${clip.show_name}` : stationName;
    const dur =
      Number.isFinite(this.inlineAudio.duration) && this.inlineAudio.duration > 0
        ? this.inlineAudio.duration
        : this.inlineDurationSec || clip.duration_sec;
    playerController.syncExternalMediaSession({
      title: clip.title || 'Saved Clip',
      artist,
      album: 'ontherecord · Saved Clip',
      playing: this.inlinePlaying,
      durationSec: dur,
      positionSec: this.inlineCurrentSec,
      onPlay: () => {
        playerController.pauseForExternalPlayback();
        void this.inlineAudio.play().catch(() => {});
      },
      onPause: () => {
        this.inlineAudio.pause();
      },
      onSeekTo: (seekSec) => {
        if (dur > 0) {
          try {
            this.inlineAudio.currentTime = Math.max(0, Math.min(dur, seekSec));
          } catch {
            // ignore if metadata not ready
          }
        }
      },
    });
  }

  private stopInlineAudio(): void {
    this.pausedByExternal = true;
    this.inlineAudio.pause();
    this.inlineAudio.removeAttribute('src');
    this.inlineAudio.load();
    this.playingClipId = null;
    this.inlinePlaying = false;
    this.inlineCurrentSec = 0;
    this.inlineDurationSec = 0;
    playerController.releaseExternalMediaSession();
  }

  private async submitEdit(id: string): Promise<void> {
    if (!this.editDraft) return;
    const title = this.editDraft.title.trim();
    const notes = this.editDraft.notes.trim();
    const tags = parseTagsInput(this.editDraft.tags);
    const excerpt = this.editDraft.excerpt.trim();
    if (!title) return;

    try {
      const res = await updateClip(id, { title, notes, tags, transcript_excerpt: excerpt });
      queryCache.invalidate(queryKeys.clipsRoot);
      this.clips = this.clips.map((c) => (c.id === id ? res.clip : c));
      this.editingId = null;
      this.editDraft = null;
      this.errorMsg = '';
      this.renderView();
      playerController.setNotice('Clip updated');
      if (!this.detailClipId) {
        void this.loadList();
      }
    } catch (err) {
      this.errorMsg = `Update failed: ${(err as Error).message}`;
      this.renderView();
    }
  }

  private async confirmDelete(id: string): Promise<void> {
    try {
      await deleteClip(id);
      queryCache.invalidate(queryKeys.clipsRoot);
      if (this.playingClipId === id) {
        this.stopInlineAudio();
      }
      this.deletingId = null;
      this.errorMsg = '';
      playerController.setNotice('Clip deleted');
      if (this.detailClipId === id) {
        navigateTo(this, '/clips');
      } else {
        this.clips = this.clips.filter((c) => c.id !== id);
        this.renderView();
      }
    } catch (err) {
      this.errorMsg = `Delete failed: ${(err as Error).message}`;
      this.renderView();
    }
  }

  private async copyPermalink(id: string): Promise<void> {
    const url = new URL(`/clips/${encodeURIComponent(id)}`, window.location.origin).toString();
    if (!navigator.clipboard) {
      playerController.setNotice('Clipboard unavailable in this context.');
      return;
    }
    try {
      await navigator.clipboard.writeText(url);
      playerController.setNotice('Copied clip permalink to clipboard');
    } catch {
      playerController.setNotice('Failed to copy permalink.');
    }
  }
}

customElements.define('otr-clips', OtrClips);
