import { html } from 'lit-html';
import { live } from 'lit-html/directives/live.js';
import type { StationView, TimelineResponse } from '../../api';
import type { PlaybackSnapshot } from '../../audio-engine';
import { emit } from '../../dom';
import {
  iconChevronDown,
  iconChevronUp,
  iconLink,
  iconPause,
  iconPlay,
  iconRadio,
  iconScissors,
} from '../../icons';
import { OtrElement } from '../../lib/element';
import { formatClock, formatTimeHover } from '../../lib/format';
import { playerController } from '../../player-controller';
import { createSheet, sharedStyles } from '../../shared-styles';
import playerViewCSS from './otr-player.css?inline';
import './otr-related';
import './otr-timeline';
import type { OtrTimeline } from './otr-timeline';
import './otr-transcript';
import './otr-trim-drawer';

const SPEEDS = [0.75, 1, 1.25, 1.5, 2];

const playerViewSheet = createSheet(playerViewCSS);

export class OtrPlayer extends OtrElement {
  private lastStationsRef: readonly StationView[] | null = null;
  private lastSelectedStation = '';
  private lastTimelineRef: TimelineResponse | null = null;
  private lastPlaying: boolean | null = null;
  private lastDotState: 'preview' | 'playing' | 'live' | 'paused' | null = null;
  private lastActiveShowIdx = -1;
  private jumpOpen = false;
  private speedMenuOpen = false;
  private deckObserver: IntersectionObserver | null = null;

  private deckEl!: HTMLElement;
  private stationBarEl!: HTMLElement;
  private dateSelectEl!: HTMLSelectElement;
  private jumpToggleBtn!: HTMLButtonElement;
  private jumpDrawerEl!: HTMLElement;
  private jumpTimeInput!: HTMLInputElement;

  private dotEl!: HTMLElement;
  private livePillEl!: HTMLElement;
  private clockWrapEl!: HTMLElement;
  private clockEl!: HTMLElement;
  private clockLocalEl!: HTMLElement;
  private clockUtcEl!: HTMLElement;
  private showEl!: HTMLElement;
  private stageMetaEl!: HTMLElement;

  private timelineEl!: OtrTimeline;

  private liveBtn!: HTMLButtonElement;
  private playBtn!: HTMLButtonElement;
  private skipBtns: HTMLButtonElement[] = [];
  private speedBtnEl!: HTMLButtonElement;
  private speedMenuEl!: HTMLElement;
  private speedOptionBtns: HTMLButtonElement[] = [];
  private zoomBtn!: HTMLButtonElement;
  private trimToggleBtn!: HTMLButtonElement;
  private showsSectionEl!: HTMLElement;
  private showsBarEl!: HTMLElement;

  constructor() {
    super([sharedStyles, playerViewSheet]);
  }

  protected renderShell(): void {
    this.renderLit(html`
      <div class="stack">
        <section class="card player-deck" id="player-deck" aria-label="Broadcast player">
          <div class="deck-source-row">
            <div class="station-bar" id="station-bar"></div>
            <div class="date-controls">
              <button type="button" class="btn sm" id="btn-prev-day" title="Previous day" aria-label="Previous day">←</button>
              <select id="date-select" title="Recorded date"></select>
              <button type="button" class="btn sm" id="btn-next-day" title="Next day" aria-label="Next day">→</button>
              <button
                type="button"
                class="btn sm"
                id="btn-jump-toggle"
                aria-expanded="false"
                aria-controls="jump-drawer"
                title="Jump to a specific local time"
              ></button>
            </div>
          </div>

          <div class="jump-drawer" id="jump-drawer">
            <div class="jump-time-row">
              <span class="jump-label">Jump to local time</span>
              <input type="time" id="jump-time" title="Jump to local HH:MM" />
              <button type="button" class="btn sm primary" id="btn-jump-time">Go</button>
            </div>
          </div>

          <div class="deck-stage">
            <div class="stage-main">
              <div class="stage-clock-row">
                <span class="state-dot" id="state-dot" aria-hidden="true"></span>
                <span class="live-pill" id="deck-live-pill">LIVE</span>
                <span class="stage-clock-wrap" id="deck-clock-wrap">
                  <span class="stage-clock" id="deck-clock">--:--:--</span>
                  <span class="clock-tip" role="tooltip">
                    <span class="clock-tip-row"><span class="clock-tip-lbl">Local</span><span id="deck-clock-local"></span></span>
                    <span class="clock-tip-row"><span class="clock-tip-lbl">UTC</span><span id="deck-clock-utc"></span></span>
                  </span>
                </span>
              </div>
              <div class="stage-show" id="deck-show">Loading player…</div>
            </div>
            <div class="stage-meta" id="deck-meta"></div>
          </div>

          <div class="deck-timeline">
            <otr-timeline></otr-timeline>
            <otr-trim-drawer></otr-trim-drawer>
          </div>

          <div class="deck-controls">
            <div class="deck-playback-opts">
              <button
                type="button"
                class="btn sm live-btn"
                id="btn-live"
                aria-pressed="false"
                title="Listen to this station live in real time"
              ><span class="live-dot" aria-hidden="true"></span>${iconRadio} Live</button>

              <div class="speed-popover">
                <button
                  type="button"
                  class="btn sm speed-trigger"
                  id="btn-speed"
                  aria-haspopup="listbox"
                  aria-expanded="false"
                  aria-controls="speed-menu"
                  title="Playback speed"
                >1×</button>
                <div class="speed-menu" id="speed-menu" role="listbox" aria-label="Playback speed">
                  ${[...SPEEDS].reverse().map(
                    (s) => html`
                      <button
                        type="button"
                        class=${`speed-opt ${s === 1 ? 'active' : ''}`}
                        role="option"
                        aria-selected=${String(s === 1)}
                        data-speed=${s}
                      >${s}×</button>
                    `,
                  )}
                </div>
              </div>
            </div>

            <div class="deck-transport" role="group" aria-label="Playback transport">
              <button type="button" class="btn sm skip-ext" data-skip="-300" title="Back 5 minutes">-5m</button>
              <button type="button" class="btn sm skip-ext" data-skip="-30" title="Back 30 seconds">-30s</button>
              <button type="button" class="btn sm" data-skip="-10" title="Back 10 seconds (←)">-10s</button>
              <button type="button" class="btn primary play-cta" id="btn-play" title="Play / Pause (Space)"></button>
              <button type="button" class="btn sm" data-skip="10" title="Forward 10 seconds (→)">+10s</button>
              <button type="button" class="btn sm skip-ext" data-skip="30" title="Forward 30 seconds">+30s</button>
              <button type="button" class="btn sm skip-ext" data-skip="300" title="Forward 5 minutes">+5m</button>
            </div>

            <div class="deck-tools">
              <button type="button" class="btn sm" id="btn-zoom" title="Toggle zoomed vs 24h timeline">Zoomed</button>
              <button type="button" class="btn sm" id="btn-copy-link" title="Copy timestamp link">${iconLink} Link</button>
              <button type="button" class="btn sm amber" id="btn-trim-toggle" aria-expanded="false" title="Trim & export audio clip">${iconScissors} Trim</button>
            </div>
          </div>

          <div class="deck-chapters hidden" id="deck-chapters">
            <span class="chapters-label">Shows</span>
            <div class="shows-bar" id="shows-bar"></div>
          </div>
        </section>

        <otr-transcript></otr-transcript>
        <otr-related></otr-related>
      </div>
    `);

    this.deckEl = this.$('#player-deck');
    this.stationBarEl = this.$('#station-bar');
    this.dateSelectEl = this.$<HTMLSelectElement>('#date-select');
    this.jumpToggleBtn = this.$<HTMLButtonElement>('#btn-jump-toggle');
    this.jumpDrawerEl = this.$('#jump-drawer');
    this.jumpTimeInput = this.$<HTMLInputElement>('#jump-time');

    this.dotEl = this.$('#state-dot');
    this.livePillEl = this.$('#deck-live-pill');
    this.clockWrapEl = this.$('#deck-clock-wrap');
    this.clockEl = this.$('#deck-clock');
    this.clockLocalEl = this.$('#deck-clock-local');
    this.clockUtcEl = this.$('#deck-clock-utc');
    this.showEl = this.$('#deck-show');
    this.stageMetaEl = this.$('#deck-meta');

    this.timelineEl = this.$<OtrTimeline>('otr-timeline');

    this.liveBtn = this.$<HTMLButtonElement>('#btn-live');
    this.playBtn = this.$<HTMLButtonElement>('#btn-play');
    this.renderLit(html`${iconPlay} Play`, this.playBtn);
    this.skipBtns = this.$all<HTMLButtonElement>('[data-skip]');
    this.speedBtnEl = this.$<HTMLButtonElement>('#btn-speed');
    this.speedMenuEl = this.$('#speed-menu');
    this.speedOptionBtns = this.$all<HTMLButtonElement>('[data-speed]');
    this.zoomBtn = this.$<HTMLButtonElement>('#btn-zoom');
    this.trimToggleBtn = this.$<HTMLButtonElement>('#btn-trim-toggle');
    this.showsSectionEl = this.$('#deck-chapters');
    this.showsBarEl = this.$('#shows-bar');

    this.syncJumpDrawer();
  }

  protected bindEvents(): void {
    this.timelineEl.addEventListener('seek', (e: Event) => {
      const ms = (e as CustomEvent<{ ms: number }>).detail.ms;
      playerController.seek(ms, playerController.getSnapshot().playing);
    });
    this.timelineEl.addEventListener('trim-change', (e: Event) => {
      const { startMs, endMs } = (e as CustomEvent<{ startMs: number; endMs: number }>).detail;
      playerController.setTrimRange(startMs, endMs);
    });

    this.stationBarEl.addEventListener('click', (e) => {
      const btn = (e.target as HTMLElement | null)?.closest<HTMLButtonElement>('[data-station]');
      if (!btn) return;
      const id = btn.dataset.station!;
      if (id !== playerController.selectedStation) {
        if (playerController.mode === 'live') {
          playerController.startLive(id);
        } else {
          void playerController.loadTimeline(id, playerController.selectedDate || undefined);
        }
      }
    });

    this.showsBarEl.addEventListener('click', (e) => {
      const btn = (e.target as HTMLElement | null)?.closest<HTMLButtonElement>('[data-show-idx]');
      if (!btn) return;
      const blk = playerController.timeline?.show_blocks[Number(btn.dataset.showIdx)];
      if (blk) {
        playerController.seek(Date.parse(blk.started_at_utc), true);
      }
    });

    this.dateSelectEl.addEventListener('change', () => {
      void playerController.loadTimeline(playerController.selectedStation, this.dateSelectEl.value);
    });
    this.$('#btn-prev-day').addEventListener('click', () => playerController.stepDate(-1));
    this.$('#btn-next-day').addEventListener('click', () => playerController.stepDate(1));
    this.jumpToggleBtn.addEventListener('click', () => {
      this.jumpOpen = !this.jumpOpen;
      this.syncJumpDrawer();
      if (this.jumpOpen) {
        this.jumpTimeInput.focus();
      }
    });
    this.$('#btn-jump-time').addEventListener('click', () => {
      const raw = this.jumpTimeInput.value;
      if (!raw) return;
      const [hh, mm] = raw.split(':').map(Number);
      playerController.jumpToLocalTime(hh, mm);
      this.jumpOpen = false;
      this.syncJumpDrawer();
    });

    this.liveBtn.addEventListener('click', () => {
      playerController.toggleLive();
    });
    this.playBtn.addEventListener('click', () => {
      playerController.togglePlay();
    });
    for (const btn of this.skipBtns) {
      btn.addEventListener('click', () => {
        playerController.skipBy(Number(btn.dataset.skip));
      });
    }
    this.zoomBtn.addEventListener('click', () => {
      playerController.toggleZoom();
    });
    this.$('#btn-copy-link').addEventListener('click', () => {
      playerController.copyDeepLink();
    });
    this.trimToggleBtn.addEventListener('click', () => {
      playerController.toggleTrimMode();
    });

    this.speedBtnEl.addEventListener('click', () => {
      this.speedMenuOpen = !this.speedMenuOpen;
      this.syncSpeedMenu(this.speedMenuOpen);
    });
    this.speedMenuEl.addEventListener('click', (e) => {
      const speedOpt = (e.target as HTMLElement | null)?.closest<HTMLButtonElement>('[data-speed]');
      if (!speedOpt) return;
      playerController.setPlaybackRate(Number(speedOpt.dataset.speed));
      this.speedMenuOpen = false;
      this.syncSpeedMenu();
      this.speedBtnEl.focus();
    });

    this.speedBtnEl.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
        e.preventDefault();
        e.stopPropagation();
        if (!this.speedMenuOpen) {
          this.speedMenuOpen = true;
          this.syncSpeedMenu(true);
        } else {
          this.moveSpeedFocus(e.key === 'ArrowDown' ? 1 : -1);
        }
      }
    });

    this.speedMenuEl.addEventListener('keydown', (e) => {
      if (!this.speedMenuOpen) return;
      switch (e.key) {
        case 'ArrowDown':
          e.preventDefault();
          e.stopPropagation();
          this.moveSpeedFocus(1);
          break;
        case 'ArrowUp':
          e.preventDefault();
          e.stopPropagation();
          this.moveSpeedFocus(-1);
          break;
        case 'Home':
          e.preventDefault();
          e.stopPropagation();
          this.speedOptionBtns[0]?.focus();
          break;
        case 'End':
          e.preventDefault();
          e.stopPropagation();
          this.speedOptionBtns[this.speedOptionBtns.length - 1]?.focus();
          break;
        case ' ':
        case 'Enter': {
          const focused = this.root.activeElement as HTMLButtonElement | null;
          if (focused?.dataset.speed) {
            e.preventDefault();
            e.stopPropagation();
            playerController.setPlaybackRate(Number(focused.dataset.speed));
            this.speedMenuOpen = false;
            this.syncSpeedMenu();
            this.speedBtnEl.focus();
          }
          break;
        }
        case 'Escape':
          e.preventDefault();
          e.stopPropagation();
          this.speedMenuOpen = false;
          this.syncSpeedMenu();
          this.speedBtnEl.focus();
          break;
        case 'Tab':
          this.speedMenuOpen = false;
          this.syncSpeedMenu();
          break;
      }
    });

    window.addEventListener(
      'pointerdown',
      (e) => {
        if (!this.speedMenuOpen) return;
        const path = e.composedPath();
        if (!path.includes(this.speedBtnEl) && !path.includes(this.speedMenuEl)) {
          this.speedMenuOpen = false;
          this.syncSpeedMenu();
        }
      },
      { signal: this.signal },
    );

    window.addEventListener(
      'keydown',
      (e) => {
        if (e.key === 'Escape') {
          if (this.speedMenuOpen) {
            this.speedMenuOpen = false;
            this.syncSpeedMenu();
            this.speedBtnEl.focus();
          } else if (this.jumpOpen) {
            this.jumpOpen = false;
            this.syncJumpDrawer();
          }
        }
      },
      { signal: this.signal },
    );
  }

  protected onConnect(): void {
    playerController.on('state', () => this.syncControls(), this.signal);
    playerController.on('playback', (snap) => this.syncPlayback(snap), this.signal);
    playerController.on('trim', () => this.syncTrim(), this.signal);

    this.syncControls();
    this.syncTrim();
    this.syncJumpDrawer();
    this.observeDeckVisibility();
  }

  protected onDisconnect(): void {
    this.deckObserver?.disconnect();
    this.deckObserver = null;
  }

  private observeDeckVisibility(): void {
    this.deckObserver?.disconnect();
    if (typeof IntersectionObserver === 'undefined') {
      emit(this, 'player-deck-visibility', { visible: true });
      return;
    }
    this.deckObserver = new IntersectionObserver(
      (entries) => {
        const entry = entries[0];
        if (!entry) return;
        emit(this, 'player-deck-visibility', { visible: entry.isIntersecting });
      },
      { threshold: 0.1 },
    );
    this.deckObserver.observe(this.deckEl);
  }

  private moveSpeedFocus(delta: number): void {
    const opts = this.speedOptionBtns;
    if (opts.length === 0) return;
    const activeEl = this.root.activeElement as HTMLButtonElement | null;
    let idx = opts.indexOf(activeEl as HTMLButtonElement);
    if (idx < 0) {
      idx = opts.findIndex((b) => b.classList.contains('active'));
    }
    const next = (idx + delta + opts.length) % opts.length;
    opts[next]?.focus();
  }

  private syncSpeedMenu(focusActive = false): void {
    this.speedMenuEl.classList.toggle('open', this.speedMenuOpen);
    this.speedBtnEl.classList.toggle('active', this.speedMenuOpen);
    this.speedBtnEl.setAttribute('aria-expanded', String(this.speedMenuOpen));
    if (this.speedMenuOpen && focusActive) {
      const current =
        this.speedOptionBtns.find((b) => b.classList.contains('active')) ?? this.speedOptionBtns[0];
      current?.focus();
    }
  }

  private syncJumpDrawer(): void {
    this.jumpDrawerEl.classList.toggle('open', this.jumpOpen);
    this.jumpToggleBtn.classList.toggle('active', this.jumpOpen);
    this.jumpToggleBtn.setAttribute('aria-expanded', String(this.jumpOpen));
    this.renderLit(
      html`Jump ${this.jumpOpen ? iconChevronUp : iconChevronDown}`,
      this.jumpToggleBtn,
    );
  }

  private syncControls(): void {
    const snap = playerController.getSnapshot();
    const tl = playerController.timeline;

    if (
      this.lastStationsRef !== playerController.stations ||
      this.lastSelectedStation !== playerController.selectedStation
    ) {
      this.lastStationsRef = playerController.stations;
      this.lastSelectedStation = playerController.selectedStation;
      this.renderStations();
    }

    if (this.lastTimelineRef !== tl) {
      this.lastTimelineRef = tl;
      this.lastActiveShowIdx = -1;
      this.renderDateControls();
      this.renderShowPills();
    }

    this.zoomBtn.textContent = playerController.zoomed ? 'Zoomed' : '24h';
    this.speedBtnEl.textContent = `${snap.playbackRate}×`;
    this.speedBtnEl.setAttribute('aria-label', `Playback speed ${snap.playbackRate}×`);
    for (const btn of this.speedOptionBtns) {
      const isActive = Number(btn.dataset.speed) === snap.playbackRate;
      btn.classList.toggle('active', isActive);
      btn.setAttribute('aria-selected', String(isActive));
    }

    if (tl) {
      this.timelineEl.setState({
        timezone: tl.timezone,
        dayStartMs: Date.parse(tl.day_start_utc),
        dayEndMs: Date.parse(tl.day_end_utc),
        chunks: tl.chunks,
        showBlocks: tl.show_blocks,
        markers: playerController.getTimelineMarkers(),
        zoomed: playerController.zoomed,
      });
    }

    this.syncPlayback(snap);
  }

  private syncTrim(): void {
    this.trimToggleBtn.classList.toggle('active', playerController.trimEnabled);
    this.trimToggleBtn.setAttribute('aria-expanded', String(playerController.trimEnabled));

    if (playerController.timeline) {
      this.timelineEl.setState({
        trimEnabled: playerController.trimEnabled,
        trimStartMs: playerController.trimStartMs,
        trimEndMs: playerController.trimEndMs,
      });
    }
  }

  private syncPlayback(snap: PlaybackSnapshot): void {
    const tl = playerController.timeline;
    const isLive = snap.mode === 'live';

    this.livePillEl.classList.toggle('visible', isLive);
    this.liveBtn.classList.toggle('is-live', isLive);
    this.liveBtn.setAttribute('aria-pressed', String(isLive));
    this.liveBtn.title = isLive
      ? 'Listening live — click to return to DVR playback'
      : 'Listen to this station live in real time';

    this.speedBtnEl.disabled = isLive;
    this.trimToggleBtn.disabled = isLive;
    for (const btn of this.skipBtns) {
      btn.disabled = isLive;
    }

    if (isLive) {
      const tz = tl?.timezone || playerController.timezone;
      const nowMs = snap.playheadMs ?? Date.now();
      this.clockEl.textContent = formatClock(nowMs, tz, true);
      const hover = formatTimeHover(nowMs);
      this.clockLocalEl.textContent = hover.local;
      this.clockUtcEl.textContent = hover.utc;
      this.clockWrapEl.classList.add('has-time');

      const stView = playerController.getSelectedStationView();
      const stName =
        stView?.Name || tl?.station.name || playerController.selectedStation || 'Radio';
      const liveShow = stView?.State?.current_show_name || 'Live Radio';
      const stateSuffix =
        snap.liveState === 'connecting'
          ? ' · Connecting…'
          : snap.liveState === 'reconnecting'
            ? ' · Reconnecting…'
            : '';
      this.showEl.textContent = `${stName} · ${liveShow}${stateSuffix}`;
      this.stageMetaEl.textContent = 'Real-time stream';
    } else if (tl && snap.playheadMs != null) {
      this.clockEl.textContent = formatClock(snap.playheadMs, tl.timezone, true);
      const hover = formatTimeHover(snap.playheadMs);
      this.clockLocalEl.textContent = hover.local;
      this.clockUtcEl.textContent = hover.utc;
      this.clockWrapEl.classList.add('has-time');
      const showName = snap.currentChunk?.show_name || 'Recorded Broadcast';
      this.showEl.textContent = `${tl.station.name} · ${showName}`;
      this.stageMetaEl.textContent = `${tl.date} · ${tl.timezone}`;
    } else if (tl) {
      this.clockEl.textContent = '--:--:--';
      this.clockLocalEl.textContent = '';
      this.clockUtcEl.textContent = '';
      this.clockWrapEl.classList.remove('has-time');
      this.showEl.textContent = tl.station.name;
      this.stageMetaEl.textContent = `${tl.date} · ${tl.timezone}`;
    } else {
      this.clockEl.textContent = '--:--:--';
      this.clockLocalEl.textContent = '';
      this.clockUtcEl.textContent = '';
      this.clockWrapEl.classList.remove('has-time');
      this.showEl.textContent = 'Loading player…';
      this.stageMetaEl.textContent = '';
    }

    if (this.lastPlaying !== snap.playing) {
      this.lastPlaying = snap.playing;
      this.renderLit(
        html`${snap.playing ? iconPause : iconPlay} ${snap.playing ? 'Pause' : 'Play'}`,
        this.playBtn,
      );
    }

    const nextDot: 'preview' | 'playing' | 'live' | 'paused' = isLive
      ? snap.playing
        ? 'live'
        : 'paused'
      : snap.previewing
        ? 'preview'
        : snap.playing
          ? 'playing'
          : 'paused';
    if (this.lastDotState !== nextDot) {
      this.lastDotState = nextDot;
      this.dotEl.className = `state-dot ${nextDot === 'paused' ? '' : nextDot}`;
    }

    if (tl) {
      this.timelineEl.setState({ playheadMs: isLive ? null : snap.playheadMs });
      this.syncActiveShowPill(isLive ? null : snap.playheadMs);
    }
  }

  private syncActiveShowPill(playheadMs: number | null): void {
    const tl = playerController.timeline;
    if (!tl || tl.show_blocks.length === 0) return;
    let nextIdx = -1;
    if (playheadMs != null) {
      for (let i = 0; i < tl.show_blocks.length; i++) {
        const s = Date.parse(tl.show_blocks[i].started_at_utc);
        const e = Date.parse(tl.show_blocks[i].ended_at_utc);
        if (playheadMs >= s && playheadMs <= e) {
          nextIdx = i;
          break;
        }
      }
    }
    if (nextIdx === this.lastActiveShowIdx) return;
    this.lastActiveShowIdx = nextIdx;
    for (const btn of this.showsBarEl.querySelectorAll<HTMLButtonElement>('[data-show-idx]')) {
      const active = Number(btn.dataset.showIdx) === nextIdx;
      btn.classList.toggle('active', active);
    }
  }

  private renderStations(): void {
    this.renderLit(
      html`${playerController.stations.map(
        (st) => html`
          <button
            type="button"
            class="station-pill ${st.ID === playerController.selectedStation ? 'active' : ''}"
            data-station=${st.ID}
          >
            <span class="dot ${st.State?.status === 'recording' ? 'rec' : ''}"></span>
            <span>${st.Name}</span>
          </button>
        `,
      )}`,
      this.stationBarEl,
    );
  }

  private renderDateControls(): void {
    const tl = playerController.timeline;
    if (!tl) return;
    const dates = Array.from(new Set([...tl.available_dates, tl.date]))
      .sort()
      .reverse();
    this.renderLit(
      html`${dates.map((d) => html`<option value=${d} .selected=${live(d === tl.date)}>${d}</option>`)}`,
      this.dateSelectEl,
    );
    this.dateSelectEl.value = tl.date;
  }

  private renderShowPills(): void {
    const tl = playerController.timeline;
    if (!tl || tl.show_blocks.length === 0) {
      this.showsSectionEl.classList.add('hidden');
      this.renderLit(html``, this.showsBarEl);
      return;
    }
    this.showsSectionEl.classList.remove('hidden');
    this.renderLit(
      html`${tl.show_blocks.map((b, i) => {
        const s = formatClock(Date.parse(b.started_at_utc), tl.timezone, false);
        const e = formatClock(Date.parse(b.ended_at_utc), tl.timezone, false);
        return html`<button type="button" class="show-pill" data-show-idx=${i}>
          <span class="show-pill-name">${b.show_name}</span>
          <span class="show-pill-time">${s}–${e}</span>
        </button>`;
      })}`,
      this.showsBarEl,
    );
  }
}

customElements.define('otr-player', OtrPlayer);
