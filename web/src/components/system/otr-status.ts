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
import { createSheet, sharedStyles } from '../../shared-styles';
import statusCSS from './otr-status.css?inline';

const statusSheet = createSheet(statusCSS);

export class OtrStatus extends OtrElement {
  private stopPoll: (() => void) | null = null;
  private data: StatusResponse | null = null;
  private loadError = '';

  constructor() {
    super([sharedStyles, statusSheet]);
  }

  protected bindEvents(): void {
    this.root.addEventListener('click', (e) => {
      const target = e.target as HTMLElement | null;
      if (!target) return;

      if (target.closest('#btn-open-pipelines')) {
        navigateTo(this, '/system/pipelines');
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

  private renderPipelinesOverview(d: StatusResponse): TemplateResult {
    const t = d.Transcription || { pending: 0, processing: 0, done: 0, failed: 0, segments: 0 };
    const txTotal = t.done + t.pending + t.processing + t.failed;
    const txPct = txTotal > 0 ? Math.min(100, (t.done / txTotal) * 100) : 0;
    const txBadge =
      t.failed > 0
        ? { tone: 'red', label: `${t.failed} failed` }
        : t.processing > 0
          ? { tone: 'amber', label: 'Active' }
          : t.pending > 0
            ? { tone: 'blue', label: 'Queued' }
            : { tone: 'green', label: 'Caught up' };

    const emb = d.Embeddings;
    const embProc = emb?.processing_chunks || 0;
    const embFail = emb?.failed_chunks || 0;
    const embTotal = emb ? emb.embedded_chunks + emb.pending_chunks + embProc + embFail : 0;
    const embPct = embTotal > 0 && emb ? Math.min(100, (emb.embedded_chunks / embTotal) * 100) : 0;
    const embBadge = !emb?.enabled
      ? { tone: 'muted', label: 'Disabled' }
      : !emb.vector_ready
        ? { tone: 'red', label: 'No pgvector' }
        : embFail > 0 || emb.last_error
          ? { tone: 'red', label: embFail > 0 ? `${embFail} failed` : 'Error' }
          : embProc > 0
            ? { tone: 'amber', label: 'Active' }
            : emb.pending_chunks > 0
              ? { tone: 'blue', label: 'Queued' }
              : { tone: 'green', label: 'Caught up' };

    const spk = d.Speakers;
    const spkSt = spk?.stats;
    const spkTotal = spkSt ? spkSt.diarized_chunks + spkSt.pending_chunks + spkSt.failed_chunks : 0;
    const spkPct =
      spkTotal > 0 && spkSt ? Math.min(100, (spkSt.diarized_chunks / spkTotal) * 100) : 0;
    const spkBadge = !spk?.enabled
      ? { tone: 'muted', label: 'Disabled' }
      : !spkSt?.vector_ready
        ? { tone: 'amber', label: 'No pgvector' }
        : spkSt.failed_chunks > 0
          ? { tone: 'red', label: `${spkSt.failed_chunks} failed` }
          : spkSt.pending_chunks > 0
            ? { tone: 'blue', label: 'Queued' }
            : spkSt.diarized_chunks > 0
              ? { tone: 'green', label: 'Caught up' }
              : { tone: 'muted', label: 'Idle' };

    const workersOnline = d.WorkersOnline ?? 0;
    const workersTotal = d.WorkersTotal ?? 0;

    return html`
      <section class="card">
        <div class="head-row">
          <h2>Processing Pipelines</h2>
          <div class="group">
            <span class=${`badge ${workersOnline > 0 ? 'green' : 'muted'}`}>
              ${workersOnline}/${workersTotal} worker${workersTotal === 1 ? '' : 's'} online
            </span>
            <button type="button" class="btn sm" id="btn-open-pipelines">
              Inspect Pipelines &amp; Jobs →
            </button>
          </div>
        </div>

        <div class="pipe-grid">
          <div class="pipe-stage">
            <div class="pipe-stage-head">
              <span class="pipe-stage-title"><span class="pipe-step">1</span> Transcription</span>
              <span class=${`badge ${txBadge.tone}`}>${txBadge.label}</span>
            </div>
            <div class="pipe-kpi">
              <span class="pipe-kpi-val">${txPct.toFixed(0)}%</span>
              <span class="pipe-kpi-sub">
                ${t.done.toLocaleString()} / ${txTotal.toLocaleString()} chunks
              </span>
            </div>
            <div class="bar"><div class="fill green" style=${`width:${txPct.toFixed(1)}%`}></div></div>
            <div class="pipe-meta">
              <span>Pending: <strong>${t.pending.toLocaleString()}</strong></span>
              <span>Active: <strong>${t.processing}</strong></span>
              <span>Speed: <strong>${t.avg_speed_rt && t.avg_speed_rt > 0 ? `${t.avg_speed_rt.toFixed(2)}× RT` : '—'}</strong></span>
              ${
                t.pending + t.processing > 0
                  ? html`<span>ETA: <strong>${t.eta_sec && t.eta_sec > 0 ? `~${formatHumanDuration(t.eta_sec)}` : 'measuring…'}</strong></span>`
                  : null
              }
            </div>
          </div>

          <div class="pipe-stage">
            <div class="pipe-stage-head">
              <span class="pipe-stage-title"><span class="pipe-step">2</span> Semantic Index</span>
              <span class=${`badge ${embBadge.tone}`}>${embBadge.label}</span>
            </div>
            ${
              emb?.enabled
                ? html`
                    <div class="pipe-kpi">
                      <span class="pipe-kpi-val">${embPct.toFixed(0)}%</span>
                      <span class="pipe-kpi-sub">
                        ${emb.embedded_chunks.toLocaleString()} / ${embTotal.toLocaleString()} chunks
                      </span>
                    </div>
                    <div class="bar">
                      <div
                        class=${`fill ${embFail > 0 || emb.last_error ? 'amber' : 'green'}`}
                        style=${`width:${embPct.toFixed(1)}%`}
                      ></div>
                    </div>
                    <div class="pipe-meta">
                      <span>Pending: <strong>${emb.pending_chunks.toLocaleString()}</strong></span>
                      <span>Passages: <strong>${emb.total_windows.toLocaleString()}</strong></span>
                      ${embFail > 0 ? html`<span>Failed: <strong>${embFail}</strong></span>` : null}
                    </div>
                  `
                : html`<p class="meta" style="margin:0;">Disabled in configuration.</p>`
            }
          </div>

          <div class="pipe-stage">
            <div class="pipe-stage-head">
              <span class="pipe-stage-title"><span class="pipe-step">3</span> Speaker Index</span>
              <span class=${`badge ${spkBadge.tone}`}>${spkBadge.label}</span>
            </div>
            ${
              spk?.enabled && spkSt
                ? html`
                    <div class="pipe-kpi">
                      <span class="pipe-kpi-val">${spkPct.toFixed(0)}%</span>
                      <span class="pipe-kpi-sub">
                        ${spkSt.diarized_chunks.toLocaleString()} / ${spkTotal.toLocaleString()} chunks
                      </span>
                    </div>
                    <div class="bar">
                      <div
                        class=${`fill ${spkSt.failed_chunks > 0 ? 'amber' : 'green'}`}
                        style=${`width:${spkPct.toFixed(1)}%`}
                      ></div>
                    </div>
                    <div class="pipe-meta">
                      <span>Pending: <strong>${spkSt.pending_chunks.toLocaleString()}</strong></span>
                      <span>
                        Speakers: <strong>${spkSt.named_speakers.toLocaleString()}</strong>/${spkSt.total_speakers.toLocaleString()} named
                      </span>
                    </div>
                  `
                : html`<p class="meta" style="margin:0;">Disabled in configuration.</p>`
            }
          </div>
        </div>
      </section>
    `;
  }

  protected override render(): TemplateResult {
    const d = this.data;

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
              ${this.renderPipelinesOverview(d)}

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
