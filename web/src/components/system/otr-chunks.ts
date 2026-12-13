import { html } from 'lit-html';
import { unsafeHTML } from 'lit-html/directives/unsafe-html.js';
import { type AudioChunkRow, fetchChunks, fetchStatus, type StationView } from '../../api';
import { navigateTo } from '../../dom';
import { iconPlay } from '../../icons';
import { OtrElement } from '../../lib/element';
import { formatBytes, formatDateTimeShort, formatDuration } from '../../lib/format';
import { isAbortError } from '../../lib/http';
import { createSheet, sharedStyles } from '../../shared-styles';
import chunksCSS from './otr-chunks.css?inline';

const chunksSheet = createSheet(chunksCSS);

export class OtrChunks extends OtrElement {
  private stations: StationView[] = [];
  private timezone = 'UTC';
  private station = '';
  private show = '';
  private date = '';
  private chunks: AudioChunkRow[] = [];

  constructor() {
    super([sharedStyles, chunksSheet]);
  }

  protected renderShell(): void {
    this.renderLit(html`
      <div class="stack">
        <section class="card" id="error-card" style="display:none;" role="status" aria-live="polite">
          <p class="err" id="error-text" style="margin:0;"></p>
        </section>

        <section class="card">
          <form id="filter-form">
            <label>Station
              <select name="station" id="station-select">
                <option value="">All stations</option>
              </select>
            </label>
            <label>Show ID
              <input name="show" type="text" placeholder="optional" />
            </label>
            <label>Date (<span id="tz-label">UTC</span>)
              <input name="date" type="date" />
            </label>
            <button type="submit" class="btn primary">Filter</button>
          </form>
        </section>

        <section class="card" id="chunks-body">
          <p class="meta">Loading chunks…</p>
        </section>
      </div>
    `);
  }

  protected bindEvents(): void {
    this.$<HTMLFormElement>('#filter-form').addEventListener('submit', (e) => {
      e.preventDefault();
      const fd = new FormData(e.currentTarget as HTMLFormElement);
      this.station = String(fd.get('station') || '');
      this.show = String(fd.get('show') || '').trim();
      this.date = String(fd.get('date') || '');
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

  private setError(msg: string): void {
    const card = this.$('#error-card');
    const txt = this.$('#error-text');
    if (msg) {
      txt.textContent = msg;
      card.style.display = 'block';
    } else {
      card.style.display = 'none';
    }
  }

  private async init(): Promise<void> {
    const signal = this.nextRequestSignal('init');
    try {
      const st = await fetchStatus(signal);
      if (signal.aborted) return;
      this.stations = st.Stations || [];
      this.timezone = st.Timezone;
      this.$('#tz-label').textContent = this.timezone;
      const sel = this.$<HTMLSelectElement>('#station-select');
      this.renderLit(
        html`
          <option value="">All stations</option>
          ${this.stations.map((s) => html`<option value=${s.ID}>${s.Name}</option>`)}
        `,
        sel,
      );
      sel.value = this.station;
      await this.loadChunks();
    } catch (err) {
      if (signal.aborted || isAbortError(err)) return;
      this.setError((err as Error).message);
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
      this.setError('');
      this.renderTable();
    } catch (err) {
      if (signal.aborted || isAbortError(err)) return;
      this.setError((err as Error).message);
    }
  }

  private renderTable(): void {
    const body = this.$('#chunks-body');
    this.renderLit(
      this.chunks.length === 0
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
                  <td><button type="button" class="btn sm" data-chunk-idx=${idx}>${unsafeHTML(iconPlay)} Open in Player</button></td>
                </tr>
              `,
              )}
            </tbody>
          </table>`,
      body,
    );
  }
}

customElements.define('otr-chunks', OtrChunks);
