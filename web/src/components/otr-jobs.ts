import {
  fetchJobs,
  formatClock,
  formatDateISO,
  formatDateTimeShort,
  formatDuration,
  formatHumanDuration,
  retryFailedJobs,
  retryJob,
  type JobsResponse,
} from '../api';
import { esc, navigateTo } from '../dom';
import { iconPlay, iconRefresh } from '../icons';
import { createSheet, sharedStyles } from '../shared-styles';

const jobsSheet = createSheet(`
  .active-list { display: grid; gap: 0.75rem; }
  .active-card {
    background: rgba(245, 158, 11, 0.08);
    border: 1px solid rgba(245, 158, 11, 0.42);
    border-radius: 10px;
    padding: 0.85rem 1rem;
    display: grid;
    gap: 0.5rem;
  }
  .active-top {
    display: flex;
    flex-wrap: wrap;
    justify-content: space-between;
    align-items: center;
    gap: 0.5rem;
  }
  .active-title { font-weight: 700; color: #f8fafc; font-size: 0.95rem; }
  .active-sub { font-size: 0.82rem; color: var(--muted, #8c96ad); font-variant-numeric: tabular-nums; }

  .mini-bar { width: 110px; height: 7px; background: #1f2737; border-radius: 999px; overflow: hidden; display: inline-block; vertical-align: middle; margin-right: 0.45rem; }
  .tabs { display: flex; flex-wrap: wrap; gap: 0.4rem; align-items: center; }
  .tab {
    background: #101520;
    border: 1px solid var(--border, #262f42);
    color: var(--muted, #8c96ad);
    border-radius: 8px;
    padding: 0.34rem 0.68rem;
    font: inherit;
    font-size: 0.8rem;
    font-weight: 600;
    cursor: pointer;
  }
  .tab:hover { color: #e8ecf5; border-color: #3b4c6e; }
  .tab.active { background: rgba(96, 165, 250, 0.18); border-color: #60a5fa; color: #fff; }
  .clickable { cursor: pointer; }
  .clickable:hover td { background: rgba(96, 165, 250, 0.06); }
  .mono { font-variant-numeric: tabular-nums; }
  .toast { font-size: 0.82rem; min-height: 1.2em; }
`);

export class OtrJobs extends HTMLElement {
  private root: ShadowRoot;
  private timer: number | null = null;
  private autoRefresh = true;
  private statusFilter = 'all';
  private stationFilter = '';
  private data: JobsResponse | null = null;
  private feedback = '';
  private feedbackErr = false;
  private loadError = '';
  private initialized = false;
  private stationOptionsKey = '';

  constructor() {
    super();
    this.root = this.attachShadow({ mode: 'open' });
    this.root.adoptedStyleSheets = [sharedStyles, jobsSheet];
  }

  connectedCallback(): void {
    if (!this.initialized) {
      this.renderShell();
      this.bindEvents();
      this.initialized = true;
    }
    void this.refresh();
    this.startTimer();
  }

  disconnectedCallback(): void {
    this.stopTimer();
  }

  private startTimer(): void {
    this.stopTimer();
    if (this.autoRefresh) {
      this.timer = window.setInterval(() => void this.refresh(), 5_000);
    }
  }

  private stopTimer(): void {
    if (this.timer != null) {
      window.clearInterval(this.timer);
      this.timer = null;
    }
  }

  private async refresh(): Promise<void> {
    try {
      this.data = await fetchJobs({
        status: this.statusFilter === 'all' ? '' : this.statusFilter,
        station: this.stationFilter || undefined,
        limit: 60,
      });
      this.loadError = '';
      this.render();
    } catch (err) {
      this.loadError = `Failed to load transcription jobs: ${(err as Error).message}`;
      this.renderError();
    }
  }

  private statusBadge(status: string): string {
    switch (status) {
      case 'done':
        return 'green';
      case 'processing':
        return 'amber';
      case 'failed':
        return 'red';
      default:
        return 'muted';
    }
  }

  private renderShell(): void {
    this.root.innerHTML = `
      <div class="stack">
        <section class="card" id="error-card" style="display:none;">
          <p class="err" id="error-text" style="margin:0;"></p>
        </section>

        <section class="card" id="pipeline-card" style="display:none;">
          <div class="head-row">
            <h2 id="pipeline-title">Transcription Pipeline</h2>
            <div class="group">
              <button class="btn sm amber" id="btn-retry-all" style="display:none;"></button>
              <button class="btn sm active" id="btn-auto">Auto-refresh (5s): On</button>
              <button class="btn sm" id="btn-refresh">${iconRefresh} Refresh</button>
            </div>
          </div>

          <div class="stats-grid">
            <div>
              <div class="val green"><span id="stat-done">0</span> <span class="meta" id="stat-total">/ 0</span></div>
              <div class="lbl" id="stat-done-lbl">Chunks done</div>
            </div>
            <div>
              <div class="val blue" id="stat-speed">—</div>
              <div class="lbl" id="stat-speed-lbl">Avg speed</div>
            </div>
            <div>
              <div class="val" id="stat-pending">0s</div>
              <div class="lbl" id="stat-pending-lbl">Pending audio</div>
            </div>
            <div>
              <div class="val" id="stat-eta">—</div>
              <div class="lbl">Est. time to clear backlog</div>
            </div>
            <div>
              <div class="val" id="stat-segments">0</div>
              <div class="lbl">Searchable segments</div>
            </div>
            <div>
              <div class="val" id="stat-failed">0</div>
              <div class="lbl">Failed chunks</div>
            </div>
          </div>

          <div class="bar"><div class="fill green" id="pipeline-fill" style="width:0%"></div></div>
          <div id="toast" class="toast" style="margin-top:0.55rem;display:none;"></div>
        </section>

        <section class="card" id="active-card" style="display:none;">
          <h2>Processing Now (<span id="active-count">0</span>)</h2>
          <div id="active-body"></div>
        </section>

        <section class="card" id="stations-card" style="display:none;">
          <h2>Progress by Station</h2>
          <table>
            <thead>
              <tr>
                <th>Station</th>
                <th>Progress</th>
                <th>Done</th>
                <th>Active</th>
                <th>Pending</th>
                <th>Failed</th>
                <th>Pending Audio</th>
                <th>Segments</th>
              </tr>
            </thead>
            <tbody id="station-tbody"></tbody>
          </table>
        </section>

        <section class="card" id="jobs-card" style="display:none;">
          <div class="head-row">
            <h2>Jobs (<span id="jobs-count">0</span>)</h2>
            <div class="group">
              <div class="tabs">
                <button class="tab active" data-status="all">Recent Activity</button>
                <button class="tab" data-status="done">Done (0)</button>
                <button class="tab" data-status="processing">Active (0)</button>
                <button class="tab" data-status="failed">Failed (0)</button>
                <button class="tab" data-status="pending">Pending (0)</button>
              </div>
              <select id="station-filter" title="Filter by station">
                <option value="">All stations</option>
              </select>
            </div>
          </div>
          <div id="jobs-body"></div>
        </section>
      </div>
    `;
  }

  private bindEvents(): void {
    this.root.addEventListener('click', (e) => {
      const target = e.target as HTMLElement | null;
      if (!target) return;

      if (target.closest('#btn-refresh')) {
        void this.refresh();
        return;
      }

      if (target.closest('#btn-auto')) {
        this.autoRefresh = !this.autoRefresh;
        this.startTimer();
        this.renderControls();
        return;
      }

      if (target.closest('#btn-retry-all')) {
        void this.handleRetryAll();
        return;
      }

      const statusBtn = target.closest<HTMLButtonElement>('[data-status]');
      if (statusBtn) {
        this.statusFilter = statusBtn.dataset.status!;
        this.renderControls();
        void this.refresh();
        return;
      }

      const playBtn = target.closest<HTMLButtonElement>('[data-play-station]');
      if (playBtn) {
        const st = playBtn.dataset.playStation!;
        const at = playBtn.dataset.playAt!;
        const tz = this.data?.timezone || 'UTC';
        const dateStr = formatDateISO(Date.parse(at), tz);
        const params = new URLSearchParams({ station: st, date: dateStr, at });
        navigateTo(this, `/listen?${params.toString()}`);
        return;
      }

      const retryBtn = target.closest<HTMLButtonElement>('[data-retry]');
      if (retryBtn) {
        void this.handleRetryOne(retryBtn.dataset.retry!);
        return;
      }

      const stationRow = target.closest<HTMLTableRowElement>('[data-filter-station]');
      if (stationRow) {
        const stId = stationRow.dataset.filterStation!;
        this.stationFilter = this.stationFilter === stId ? '' : stId;
        const sel = this.root.querySelector<HTMLSelectElement>('#station-filter');
        if (sel) sel.value = this.stationFilter;
        void this.refresh();
      }
    });

    this.root.addEventListener('change', (e) => {
      const target = e.target as HTMLElement | null;
      if (target?.id === 'station-filter') {
        this.stationFilter = (target as HTMLSelectElement).value;
        void this.refresh();
      }
    });
  }

  private async handleRetryAll(): Promise<void> {
    try {
      const res = await retryFailedJobs();
      this.feedback = `Requeued ${res.requeued} failed chunk(s).`;
      this.feedbackErr = false;
      await this.refresh();
    } catch (err) {
      this.feedback = `Retry failed: ${(err as Error).message}`;
      this.feedbackErr = true;
      this.renderFeedback();
    }
  }

  private async handleRetryOne(id: string): Promise<void> {
    try {
      await retryJob(id);
      this.feedback = `Requeued chunk ${id} for transcription.`;
      this.feedbackErr = false;
      await this.refresh();
    } catch (err) {
      this.feedback = `Retry failed: ${(err as Error).message}`;
      this.feedbackErr = true;
      this.renderFeedback();
    }
  }

  private renderError(): void {
    const card = this.root.querySelector<HTMLElement>('#error-card');
    const txt = this.root.querySelector<HTMLElement>('#error-text');
    if (!card || !txt) return;
    if (this.loadError) {
      txt.textContent = this.loadError;
      card.style.display = 'block';
    } else {
      card.style.display = 'none';
    }
  }

  private renderFeedback(): void {
    const toast = this.root.querySelector<HTMLElement>('#toast');
    if (!toast) return;
    if (this.feedback) {
      toast.textContent = this.feedback;
      toast.className = `toast ${this.feedbackErr ? 'err' : 'ok'}`;
      toast.style.display = 'block';
    } else {
      toast.style.display = 'none';
    }
  }

  private renderControls(): void {
    const autoBtn = this.root.querySelector<HTMLButtonElement>('#btn-auto');
    if (autoBtn) {
      autoBtn.classList.toggle('active', this.autoRefresh);
      autoBtn.textContent = `Auto-refresh (5s): ${this.autoRefresh ? 'On' : 'Off'}`;
    }
    this.root.querySelectorAll<HTMLButtonElement>('[data-status]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.status === this.statusFilter);
    });
  }

  private render(): void {
    this.renderError();
    const d = this.data;
    if (!d) return;

    for (const id of ['#pipeline-card', '#active-card', '#stations-card', '#jobs-card']) {
      const el = this.root.querySelector<HTMLElement>(id);
      if (el) el.style.display = 'block';
    }

    const s = d.summary;
    const total = s.done + s.pending + s.processing + s.failed;
    const donePct = total > 0 ? Math.min(100, (s.done / total) * 100) : 0;
    const nowMs = Date.parse(d.now_utc) || Date.now();
    const tz = d.timezone || 'UTC';
    const stationNames = new Map(d.by_station.map((st) => [st.id, st.name]));

    const speedLabel = s.avg_speed_rt && s.avg_speed_rt > 0 ? `${s.avg_speed_rt.toFixed(2)}× RT` : '—';
    const etaLabel =
      s.pending + s.processing === 0
        ? 'Caught up'
        : s.eta_sec && s.eta_sec > 0
          ? `~${formatHumanDuration(s.eta_sec)}`
          : 'Measuring…';

    this.root.querySelector('#pipeline-title')!.textContent =
      `Transcription Pipeline (${tz} · updated ${formatClock(nowMs, tz, true)})`;

    const retryAllBtn = this.root.querySelector<HTMLButtonElement>('#btn-retry-all')!;
    if (s.failed > 0) {
      retryAllBtn.style.display = '';
      const label = `Retry All Failed (${s.failed})`;
      if (retryAllBtn.dataset.label !== label) {
        retryAllBtn.dataset.label = label;
        retryAllBtn.innerHTML = `${iconRefresh} ${label}`;
      }
    } else {
      retryAllBtn.style.display = 'none';
    }

    this.renderControls();

    this.root.querySelector('#stat-done')!.textContent = s.done.toLocaleString();
    this.root.querySelector('#stat-total')!.textContent = `/ ${total.toLocaleString()}`;
    this.root.querySelector('#stat-done-lbl')!.textContent =
      `Chunks done (${donePct.toFixed(1)}% · ${formatHumanDuration(s.done_audio_sec)} audio)`;

    this.root.querySelector('#stat-speed')!.textContent = speedLabel;
    this.root.querySelector('#stat-speed-lbl')!.textContent =
      `Avg speed (last 30 chunks · ${s.chunks_last_hour ?? 0}/hr)`;

    this.root.querySelector('#stat-pending')!.textContent = formatHumanDuration(s.pending_audio_sec);
    this.root.querySelector('#stat-pending-lbl')!.textContent =
      `Pending audio (${s.pending.toLocaleString()} queued, ${s.processing} active)`;

    const etaEl = this.root.querySelector('#stat-eta')!;
    etaEl.textContent = etaLabel;
    etaEl.className = `val ${s.pending === 0 ? 'green' : ''}`;

    this.root.querySelector('#stat-segments')!.textContent = s.segments.toLocaleString();

    const failedEl = this.root.querySelector('#stat-failed')!;
    failedEl.textContent = s.failed.toLocaleString();
    failedEl.className = `val ${s.failed > 0 ? 'red' : ''}`;

    this.root.querySelector<HTMLElement>('#pipeline-fill')!.style.width = `${donePct.toFixed(1)}%`;
    this.renderFeedback();

    // Processing now section
    this.root.querySelector('#active-count')!.textContent = String(d.active.length);
    const activeBody = this.root.querySelector('#active-body')!;
    activeBody.innerHTML =
      d.active.length === 0
        ? `<p class="meta" style="margin:0;">${
            s.pending > 0
              ? 'No chunk currently claimed — worker may be polling, yielding to host load, or inside a blackout window.'
              : 'Queue is empty — all recorded chunks have been transcribed.'
          }</p>`
        : `<div class="active-list">
            ${d.active
              .map((j) => {
                const claimedMs = j.claimed_at_utc ? Date.parse(j.claimed_at_utc) : null;
                const elapsedSec = claimedMs ? Math.max(0, (nowMs - claimedMs) / 1000) : 0;
                const pct = Math.max(0, Math.min(100, j.progress_pct || 0));
                const stName = stationNames.get(j.station_id) || j.station_id;
                return `
                  <div class="active-card">
                    <div class="active-top">
                      <div>
                        <span class="badge blue">${esc(stName)}</span>
                        <span class="active-title" style="margin-left:0.4rem;">${esc(j.show_name || 'Recorded Broadcast')}</span>
                      </div>
                      <div class="group">
                        ${j.stage ? `<span class="badge amber">${esc(j.stage)}</span>` : '<span class="badge amber">processing</span>'}
                        <span class="active-sub">${pct.toFixed(0)}%</span>
                      </div>
                    </div>
                    <div class="bar"><div class="fill amber" style="width:${Math.max(3, pct).toFixed(1)}%"></div></div>
                    <div class="active-top active-sub">
                      <span>Broadcast: ${esc(formatDateTimeShort(j.started_at_utc, tz))} (${formatDuration(j.duration_sec)})</span>
                      <span>Worker: <strong>${esc(j.claimed_by || 'worker')}</strong> &middot; Elapsed: ${formatDuration(elapsedSec)} &middot; Attempt #${j.attempts}</span>
                    </div>
                  </div>
                `;
              })
              .join('')}
          </div>`;

    // Progress by station table body
    this.root.querySelector('#station-tbody')!.innerHTML = d.by_station
      .map((st) => {
        const stTotal = st.done + st.pending + st.processing + st.failed;
        const pct = stTotal > 0 ? (st.done / stTotal) * 100 : 0;
        return `
          <tr class="clickable" data-filter-station="${esc(st.id)}" title="Click to filter jobs below">
            <td>
              <strong>${esc(st.name)}</strong>
              <span class="meta" style="margin-left:0.35rem;">P${st.priority}</span>
              ${!st.transcribe ? '<span class="badge muted" style="margin-left:0.35rem;">paused</span>' : ''}
            </td>
            <td class="mono">
              <span class="mini-bar"><span class="fill green" style="display:block;width:${pct.toFixed(1)}%"></span></span>
              ${pct.toFixed(0)}%
            </td>
            <td class="mono">${st.done}</td>
            <td class="mono">${st.processing > 0 ? `<span class="badge amber">${st.processing}</span>` : '0'}</td>
            <td class="mono">${st.pending}</td>
            <td class="mono">${st.failed > 0 ? `<span class="badge red">${st.failed}</span>` : '0'}</td>
            <td class="mono meta">${formatHumanDuration(st.pending_audio_sec)}</td>
            <td class="mono">${st.segments.toLocaleString()}</td>
          </tr>
        `;
      })
      .join('');

    // Jobs header counts + station filter options (rebuilt only when station list changes)
    this.root.querySelector('#jobs-count')!.textContent = String(d.jobs.length);
    const tabLabels: Record<string, string> = {
      all: 'Recent Activity',
      done: `Done (${s.done})`,
      processing: `Active (${s.processing})`,
      failed: `Failed (${s.failed})`,
      pending: `Pending (${s.pending})`,
    };
    this.root.querySelectorAll<HTMLButtonElement>('[data-status]').forEach((btn) => {
      const k = btn.dataset.status!;
      if (tabLabels[k]) btn.textContent = tabLabels[k];
    });

    const nextKey = d.by_station.map((st) => `${st.id}:${st.name}`).join('|');
    const sel = this.root.querySelector<HTMLSelectElement>('#station-filter')!;
    if (nextKey !== this.stationOptionsKey) {
      this.stationOptionsKey = nextKey;
      sel.innerHTML =
        `<option value="">All stations</option>` +
        d.by_station.map((st) => `<option value="${esc(st.id)}">${esc(st.name)}</option>`).join('');
    }
    if (this.root.activeElement !== sel) {
      sel.value = this.stationFilter;
    }

    // Jobs table body
    const jobsBody = this.root.querySelector('#jobs-body')!;
    jobsBody.innerHTML =
      d.jobs.length === 0
        ? `<p class="meta" style="margin:0;">No jobs match this filter.</p>`
        : `<table>
            <thead>
              <tr>
                <th>Status</th>
                <th>Station &amp; Show</th>
                <th>Broadcast</th>
                <th>Audio</th>
                <th>Wall / Speed</th>
                <th>Segments</th>
                <th>Details</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              ${d.jobs
                .map((j) => {
                  const stName = stationNames.get(j.station_id) || j.station_id;
                  const wallCell =
                    j.transcribe_duration_sec > 0
                      ? `${formatDuration(j.transcribe_duration_sec)}<br><span class="meta">${j.speed_rt.toFixed(2)}× RT</span>`
                      : j.transcript_status === 'processing' && j.stage
                        ? `<span class="meta">${esc(j.stage)} (${j.progress_pct.toFixed(0)}%)</span>`
                        : '<span class="meta">—</span>';
                  const detail = j.error
                    ? `<span class="err">${esc(j.error)}</span>`
                    : j.transcribed_at_utc
                      ? `<span class="meta">${esc(j.claimed_by || '')}<br>Done ${esc(formatDateTimeShort(j.transcribed_at_utc, tz))}</span>`
                      : j.claimed_by
                        ? `<span class="meta">${esc(j.claimed_by)} (#${j.attempts})</span>`
                        : '<span class="meta">Queued</span>';
                  return `
                    <tr>
                      <td><span class="badge ${this.statusBadge(j.transcript_status)}">${esc(j.transcript_status)}</span></td>
                      <td>
                        <strong>${esc(stName)}</strong><br>
                        <span class="meta">${esc(j.show_name || j.station_id)}</span>
                      </td>
                      <td class="mono meta">${esc(formatDateTimeShort(j.started_at_utc, tz))}</td>
                      <td class="mono">${formatDuration(j.duration_sec)}</td>
                      <td class="mono">${wallCell}</td>
                      <td class="mono">${j.segments_count || 0}</td>
                      <td>${detail}</td>
                      <td>
                        <div class="group">
                          <button class="btn sm" data-play-station="${esc(j.station_id)}" data-play-at="${esc(j.started_at_utc)}" title="Open in Listen">${iconPlay}</button>
                          ${
                            j.transcript_status !== 'processing' && j.transcript_status !== 'pending'
                              ? `<button class="btn sm" data-retry="${esc(j.id)}" title="Re-transcribe this chunk">${iconRefresh}</button>`
                              : ''
                          }
                        </div>
                      </td>
                    </tr>
                  `;
                })
                .join('')}
            </tbody>
          </table>`;
  }
}

customElements.define('otr-jobs', OtrJobs);
