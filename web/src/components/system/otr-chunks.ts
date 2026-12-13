import { html, type TemplateResult } from 'lit-html';
import { live } from 'lit-html/directives/live.js';
import { type AudioChunkRow, fetchChunks, fetchStatus, type StationView } from '../../api';
import { navigateTo } from '../../dom';
import { iconPlay } from '../../icons';
import { OtrElement } from '../../lib/element';
import { formatBytes, formatDateTimeShort, formatDuration } from '../../lib/format';
import { isAbortError } from '../../lib/http';
import { queryCache, queryKeys } from '../../lib/query';
import { createSheet, sharedStyles } from '../../shared-styles';
import chunksCSS from './otr-chunks.css?inline';

const chunksSheet = createSheet(chunksCSS);

export class OtrChunks extends OtrElement {
  private stations: StationView[] = [];
  private timezone = 'UTC';
  private chunks: AudioChunkRow[] = [];
  private loading = true;
  private loadError = '';
  private station = '';
  private show = '';
  private date = '';

  constructor() {
    super([sharedStyles, chunksSheet]);
  }

  protected bindEvents(): void {
    const syncField = (target: EventTarget | null) => {
      if (target instanceof HTMLSelectElement && target.name === 'station') {
        this.station = target.value;
      } else if (target instanceof HTMLInputElement && target.name === 'show') {
        this.show = target.value;
      } else if (target instanceof HTMLInputElement && target.name === 'date') {
        this.date = target.value;
      }
    };

    this.root.addEventListener('input', (e) => syncField(e.target));
    this.root.addEventListener('change', (e) => syncField(e.target));

    this.root.addEventListener('submit', (e) => {
      const form = (e.target as HTMLElement | null)?.closest<HTMLFormElement>('#filter-form');
      if (!form) return;
      e.preventDefault();
      this.show = this.show.trim();
      void this.loadChunks();
    });

    this.root.addEventListener('click', (e) => {
      const btn = (e.target as HTMLElement | null)?.closest<HTMLButtonElement>('[data-chunk-idx]');
      if (!btn) return;
      const chunk = this.chunks[Number(btn.dataset.chunkIdx)];
      if (!chunk) return;
      navigateTo(
        this,
        `/listen?station=${encodeURIComponent(chunk.station_id)}&at=${encodeURIComponent(chunk.started_at_utc)}`,
      );
    });
  }

  protected onConnect(): void {
    void this.init();
  }

  private async init(): Promise<void> {
    const signal = this.nextRequestSignal('init');
    try {
      const st = await queryCache.fetch(queryKeys.status, fetchStatus, { signal });
      if (signal.aborted) return;
      this.stations = st.Stations || [];
      this.timezone = st.Timezone || 'UTC';
      this.renderView();
      await this.loadChunks();
    } catch (err) {
      if (signal.aborted || isAbortError(err)) return;
      this.loading = false;
      this.loadError = (err as Error).message;
      this.renderView();
    }
  }

  private async loadChunks(): Promise<void> {
    const signal = this.nextRequestSignal('chunks');
    try {
      const rows = await fetchChunks(
        { station: this.station, show: this.show, date: this.date },
        signal,
      );
      if (signal.aborted) return;
      this.chunks = rows;
      this.loading = false;
      this.loadError = '';
      this.renderView();
    } catch (err) {
      if (signal.aborted || isAbortError(err)) return;
      this.loading = false;
      this.loadError = (err as Error).message;
      this.renderView();
    }
  }

  protected override render(): TemplateResult {
    return html`
      <div class="stack">
        ${
          this.loadError
            ? html`
              <section class="card" role="status" aria-live="polite">
                <p class="err" style="margin:0;">${this.loadError}</p>
              </section>
            `
            : null
        }

        <section class="card">
          <form id="filter-form">
            <label>Station
              <select name="station" id="station-select" .value=${live(this.station)}>
                <option value="">All stations</option>
                ${this.stations.map(
                  (s) =>
                    html`<option value=${s.ID} .selected=${live(s.ID === this.station)}>${s.Name}</option>`,
                )}
              </select>
            </label>
            <label>Show ID
              <input name="show" type="text" placeholder="optional" .value=${live(this.show)} />
            </label>
            <label>Date (<span>${this.timezone}</span>)
              <input name="date" type="date" .value=${live(this.date)} />
            </label>
            <button type="submit" class="btn primary">Filter</button>
          </form>
        </section>

        <section class="card">
          ${
            this.loading
              ? html`<p class="meta">Loading chunks…</p>`
              : this.chunks.length === 0
                ? html`<p class="meta">No chunks match the current filter.</p>`
                : html`<table>
                    <thead>
                      <tr>
                        <th>Started (${this.timezone})</th>
                        <th>Station</th>
                        <th>Show</th>
                        <th>Duration</th>
                        <th>Size</th>
                        <th></th>
                      </tr>
                    </thead>
                    <tbody>
                      ${this.chunks.map(
                        (c, idx) => html`
                          <tr>
                            <td>${formatDateTimeShort(c.started_at_utc, this.timezone)}${c.is_partial ? html`<span class="partial">PARTIAL</span>` : null}</td>
                            <td><strong>${c.station_id}</strong></td>
                            <td>${c.show_name ? c.show_name : html`<span class="meta">—</span>`}</td>
                            <td>${formatDuration(c.duration_sec)}</td>
                            <td class="meta">${formatBytes(c.size_bytes)}</td>
                            <td><button type="button" class="btn sm" data-chunk-idx=${idx}>${iconPlay} Open in Player</button></td>
                          </tr>
                        `,
                      )}
                    </tbody>
                  </table>`
          }
        </section>
      </div>
    `;
  }
}

customElements.define('otr-chunks', OtrChunks);
