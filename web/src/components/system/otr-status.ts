import { html } from 'lit-html';
import { unsafeHTML } from 'lit-html/directives/unsafe-html.js';
import { fetchStatus, type StatusResponse } from '../../api';
import { navigateTo } from '../../dom';
import { iconHelp, iconPlay, iconRadio } from '../../icons';
import { OtrElement } from '../../lib/element';
import { formatBytes, formatDateTimeShort, formatHumanDuration } from '../../lib/format';
import { bindHelpPopovers } from '../../lib/help-popover';
import { isAbortError } from '../../lib/http';
import { queryCache, queryKeys } from '../../lib/query';

export class OtrStatus extends OtrElement {
  private stopPoll: (() => void) | null = null;

  protected renderShell(): void {
    this.renderLit(html`
      <div class="stack">
        <section class="card" id="error-card" style="display:none;" role="status" aria-live="polite">
          <p class="err" id="error-text" style="margin:0;"></p>
        </section>

        <section class="card" id="storage-card" style="display:none;">
          <div class="head-row">
            <h2 id="storage-title">Storage</h2>
            <details class="help-tip help-tip-inline">
              <summary aria-label="Storage retention help" title="Storage retention help">${unsafeHTML(iconHelp)}</summary>
              <div class="help-tip-body">
                <p>FIFO retention starts when audio usage exceeds <code>soft_cap_gb</code>, then removes the oldest audio chunks until usage reaches <code>low_watermark_gb</code>.</p>
                <p>Pruning deletes audio files and marks chunks as deleted; transcripts, search segments, and metadata are preserved.</p>
              </div>
            </details>
          </div>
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
            <button type="button" class="btn sm" id="btn-open-jobs">Inspect Jobs →</button>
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
    `);
  }

  protected bindEvents(): void {
    this.root.addEventListener('click', (e) => {
      const target = e.target as HTMLElement | null;
      if (!target) return;

      if (target.closest('#btn-open-jobs')) {
        navigateTo(this, '/jobs');
        return;
      }

      const liveBtn = target.closest<HTMLButtonElement>('[data-live]');
      if (liveBtn) {
        navigateTo(this, `/listen?station=${encodeURIComponent(liveBtn.dataset.live!)}&live=1`);
        return;
      }

      const listenBtn = target.closest<HTMLButtonElement>('[data-listen]');
      if (listenBtn) {
        navigateTo(this, `/listen?station=${encodeURIComponent(listenBtn.dataset.listen!)}`);
      }
    });
  }

  protected onConnect(): void {
    bindHelpPopovers(this.root, this.signal);
    void this.refresh();
    this.stopPoll = this.startPolling(() => this.refresh(true), 15_000);
  }

  protected onDisconnect(): void {
    this.stopPoll?.();
    this.stopPoll = null;
  }

  private async refresh(revalidate = false): Promise<void> {
    const signal = this.nextRequestSignal('status');
    try {
      const data = revalidate
        ? await queryCache.refetch(queryKeys.status, fetchStatus, { signal })
        : await queryCache.fetch(queryKeys.status, fetchStatus, { signal });
      if (signal.aborted) return;
      this.$('#error-card').style.display = 'none';
      this.render(data);
    } catch (err) {
      if (signal.aborted || isAbortError(err)) return;
      this.$('#error-text').textContent = `Failed to load status: ${(err as Error).message}`;
      this.$('#error-card').style.display = 'block';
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
      this.$(id).style.display = 'block';
    }

    const t = d.Transcription || { pending: 0, processing: 0, done: 0, failed: 0, segments: 0 };
    const totalJobs = t.done + t.pending + t.processing + t.failed;
    const donePct = totalJobs > 0 ? Math.min(100, (t.done / totalJobs) * 100) : 0;

    this.$('#storage-title').textContent = `Storage (${d.Timezone} · ${d.NowLocal})`;
    this.$('#st-used').textContent = formatBytes(d.Stats.total_bytes);
    this.$('#st-used-lbl').textContent =
      `Used of ${formatBytes(d.QuotaBytes)} quota (soft cap ${formatBytes(d.SoftCapBytes)})`;
    this.$('#st-chunks').textContent = String(d.Stats.active_chunks);
    this.$('#st-chunks-lbl').textContent = `Active chunks (${d.Stats.deleted_chunks} pruned)`;
    this.$('#st-24h').textContent = formatBytes(d.Stats.bytes_last_24h);
    this.$('#st-headroom').textContent = d.EstDaysLeft;
    this.$('#storage-fill').style.width = `${d.UsagePct.toFixed(1)}%`;
    this.$('#storage-range').textContent =
      `Oldest: ${formatDateTimeShort(d.Stats.oldest_chunk_utc, d.Timezone)} · Newest: ${formatDateTimeShort(d.Stats.newest_chunk_utc, d.Timezone)}`;

    this.$('#tx-done').textContent = t.done.toLocaleString();
    this.$('#tx-done-lbl').textContent = `Chunks transcribed (${donePct.toFixed(1)}%)`;
    this.$('#tx-pending').textContent = t.pending.toLocaleString();
    this.$('#tx-pending-lbl').textContent =
      `Pending (${formatHumanDuration(t.pending_audio_sec)} audio)`;

    const procEl = this.$('#tx-proc');
    procEl.textContent = t.processing.toLocaleString();
    procEl.className = `val ${t.processing > 0 ? 'amber' : ''}`;

    this.$('#tx-speed').textContent =
      t.avg_speed_rt && t.avg_speed_rt > 0 ? `${t.avg_speed_rt.toFixed(2)}× RT` : '—';
    this.$('#tx-speed-lbl').textContent = `Avg speed · ETA ${
      t.pending + t.processing === 0
        ? 'caught up'
        : t.eta_sec && t.eta_sec > 0
          ? `~${formatHumanDuration(t.eta_sec)}`
          : 'measuring…'
    }`;

    const failedEl = this.$('#tx-failed');
    failedEl.textContent = t.failed.toLocaleString();
    failedEl.className = `val ${t.failed > 0 ? 'red' : ''}`;
    this.$('#tx-failed-lbl').textContent = `Failed · ${t.segments.toLocaleString()} segments`;
    this.$('#tx-fill').style.width = `${donePct.toFixed(1)}%`;

    this.renderLit(
      html`${d.Stations.map(
        (st) => html`
          <tr>
            <td
              ><strong>${st.Name}</strong><br /><span class="meta"
                >${st.ID} · ${st.BitrateKbps}k ${st.Channels}ch</span
              ></td
            >
            <td
              ><span class="badge ${this.badgeClass(st.State.status)}">${st.State.status}</span></td
            >
            <td
              >${
                st.State.current_show_name
                  ? st.State.current_show_name
                  : html`<span class="meta">—</span>`
              }</td
            >
            <td
              >${formatBytes(st.Usage.total_bytes)}<br /><span class="meta"
                >${st.Usage.chunk_count} chunks</span
              ></td
            >
            <td class="meta">${formatDateTimeShort(st.State.last_chunk_at_utc, d.Timezone)}</td>
            <td>${st.State.reconnect_count}</td>
            <td class="err"
              >${st.State.last_error ? st.State.last_error : html`<span class="meta">—</span>`}</td
            >
            <td>
              <div class="group">
                <button
                  type="button"
                  class="btn sm danger"
                  data-live=${st.ID}
                  title="Listen live in real time"
                  >${unsafeHTML(iconRadio)} Live</button
                >
                <button type="button" class="btn sm primary" data-listen=${st.ID}
                  >${unsafeHTML(iconPlay)} DVR</button
                >
              </div>
            </td>
          </tr>
        `,
      )}`,
      this.$('#stations-tbody'),
    );
  }
}

customElements.define('otr-status', OtrStatus);
