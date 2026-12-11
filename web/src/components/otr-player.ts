import {
  buildClipURL,
  fetchStatus,
  fetchTimeline,
  formatClock,
  formatDateISO,
  formatDateLong,
  formatDuration,
  type StationView,
  type TimelineResponse,
} from '../api';
import { AudioDvrEngine, type PlaybackSnapshot } from '../audio-engine';
import { esc } from '../dom';
import { iconDownload, iconLink, iconPause, iconPlay, iconScissors } from '../icons';
import { createSheet, sharedStyles } from '../shared-styles';
import './otr-timeline';
import type { OtrTimeline } from './otr-timeline';

const SPEEDS = [1, 1.25, 1.5, 2];

const playerSheet = createSheet(`
  :host { display: block; }
  .station-bar { display: flex; flex-wrap: wrap; gap: 0.5rem; }
  .station-pill {
    display: inline-flex;
    align-items: center;
    gap: 0.45rem;
    background: var(--surface-2, #1b2230);
    border: 1px solid var(--border, #262f42);
    border-radius: 999px;
    padding: 0.42rem 0.85rem;
    cursor: pointer;
    font: inherit;
    font-size: 0.88rem;
    font-weight: 500;
    color: var(--text, #e8ecf5);
  }
  .station-pill.active {
    background: rgba(96, 165, 250, 0.18);
    border-color: #60a5fa;
    color: #fff;
  }
  .dot { width: 8px; height: 8px; border-radius: 999px; background: #475569; }
  .dot.rec { background: #22c55e; box-shadow: 0 0 6px #22c55e; }
  .hero { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 1rem; }
  .clock-time {
    font-size: 2.6rem;
    font-weight: 700;
    letter-spacing: -0.02em;
    font-variant-numeric: tabular-nums;
    line-height: 1.05;
    margin-top: 0.3rem;
  }
  .clock-date { color: var(--muted, #8c96ad); font-size: 0.9rem; margin-top: 0.2rem; }
  .clock-show { font-size: 1rem; font-weight: 600; color: #93c5fd; margin-top: 0.35rem; }
  .date-controls { display: flex; flex-wrap: wrap; gap: 0.5rem; align-items: center; }
  .timeline-header {
    display: flex;
    flex-wrap: wrap;
    justify-content: space-between;
    align-items: center;
    gap: 0.5rem;
    margin-bottom: 0.35rem;
    font-size: 0.82rem;
    color: var(--muted, #8c96ad);
  }
  .transport { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 0.75rem; margin-top: 0.9rem; }
  #btn-play { min-width: 102px; justify-content: center; }
  .shows-bar { display: flex; flex-wrap: wrap; gap: 0.45rem; margin-top: 0.85rem; }
  .show-pill {
    background: #101520;
    border: 1px solid #262f42;
    border-radius: 8px;
    padding: 0.3rem 0.65rem;
    font: inherit;
    font-size: 0.8rem;
    color: #cbd5e1;
    cursor: pointer;
  }
  .show-pill:hover { border-color: #60a5fa; color: #fff; }
  .notice { min-height: 1.2em; font-size: 0.82rem; color: #93c5fd; margin-top: 0.55rem; }
  .trim-panel {
    display: none;
    margin-top: 0.9rem;
    padding: 0.95rem 1rem;
    background: rgba(245, 158, 11, 0.08);
    border: 1px solid rgba(245, 158, 11, 0.45);
    border-radius: 10px;
  }
  .trim-grid { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 0.85rem; }
  .trim-point { display: flex; flex-direction: column; gap: 0.3rem; }
  .trim-label { font-size: 0.74rem; color: #fbbf24; text-transform: uppercase; letter-spacing: 0.06em; font-weight: 700; }
  .trim-val { font-size: 1.25rem; font-weight: 700; font-variant-numeric: tabular-nums; }
`);

export class OtrPlayer extends HTMLElement {
  private root: ShadowRoot;
  private engine = new AudioDvrEngine();

  private stations: StationView[] = [];
  private timeline: TimelineResponse | null = null;
  private selectedStation = '';
  private selectedDate = '';
  private initialAtMs: number | null = null;
  private zoomed = true;

  private trimEnabled = false;
  private trimStartMs: number | null = null;
  private trimEndMs: number | null = null;

  private keyHandler = (e: KeyboardEvent) => this.onKeyDown(e);
  private engineHandler = (e: Event) => this.onEngineChange((e as CustomEvent<PlaybackSnapshot>).detail);

  constructor() {
    super();
    this.root = this.attachShadow({ mode: 'open' });
    this.root.adoptedStyleSheets = [sharedStyles, playerSheet];
  }

  connectedCallback(): void {
    this.parseURLParams();
    this.renderShell();
    this.engine.addEventListener('change', this.engineHandler);
    this.engine.startTicker();
    window.addEventListener('keydown', this.keyHandler);
    void this.init();
  }

  disconnectedCallback(): void {
    window.removeEventListener('keydown', this.keyHandler);
    this.engine.removeEventListener('change', this.engineHandler);
    this.engine.destroy();
  }

  private parseURLParams(): void {
    const q = new URLSearchParams(window.location.search);
    this.selectedStation = q.get('station') || '';
    this.selectedDate = q.get('date') || '';
    const atRaw = q.get('at');
    if (atRaw) {
      const parsed = Date.parse(atRaw);
      if (!Number.isNaN(parsed)) this.initialAtMs = parsed;
    }
  }

  private async init(): Promise<void> {
    try {
      const st = await fetchStatus();
      this.stations = st.Stations || [];
      if (!this.selectedStation && this.stations.length > 0) {
        this.selectedStation = this.stations[0].ID;
      }
      if (this.initialAtMs != null && !this.selectedDate) {
        this.selectedDate = formatDateISO(this.initialAtMs, st.Timezone);
      }
      this.renderStations();
      await this.loadTimeline(this.selectedStation, this.selectedDate);
    } catch (err) {
      this.engine.setNotice(`Failed to load stations: ${(err as Error).message}`);
    }
  }

  private async loadTimeline(station: string, date?: string): Promise<void> {
    if (!station) return;
    this.engine.loadChunks([], 'UTC');
    this.engine.setNotice('Loading timeline…');

    try {
      const tl = await fetchTimeline(station, date);
      if (tl.chunks.length === 0 && !date && tl.available_dates.length > 0) {
        const latest = tl.available_dates[0];
        if (latest !== tl.date) return this.loadTimeline(station, latest);
      }

      this.timeline = tl;
      this.selectedStation = tl.station.id;
      this.selectedDate = tl.date;
      this.trimEnabled = false;
      this.renderStations();
      this.renderDateControls();
      this.renderShowPills();
      this.renderTrimPanel();

      this.engine.loadChunks(tl.chunks, tl.timezone);

      if (tl.chunks.length > 0) {
        let targetMs: number;
        if (this.initialAtMs != null) {
          targetMs = this.initialAtMs;
          this.initialAtMs = null;
        } else {
          const lastEnd = Date.parse(tl.chunks[tl.chunks.length - 1].ended_at_utc);
          const firstStart = Date.parse(tl.chunks[0].started_at_utc);
          targetMs = Math.max(firstStart, lastEnd - 5 * 60_000);
        }
        this.engine.seek(targetMs, false);
      } else {
        this.engine.setNotice('No recordings available for this station on this date.');
      }
    } catch (err) {
      this.engine.setNotice(`Error loading timeline: ${(err as Error).message}`);
    }
  }

  private onEngineChange(snap: PlaybackSnapshot): void {
    const clockEl = this.root.querySelector('.clock-time');
    const dateEl = this.root.querySelector('.clock-date');
    const showEl = this.root.querySelector('.clock-show');
    const stateEl = this.root.querySelector('.play-state');
    const playBtn = this.root.querySelector<HTMLButtonElement>('#btn-play');
    const noticeEl = this.root.querySelector('.notice');

    if (clockEl && dateEl && showEl) {
      if (this.timeline && snap.playheadMs != null) {
        clockEl.textContent = formatClock(snap.playheadMs, this.timeline.timezone, true);
        dateEl.textContent = formatDateLong(snap.playheadMs, this.timeline.timezone);
        const showName = snap.currentChunk?.show_name || 'Recorded Broadcast';
        showEl.textContent = `${this.timeline.station.name} · ${showName}`;
      } else {
        clockEl.textContent = '--:--:--';
        dateEl.textContent = this.timeline ? `${this.timeline.date} · ${this.timeline.timezone}` : '';
        showEl.textContent = '';
      }
    }

    if (playBtn) {
      playBtn.innerHTML = snap.playing ? `${iconPause} Pause` : `${iconPlay} Play`;
    }
    if (stateEl) {
      if (snap.previewing) {
        stateEl.textContent = 'PREVIEWING CLIP';
        stateEl.className = 'badge amber play-state';
      } else if (snap.playing) {
        stateEl.textContent = 'PLAYING';
        stateEl.className = 'badge green play-state';
      } else {
        stateEl.textContent = 'PAUSED';
        stateEl.className = 'badge muted play-state';
      }
    }
    if (noticeEl) noticeEl.textContent = snap.notice;

    this.syncTimeline(snap.playheadMs);
  }

  private syncTimeline(playheadMs: number | null): void {
    const tlEl = this.root.querySelector<OtrTimeline>('otr-timeline');
    if (!tlEl || !this.timeline) return;
    tlEl.setState({
      timezone: this.timeline.timezone,
      dayStartMs: Date.parse(this.timeline.day_start_utc),
      dayEndMs: Date.parse(this.timeline.day_end_utc),
      chunks: this.timeline.chunks,
      showBlocks: this.timeline.show_blocks,
      playheadMs,
      zoomed: this.zoomed,
      trimEnabled: this.trimEnabled,
      trimStartMs: this.trimStartMs,
      trimEndMs: this.trimEndMs,
    });
  }

  private toggleTrimMode(): void {
    if (!this.timeline || this.timeline.chunks.length === 0) return;
    this.trimEnabled = !this.trimEnabled;
    if (this.trimEnabled) {
      const firstMs = Date.parse(this.timeline.chunks[0].started_at_utc);
      const lastMs = Date.parse(this.timeline.chunks[this.timeline.chunks.length - 1].ended_at_utc);
      const center = this.engine.getSnapshot().playheadMs ?? firstMs;
      this.trimStartMs = Math.max(firstMs, center - 30_000);
      this.trimEndMs = Math.min(lastMs, this.trimStartMs + 120_000);
      if (this.trimEndMs - this.trimStartMs < 5_000) {
        this.trimStartMs = firstMs;
        this.trimEndMs = Math.min(lastMs, firstMs + 60_000);
      }
    }
    this.renderTrimPanel();
    this.syncTimeline(this.engine.getSnapshot().playheadMs);
  }

  private nudgeTrim(which: 'start' | 'end', deltaSec: number): void {
    if (this.trimStartMs == null || this.trimEndMs == null || !this.timeline) return;
    const minMs = Date.parse(this.timeline.day_start_utc);
    const maxMs = Date.parse(this.timeline.day_end_utc);
    const maxSpan = 60 * 60_000;

    if (which === 'start') {
      let s = Math.max(minMs, Math.min(this.trimStartMs + deltaSec * 1000, this.trimEndMs - 5_000));
      if (this.trimEndMs - s > maxSpan) s = this.trimEndMs - maxSpan;
      this.trimStartMs = s;
    } else {
      let e = Math.min(maxMs, Math.max(this.trimEndMs + deltaSec * 1000, this.trimStartMs + 5_000));
      if (e - this.trimStartMs > maxSpan) e = this.trimStartMs + maxSpan;
      this.trimEndMs = e;
    }
    this.renderTrimPanel();
    this.syncTimeline(this.engine.getSnapshot().playheadMs);
  }

  private downloadClip(format: 'ogg' | 'mp3'): void {
    if (!this.timeline || this.trimStartMs == null || this.trimEndMs == null) return;
    const url = buildClipURL(this.timeline.station.id, this.trimStartMs, this.trimEndMs, format);
    const a = document.createElement('a');
    a.href = url;
    a.download = '';
    document.body.appendChild(a);
    a.click();
    a.remove();
    this.engine.setNotice(`Exporting ${format.toUpperCase()} clip…`);
  }

  private copyDeepLink(): void {
    const playheadMs = this.engine.getSnapshot().playheadMs;
    if (!this.timeline || playheadMs == null) return;
    const url = new URL('/listen', window.location.origin);
    url.searchParams.set('station', this.timeline.station.id);
    url.searchParams.set('at', new Date(playheadMs).toISOString());
    void navigator.clipboard.writeText(url.toString()).then(() => {
      this.engine.setNotice(`Copied link at ${formatClock(playheadMs, this.timeline!.timezone)}`);
    });
  }

  private onKeyDown(e: KeyboardEvent): void {
    const tag = (e.target as HTMLElement | null)?.tagName;
    if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;
    if (e.code === 'Space') {
      e.preventDefault();
      this.engine.togglePlay();
    } else if (e.code === 'ArrowLeft') {
      e.preventDefault();
      this.engine.skipBy(e.shiftKey ? -60 : -10);
    } else if (e.code === 'ArrowRight') {
      e.preventDefault();
      this.engine.skipBy(e.shiftKey ? 60 : 10);
    }
  }

  private stepDate(deltaDays: number): void {
    if (!this.timeline) return;
    const [y, m, d] = this.timeline.date.split('-').map(Number);
    const next = new Date(Date.UTC(y, m - 1, d + deltaDays)).toISOString().slice(0, 10);
    void this.loadTimeline(this.selectedStation, next);
  }

  private renderStations(): void {
    const el = this.root.querySelector('.station-bar');
    if (!el) return;
    el.innerHTML = this.stations
      .map(
        (st) =>
          `<button class="station-pill ${st.ID === this.selectedStation ? 'active' : ''}" data-station="${esc(st.ID)}">
            <span class="dot ${st.State?.status === 'recording' ? 'rec' : ''}"></span>
            <span>${esc(st.Name)}</span>
          </button>`,
      )
      .join('');
    el.querySelectorAll<HTMLButtonElement>('[data-station]').forEach((b) => {
      b.addEventListener('click', () => {
        const id = b.dataset.station!;
        if (id !== this.selectedStation) void this.loadTimeline(id, this.selectedDate);
      });
    });
  }

  private renderDateControls(): void {
    const select = this.root.querySelector<HTMLSelectElement>('#date-select');
    if (!select || !this.timeline) return;
    const dates = Array.from(new Set([...this.timeline.available_dates, this.timeline.date])).sort().reverse();
    select.innerHTML = dates
      .map((d) => `<option value="${esc(d)}" ${d === this.timeline!.date ? 'selected' : ''}>${esc(d)}</option>`)
      .join('');
  }

  private renderShowPills(): void {
    const el = this.root.querySelector('.shows-bar');
    if (!el || !this.timeline) return;
    el.innerHTML = this.timeline.show_blocks
      .map((b, i) => {
        const s = formatClock(Date.parse(b.started_at_utc), this.timeline!.timezone, false);
        const e = formatClock(Date.parse(b.ended_at_utc), this.timeline!.timezone, false);
        return `<button class="show-pill" data-show-idx="${i}">${esc(b.show_name)} (${s}–${e})</button>`;
      })
      .join('');
    el.querySelectorAll<HTMLButtonElement>('[data-show-idx]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const blk = this.timeline?.show_blocks[Number(btn.dataset.showIdx)];
        if (blk) this.engine.seek(Date.parse(blk.started_at_utc), true);
      });
    });
  }

  private renderTrimPanel(): void {
    const panel = this.root.querySelector<HTMLDivElement>('.trim-panel');
    const toggle = this.root.querySelector<HTMLButtonElement>('#btn-trim-toggle');
    if (toggle) {
      toggle.classList.toggle('active', this.trimEnabled);
      toggle.innerHTML = this.trimEnabled ? '✕ Close Trimmer' : `${iconScissors} Trim & Export Clip`;
    }
    if (!panel) return;
    if (!this.trimEnabled || !this.timeline || this.trimStartMs == null || this.trimEndMs == null) {
      panel.style.display = 'none';
      return;
    }
    panel.style.display = 'block';
    const tz = this.timeline.timezone;
    panel.querySelector('#trim-start-val')!.textContent = formatClock(this.trimStartMs, tz, true);
    panel.querySelector('#trim-end-val')!.textContent = formatClock(this.trimEndMs, tz, true);
    panel.querySelector('#trim-dur-val')!.textContent = formatDuration((this.trimEndMs - this.trimStartMs) / 1000);
  }

  private renderShell(): void {
    this.root.innerHTML = `
      <div class="stack">
        <div class="card"><div class="station-bar"></div></div>

        <div class="card">
          <div class="hero">
            <div>
              <span class="badge muted play-state">PAUSED</span>
              <div class="clock-time">--:--:--</div>
              <div class="clock-date"></div>
              <div class="clock-show"></div>
            </div>
            <div class="date-controls">
              <button class="btn sm" id="btn-prev-day">← Prev</button>
              <select id="date-select" title="Recorded date"></select>
              <button class="btn sm" id="btn-next-day">Next →</button>
              <input type="time" id="jump-time" title="Jump to local HH:MM" />
              <button class="btn sm" id="btn-jump-time">Go</button>
            </div>
          </div>

          <div style="margin-top: 1rem;">
            <div class="timeline-header">
              <span>Click or drag timeline to seek · Space = Play/Pause · ←/→ = ±10s</span>
              <div class="group">
                <button class="btn sm" id="btn-zoom">View: Zoomed</button>
                <button class="btn sm" id="btn-copy-link">${iconLink} Copy Link</button>
                <button class="btn sm amber" id="btn-trim-toggle">${iconScissors} Trim & Export Clip</button>
              </div>
            </div>
            <otr-timeline></otr-timeline>
          </div>

          <div class="transport">
            <div class="group">
              <button class="btn sm" data-skip="-300">-5m</button>
              <button class="btn sm" data-skip="-30">-30s</button>
              <button class="btn sm" data-skip="-10">-10s</button>
              <button class="btn primary" id="btn-play">${iconPlay} Play</button>
              <button class="btn sm" data-skip="10">+10s</button>
              <button class="btn sm" data-skip="30">+30s</button>
              <button class="btn sm" data-skip="300">+5m</button>
            </div>
            <div class="group">
              ${SPEEDS.map((s) => `<button class="btn sm ${s === 1 ? 'active' : ''}" data-speed="${s}">${s}×</button>`).join('')}
            </div>
          </div>

          <div class="shows-bar"></div>

          <div class="trim-panel">
            <div class="trim-grid">
              <div class="trim-point">
                <span class="trim-label">Clip Start</span>
                <span class="trim-val" id="trim-start-val">--:--:--</span>
                <div class="group">
                  <button class="btn sm" data-trim="start:-10">-10s</button>
                  <button class="btn sm" data-trim="start:-1">-1s</button>
                  <button class="btn sm" data-trim="start:1">+1s</button>
                  <button class="btn sm" data-trim="start:10">+10s</button>
                  <button class="btn sm" id="btn-mark-in">Set to Playhead</button>
                </div>
              </div>

              <div class="trim-point">
                <span class="trim-label">Clip End</span>
                <span class="trim-val" id="trim-end-val">--:--:--</span>
                <div class="group">
                  <button class="btn sm" data-trim="end:-10">-10s</button>
                  <button class="btn sm" data-trim="end:-1">-1s</button>
                  <button class="btn sm" data-trim="end:1">+1s</button>
                  <button class="btn sm" data-trim="end:10">+10s</button>
                  <button class="btn sm" id="btn-mark-out">Set to Playhead</button>
                </div>
              </div>

              <div class="trim-point">
                <span class="trim-label">Duration (max 60m)</span>
                <span class="trim-val" id="trim-dur-val">00:00</span>
                <div class="group">
                  <button class="btn sm" id="btn-preview-clip">${iconPlay} Preview</button>
                  <button class="btn sm primary" id="btn-dl-ogg">${iconDownload} .ogg</button>
                  <button class="btn sm amber" id="btn-dl-mp3">${iconDownload} .mp3</button>
                </div>
              </div>
            </div>
          </div>

          <div class="notice"></div>
        </div>
      </div>
    `;

    const tl = this.root.querySelector<OtrTimeline>('otr-timeline')!;
    tl.addEventListener('seek', (e: Event) => {
      const ms = (e as CustomEvent<{ ms: number }>).detail.ms;
      this.engine.seek(ms, this.engine.getSnapshot().playing);
    });
    tl.addEventListener('trim-change', (e: Event) => {
      const { startMs, endMs } = (e as CustomEvent<{ startMs: number; endMs: number }>).detail;
      this.trimStartMs = startMs;
      this.trimEndMs = endMs;
      this.renderTrimPanel();
    });

    this.root.querySelector('#btn-play')!.addEventListener('click', () => this.engine.togglePlay());
    this.root.querySelectorAll<HTMLButtonElement>('[data-skip]').forEach((b) => {
      b.addEventListener('click', () => this.engine.skipBy(Number(b.dataset.skip)));
    });
    this.root.querySelectorAll<HTMLButtonElement>('[data-speed]').forEach((b) => {
      b.addEventListener('click', () => {
        this.engine.setPlaybackRate(Number(b.dataset.speed));
        this.root.querySelectorAll('[data-speed]').forEach((x) => x.classList.remove('active'));
        b.classList.add('active');
      });
    });

    this.root.querySelector('#date-select')!.addEventListener('change', (e) => {
      void this.loadTimeline(this.selectedStation, (e.target as HTMLSelectElement).value);
    });
    this.root.querySelector('#btn-prev-day')!.addEventListener('click', () => this.stepDate(-1));
    this.root.querySelector('#btn-next-day')!.addEventListener('click', () => this.stepDate(1));
    this.root.querySelector('#btn-jump-time')!.addEventListener('click', () => {
      const raw = this.root.querySelector<HTMLInputElement>('#jump-time')!.value;
      if (!raw || !this.timeline) return;
      const [hh, mm] = raw.split(':').map(Number);
      if (Number.isNaN(hh) || Number.isNaN(mm)) return;
      this.engine.seek(Date.parse(this.timeline.day_start_utc) + (hh * 60 + mm) * 60_000, true);
    });
    this.root.querySelector('#btn-zoom')!.addEventListener('click', (e) => {
      this.zoomed = !this.zoomed;
      (e.target as HTMLButtonElement).textContent = this.zoomed ? 'View: Zoomed' : 'View: Full 24h';
      this.syncTimeline(this.engine.getSnapshot().playheadMs);
    });
    this.root.querySelector('#btn-copy-link')!.addEventListener('click', () => this.copyDeepLink());
    this.root.querySelector('#btn-trim-toggle')!.addEventListener('click', () => this.toggleTrimMode());

    this.root.querySelectorAll<HTMLButtonElement>('[data-trim]').forEach((b) => {
      b.addEventListener('click', () => {
        const [which, delta] = b.dataset.trim!.split(':');
        this.nudgeTrim(which as 'start' | 'end', Number(delta));
      });
    });
    this.root.querySelector('#btn-mark-in')!.addEventListener('click', () => {
      const p = this.engine.getSnapshot().playheadMs;
      if (p != null && this.trimEndMs != null) {
        this.trimStartMs = Math.min(p, this.trimEndMs - 5_000);
        this.renderTrimPanel();
        this.syncTimeline(p);
      }
    });
    this.root.querySelector('#btn-mark-out')!.addEventListener('click', () => {
      const p = this.engine.getSnapshot().playheadMs;
      if (p != null && this.trimStartMs != null) {
        this.trimEndMs = Math.max(p, this.trimStartMs + 5_000);
        this.renderTrimPanel();
        this.syncTimeline(p);
      }
    });
    this.root.querySelector('#btn-preview-clip')!.addEventListener('click', () => {
      if (this.trimStartMs != null && this.trimEndMs != null) {
        this.engine.previewRange(this.trimStartMs, this.trimEndMs);
      }
    });
    this.root.querySelector('#btn-dl-ogg')!.addEventListener('click', () => this.downloadClip('ogg'));
    this.root.querySelector('#btn-dl-mp3')!.addEventListener('click', () => this.downloadClip('mp3'));
  }
}

customElements.define('otr-player', OtrPlayer);
