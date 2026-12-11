import {
  fetchSearch,
  fetchStatus,
  formatClock,
  formatDateISO,
  type SearchHit,
  type StationView,
} from '../api';
import { esc, navigateTo } from '../dom';
import { iconPlay, iconSearch } from '../icons';
import { createSheet, sharedStyles } from '../shared-styles';

const PAGE_SIZE = 50;

const searchSheet = createSheet(`
  .search-form {
    display: grid;
    grid-template-columns: minmax(220px, 1fr) auto auto auto auto;
    gap: 0.55rem;
    align-items: center;
  }
  @media (max-width: 820px) {
    .search-form { grid-template-columns: 1fr 1fr; }
    .search-form .q-input { grid-column: 1 / -1; }
  }
  .q-input { width: 100%; }
  .summary {
    display: flex;
    justify-content: space-between;
    align-items: center;
    margin-bottom: 0.75rem;
    font-size: 0.84rem;
    color: var(--muted, #8c96ad);
  }
  .hits { display: grid; gap: 0.65rem; }
  .hit {
    background: #0f141e;
    border: 1px solid var(--border, #262f42);
    border-radius: 10px;
    padding: 0.85rem 1rem;
    display: grid;
    gap: 0.45rem;
    transition: border-color 0.12s;
  }
  .hit:hover { border-color: #3b4c6e; }
  .hit-head {
    display: flex;
    flex-wrap: wrap;
    justify-content: space-between;
    align-items: center;
    gap: 0.5rem;
  }
  .hit-meta {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.5rem;
    font-size: 0.82rem;
    color: var(--muted, #8c96ad);
  }
  .hit-time {
    font-variant-numeric: tabular-nums;
    color: #cbd5e1;
    font-weight: 600;
  }
  .hit-show { color: #93c5fd; font-weight: 500; }
  .hit-text {
    font-size: 0.98rem;
    line-height: 1.5;
    color: #f1f5f9;
  }
  .empty {
    text-align: center;
    padding: 2rem 1rem;
    color: var(--muted, #8c96ad);
  }
  .pager { margin-top: 1rem; display: flex; justify-content: center; }
`);

export class OtrSearch extends HTMLElement {
  private root: ShadowRoot;
  private stations: StationView[] = [];
  private stationNames = new Map<string, string>();
  private timezone = 'UTC';
  private hits: SearchHit[] = [];
  private lastQuery = '';
  private offset = 0;
  private hasMore = false;
  private loading = false;
  private initialized = false;

  constructor() {
    super();
    this.root = this.attachShadow({ mode: 'open' });
    this.root.adoptedStyleSheets = [sharedStyles, searchSheet];
  }

  connectedCallback(): void {
    if (!this.initialized) {
      this.renderShell();
      this.initialized = true;
    }
    this.loadURLParams();
    void this.init();
  }

  private loadURLParams(): void {
    const p = new URLSearchParams(window.location.search);
    const q = p.get('q') || '';
    const station = p.get('station') || '';
    const from = p.get('from') || '';
    const to = p.get('to') || '';
    this.root.querySelector<HTMLInputElement>('#q')!.value = q;
    this.root.querySelector<HTMLInputElement>('#from')!.value = from;
    this.root.querySelector<HTMLInputElement>('#to')!.value = to;
    this.root.querySelector<HTMLSelectElement>('#station')!.dataset.pending = station;
  }

  private async init(): Promise<void> {
    try {
      const st = await fetchStatus();
      this.stations = st.Stations || [];
      this.timezone = st.Timezone || 'UTC';
      this.stationNames.clear();
      for (const s of this.stations) this.stationNames.set(s.ID, s.Name);

      const sel = this.root.querySelector<HTMLSelectElement>('#station')!;
      const pending = sel.dataset.pending || '';
      sel.innerHTML =
        `<option value="">All stations</option>` +
        this.stations
          .map((s) => `<option value="${esc(s.ID)}" ${s.ID === pending ? 'selected' : ''}>${esc(s.Name)}</option>`)
          .join('');
    } catch {
      // Station filter remains usable with "All stations" even if /api/status fails briefly.
    }

    const q = this.root.querySelector<HTMLInputElement>('#q')!.value.trim();
    if (q) {
      void this.runSearch(false);
    }
  }

  private syncURL(): void {
    const q = this.root.querySelector<HTMLInputElement>('#q')!.value.trim();
    const station = this.root.querySelector<HTMLSelectElement>('#station')!.value;
    const from = this.root.querySelector<HTMLInputElement>('#from')!.value;
    const to = this.root.querySelector<HTMLInputElement>('#to')!.value;
    const params = new URLSearchParams();
    if (q) params.set('q', q);
    if (station) params.set('station', station);
    if (from) params.set('from', from);
    if (to) params.set('to', to);
    const qs = params.toString();
    window.history.replaceState({}, '', qs ? `/search?${qs}` : '/search');
  }

  private async runSearch(append: boolean): Promise<void> {
    const q = this.root.querySelector<HTMLInputElement>('#q')!.value.trim();
    const station = this.root.querySelector<HTMLSelectElement>('#station')!.value;
    const from = this.root.querySelector<HTMLInputElement>('#from')!.value;
    const to = this.root.querySelector<HTMLInputElement>('#to')!.value;
    const errEl = this.root.querySelector<HTMLDivElement>('#search-error')!;
    errEl.textContent = '';

    if (!q) {
      this.hits = [];
      this.lastQuery = '';
      this.hasMore = false;
      this.syncURL();
      this.renderResults();
      return;
    }

    if (!append) {
      this.offset = 0;
      this.hits = [];
      this.syncURL();
    }

    this.loading = true;
    this.lastQuery = q;
    this.renderResults();

    try {
      const res = await fetchSearch({
        q,
        station: station || undefined,
        from: from || undefined,
        to: to || undefined,
        limit: PAGE_SIZE,
        offset: this.offset,
      });
      this.timezone = res.timezone || this.timezone;
      this.hits = append ? [...this.hits, ...res.hits] : res.hits;
      this.hasMore = res.hits.length === PAGE_SIZE;
      this.offset += res.hits.length;
    } catch (err) {
      errEl.textContent = `Search error: ${(err as Error).message}`;
    } finally {
      this.loading = false;
      this.renderResults();
    }
  }

  private renderResults(): void {
    const summary = this.root.querySelector<HTMLDivElement>('#summary')!;
    const container = this.root.querySelector<HTMLDivElement>('#results')!;
    const pager = this.root.querySelector<HTMLDivElement>('#pager')!;

    if (this.loading && this.hits.length === 0) {
      summary.textContent = `Searching for "${this.lastQuery}"…`;
      container.innerHTML = '';
      pager.innerHTML = '';
      return;
    }

    if (!this.lastQuery) {
      summary.textContent = '';
      container.innerHTML = `
        <div class="empty">
          Search across transcribed broadcasts by person name, topic, or quote.<br>
          <span class="meta">Accent-insensitive full-text + fuzzy name matching (handles slight spelling variations).</span>
        </div>
      `;
      pager.innerHTML = '';
      return;
    }

    summary.textContent = `${this.hits.length}${this.hasMore ? '+' : ''} match${this.hits.length === 1 ? '' : 'es'} for "${this.lastQuery}" (${this.timezone})`;

    if (this.hits.length === 0) {
      container.innerHTML = `<div class="empty">No matching transcript segments found. Try broadening the date range or removing a filter.</div>`;
      pager.innerHTML = '';
      return;
    }

    container.innerHTML = this.hits
      .map((h, idx) => {
        const startMs = Date.parse(h.started_at_utc);
        const dateStr = formatDateISO(startMs, this.timezone);
        const clockStr = formatClock(startMs, this.timezone, true);
        const stName = this.stationNames.get(h.station_id) || h.station_id;
        return `
          <article class="hit">
            <div class="hit-head">
              <div class="hit-meta">
                <span class="badge blue">${esc(stName)}</span>
                ${h.show_name ? `<span class="hit-show">${esc(h.show_name)}</span>` : ''}
                <span class="hit-time">${esc(dateStr)} ${esc(clockStr)}</span>
              </div>
              <button class="btn sm primary" data-play-idx="${idx}">${iconPlay} Play here</button>
            </div>
            <div class="hit-text">${h.headline || esc(h.text)}</div>
          </article>
        `;
      })
      .join('');

    pager.innerHTML = this.hasMore
      ? `<button class="btn" id="btn-more" ${this.loading ? 'disabled' : ''}>${this.loading ? 'Loading…' : 'Load more results'}</button>`
      : '';
  }

  private renderShell(): void {
    this.root.innerHTML = `
      <div class="stack">
        <section class="card">
          <h2>Search Transcripts</h2>
          <form class="search-form" id="search-form">
            <input type="search" id="q" class="q-input" placeholder="Person name, quote, or keyword…" autocomplete="off" />
            <select id="station" title="Filter by station"><option value="">All stations</option></select>
            <input type="date" id="from" title="From date" />
            <input type="date" id="to" title="To date" />
            <button type="submit" class="btn primary">${iconSearch} Search</button>
          </form>
          <div id="search-error" class="err" style="margin-top:0.5rem;"></div>
        </section>

        <section class="card">
          <div id="summary" class="summary"></div>
          <div id="results" class="hits"></div>
          <div id="pager" class="pager"></div>
        </section>
      </div>
    `;

    this.root.querySelector('#search-form')!.addEventListener('submit', (e) => {
      e.preventDefault();
      void this.runSearch(false);
    });

    this.root.addEventListener('click', (e) => {
      const target = e.target as HTMLElement | null;
      if (!target) return;

      const playBtn = target.closest<HTMLButtonElement>('[data-play-idx]');
      if (playBtn) {
        const hit = this.hits[Number(playBtn.dataset.playIdx)];
        if (!hit) return;
        const startMs = Date.parse(hit.started_at_utc);
        const jumpMs = Math.max(0, startMs - 3_000); // 3s lead-in context
        const dateStr = formatDateISO(jumpMs, this.timezone);
        const params = new URLSearchParams({
          station: hit.station_id,
          date: dateStr,
          at: new Date(jumpMs).toISOString(),
        });
        navigateTo(this, `/listen?${params.toString()}`);
        return;
      }

      if (target.closest('#btn-more')) {
        void this.runSearch(true);
      }
    });

    this.renderResults();
  }
}

customElements.define('otr-search', OtrSearch);
