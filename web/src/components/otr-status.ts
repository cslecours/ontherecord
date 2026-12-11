import {
  fetchStatus,
  formatBytes,
  formatDateTimeShort,
  formatHumanDuration,
  type StatusResponse,
} from '../api';
import { esc, navigateTo } from '../dom';
import { iconPlay } from '../icons';
import { sharedStyles } from '../shared-styles';

export class OtrStatus extends HTMLElement {
  private root: ShadowRoot;
  private timer: number | null = null;
  private initialized = false;

  constructor() {
    super();
    this.root = this.attachShadow({ mode: 'open' });
    this.root.adoptedStyleSheets = [sharedStyles];
  }

  connectedCallback(): void {
    if (!this.initialized) {
      this.renderShell();
      this.bindEvents();
      this.initialized = true;
    }
    void this.refresh();
    this.timer = window.setInterval(() => void this.refresh(), 15_000);
  }

  disconnectedCallback(): void {
    if (this.timer != null) {
      window.clearInterval(this.timer);
      this.timer = null;
    }
  }

  private renderShell(): void {
    this.root.innerHTML = `
      <div class="stack">
        <section class="card" id="error-card" style="display:none;">
          <p class="err" id="error-text" style="margin:0;"></p>
        </section>

        <section class="card" id="storage-card" style="display:none;">
          <h2 id="storage-title">Storage</h2>
          <div class="stats-grid">
            <div>
              <div class="val" id="st-used">—</div>
              <div class="lbl" id="st-used-lbl"></div>
            </div>
            <div>
              <div class="val" id="st-chunks">0</div>
              <div class="lbl" id="st-chunks-lbl"></div>
            </div>
            <div>
              <div class="val" id="st-24h">—</div>
              <div class="lbl">Recorded last 24h</div>
            </div>
            <div>
              <div class="val" id="st-headroom">—</div>
              <div class="lbl">Est. headroom to soft cap</div>
            </div>
          </div>
          <div class="bar"><div class="fill" id="storage-fill" style="width:0%"></div></div>
          <p class="meta" id="storage-range" style="margin:0.6rem 0 0;"></p>
        </section>

        <section class="card" id="tx-card" style="display:none;">
          <div class="head-row">
            <h2>Transcription Queue</h2>
            <button class="btn sm" id="btn-open-jobs">Inspect Jobs →</button>
          </div>
          <div class="stats-grid">
            <div>
              <div class="val green" id="tx-done">0</div>
              <div class="lbl" id="tx-done-lbl"></div>
            </div>
            <div>
              <div class="val" id="tx-pending">0</div>
              <div class="lbl" id="tx-pending-lbl"></div>
            </div>
            <div>
              <div class="val" id="tx-proc">0</div>
              <div class="lbl">Processing now</div>
            </div>
            <div>
              <div class="val" id="tx-speed">—</div>
              <div class="lbl" id="tx-speed-lbl"></div>
            </div>
            <div>
              <div class="val" id="tx-failed">0</div>
              <div class="lbl" id="tx-failed-lbl"></div>
            </div>
          </div>
          <div class="bar"><div class="fill green" id="tx-fill" style="width:0%"></div></div>
        </section>

        <section class="card" id="stations-card" style="display:none;">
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
            <tbody id="stations-tbody"></tbody>
          </table>
        </section>
      </div>
    `;
  }

  private bindEvents(): void {
    this.root.addEventListener('click', (e) => {
      const target = e.target as HTMLElement | null;
      if (!target) return;

      if (target.closest('#btn-open-jobs')) {
        navigateTo(this, '/jobs');
        return;
      }

      const listenBtn = target.closest<HTMLButtonElement>('[data-listen]');
      if (listenBtn) {
        navigateTo(this, `/listen?station=${encodeURIComponent(listenBtn.dataset.listen!)}`);
      }
    });
  }

  private async refresh(): Promise<void> {
    const errCard = this.root.querySelector<HTMLElement>('#error-card')!;
    const errText = this.root.querySelector<HTMLElement>('#error-text')!;
    try {
      const data = await fetchStatus();
      errCard.style.display = 'none';
      this.render(data);
    } catch (err) {
      errText.textContent = `Failed to load status: ${(err as Error).message}`;
      errCard.style.display = 'block';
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
    for (const id of ['#storage-card', '#tx-card', '#stations-card']) {
      this.root.querySelector<HTMLElement>(id)!.style.display = 'block';
    }

    const t = d.Transcription || { pending: 0, processing: 0, done: 0, failed: 0, segments: 0 };
    const totalJobs = t.done + t.pending + t.processing + t.failed;
    const donePct = totalJobs > 0 ? Math.min(100, (t.done / totalJobs) * 100) : 0;

    this.root.querySelector('#storage-title')!.textContent = `Storage (${d.Timezone} · ${d.NowLocal})`;
    this.root.querySelector('#st-used')!.textContent = formatBytes(d.Stats.total_bytes);
    this.root.querySelector('#st-used-lbl')!.textContent =
      `Used of ${formatBytes(d.QuotaBytes)} quota (soft cap ${formatBytes(d.SoftCapBytes)})`;
    this.root.querySelector('#st-chunks')!.textContent = String(d.Stats.active_chunks);
    this.root.querySelector('#st-chunks-lbl')!.textContent =
      `Active chunks (${d.Stats.deleted_chunks} pruned)`;
    this.root.querySelector('#st-24h')!.textContent = formatBytes(d.Stats.bytes_last_24h);
    this.root.querySelector('#st-headroom')!.textContent = d.EstDaysLeft;
    this.root.querySelector<HTMLElement>('#storage-fill')!.style.width = `${d.UsagePct.toFixed(1)}%`;
    this.root.querySelector('#storage-range')!.textContent =
      `Oldest: ${formatDateTimeShort(d.Stats.oldest_chunk_utc, d.Timezone)} · Newest: ${formatDateTimeShort(d.Stats.newest_chunk_utc, d.Timezone)}`;

    this.root.querySelector('#tx-done')!.textContent = t.done.toLocaleString();
    this.root.querySelector('#tx-done-lbl')!.textContent = `Chunks transcribed (${donePct.toFixed(1)}%)`;
    this.root.querySelector('#tx-pending')!.textContent = t.pending.toLocaleString();
    this.root.querySelector('#tx-pending-lbl')!.textContent =
      `Pending (${formatHumanDuration(t.pending_audio_sec)} audio)`;

    const procEl = this.root.querySelector('#tx-proc')!;
    procEl.textContent = t.processing.toLocaleString();
    procEl.className = `val ${t.processing > 0 ? 'amber' : ''}`;

    this.root.querySelector('#tx-speed')!.textContent =
      t.avg_speed_rt && t.avg_speed_rt > 0 ? `${t.avg_speed_rt.toFixed(2)}× RT` : '—';
    this.root.querySelector('#tx-speed-lbl')!.textContent =
      `Avg speed · ETA ${
        t.pending + t.processing === 0
          ? 'caught up'
          : t.eta_sec && t.eta_sec > 0
            ? `~${formatHumanDuration(t.eta_sec)}`
            : 'measuring…'
      }`;

    const failedEl = this.root.querySelector('#tx-failed')!;
    failedEl.textContent = t.failed.toLocaleString();
    failedEl.className = `val ${t.failed > 0 ? 'red' : ''}`;
    this.root.querySelector('#tx-failed-lbl')!.textContent =
      `Failed · ${t.segments.toLocaleString()} segments`;
    this.root.querySelector<HTMLElement>('#tx-fill')!.style.width = `${donePct.toFixed(1)}%`;

    this.root.querySelector('#stations-tbody')!.innerHTML = d.Stations.map(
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
    ).join('');
  }
}

customElements.define('otr-status', OtrStatus);
