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

export class OtrClips extends OtrElement {
  private stations: StationView[] = [];
  private stationNames = new Map<string, string>();
  private timezone = 'UTC';
  private clips: SavedClip[] = [];
  private availableTags: string[] = [];
  private activeTag = '';
  private detailClipId: string | null = null;
  private detailAudioAvailable = true;
  private editingId: string | null = null;
  private deletingId: string | null = null;
  private loading = false;

  // Single inline <audio> element shared across clip cards so only one clip plays at a time.
  private inlineAudio = new Audio();
  private playingClipId: string | null = null;
  private inlinePlaying = false;
  private inlineCurrentSec = 0;
  private inlineDurationSec = 0;
  private pausedByExternal = false;

  private filtersCardEl!: HTMLElement;
  private detailBarEl!: HTMLElement;
  private qInput!: HTMLInputElement;
  private stationSelect!: HTMLSelectElement;
  private tagBarEl!: HTMLElement;
  private errEl!: HTMLElement;
  private summaryEl!: HTMLElement;
  private listEl!: HTMLElement;

  constructor() {
    super([sharedStyles, clipsSheet]);
    this.inlineAudio.preload = 'none';
  }

  protected renderShell(): void {
    this.renderLit(html`
      <div class="stack">
        <section class="card" id="detail-bar" style="display:none;">
          <div class="head-row" style="margin-bottom:0;">
            <div class="group">
              <button type="button" class="btn sm" id="btn-back-clips">← All Saved Clips</button>
              <span class="meta" id="detail-subtitle"></span>
            </div>
            <button type="button" class="btn sm" id="btn-detail-copy-link">${iconLink} Copy Permalink</button>
          </div>
        </section>

        <section class="card" id="filters-card">
          <h2>${iconBookmark} Saved Clips &amp; Quote Library</h2>
          <form class="clips-filters" id="clips-form">
            <input type="search" id="clip-q" placeholder="Filter by title, quote, notes, or tag…" autocomplete="off" />
            <select id="clip-station" title="Filter by station"></select>
            <button type="submit" class="btn primary">${iconSearch} Filter</button>
          </form>
          <div id="clip-tags" class="tag-bar hidden"></div>
          <div id="clips-error" class="err" style="margin-top:0.5rem;" role="status" aria-live="polite"></div>
        </section>

        <section class="card">
          <div id="clips-summary" class="clips-summary"></div>
          <div id="clips-list" class="clips-list"></div>
        </section>
      </div>
    `);

    this.filtersCardEl = this.$('#filters-card');
    this.detailBarEl = this.$('#detail-bar');
    this.qInput = this.$<HTMLInputElement>('#clip-q');
    this.stationSelect = this.$<HTMLSelectElement>('#clip-station');
    this.renderLit(html`<option value="">All stations</option>`, this.stationSelect);
    this.tagBarEl = this.$('#clip-tags');
    this.errEl = this.$('#clips-error');
    this.summaryEl = this.$('#clips-summary');
    this.listEl = this.$('#clips-list');
  }

  protected bindEvents(): void {
    this.$('#clips-form').addEventListener('submit', (e) => {
      e.preventDefault();
      void this.loadList();
    });

    this.stationSelect.addEventListener('change', () => {
      void this.loadList();
    });

    this.inlineAudio.addEventListener('play', () => {
      this.pausedByExternal = false;
      this.inlinePlaying = true;
      this.syncInlinePlayerUI();
      this.syncInlineMediaSession();
    });
    this.inlineAudio.addEventListener('pause', () => {
      this.inlinePlaying = false;
      this.syncInlinePlayerUI();
      if (this.pausedByExternal) {
        this.pausedByExternal = false;
      } else if (this.playingClipId) {
        this.syncInlineMediaSession();
      }
    });
    this.inlineAudio.addEventListener('ended', () => {
      this.inlinePlaying = false;
      this.inlineCurrentSec = 0;
      this.syncInlinePlayerUI();
      playerController.releaseExternalMediaSession();
    });
    this.inlineAudio.addEventListener('timeupdate', () => {
      this.inlineCurrentSec = this.inlineAudio.currentTime || 0;
      if (Number.isFinite(this.inlineAudio.duration) && this.inlineAudio.duration > 0) {
        this.inlineDurationSec = this.inlineAudio.duration;
      }
      this.syncInlinePlayerUI();
      if (this.inlinePlaying) {
        this.syncInlineMediaSession();
      }
    });
    this.inlineAudio.addEventListener('error', () => {
      this.inlinePlaying = false;
      this.syncInlinePlayerUI();
      playerController.releaseExternalMediaSession();
      playerController.setNotice('Clip audio unavailable for inline playback.');
    });

    this.root.addEventListener('submit', (e) => {
      const form = (e.target as HTMLElement | null)?.closest<HTMLFormElement>('[data-edit-form]');
      if (!form) return;
      e.preventDefault();
      const id = form.dataset.editForm!;
      void this.submitEdit(id, form);
    });

    this.root.addEventListener('click', (e) => {
      const target = e.target as HTMLElement | null;
      if (!target) return;

      if (target.closest('#btn-back-clips')) {
        navigateTo(this, '/clips');
        return;
      }

      if (target.closest('#btn-detail-copy-link') && this.detailClipId) {
        void this.copyPermalink(this.detailClipId);
        return;
      }

      const tagBtn = target.closest<HTMLButtonElement>('[data-tag-filter]');
      if (tagBtn) {
        const nextTag = tagBtn.dataset.tagFilter || '';
        this.activeTag = this.activeTag === nextTag ? '' : nextTag;
        if (this.detailClipId) {
          navigateTo(this, '/clips');
        } else {
          void this.loadList();
        }
        return;
      }

      const cardLink = target.closest<HTMLAnchorElement>('[data-clip-permalink]');
      if (cardLink) {
        e.preventDefault();
        navigateTo(this, cardLink.dataset.clipPermalink!);
        return;
      }

      const playBtn = target.closest<HTMLButtonElement>('[data-clip-play]');
      if (playBtn) {
        this.toggleInlinePlay(playBtn.dataset.clipPlay!);
        return;
      }

      const scrub = target.closest<HTMLElement>('[data-clip-scrub]');
      if (scrub) {
        const id = scrub.dataset.clipScrub!;
        const rect = scrub.getBoundingClientRect();
        const clientX = (e as MouseEvent).clientX;
        const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / Math.max(1, rect.width)));
        this.seekInlineClip(id, ratio);
        return;
      }

      const listenBtn = target.closest<HTMLButtonElement>('[data-clip-listen]');
      if (listenBtn) {
        const clip = this.clips.find((c) => c.id === listenBtn.dataset.clipListen);
        if (!clip) return;
        this.stopInlineAudio();
        const startMs = Date.parse(clip.started_at_utc);
        const params = new URLSearchParams({
          station: clip.station_id,
          date: formatDateISO(startMs, this.timezone),
          at: clip.started_at_utc,
        });
        navigateTo(this, `/listen?${params.toString()}`);
        return;
      }

      const quoteBtn = target.closest<HTMLButtonElement>('[data-clip-quote]');
      if (quoteBtn) {
        const clip = this.clips.find((c) => c.id === quoteBtn.dataset.clipQuote);
        if (!clip) return;
        const quote = (clip.transcript_excerpt || clip.title).trim();
        void playerController.copyQuoteText({
          quote,
          stationId: clip.station_id,
          stationName:
            clip.station_name || this.stationNames.get(clip.station_id) || clip.station_id,
          showName: clip.show_name,
          timestampMs: Date.parse(clip.started_at_utc),
          timezone: this.timezone,
        });
        return;
      }

      const linkBtn = target.closest<HTMLButtonElement>('[data-clip-copy-link]');
      if (linkBtn) {
        void this.copyPermalink(linkBtn.dataset.clipCopyLink!);
        return;
      }

      const editBtn = target.closest<HTMLButtonElement>('[data-clip-edit]');
      if (editBtn) {
        const id = editBtn.dataset.clipEdit!;
        this.editingId = this.editingId === id ? null : id;
        this.deletingId = null;
        this.renderClips();
        return;
      }

      const cancelEditBtn = target.closest<HTMLButtonElement>('[data-edit-cancel]');
      if (cancelEditBtn) {
        this.editingId = null;
        this.renderClips();
        return;
      }

      const delBtn = target.closest<HTMLButtonElement>('[data-clip-delete]');
      if (delBtn) {
        const id = delBtn.dataset.clipDelete!;
        if (this.deletingId === id) {
          void this.confirmDelete(id);
        } else {
          this.deletingId = id;
          this.renderClips();
        }
        return;
      }

      const cancelDelBtn = target.closest<HTMLButtonElement>('[data-clip-delete-cancel]');
      if (cancelDelBtn) {
        this.deletingId = null;
        this.renderClips();
      }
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
      this.renderLit(
        html`
          <option value="">All stations</option>
          ${this.stations.map((s) => html`<option value=${s.ID}>${s.Name}</option>`)}
        `,
        this.stationSelect,
      );
    } catch (err) {
      if (signal.aborted || isAbortError(err)) return;
    }
    await this.loadCurrentView();
  }

  private async loadCurrentView(): Promise<void> {
    if (this.detailClipId) {
      this.filtersCardEl.style.display = 'none';
      this.detailBarEl.style.display = 'block';
      await this.loadDetail(this.detailClipId);
    } else {
      this.filtersCardEl.style.display = 'block';
      this.detailBarEl.style.display = 'none';
      await this.loadList();
    }
  }

  private async loadDetail(id: string): Promise<void> {
    const signal = this.nextRequestSignal('clips');
    this.loading = true;
    this.errEl.textContent = '';
    this.renderClips();
    try {
      const res = await queryCache.fetch(queryKeys.clipDetail(id), (s) => fetchClipById(id, s), {
        signal,
        staleTimeMs: 20_000,
      });
      if (signal.aborted) return;
      this.timezone = res.timezone || this.timezone;
      this.clips = [res.clip];
      this.detailAudioAvailable = res.audio_available;
      this.$('#detail-subtitle').textContent = `Permalink · /clips/${res.clip.id}`;
    } catch (err) {
      if (signal.aborted || isAbortError(err)) return;
      this.clips = [];
      this.errEl.textContent = `Could not load clip: ${(err as Error).message}`;
    } finally {
      if (!signal.aborted) {
        this.loading = false;
        this.renderClips();
      }
    }
  }

  private async loadList(): Promise<void> {
    const signal = this.nextRequestSignal('clips');
    this.loading = true;
    this.errEl.textContent = '';
    this.renderClips();
    try {
      const params = {
        q: this.qInput.value.trim() || undefined,
        station: this.stationSelect.value || undefined,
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
      this.renderTagBar();
    } catch (err) {
      if (signal.aborted || isAbortError(err)) return;
      this.errEl.textContent = `Failed to load clips: ${(err as Error).message}`;
    } finally {
      if (!signal.aborted) {
        this.loading = false;
        this.renderClips();
      }
    }
  }

  private renderTagBar(): void {
    if (this.availableTags.length === 0) {
      this.tagBarEl.classList.add('hidden');
      this.renderLit(html``, this.tagBarEl);
      return;
    }
    this.tagBarEl.classList.remove('hidden');
    this.renderLit(
      html`
        <button
          type="button"
          class=${`tag-chip ${this.activeTag === '' ? 'active' : ''}`}
          data-tag-filter=""
        >
          All tags
        </button>
        ${this.availableTags.map(
          (t) => html`
            <button
              type="button"
              class=${`tag-chip ${this.activeTag.toLowerCase() === t.toLowerCase() ? 'active' : ''}`}
              data-tag-filter=${t}
            >
              #${t}
            </button>
          `,
        )}
      `,
      this.tagBarEl,
    );
  }

  private renderClips(): void {
    if (this.loading && this.clips.length === 0) {
      this.summaryEl.textContent = 'Loading saved clips…';
      this.renderLit(html``, this.listEl);
      return;
    }

    if (this.clips.length === 0) {
      this.summaryEl.textContent = this.detailClipId ? 'Clip not found' : '0 saved clips';
      this.renderLit(
        this.detailClipId
          ? html`<div class="empty">This saved clip could not be found or was deleted.</div>`
          : html`<div class="empty">
              No saved clips yet.<br /><span class="meta"
                >Open <strong>Listen</strong>, trim a range in the player dock, and click
                <strong>Save</strong> to build your quote library.</span
              >
            </div>`,
        this.listEl,
      );
      return;
    }

    this.summaryEl.textContent = this.detailClipId
      ? `Saved clip (${this.timezone})`
      : `${this.clips.length} saved clip${this.clips.length === 1 ? '' : 's'} (${this.timezone})`;

    this.renderLit(html`${this.clips.map((c) => this.renderClipCard(c))}`, this.listEl);
    this.syncInlinePlayerUI();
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
    const isEditing = this.editingId === c.id;
    const isDeleting = this.deletingId === c.id;
    const audioUnavailable = this.detailClipId === c.id && !this.detailAudioAvailable;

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
                data-clip-permalink=${`/clips/${c.id}`}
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
            <button type="button" class="btn sm" data-clip-listen=${c.id} title="Open in Listen DVR">${iconPlay} Listen</button>
            <button type="button" class="btn sm" data-clip-quote=${c.id} title="Copy quote + deep link">${iconQuote} Quote</button>
            <button type="button" class="btn sm" data-clip-copy-link=${c.id} title="Copy permalink">${iconLink} Link</button>
          </div>
        </div>

        ${
          c.tags && c.tags.length > 0
            ? html`<div class="clip-tags">
              ${c.tags.map(
                (t) => html`<button
                  type="button"
                  class=${`tag-chip ${this.activeTag.toLowerCase() === t.toLowerCase() ? 'active' : ''}`}
                  data-tag-filter=${t}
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
            <button type="button" class="btn sm primary" data-clip-play=${c.id}>
              <span data-play-state="play" ?hidden=${this.playingClipId === c.id && this.inlinePlaying}>${iconPlay}</span>
              <span data-play-state="play" ?hidden=${this.playingClipId === c.id && this.inlinePlaying}>Play</span>
              <span data-play-state="pause" ?hidden=${!(this.playingClipId === c.id && this.inlinePlaying)}>${iconPause}</span>
              <span data-play-state="pause" ?hidden=${!(this.playingClipId === c.id && this.inlinePlaying)}>Pause</span>
            </button>
            <div class="clip-scrubber" data-clip-scrub=${c.id} role="progressbar" aria-label="Clip playback progress">
              <div class="clip-scrubber-fill" data-clip-fill=${c.id}></div>
            </div>
            <span class="clip-clock" data-clip-clock=${c.id}>00:00 / ${durStr}</span>
          </div>
        `
        }

        ${
          isEditing
            ? html`
              <form class="clip-edit-form" data-edit-form=${c.id}>
                <label>Title
                  <input type="text" name="title" .value=${live(c.title)} required />
                </label>
                <label>Tags (comma-separated)
                  <input type="text" name="tags" .value=${live((c.tags || []).join(', '))} placeholder="politics, quote, energy" />
                </label>
                <label>Notes
                  <textarea name="notes" placeholder="Context, verification notes, speaker…" .value=${live(c.notes || '')}></textarea>
                </label>
                <label>Transcript excerpt
                  <textarea name="excerpt" .value=${live(c.transcript_excerpt || '')}></textarea>
                </label>
                <div class="group">
                  <button type="submit" class="btn sm primary">Save changes</button>
                  <button type="button" class="btn sm" data-edit-cancel=${c.id}>Cancel</button>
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
            <button type="button" class="btn sm" data-clip-edit=${c.id}>${iconEdit} ${isEditing ? 'Close' : 'Edit'}</button>
            ${
              isDeleting
                ? html`
                  <button type="button" class="btn sm danger" data-clip-delete=${c.id}>Confirm delete</button>
                  <button type="button" class="btn sm" data-clip-delete-cancel=${c.id}>Cancel</button>
                `
                : html`<button type="button" class="btn sm danger" data-clip-delete=${c.id}>${iconTrash} Delete</button>`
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
    this.syncInlinePlayerUI();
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
        this.inlineAudio.currentTime = ratio * dur;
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

  private syncInlinePlayerUI(): void {
    for (const c of this.clips) {
      const btn = this.listEl.querySelector<HTMLButtonElement>(
        `[data-clip-play="${CSS.escape(c.id)}"]`,
      );
      const fill = this.listEl.querySelector<HTMLElement>(`[data-clip-fill="${CSS.escape(c.id)}"]`);
      const clk = this.listEl.querySelector<HTMLElement>(`[data-clip-clock="${CSS.escape(c.id)}"]`);
      const isCurrent = this.playingClipId === c.id;
      const isPlaying = isCurrent && this.inlinePlaying;
      const dur = isCurrent && this.inlineDurationSec > 0 ? this.inlineDurationSec : c.duration_sec;
      const cur = isCurrent ? this.inlineCurrentSec : 0;
      const pct = dur > 0 ? Math.min(100, (cur / dur) * 100) : 0;

      if (btn) {
        for (const el of btn.querySelectorAll<HTMLElement>('[data-play-state="play"]')) {
          el.hidden = isPlaying;
        }
        for (const el of btn.querySelectorAll<HTMLElement>('[data-play-state="pause"]')) {
          el.hidden = !isPlaying;
        }
      }
      if (fill) {
        fill.style.width = `${pct.toFixed(1)}%`;
      }
      if (clk) {
        clk.textContent = `${formatDuration(cur)} / ${formatDuration(dur)}`;
      }
    }
  }

  private async submitEdit(id: string, form: HTMLFormElement): Promise<void> {
    const fd = new FormData(form);
    const title = String(fd.get('title') || '').trim();
    const notes = String(fd.get('notes') || '').trim();
    const tags = parseTagsInput(String(fd.get('tags') || ''));
    const excerpt = String(fd.get('excerpt') || '').trim();
    if (!title) return;

    try {
      const res = await updateClip(id, { title, notes, tags, transcript_excerpt: excerpt });
      queryCache.invalidate(queryKeys.clipsRoot);
      this.clips = this.clips.map((c) => (c.id === id ? res.clip : c));
      this.editingId = null;
      this.renderClips();
      playerController.setNotice('Clip updated');
      if (!this.detailClipId) {
        void this.loadList();
      }
    } catch (err) {
      this.errEl.textContent = `Update failed: ${(err as Error).message}`;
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
      playerController.setNotice('Clip deleted');
      if (this.detailClipId === id) {
        navigateTo(this, '/clips');
      } else {
        this.clips = this.clips.filter((c) => c.id !== id);
        this.renderClips();
      }
    } catch (err) {
      this.errEl.textContent = `Delete failed: ${(err as Error).message}`;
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
