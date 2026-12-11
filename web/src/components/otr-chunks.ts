import { fetchChunks, fetchStatus, formatBytes, formatDateTimeShort, formatDuration, type AudioChunkRow, type StationView } from '../api';
import { esc, navigateTo } from '../dom';
import { iconPlay } from '../icons';
import { createSheet, sharedStyles } from '../shared-styles';

const chunksSheet = createSheet(`
  form { display: flex; flex-wrap: wrap; gap: 0.75rem; align-items: end; }
  label { display: flex; flex-direction: column; gap: 0.25rem; font-size: 0.78rem; color: var(--muted, #8c96ad); }
  .partial { color: #f59e0b; font-size: 0.72rem; font-weight: 700; margin-left: 0.35rem; }
`);

export class OtrChunks extends HTMLElement {
  private root: ShadowRoot;
  private stations: StationView[] = [];
  private timezone = 'UTC';
  private station = '';
  private show = '';
  private date = '';
  private chunks: AudioChunkRow[] = [];
  private initialized = false;

  constructor() {
    super();
    this.root = this.attachShadow({ mode: 'open' });
    this.root.adoptedStyleSheets = [sharedStyles, chunksSheet];
  }

  connectedCallback(): void {
    if (!this.initialized) {
      this.renderShell();
      this.bindEvents();
      this.initialized = true;
    }
    void this.init();
  }

  private renderShell(): void {
    this.root.innerHTML = `
      <div class="stack">
        <section class="card" id="error-card" style="display:none;">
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
    `;
  }

  private bindEvents(): void {
    this.root.querySelector<HTMLFormElement>('#filter-form')!.addEventListener('submit', (e) => {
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

  private setError(msg: string): void {
    const card = this.root.querySelector<HTMLElement>('#error-card')!;
    const txt = this.root.querySelector<HTMLElement>('#error-text')!;
    if (msg) {
      txt.textContent = msg;
      card.style.display = 'block';
    } else {
      card.style.display = 'none';
    }
  }

  private async init(): Promise<void> {
    try {
      const st = await fetchStatus();
      this.stations = st.Stations || [];
      this.timezone = st.Timezone;
      this.root.querySelector('#tz-label')!.textContent = this.timezone;
      const sel = this.root.querySelector<HTMLSelectElement>('#station-select')!;
      sel.innerHTML =
        `<option value="">All stations</option>` +
        this.stations.map((s) => `<option value="${esc(s.ID)}">${esc(s.Name)}</option>`).join('');
      sel.value = this.station;
      await this.loadChunks();
    } catch (err) {
      this.setError((err as Error).message);
    }
  }

  private async loadChunks(): Promise<void> {
    try {
      this.chunks = await fetchChunks({ station: this.station, show: this.show, date: this.date });
      this.setError('');
      this.renderTable();
    } catch (err) {
      this.setError((err as Error).message);
    }
  }

  private renderTable(): void {
    const body = this.root.querySelector<HTMLElement>('#chunks-body')!;
    body.innerHTML =
      this.chunks.length === 0
        ? '<p class="meta">No chunks match the current filter.</p>'
        : `<table>
            <thead>
              <tr>
                <th>Started (${esc(this.timezone)})</th>
                <th>Station</th>
                <th>Show</th>
                <th>Duration</th>
                <th>Size</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              ${this.chunks
                .map(
                  (c, idx) => `
                <tr>
                  <td>${esc(formatDateTimeShort(c.started_at_utc, this.timezone))}${c.is_partial ? '<span class="partial">PARTIAL</span>' : ''}</td>
                  <td><strong>${esc(c.station_id)}</strong></td>
                  <td>${c.show_name ? esc(c.show_name) : '<span class="meta">—</span>'}</td>
                  <td>${formatDuration(c.duration_sec)}</td>
                  <td class="meta">${formatBytes(c.size_bytes)}</td>
                  <td><button class="btn sm" data-chunk-idx="${idx}">${iconPlay} Open in Player</button></td>
                </tr>
              `,
                )
                .join('')}
            </tbody>
          </table>`;
  }
}

customElements.define('otr-chunks', OtrChunks);
