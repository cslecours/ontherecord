import type { StationView, TimelineResponse } from '../api';
import { esc } from '../dom';
import { OtrElement } from '../lib/element';
import { formatClock } from '../lib/format';
import { playerController } from '../player-controller';
import { createSheet, sharedStyles } from '../shared-styles';
import playerViewCSS from './otr-player.css?inline';
import './otr-transcript';

const playerViewSheet = createSheet(playerViewCSS);

export class OtrPlayer extends OtrElement {
  private lastStationsRef: readonly StationView[] | null = null;
  private lastSelectedStation = '';
  private lastTimelineRef: TimelineResponse | null = null;

  private stationBarEl!: HTMLElement;
  private dateSelectEl!: HTMLSelectElement;
  private showsBarEl!: HTMLElement;
  private jumpTimeInput!: HTMLInputElement;

  constructor() {
    super([sharedStyles, playerViewSheet]);
  }

  protected renderShell(): void {
    this.root.innerHTML = `
      <div class="stack">
        <section class="card controls-card">
          <div class="controls-top">
            <div class="station-bar" id="station-bar"></div>
            <div class="date-controls">
              <button type="button" class="btn sm" id="btn-prev-day">← Prev</button>
              <select id="date-select" title="Recorded date"></select>
              <button type="button" class="btn sm" id="btn-next-day">Next →</button>
              <input type="time" id="jump-time" title="Jump to local HH:MM" />
              <button type="button" class="btn sm" id="btn-jump-time">Go</button>
            </div>
          </div>
          <div class="shows-bar" id="shows-bar"></div>
        </section>

        <otr-transcript></otr-transcript>
      </div>
    `;

    this.stationBarEl = this.$('#station-bar');
    this.dateSelectEl = this.$<HTMLSelectElement>('#date-select');
    this.showsBarEl = this.$('#shows-bar');
    this.jumpTimeInput = this.$<HTMLInputElement>('#jump-time');
  }

  protected bindEvents(): void {
    this.stationBarEl.addEventListener('click', (e) => {
      const btn = (e.target as HTMLElement | null)?.closest<HTMLButtonElement>('[data-station]');
      if (!btn) return;
      const id = btn.dataset.station!;
      if (id !== playerController.selectedStation) {
        void playerController.loadTimeline(id, playerController.selectedDate || undefined);
      }
    });

    this.showsBarEl.addEventListener('click', (e) => {
      const btn = (e.target as HTMLElement | null)?.closest<HTMLButtonElement>('[data-show-idx]');
      if (!btn) return;
      const blk = playerController.timeline?.show_blocks[Number(btn.dataset.showIdx)];
      if (blk) {
        playerController.seek(Date.parse(blk.started_at_utc), true, { locate: true });
      }
    });

    this.dateSelectEl.addEventListener('change', () => {
      void playerController.loadTimeline(playerController.selectedStation, this.dateSelectEl.value);
    });
    this.$('#btn-prev-day').addEventListener('click', () => playerController.stepDate(-1));
    this.$('#btn-next-day').addEventListener('click', () => playerController.stepDate(1));
    this.$('#btn-jump-time').addEventListener('click', () => {
      const raw = this.jumpTimeInput.value;
      if (!raw) return;
      const [hh, mm] = raw.split(':').map(Number);
      playerController.jumpToLocalTime(hh, mm);
    });
  }

  protected onConnect(): void {
    playerController.on('state', () => this.syncControls(), this.signal);
    this.syncControls();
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
    }
  }

  private renderStations(): void {
    this.stationBarEl.innerHTML = playerController.stations
      .map(
        (st) =>
          `<button type="button" class="station-pill ${st.ID === playerController.selectedStation ? 'active' : ''}" data-station="${esc(st.ID)}">
            <span class="dot ${st.State?.status === 'recording' ? 'rec' : ''}"></span>
            <span>${esc(st.Name)}</span>
          </button>`,
      )
      .join('');
  }

  private renderDateControls(): void {
    const tl = playerController.timeline;
    if (!tl) return;
    const dates = Array.from(new Set([...tl.available_dates, tl.date]))
      .sort()
      .reverse();
    this.dateSelectEl.innerHTML = dates
      .map((d) => `<option value="${esc(d)}" ${d === tl.date ? 'selected' : ''}>${esc(d)}</option>`)
      .join('');
  }

  private renderShowPills(): void {
    const tl = playerController.timeline;
    if (!tl || tl.show_blocks.length === 0) {
      this.showsBarEl.innerHTML = '';
      return;
    }
    this.showsBarEl.innerHTML = tl.show_blocks
      .map((b, i) => {
        const s = formatClock(Date.parse(b.started_at_utc), tl.timezone, false);
        const e = formatClock(Date.parse(b.ended_at_utc), tl.timezone, false);
        return `<button type="button" class="show-pill" data-show-idx="${i}">${esc(b.show_name)} (${s}–${e})</button>`;
      })
      .join('');
  }
}

customElements.define('otr-player', OtrPlayer);
