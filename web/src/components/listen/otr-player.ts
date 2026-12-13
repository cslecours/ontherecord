import { html } from 'lit-html';
import { live } from 'lit-html/directives/live.js';
import type { StationView, TimelineResponse } from '../../api';
import { iconChevronDown, iconChevronUp, iconRadio } from '../../icons';
import { OtrElement } from '../../lib/element';
import { formatClock } from '../../lib/format';
import { playerController } from '../../player-controller';
import { createSheet, sharedStyles } from '../../shared-styles';
import playerViewCSS from './otr-player.css?inline';
import './otr-related';
import './otr-transcript';

const playerViewSheet = createSheet(playerViewCSS);

export class OtrPlayer extends OtrElement {
  private lastStationsRef: readonly StationView[] | null = null;
  private lastSelectedStation = '';
  private lastTimelineRef: TimelineResponse | null = null;
  private jumpOpen = false;

  private stationBarEl!: HTMLElement;
  private liveBtn!: HTMLButtonElement;
  private dateSelectEl!: HTMLSelectElement;
  private jumpToggleBtn!: HTMLButtonElement;
  private jumpDrawerEl!: HTMLElement;
  private showsBarEl!: HTMLElement;
  private jumpTimeInput!: HTMLInputElement;

  constructor() {
    super([sharedStyles, playerViewSheet]);
  }

  protected renderShell(): void {
    this.renderLit(html`
      <div class="stack">
        <section class="card controls-card">
          <div class="controls-top">
            <div class="station-bar" id="station-bar"></div>
            <div class="date-controls">
              <button
                type="button"
                class="btn sm live-btn"
                id="btn-live"
                aria-pressed="false"
                title="Listen to this station live in real time"
              ><span class="live-dot" aria-hidden="true"></span>${iconRadio} Live</button>
              <button type="button" class="btn sm" id="btn-prev-day" title="Previous day" aria-label="Previous day">←</button>
              <select id="date-select" title="Recorded date"></select>
              <button type="button" class="btn sm" id="btn-next-day" title="Next day" aria-label="Next day">→</button>
              <button
                type="button"
                class="btn sm"
                id="btn-jump-toggle"
                aria-expanded="false"
                aria-controls="jump-drawer"
                title="Jump to a show or local time"
              ></button>
            </div>
          </div>

          <div class="jump-drawer" id="jump-drawer">
            <div class="jump-time-row">
              <span class="jump-label">Jump to time</span>
              <input type="time" id="jump-time" title="Jump to local HH:MM" />
              <button type="button" class="btn sm primary" id="btn-jump-time">Go</button>
            </div>
            <div class="shows-bar" id="shows-bar"></div>
          </div>
        </section>

        <otr-transcript></otr-transcript>
        <otr-related></otr-related>
      </div>
    `);

    this.stationBarEl = this.$('#station-bar');
    this.liveBtn = this.$<HTMLButtonElement>('#btn-live');
    this.dateSelectEl = this.$<HTMLSelectElement>('#date-select');
    this.jumpToggleBtn = this.$<HTMLButtonElement>('#btn-jump-toggle');
    this.jumpDrawerEl = this.$('#jump-drawer');
    this.showsBarEl = this.$('#shows-bar');
    this.jumpTimeInput = this.$<HTMLInputElement>('#jump-time');
    this.syncJumpDrawer();
  }

  protected bindEvents(): void {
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

    this.liveBtn.addEventListener('click', () => {
      playerController.toggleLive();
    });

    this.showsBarEl.addEventListener('click', (e) => {
      const btn = (e.target as HTMLElement | null)?.closest<HTMLButtonElement>('[data-show-idx]');
      if (!btn) return;
      const blk = playerController.timeline?.show_blocks[Number(btn.dataset.showIdx)];
      if (blk) {
        playerController.seek(Date.parse(blk.started_at_utc), true, { locate: true });
        this.jumpOpen = false;
        this.syncJumpDrawer();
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
    });
    this.$('#btn-jump-time').addEventListener('click', () => {
      const raw = this.jumpTimeInput.value;
      if (!raw) return;
      const [hh, mm] = raw.split(':').map(Number);
      playerController.jumpToLocalTime(hh, mm);
      this.jumpOpen = false;
      this.syncJumpDrawer();
    });
  }

  protected onConnect(): void {
    playerController.on('state', () => this.syncControls(), this.signal);
    playerController.on('playback', () => this.syncLiveBtn(), this.signal);
    this.syncControls();
    this.syncLiveBtn();
    this.syncJumpDrawer();
  }

  private syncLiveBtn(): void {
    const isLive = playerController.mode === 'live';
    this.liveBtn.classList.toggle('is-live', isLive);
    this.liveBtn.setAttribute('aria-pressed', String(isLive));
    this.liveBtn.title = isLive
      ? 'Listening live — click to return to DVR playback'
      : 'Listen to this station live in real time';
  }

  private syncJumpDrawer(): void {
    this.jumpDrawerEl.classList.toggle('open', this.jumpOpen);
    this.jumpToggleBtn.classList.toggle('active', this.jumpOpen);
    this.jumpToggleBtn.setAttribute('aria-expanded', String(this.jumpOpen));
    const count = playerController.timeline?.show_blocks.length || 0;
    const label = count > 0 ? `Shows (${count})` : 'Jump';
    this.renderLit(
      html`${label} ${this.jumpOpen ? iconChevronUp : iconChevronDown}`,
      this.jumpToggleBtn,
    );
  }

  private syncControls(): void {
    if (
      this.lastStationsRef !== playerController.stations ||
      this.lastSelectedStation !== playerController.selectedStation
    ) {
      this.lastStationsRef = playerController.stations;
      this.lastSelectedStation = playerController.selectedStation;
      this.renderStations();
    }

    if (this.lastTimelineRef !== playerController.timeline) {
      this.lastTimelineRef = playerController.timeline;
      this.renderDateControls();
      this.renderShowPills();
      this.syncJumpDrawer();
    }

    this.syncLiveBtn();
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
      this.renderLit(html``, this.showsBarEl);
      return;
    }
    this.renderLit(
      html`${tl.show_blocks.map((b, i) => {
        const s = formatClock(Date.parse(b.started_at_utc), tl.timezone, false);
        const e = formatClock(Date.parse(b.ended_at_utc), tl.timezone, false);
        return html`<button type="button" class="show-pill" data-show-idx=${i}>
          ${b.show_name} (${s}–${e})
        </button>`;
      })}`,
      this.showsBarEl,
    );
  }
}

customElements.define('otr-player', OtrPlayer);
