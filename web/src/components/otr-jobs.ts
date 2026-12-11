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
  :host { display: block; }
  .head-row {
    display: flex;
    flex-wrap: wrap;
    justify-content: space-between;
    align-items: center;
    gap: 0.65rem;
    margin-bottom: 0.85rem;
  }
  .head-row h2 { margin: 0; }
  .stats-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(155px, 1fr)); gap: 0.9rem; margin-bottom: 0.9rem; }
  .val { font-size: 1.4rem; font-weight: 700; font-variant-numeric: tabular-nums; }
  .val.green { color: #22c55e; }
  .val.blue { color: #60a5fa; }
  .val.amber { color: #f59e0b; }
  .val.red { color: #ef4444; }
  .lbl { font-size: 0.78rem; color: var(--muted, #8c96ad); }
  .bar { height: 9px; background: #1f2737; border-radius: 999px; overflow: hidden; }
  .fill { height: 100%; background: var(--accent, #60a5fa); transition: width 0.3s ease; }
  .fill.green { background: #22c55e; }
  .fill.amber { background: #f59e0b; }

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

  constructor() {
    super();
    this.root = this.attachShadow({ mode: 'open' });
    this.root.adoptedStyleSheets = [sharedStyles, jobsSheet];
  }

  connectedCallback(): void {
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
      this.render();
    } catch (err) {
      this.root.innerHTML = `<section class="card"><p class="err">Failed to load transcription jobs: ${esc((err as Error).message)}</p></section>`;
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

  private render(): void {
    const d = this.data;
    if (!d) return;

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

    this.root.innerHTML = `
      <div class="stack">
        <section class="card">
          <div class="head-row">
            <h2>Transcription Pipeline (${esc(tz)} &middot; updated ${esc(formatClock(nowMs, tz, true))})</h2>
            <div class="group">
              ${s.failed > 0 ? `<button class="btn sm amber" id="btn-retry-all">${iconRefresh} Retry All Failed (${s.failed})</button>` : ''}
              <button class="btn sm ${this.autoRefresh ? 'active' : ''}" id="btn-auto">Auto-refresh (5s): ${this.autoRefresh ? 'On' : 'Off'}</button>
              <button class="btn sm" id="btn-refresh">${iconRefresh} Refresh</button>
            </div>
          </div>

          <div class="stats-grid">
            <div>
              <div class="val green">${s.done.toLocaleString()} <span class="meta">/ ${total.toLocaleString()}</span></div>
              <div class="lbl">Chunks done (${donePct.toFixed(1)}% &middot; ${formatHumanDuration(s.done_audio_sec)} audio)</div>
            </div>
            <div>
              <div class="val blue">${esc(speedLabel)}</div>
              <div class="lbl">Avg speed (last 30 chunks &middot; ${s.chunks_last_hour ?? 0}/hr)</div>
            </div>
            <div>
              <div class="val">${formatHumanDuration(s.pending_audio_sec)}</div>
              <div class="lbl">Pending audio (${s.pending.toLocaleString()} queued, ${s.processing} active)</div>
            </div>
            <div>
              <div class="val ${s.pending === 0 ? 'green' : ''}">${esc(etaLabel)}</div>
              <div class="lbl">Est. time to clear backlog</div>
            </div>
            <div>
              <div class="val">${s.segments.toLocaleString()}</div>
              <div class="lbl">Searchable segments</div>
            </div>
            <div>
              <div class="val ${s.failed > 0 ? 'red' : ''}">${s.failed.toLocaleString()}</div>
              <div class="lbl">Failed chunks</div>
            </div>
          </div>

          <div class="bar"><div class="fill green" style="width:${donePct.toFixed(1)}%"></div></div>
          ${this.feedback ? `<div class="toast ${this.feedbackErr ? 'err' : 'ok'}" style="margin-top:0.55rem;">${esc(this.feedback)}</div>` : ''}
        </section>

        <section class="card">
          <h2>Processing Now (${d.active.length})</h2>
          ${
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
                </div>`
          }
        </section>

        <section class="card">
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
            <tbody>
              ${d.by_station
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
                .join('')}
            </tbody>
          </table>
        </section>

        <section class="card">
          <div class="head-row">
            <h2>Jobs (${d.jobs.length})</h2>
            <div class="group">
              <div class="tabs">
                ${[
                  ['all', 'Recent Activity'],
                  ['done', `Done (${s.done})`],
                  ['processing', `Active (${s.processing})`],
                  ['failed', `Failed (${s.failed})`],
                  ['pending', `Pending (${s.pending})`],
                ]
                  .map(
                    ([k, label]) =>
                      `<button class="tab ${this.statusFilter === k ? 'active' : ''}" data-status="${k}">${esc(label)}</button>`,
                  )
                  .join('')}
              </div>
              <select id="station-filter" title="Filter by station">
                <option value="">All stations</option>
                ${d.by_station
                  .map(
                    (st) =>
                      `<option value="${esc(st.id)}" ${this.stationFilter === st.id ? 'selected' : ''}>${esc(st.name)}</option>`,
                  )
                  .join('')}
              </select>
            </div>
          </div>

          ${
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
                </table>`
          }
        </section>
      </div>
    `;

    this.root.querySelector('#btn-refresh')?.addEventListener('click', () => void this.refresh());
    this.root.querySelector('#btn-auto')?.addEventListener('click', () => {
      this.autoRefresh = !this.autoRefresh;
      this.startTimer();
      this.render();
    });
    this.root.querySelector('#btn-retry-all')?.addEventListener('click', async () => {
      try {
        const res = await retryFailedJobs();
        this.feedback = `Requeued ${res.requeued} failed chunk(s).`;
        this.feedbackErr = false;
        await this.refresh();
      } catch (err) {
        this.feedback = `Retry failed: ${(err as Error).message}`;
        this.feedbackErr = true;
        this.render();
      }
    });

    this.root.querySelectorAll<HTMLButtonElement>('[data-status]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.statusFilter = btn.dataset.status!;
        void this.refresh();
      });
    });

    this.root.querySelector<HTMLSelectElement>('#station-filter')?.addEventListener('change', (e) => {
      this.stationFilter = (e.target as HTMLSelectElement).value;
      void this.refresh();
    });

    this.root.querySelectorAll<HTMLTableRowElement>('[data-filter-station]').forEach((row) => {
      row.addEventListener('click', () => {
        const stId = row.dataset.filterStation!;
        this.stationFilter = this.stationFilter === stId ? '' : stId;
        void this.refresh();
      });
    });

    this.root.querySelectorAll<HTMLButtonElement>('[data-retry]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const id = btn.dataset.retry!;
        try {
          await retryJob(id);
          this.feedback = `Requeued chunk ${id} for transcription.`;
          this.feedbackErr = false;
          await this.refresh();
        } catch (err) {
          this.feedback = `Retry failed: ${(err as Error).message}`;
          this.feedbackErr = true;
          this.render();
        }
      });
    });

    this.root.querySelectorAll<HTMLButtonElement>('[data-play-station]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const st = btn.dataset.playStation!;
        const at = btn.dataset.playAt!;
        const dateStr = formatDateISO(Date.parse(at), tz);
        const params = new URLSearchParams({ station: st, date: dateStr, at });
        navigateTo(this, `/listen?${params.toString()}`);
      });
    });
  }
}

customElements.define('otr-jobs', OtrJobs);
