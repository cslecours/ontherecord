import { html } from 'lit-html';
import { live } from 'lit-html/directives/live.js';
import type { StationView, TimelineResponse } from '../../api';
import type { PlaybackSnapshot } from '../../audio-engine';
import { emit, onOtrEvent } from '../../dom';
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
import { formatClock } from '../../lib/format';
import { describePlaybackDisplay, type PlaybackDotState } from '../../player/playback-display';
import { playerController } from '../../player-controller';
import { createSheet, sharedStyles } from '../../shared-styles';
import playerViewCSS from './otr-player.css?inline';
import './otr-related';
import './otr-speed-menu';
import type { OtrSpeedMenu } from './otr-speed-menu';
import './otr-timeline';
import type { OtrTimeline } from './otr-timeline';
import './otr-transcript';
import './otr-trim-drawer';

const playerViewSheet = createSheet(playerViewCSS);

export class OtrPlayer extends OtrElement {
  private lastStationsRef: readonly StationView[] | null = null;
  private lastSelectedStation = '';
  private lastTimelineRef: TimelineResponse | null = null;
  private lastPlaying: boolean | null = null;
  private lastDotState: PlaybackDotState | null = null;
  private lastActiveShowIdx = -1;
  private jumpOpen = false;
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
  private speedMenuEl!: OtrSpeedMenu;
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

              <otr-speed-menu></otr-speed-menu>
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
    this.speedMenuEl = this.$<OtrSpeedMenu>('otr-speed-menu');
    this.zoomBtn = this.$<HTMLButtonElement>('#btn-zoom');
    this.trimToggleBtn = this.$<HTMLButtonElement>('#btn-trim-toggle');
    this.showsSectionEl = this.$('#deck-chapters');
    this.showsBarEl = this.$('#shows-bar');

    this.syncJumpDrawer();
  }

  protected bindEvents(): void {
    onOtrEvent(this.timelineEl, 'seek', ({ ms }) => {
      playerController.seek(ms, playerController.getSnapshot().playing);
    });
    onOtrEvent(this.timelineEl, 'trim-change', ({ startMs, endMs }) => {
      playerController.setTrimRange(startMs, endMs);
    });
    onOtrEvent(this.speedMenuEl, 'speed-change', ({ rate }) => {
      playerController.setPlaybackRate(rate);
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
  }

  protected onConnect(): void {
    window.addEventListener(
      'keydown',
      (e) => {
        if (
          e.key === 'Escape' &&
          !e.defaultPrevented &&
          !this.speedMenuEl.isOpen &&
          this.jumpOpen
        ) {
          this.jumpOpen = false;
          this.syncJumpDrawer();
        }
      },
      { signal: this.signal },
    );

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
    this.speedMenuEl.rate = snap.playbackRate;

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
    const display = describePlaybackDisplay({
      snap,
      timeline: tl,
      stationView: playerController.getSelectedStationView(),
      selectedStation: playerController.selectedStation,
      fallbackTimezone: playerController.timezone,
    });

    this.livePillEl.classList.toggle('visible', display.isLive);
    this.liveBtn.classList.toggle('is-live', display.isLive);
    this.liveBtn.setAttribute('aria-pressed', String(display.isLive));
    this.liveBtn.title = display.isLive
      ? 'Listening live — click to return to DVR playback'
      : 'Listen to this station live in real time';

    this.speedMenuEl.disabled = display.isLive;
    this.trimToggleBtn.disabled = display.isLive;
    for (const btn of this.skipBtns) {
      btn.disabled = display.isLive;
    }

    this.clockEl.textContent = display.clockText;
    this.clockLocalEl.textContent = display.clockLocal;
    this.clockUtcEl.textContent = display.clockUtc;
    this.clockWrapEl.classList.toggle('has-time', display.hasTime);
    this.showEl.textContent = display.showText;
    this.stageMetaEl.textContent = display.deckMetaText;

    if (this.lastPlaying !== snap.playing) {
      this.lastPlaying = snap.playing;
      this.renderLit(
        html`${snap.playing ? iconPause : iconPlay} ${snap.playing ? 'Pause' : 'Play'}`,
        this.playBtn,
      );
    }

    if (this.lastDotState !== display.dotState) {
      this.lastDotState = display.dotState;
      this.dotEl.className = `state-dot ${display.dotState === 'paused' ? '' : display.dotState}`;
    }

    if (tl) {
      this.timelineEl.setState({ playheadMs: display.isLive ? null : snap.playheadMs });
      this.syncActiveShowPill(display.isLive ? null : snap.playheadMs);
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
