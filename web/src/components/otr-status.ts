import {
  fetchStatus,
  formatBytes,
  formatDateTimeShort,
  formatHumanDuration,
  type StatusResponse,
} from '../api';
import { esc, navigateTo } from '../dom';
import { iconPlay } from '../icons';
import { createSheet, sharedStyles } from '../shared-styles';

const statusSheet = createSheet(`
  :host { display: block; }
  .stats-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(165px, 1fr)); gap: 1rem; margin-bottom: 1rem; }
  .val { font-size: 1.45rem; font-weight: 700; font-variant-numeric: tabular-nums; }
  .val.green { color: #22c55e; }
  .val.amber { color: #f59e0b; }
  .val.red { color: #ef4444; }
  .lbl { font-size: 0.8rem; color: var(--muted, #8c96ad); }
  .bar { height: 10px; background: #1f2737; border-radius: 999px; overflow: hidden; }
  .fill { height: 100%; background: var(--accent, #60a5fa); }
  .fill.green { background: #22c55e; }
`);

export class OtrStatus extends HTMLElement {
  private root: ShadowRoot;
  private timer: number | null = null;

  constructor() {
    super();
    this.root = this.attachShadow({ mode: 'open' });
    this.root.adoptedStyleSheets = [sharedStyles, statusSheet];
  }

  connectedCallback(): void {
    void this.refresh();
    this.timer = window.setInterval(() => void this.refresh(), 15_000);
  }

  disconnectedCallback(): void {
    if (this.timer != null) window.clearInterval(this.timer);
  }

  private async refresh(): Promise<void> {
    try {
      this.render(await fetchStatus());
    } catch (err) {
      this.root.innerHTML = `<p class="err">Failed to load status: ${esc((err as Error).message)}</p>`;
    }
  }

  private badgeClass(status: string): string {
    switch (status) {
      case 'recording':
        return 'green';
      case 'idle_off_schedule':
        return 'muted';
      case 'reconnecting':
        return 'amber';
      default:
        return 'red';
    }
  }

  private render(d: StatusResponse): void {
    const t = d.Transcription || { pending: 0, processing: 0, done: 0, failed: 0, segments: 0 };
    const totalJobs = t.done + t.pending + t.processing + t.failed;
    const donePct = totalJobs > 0 ? Math.min(100, (t.done / totalJobs) * 100) : 0;

    this.root.innerHTML = `
      <div class="stack">
        <section class="card">
          <h2>Storage (${esc(d.Timezone)} &middot; ${esc(d.NowLocal)})</h2>
          <div class="stats-grid">
            <div>
              <div class="val">${formatBytes(d.Stats.total_bytes)}</div>
              <div class="lbl">Used of ${formatBytes(d.QuotaBytes)} quota (soft cap ${formatBytes(d.SoftCapBytes)})</div>
            </div>
            <div>
              <div class="val">${d.Stats.active_chunks}</div>
              <div class="lbl">Active chunks (${d.Stats.deleted_chunks} pruned)</div>
            </div>
            <div>
              <div class="val">${formatBytes(d.Stats.bytes_last_24h)}</div>
              <div class="lbl">Recorded last 24h</div>
            </div>
            <div>
              <div class="val">${esc(d.EstDaysLeft)}</div>
              <div class="lbl">Est. headroom to soft cap</div>
            </div>
          </div>
          <div class="bar"><div class="fill" style="width:${d.UsagePct.toFixed(1)}%"></div></div>
          <p class="meta" style="margin:0.6rem 0 0;">Oldest: ${esc(formatDateTimeShort(d.Stats.oldest_chunk_utc, d.Timezone))} &middot; Newest: ${esc(formatDateTimeShort(d.Stats.newest_chunk_utc, d.Timezone))}</p>
        </section>

        <section class="card">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:0.5rem;margin-bottom:0.85rem;">
            <h2 style="margin:0;">Transcription Queue</h2>
            <button class="btn sm" id="btn-open-jobs">Inspect Jobs →</button>
          </div>
          <div class="stats-grid">
            <div>
              <div class="val green">${t.done.toLocaleString()}</div>
              <div class="lbl">Chunks transcribed (${donePct.toFixed(1)}%)</div>
            </div>
            <div>
              <div class="val">${t.pending.toLocaleString()}</div>
              <div class="lbl">Pending (${formatHumanDuration(t.pending_audio_sec)} audio)</div>
            </div>
            <div>
              <div class="val ${t.processing > 0 ? 'amber' : ''}">${t.processing.toLocaleString()}</div>
              <div class="lbl">Processing now</div>
            </div>
            <div>
              <div class="val">${t.avg_speed_rt && t.avg_speed_rt > 0 ? `${t.avg_speed_rt.toFixed(2)}× RT` : '—'}</div>
              <div class="lbl">Avg speed &middot; ETA ${t.pending + t.processing === 0 ? 'caught up' : t.eta_sec && t.eta_sec > 0 ? `~${formatHumanDuration(t.eta_sec)}` : 'measuring…'}</div>
            </div>
            <div>
              <div class="val ${t.failed > 0 ? 'red' : ''}">${t.failed.toLocaleString()}</div>
              <div class="lbl">Failed &middot; ${t.segments.toLocaleString()} segments</div>
            </div>
          </div>
          <div class="bar"><div class="fill green" style="width:${donePct.toFixed(1)}%"></div></div>
        </section>

        <section class="card">
          <h2>Stations</h2>
          <table>
            <thead>
              <tr>
                <th>Station</th>
                <th>Status</th>
                <th>Current Show</th>
                <th>Stored</th>
                <th>Last Chunk</th>
                <th>Reconnects</th>
                <th>Error</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              ${d.Stations.map(
                (st) => `
                <tr>
                  <td><strong>${esc(st.Name)}</strong><br><span class="meta">${esc(st.ID)} &middot; ${st.BitrateKbps}k ${st.Channels}ch</span></td>
                  <td><span class="badge ${this.badgeClass(st.State.status)}">${esc(st.State.status)}</span></td>
                  <td>${st.State.current_show_name ? esc(st.State.current_show_name) : '<span class="meta">—</span>'}</td>
                  <td>${formatBytes(st.Usage.total_bytes)}<br><span class="meta">${st.Usage.chunk_count} chunks</span></td>
                  <td class="meta">${esc(formatDateTimeShort(st.State.last_chunk_at_utc, d.Timezone))}</td>
                  <td>${st.State.reconnect_count}</td>
                  <td class="err">${st.State.last_error ? esc(st.State.last_error) : '<span class="meta">—</span>'}</td>
                  <td><button class="btn sm primary" data-listen="${esc(st.ID)}">${iconPlay} Listen</button></td>
                </tr>
              `,
              ).join('')}
            </tbody>
          </table>
        </section>
      </div>
    `;

    this.root.querySelector('#btn-open-jobs')?.addEventListener('click', () => {
      navigateTo(this, '/jobs');
    });

    this.root.querySelectorAll<HTMLButtonElement>('[data-listen]').forEach((btn) => {
      btn.addEventListener('click', () => {
        navigateTo(this, `/listen?station=${encodeURIComponent(btn.dataset.listen!)}`);
      });
    });
  }
}

customElements.define('otr-status', OtrStatus);
