import { html, type TemplateResult } from 'lit-html';
import { fetchStatus, type StatusResponse } from '../../api';
import { navigateTo } from '../../dom';
import { iconHelp, iconPlay, iconRadio } from '../../icons';
import { OtrElement } from '../../lib/element';
import { formatBytes, formatDateTimeShort, formatHumanDuration } from '../../lib/format';
import { bindHelpPopovers } from '../../lib/help-popover';
import { isAbortError } from '../../lib/http';
import { queryCache, queryKeys } from '../../lib/query';
import { playerController } from '../../player-controller';

export class OtrStatus extends OtrElement {
  private stopPoll: (() => void) | null = null;
  private data: StatusResponse | null = null;
  private loadError = '';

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
        playerController.unlockAudio();
        void playerController.openFromRouteSearch(
          `station=${encodeURIComponent(liveBtn.dataset.live!)}&live=1`,
        );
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
      this.data = data;
      this.loadError = '';
      this.renderView();
    } catch (err) {
      if (signal.aborted || isAbortError(err)) return;
      this.loadError = `Failed to load status: ${(err as Error).message}`;
      this.renderView();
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

  protected override render(): TemplateResult {
    const d = this.data;
    const t = d?.Transcription || { pending: 0, processing: 0, done: 0, failed: 0, segments: 0 };
    const totalJobs = t.done + t.pending + t.processing + t.failed;
    const donePct = totalJobs > 0 ? Math.min(100, (t.done / totalJobs) * 100) : 0;

    return html`
      <div class="stack">
        ${
          this.loadError
            ? html`
              <section class="card" role="status" aria-live="polite">
                <p class="err" style="margin:0;">${this.loadError}</p>
              </section>
            `
            : null
        }

        ${
          d
            ? html`
              <section class="card">
                <div class="head-row">
                  <h2>Storage (${d.Timezone} · ${d.NowLocal})</h2>
                  <details class="help-tip help-tip-inline">
                    <summary aria-label="Storage retention help" title="Storage retention help">${iconHelp}</summary>
                    <div class="help-tip-body">
                      <p>FIFO retention starts when audio usage exceeds <code>soft_cap_gb</code>, then removes the oldest audio chunks until usage reaches <code>low_watermark_gb</code>.</p>
                      <p>Pruning deletes audio files and marks chunks as deleted; transcripts, search segments, and metadata are preserved.</p>
                    </div>
                  </details>
                </div>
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
                    <div class="val">${d.EstDaysLeft}</div>
                    <div class="lbl">Est. headroom to soft cap</div>
                  </div>
                </div>
                <div class="bar"><div class="fill" style=${`width:${d.UsagePct.toFixed(1)}%`}></div></div>
                <p class="meta" style="margin:0.6rem 0 0;">
                  Oldest: ${formatDateTimeShort(d.Stats.oldest_chunk_utc, d.Timezone)} · Newest: ${formatDateTimeShort(d.Stats.newest_chunk_utc, d.Timezone)}
                </p>
              </section>

              <section class="card">
                <div class="head-row">
                  <h2>Transcription Queue</h2>
                  <button type="button" class="btn sm" id="btn-open-jobs">Inspect Jobs →</button>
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
                    <div class=${`val ${t.processing > 0 ? 'amber' : ''}`}>${t.processing.toLocaleString()}</div>
                    <div class="lbl">Processing now</div>
                  </div>
                  <div>
                    <div class="val">${t.avg_speed_rt && t.avg_speed_rt > 0 ? `${t.avg_speed_rt.toFixed(2)}× RT` : '—'}</div>
                    <div class="lbl">Avg speed · ETA ${
                      t.pending + t.processing === 0
                        ? 'caught up'
                        : t.eta_sec && t.eta_sec > 0
                          ? `~${formatHumanDuration(t.eta_sec)}`
                          : 'measuring…'
                    }</div>
                  </div>
                  <div>
                    <div class=${`val ${t.failed > 0 ? 'red' : ''}`}>${t.failed.toLocaleString()}</div>
                    <div class="lbl">Failed · ${t.segments.toLocaleString()} segments</div>
                  </div>
                </div>
                <div class="bar"><div class="fill green" style=${`width:${donePct.toFixed(1)}%`}></div></div>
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
                      (st) => html`
                        <tr>
                          <td><strong>${st.Name}</strong><br /><span class="meta">${st.ID} · ${st.BitrateKbps}k ${st.Channels}ch</span></td>
                          <td><span class=${`badge ${this.badgeClass(st.State.status)}`}>${st.State.status}</span></td>
                          <td>${st.State.current_show_name ? st.State.current_show_name : html`<span class="meta">—</span>`}</td>
                          <td>${formatBytes(st.Usage.total_bytes)}<br /><span class="meta">${st.Usage.chunk_count} chunks</span></td>
                          <td class="meta">${formatDateTimeShort(st.State.last_chunk_at_utc, d.Timezone)}</td>
                          <td>${st.State.reconnect_count}</td>
                          <td class="err">${st.State.last_error ? st.State.last_error : html`<span class="meta">—</span>`}</td>
                          <td>
                            <div class="group">
                              <button
                                type="button"
                                class="btn sm danger"
                                data-live=${st.ID}
                                title="Listen live in real time"
                              >${iconRadio} Live</button>
                              <button type="button" class="btn sm primary" data-listen=${st.ID}>${iconPlay} DVR</button>
                            </div>
                          </td>
                        </tr>
                      `,
                    )}
                  </tbody>
                </table>
              </section>
            `
            : null
        }
      </div>
    `;
  }
}

customElements.define('otr-status', OtrStatus);
