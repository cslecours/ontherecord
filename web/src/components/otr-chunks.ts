import { fetchChunks, fetchStatus, formatBytes, formatDateTimeShort, formatDuration, type AudioChunkRow, type StationView } from '../api';
import { esc, navigateTo } from '../dom';
import { iconPlay } from '../icons';
import { createSheet, sharedStyles } from '../shared-styles';

const chunksSheet = createSheet(`
  :host { display: block; }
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

  constructor() {
    super();
    this.root = this.attachShadow({ mode: 'open' });
    this.root.adoptedStyleSheets = [sharedStyles, chunksSheet];
  }

  connectedCallback(): void {
    void this.init();
  }

  private async init(): Promise<void> {
    try {
      const st = await fetchStatus();
      this.stations = st.Stations || [];
      this.timezone = st.Timezone;
      await this.loadChunks();
    } catch (err) {
      this.root.innerHTML = `<p class="err">${esc((err as Error).message)}</p>`;
    }
  }

  private async loadChunks(): Promise<void> {
    this.chunks = await fetchChunks({ station: this.station, show: this.show, date: this.date });
    this.render();
  }

  private render(): void {
    this.root.innerHTML = `
      <div class="stack">
        <section class="card">
          <form id="filter-form">
            <label>Station
              <select name="station">
                <option value="">All stations</option>
                ${this.stations.map((s) => `<option value="${esc(s.ID)}" ${s.ID === this.station ? 'selected' : ''}>${esc(s.Name)}</option>`).join('')}
              </select>
            </label>
            <label>Show ID
              <input name="show" type="text" value="${esc(this.show)}" placeholder="optional" />
            </label>
            <label>Date (${esc(this.timezone)})
              <input name="date" type="date" value="${esc(this.date)}" />
            </label>
            <button type="submit" class="btn primary">Filter</button>
          </form>
        </section>

        <section class="card">
          ${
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
                        (c) => `
                      <tr>
                        <td>${esc(formatDateTimeShort(c.started_at_utc, this.timezone))}${c.is_partial ? '<span class="partial">PARTIAL</span>' : ''}</td>
                        <td><strong>${esc(c.station_id)}</strong></td>
                        <td>${c.show_name ? esc(c.show_name) : '<span class="meta">—</span>'}</td>
                        <td>${formatDuration(c.duration_sec)}</td>
                        <td class="meta">${formatBytes(c.size_bytes)}</td>
                        <td><button class="btn sm" data-open="${esc(c.station_id)}|${esc(c.started_at_utc)}">${iconPlay} Open in Player</button></td>
                      </tr>
                    `,
                      )
                      .join('')}
                  </tbody>
                </table>`
          }
        </section>
      </div>
    `;

    this.root.querySelector<HTMLFormElement>('#filter-form')?.addEventListener('submit', (e) => {
      e.preventDefault();
      const fd = new FormData(e.target as HTMLFormElement);
      this.station = String(fd.get('station') || '');
      this.show = String(fd.get('show') || '').trim();
      this.date = String(fd.get('date') || '');
      void this.loadChunks();
    });

    this.root.querySelectorAll<HTMLButtonElement>('[data-open]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const [st, at] = btn.dataset.open!.split('|');
        navigateTo(this, `/listen?station=${encodeURIComponent(st)}&at=${encodeURIComponent(at)}`);
      });
    });
  }
}

customElements.define('otr-chunks', OtrChunks);
