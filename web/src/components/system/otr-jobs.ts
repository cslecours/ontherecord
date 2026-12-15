import { html, type TemplateResult } from 'lit-html';
import { live } from 'lit-html/directives/live.js';
import {
  type EmbeddingStatus,
  fetchJobs,
  type JobsResponse,
  retryFailedJobs,
  retryJob,
  type SpeakerStatsResponse,
  triggerSpeakerBackfill,
  type WorkerNode,
} from '../../api';
import { navigateTo } from '../../dom';
import { iconPlay, iconRefresh } from '../../icons';
import { OtrElement } from '../../lib/element';
import {
  formatClock,
  formatDateISO,
  formatDateTimeShort,
  formatDuration,
  formatHumanDuration,
} from '../../lib/format';
import { isAbortError } from '../../lib/http';
import { queryCache, queryKeys } from '../../lib/query';
import { playerController } from '../../player-controller';
import { createSheet, sharedStyles } from '../../shared-styles';
import jobsCSS from './otr-jobs.css?inline';

const jobsSheet = createSheet(jobsCSS);

export class OtrJobs extends OtrElement {
  private stopPoll: (() => void) | null = null;
  private autoRefresh = true;
  private statusFilter = 'all';
  private stationFilter = '';
  private data: JobsResponse | null = null;
  private feedback = '';
  private feedbackErr = false;
  private loadError = '';

  constructor() {
    super([sharedStyles, jobsSheet]);
  }

  protected bindEvents(): void {
    this.root.addEventListener('click', (e) => {
      const target = e.target as HTMLElement | null;
      if (!target) return;

      if (target.closest('#btn-refresh')) {
        void this.refresh(true);
        return;
      }

      if (target.closest('#btn-auto')) {
        this.autoRefresh = !this.autoRefresh;
        this.syncPolling();
        this.renderView();
        return;
      }

      if (target.closest('#btn-retry-all')) {
        void this.handleRetryAll();
        return;
      }

      const workerGuideLink = target.closest<HTMLAnchorElement>('a[data-nav="/help#workers"]');
      if (workerGuideLink) {
        const me = e as MouseEvent;
        if (me.button === 0 && !me.metaKey && !me.ctrlKey && !me.shiftKey && !me.altKey) {
          e.preventDefault();
          navigateTo(this, '/help#workers');
        }
        return;
      }

      const statusBtn = target.closest<HTMLButtonElement>('[data-status]');
      if (statusBtn) {
        this.statusFilter = statusBtn.dataset.status!;
        this.renderView();
        void this.refresh(true);
        return;
      }

      const playBtn = target.closest<HTMLButtonElement>('[data-play-station]');
      if (playBtn) {
        const st = playBtn.dataset.playStation!;
        const at = playBtn.dataset.playAt!;
        const tz = this.data?.timezone || 'UTC';
        const dateStr = formatDateISO(Date.parse(at), tz);
        const params = new URLSearchParams({ station: st, date: dateStr, at });
        playerController.unlockAudio();
        void playerController.openFromRouteSearch(params.toString());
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
        this.renderView();
        void this.refresh(true);
      }
    });

    this.root.addEventListener('change', (e) => {
      const target = e.target as HTMLElement | null;
      if (target?.id === 'station-filter') {
        this.stationFilter = (target as HTMLSelectElement).value;
        void this.refresh(true);
      }
    });
  }

  protected onConnect(): void {
    void this.refresh();
    this.syncPolling();
  }

  protected onDisconnect(): void {
    this.stopPoll?.();
    this.stopPoll = null;
  }

  private syncPolling(): void {
    this.stopPoll?.();
    this.stopPoll = this.autoRefresh ? this.startPolling(() => this.refresh(true), 5_000) : null;
  }

  private async refresh(revalidate = false): Promise<void> {
    const filters = {
      status: this.statusFilter === 'all' ? '' : this.statusFilter,
      station: this.stationFilter,
      limit: 60,
    };
    const signal = this.nextRequestSignal('jobs');
    try {
      const key = queryKeys.jobsList(filters);
      const queryFn = (requestSignal: AbortSignal) =>
        fetchJobs({ ...filters, station: filters.station || undefined }, requestSignal);
      const data = revalidate
        ? await queryCache.refetch(key, queryFn, { signal })
        : await queryCache.fetch(key, queryFn, { signal });
      if (signal.aborted) return;
      this.data = data;
      this.loadError = '';
      this.renderView();
    } catch (err) {
      if (signal.aborted || isAbortError(err)) return;
      this.loadError = `Failed to load transcription jobs: ${(err as Error).message}`;
      this.renderView();
    }
  }

  private workerBadge(w: WorkerNode): { tone: string; label: string } {
    if (!w.online) {
      return { tone: 'muted', label: w.state === 'stopped' ? 'stopped' : 'offline' };
    }
    switch (w.state) {
      case 'working':
        return { tone: 'green', label: 'working' };
      case 'idle':
        return { tone: 'blue', label: 'idle' };
      case 'starting':
        return { tone: 'blue', label: 'starting' };
      case 'blackout':
        return { tone: 'amber', label: 'blackout' };
      case 'load_throttled':
        return { tone: 'amber', label: 'load throttled' };
      default:
        return { tone: 'muted', label: w.state || 'unknown' };
    }
  }

  private formatRelativeAge(iso: string, nowMs: number): string {
    const ms = Date.parse(iso);
    if (Number.isNaN(ms)) return '—';
    const sec = Math.max(0, Math.round((nowMs - ms) / 1000));
    if (sec < 10) return 'just now';
    if (sec < 60) return `${sec}s ago`;
    if (sec < 3600) return `${Math.floor(sec / 60)}m ago`;
    if (sec < 86400) return `${Math.floor(sec / 3600)}h ago`;
    return `${Math.floor(sec / 86400)}d ago`;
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

  private async handleRetryAll(): Promise<void> {
    try {
      const res = await retryFailedJobs();
      this.feedback = `Requeued ${res.requeued} failed chunk(s).`;
      this.feedbackErr = false;
      queryCache.invalidate(queryKeys.jobs);
      await this.refresh(true);
    } catch (err) {
      this.feedback = `Retry failed: ${(err as Error).message}`;
      this.feedbackErr = true;
      this.renderView();
    }
  }

  private async handleRetryOne(id: string): Promise<void> {
    try {
      await retryJob(id);
      this.feedback = `Requeued chunk ${id} for transcription.`;
      this.feedbackErr = false;
      queryCache.invalidate(queryKeys.jobs);
      await this.refresh(true);
    } catch (err) {
      this.feedback = `Retry failed: ${(err as Error).message}`;
      this.feedbackErr = true;
      this.renderView();
    }
  }

  protected override render(): TemplateResult {
    const d = this.data;
    if (!d) {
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
        </div>
      `;
    }

    const s = d.summary;
    const total = s.done + s.pending + s.processing + s.failed;
    const donePct = total > 0 ? Math.min(100, (s.done / total) * 100) : 0;
    const nowMs = Date.parse(d.now_utc) || Date.now();
    const tz = d.timezone || 'UTC';
    const stationNames = new Map(d.by_station.map((st) => [st.id, st.name]));

    const speedLabel =
      s.avg_speed_rt && s.avg_speed_rt > 0 ? `${s.avg_speed_rt.toFixed(2)}× RT` : '—';
    const etaLabel =
      s.pending + s.processing === 0
        ? 'Caught up'
        : s.eta_sec && s.eta_sec > 0
          ? `~${formatHumanDuration(s.eta_sec)}`
          : 'Measuring…';

    const workers = d.workers || [];
    const onlineCount = workers.filter((w) => w.online).length;

    const tabs: Array<{ key: string; label: string }> = [
      { key: 'all', label: 'Recent Activity' },
      { key: 'done', label: `Done (${s.done})` },
      { key: 'processing', label: `Active (${s.processing})` },
      { key: 'failed', label: `Failed (${s.failed})` },
      { key: 'pending', label: `Pending (${s.pending})` },
    ];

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

        <section class="card">
          <div class="head-row">
            <h2>Transcription Pipeline (${tz} · updated ${formatClock(nowMs, tz, true)})</h2>
            <div class="group">
              ${
                s.failed > 0
                  ? html`<button type="button" class="btn sm amber" id="btn-retry-all">${iconRefresh} Retry All Failed (${s.failed})</button>`
                  : null
              }
              <button type="button" class=${`btn sm ${this.autoRefresh ? 'active' : ''}`} id="btn-auto">
                Auto-refresh (5s): ${this.autoRefresh ? 'On' : 'Off'}
              </button>
              <button type="button" class="btn sm" id="btn-refresh">${iconRefresh} Refresh</button>
            </div>
          </div>

          <div class="stats-grid">
            <div>
              <div class="val green"><span>${s.done.toLocaleString()}</span> <span class="meta">/ ${total.toLocaleString()}</span></div>
              <div class="lbl">Chunks done (${donePct.toFixed(1)}% · ${formatHumanDuration(s.done_audio_sec)} audio)</div>
            </div>
            <div>
              <div class="val blue">${speedLabel}</div>
              <div class="lbl">Avg speed (last 30 chunks · ${s.chunks_last_hour ?? 0}/hr)</div>
            </div>
            <div>
              <div class="val">${formatHumanDuration(s.pending_audio_sec)}</div>
              <div class="lbl">Pending audio (${s.pending.toLocaleString()} queued, ${s.processing} active)</div>
            </div>
            <div>
              <div class=${`val ${s.pending === 0 ? 'green' : ''}`}>${etaLabel}</div>
              <div class="lbl">Est. time to clear backlog</div>
            </div>
            <div>
              <div class="val">${s.segments.toLocaleString()}</div>
              <div class="lbl">Searchable segments</div>
            </div>
            <div>
              <div class=${`val ${s.failed > 0 ? 'red' : ''}`}>${s.failed.toLocaleString()}</div>
              <div class="lbl">Failed chunks</div>
            </div>
          </div>

          <div class="bar"><div class="fill green" style=${`width:${donePct.toFixed(1)}%`}></div></div>
          ${
            this.feedback
              ? html`<div class=${`toast ${this.feedbackErr ? 'err' : 'ok'}`} style="margin-top:0.55rem;" role="status" aria-live="polite">${this.feedback}</div>`
              : null
          }
        </section>

        ${d.embeddings ? this.renderEmbeddingsCard(d.embeddings, tz) : null}
        ${d.speakers ? this.renderSpeakersCard(d.speakers) : null}

        <section class="card">
          <div class="head-row">
            <h2>Workers (${workers.length === 0 ? '0 seen' : `${onlineCount} online / ${workers.length}`})</h2>
          </div>
          <div>
            ${
              workers.length === 0
                ? html`<p class="meta" style="margin:0;">No transcription workers have checked in yet.</p>`
                : html`<div class="worker-grid">
                    ${workers.map((w) => {
                      const b = this.workerBadge(w);
                      const hw = [w.backend, w.device].filter(Boolean).join(' · ') || 'worker';
                      const speed = w.last_speed_rt > 0 ? `${w.last_speed_rt.toFixed(2)}× RT` : '—';
                      const load = w.host_load > 0 ? w.host_load.toFixed(2) : '—';
                      return html`
                        <div class=${`worker-card ${w.online ? '' : 'offline'}`}>
                          <div class="worker-top">
                            <div class="worker-id-wrap">
                              <strong class="worker-name">${w.worker_id}</strong>
                              <span class="badge muted">${hw}</span>
                              ${w.drain_only ? html`<span class="badge blue">burst</span>` : null}
                            </div>
                            <span class=${`badge ${b.tone}`}>${b.label}</span>
                          </div>
                          ${w.model_id ? html`<div class="worker-model">${w.model_id}</div>` : null}
                          ${w.state_detail ? html`<div class="worker-detail">${w.state_detail}</div>` : null}
                          <div class="worker-meta mono">
                            <span>Done: <strong>${w.chunks_completed.toLocaleString()}</strong></span>
                            <span>Last: <strong>${speed}</strong></span>
                            <span>Load: <strong>${load}</strong></span>
                            <span>Seen: ${this.formatRelativeAge(w.last_seen_at_utc, nowMs)}</span>
                          </div>
                        </div>
                      `;
                    })}
                  </div>`
            }
            ${
              total > 0 && onlineCount === 0
                ? html`<div class="empty-guide">
                    <div class="empty-guide-copy">
                      <span class="empty-guide-title">Chunks are waiting for a worker</span>
                      <span class="empty-guide-desc">Connect a transcriber to process recorded audio. Choose a worker setup and follow the copy-ready instructions.</span>
                    </div>
                    <a class="btn sm primary" href="/help#workers" data-nav="/help#workers">Connect Worker</a>
                  </div>`
                : null
            }
          </div>
        </section>

        <section class="card">
          <h2>Processing Now (${d.active.length})</h2>
          ${
            d.active.length === 0
              ? html`<p class="meta" style="margin:0;">
                  ${
                    s.pending > 0
                      ? 'No chunk currently claimed — worker may be polling, yielding to host load, or inside a blackout window.'
                      : 'Queue is empty — all recorded chunks have been transcribed.'
                  }
                </p>`
              : html`<div class="active-list">
                  ${d.active.map((j) => {
                    const claimedMs = j.claimed_at_utc ? Date.parse(j.claimed_at_utc) : null;
                    const elapsedSec = claimedMs ? Math.max(0, (nowMs - claimedMs) / 1000) : 0;
                    const pct = Math.max(0, Math.min(100, j.progress_pct || 0));
                    const stName = stationNames.get(j.station_id) || j.station_id;
                    return html`
                      <div class="active-card">
                        <div class="active-top">
                          <div>
                            <span class="badge blue">${stName}</span>
                            <span class="active-title" style="margin-left:0.4rem;">${j.show_name || 'Recorded Broadcast'}</span>
                          </div>
                          <div class="group">
                            <span class="badge amber">${j.stage || 'processing'}</span>
                            <span class="active-sub">${pct.toFixed(0)}%</span>
                          </div>
                        </div>
                        <div class="bar"><div class="fill amber" style=${`width:${Math.max(3, pct).toFixed(1)}%`}></div></div>
                        <div class="active-top active-sub">
                          <span>Broadcast: ${formatDateTimeShort(j.started_at_utc, tz)} (${formatDuration(j.duration_sec)})</span>
                          <span>Worker: <strong>${j.claimed_by || 'worker'}</strong> · Elapsed: ${formatDuration(elapsedSec)} · Attempt #${j.attempts}</span>
                        </div>
                      </div>
                    `;
                  })}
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
              ${d.by_station.map((st) => {
                const stTotal = st.done + st.pending + st.processing + st.failed;
                const pct = stTotal > 0 ? (st.done / stTotal) * 100 : 0;
                return html`
                  <tr class="clickable" data-filter-station=${st.id} title="Click to filter jobs below">
                    <td>
                      <strong>${st.name}</strong>
                      <span class="meta" style="margin-left:0.35rem;">P${st.priority}</span>
                      ${!st.transcribe ? html`<span class="badge muted" style="margin-left:0.35rem;">paused</span>` : null}
                    </td>
                    <td class="mono">
                      <span class="mini-bar"><span class="fill green" style=${`display:block;width:${pct.toFixed(1)}%`}></span></span>
                      ${pct.toFixed(0)}%
                    </td>
                    <td class="mono">${st.done}</td>
                    <td class="mono">${st.processing > 0 ? html`<span class="badge amber">${st.processing}</span>` : '0'}</td>
                    <td class="mono">${st.pending}</td>
                    <td class="mono">${st.failed > 0 ? html`<span class="badge red">${st.failed}</span>` : '0'}</td>
                    <td class="mono meta">${formatHumanDuration(st.pending_audio_sec)}</td>
                    <td class="mono">${st.segments.toLocaleString()}</td>
                  </tr>
                `;
              })}
            </tbody>
          </table>
        </section>

        <section class="card">
          <div class="head-row">
            <h2>Jobs (${d.jobs.length})</h2>
            <div class="group">
              <div class="tabs">
                ${tabs.map(
                  (t) =>
                    html`<button type="button" class=${`tab ${this.statusFilter === t.key ? 'active' : ''}`} data-status=${t.key}>${t.label}</button>`,
                )}
              </div>
              <select id="station-filter" title="Filter by station" .value=${live(this.stationFilter)}>
                <option value="">All stations</option>
                ${d.by_station.map(
                  (st) =>
                    html`<option value=${st.id} .selected=${live(st.id === this.stationFilter)}>${st.name}</option>`,
                )}
              </select>
            </div>
          </div>
          ${
            d.jobs.length === 0
              ? html`<p class="meta" style="margin:0;">No jobs match this filter.</p>`
              : html`<table>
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
                    ${d.jobs.map((j) => {
                      const stName = stationNames.get(j.station_id) || j.station_id;
                      return html`
                        <tr>
                          <td><span class=${`badge ${this.statusBadge(j.transcript_status)}`}>${j.transcript_status}</span></td>
                          <td>
                            <strong>${stName}</strong><br />
                            <span class="meta">${j.show_name || j.station_id}</span>
                          </td>
                          <td class="mono meta">${formatDateTimeShort(j.started_at_utc, tz)}</td>
                          <td class="mono">${formatDuration(j.duration_sec)}</td>
                          <td class="mono">${
                            j.transcribe_duration_sec > 0
                              ? html`${formatDuration(j.transcribe_duration_sec)}<br /><span class="meta">${j.speed_rt.toFixed(2)}× RT</span>`
                              : j.transcript_status === 'processing' && j.stage
                                ? html`<span class="meta">${j.stage} (${j.progress_pct.toFixed(0)}%)</span>`
                                : html`<span class="meta">—</span>`
                          }</td>
                          <td class="mono">${j.segments_count || 0}</td>
                          <td>${
                            j.error
                              ? html`<span class="err">${j.error}</span>`
                              : j.transcribed_at_utc
                                ? html`<span class="meta">${j.claimed_by || ''}<br />Done ${formatDateTimeShort(j.transcribed_at_utc, tz)}</span>`
                                : j.claimed_by
                                  ? html`<span class="meta">${j.claimed_by} (#${j.attempts})</span>`
                                  : html`<span class="meta">Queued</span>`
                          }</td>
                          <td>
                            <div class="group">
                              <button type="button" class="btn sm" data-play-station=${j.station_id} data-play-at=${j.started_at_utc} title="Open in Listen" aria-label="Open in Listen">${iconPlay}</button>
                              ${
                                j.transcript_status !== 'processing' &&
                                j.transcript_status !== 'pending'
                                  ? html`<button type="button" class="btn sm" data-retry=${j.id} title="Re-transcribe this chunk" aria-label="Re-transcribe this chunk">${iconRefresh}</button>`
                                  : null
                              }
                            </div>
                          </td>
                        </tr>
                      `;
                    })}
                  </tbody>
                </table>`
          }
        </section>
      </div>
    `;
  }

  private renderEmbeddingsCard(emb: EmbeddingStatus, tz: string): TemplateResult {
    const totalChunks = emb.embedded_chunks + emb.pending_chunks;
    const pct = totalChunks > 0 ? Math.min(100, (emb.embedded_chunks / totalChunks) * 100) : 0;

    let badgeClass = 'muted';
    let badgeLabel = 'Disabled';
    if (emb.enabled) {
      if (!emb.vector_ready) {
        badgeClass = 'red';
        badgeLabel = 'pgvector missing';
      } else if (emb.last_error) {
        badgeClass = 'red';
        badgeLabel = 'Error';
      } else if (emb.pending_chunks > 0) {
        badgeClass = 'blue';
        badgeLabel = 'Backfilling';
      } else {
        badgeClass = 'green';
        badgeLabel = 'Caught up';
      }
    }

    const lastEmbeddedLabel = emb.last_embedded_at_utc
      ? formatClock(Date.parse(emb.last_embedded_at_utc), tz, true)
      : emb.embedded_chunks > 0
        ? 'Indexed'
        : '—';

    return html`
      <section class="card">
        <div class="head-row">
          <h2>Semantic Index (ONNX Embedder)</h2>
          <div class="group">
            ${emb.model ? html`<span class="meta">${emb.model}</span>` : null}
            <span class=${`badge ${badgeClass}`}>${badgeLabel}</span>
          </div>
        </div>

        ${
          !emb.enabled
            ? html`<p class="meta" style="margin:0;">Semantic embeddings are disabled in configuration. Keyword and fuzzy search remain active.</p>`
            : html`
              <div class="stats-grid">
                <div>
                  <div class="val green"><span>${emb.embedded_chunks.toLocaleString()}</span> <span class="meta">/ ${totalChunks.toLocaleString()}</span></div>
                  <div class="lbl">Chunks embedded (${pct.toFixed(1)}%)</div>
                </div>
                <div>
                  <div class=${`val ${emb.pending_chunks > 0 ? 'blue' : 'green'}`}>${emb.pending_chunks.toLocaleString()}</div>
                  <div class="lbl">Pending chunks</div>
                </div>
                <div>
                  <div class="val">${emb.total_windows.toLocaleString()}</div>
                  <div class="lbl">Indexed 60s passages</div>
                </div>
                <div>
                  <div class="val">${lastEmbeddedLabel}</div>
                  <div class="lbl">Last embedded (${tz})</div>
                </div>
              </div>
              <div class="bar"><div class=${`fill ${emb.last_error ? 'amber' : 'green'}`} style=${`width:${pct.toFixed(1)}%`}></div></div>
              ${
                emb.last_error
                  ? html`<div class="toast err" style="margin-top:0.55rem;" role="status" aria-live="polite">${emb.last_error}</div>`
                  : null
              }
            `
        }
      </section>
    `;
  }

  private renderSpeakersCard(spk: SpeakerStatsResponse): TemplateResult {
    const st = spk.stats;
    const totalChunks = st.diarized_chunks + st.pending_chunks + st.failed_chunks;
    const pct = totalChunks > 0 ? Math.min(100, (st.diarized_chunks / totalChunks) * 100) : 0;

    const badgeClass = !spk.enabled
      ? 'idle'
      : !st.vector_ready
        ? 'amber'
        : st.failed_chunks > 0
          ? 'amber'
          : st.pending_chunks > 0
            ? 'blue'
            : st.diarized_chunks > 0
              ? 'green'
              : 'idle';
    const badgeLabel = !spk.enabled
      ? 'Disabled'
      : !st.vector_ready
        ? 'No pgvector'
        : st.pending_chunks > 0
          ? 'Diarizing'
          : st.failed_chunks > 0
            ? `${st.failed_chunks} failed`
            : st.diarized_chunks > 0
              ? 'Indexed'
              : 'Idle';

    const onBackfill = async () => {
      try {
        const res = await triggerSpeakerBackfill();
        this.feedback =
          res.queued > 0
            ? `Queued ${res.queued.toLocaleString()} chunk${res.queued === 1 ? '' : 's'} for speaker diarization.`
            : 'No additional undiarized chunks to queue.';
        this.feedbackErr = false;
        await this.refresh(true);
      } catch (err) {
        this.feedback = err instanceof Error ? err.message : 'Backfill failed';
        this.feedbackErr = true;
        this.renderView();
      }
    };

    return html`
      <section class="card">
        <div class="head-row">
          <h2>Speaker Index (ONNX Diarizer)</h2>
          <div class="group">
            ${
              spk.enabled && (st.eligible_chunks > 0 || st.failed_chunks > 0)
                ? html`<button type="button" class="btn sm" @click=${() => void onBackfill()}>
                    ${st.failed_chunks > 0 ? 'Retry / Backfill' : `Backfill (${st.eligible_chunks.toLocaleString()})`}
                  </button>`
                : null
            }
            <button
              type="button"
              class="btn sm"
              @click=${() => navigateTo(this, '/speakers')}
            >
              Open Speakers
            </button>
            <span class=${`badge ${badgeClass}`}>${badgeLabel}</span>
          </div>
        </div>

        ${
          !spk.enabled
            ? html`<p class="meta" style="margin:0;">Speaker diarization queueing is disabled in configuration.</p>`
            : html`
              <div class="stats-grid">
                <div>
                  <div class="val green"><span>${st.diarized_chunks.toLocaleString()}</span> <span class="meta">/ ${totalChunks.toLocaleString()}</span></div>
                  <div class="lbl">Chunks diarized (${pct.toFixed(1)}%)</div>
                </div>
                <div>
                  <div class=${`val ${st.pending_chunks > 0 ? 'blue' : 'green'}`}>${st.pending_chunks.toLocaleString()}</div>
                  <div class="lbl">Pending chunks</div>
                </div>
                <div>
                  <div class="val">${st.total_speakers.toLocaleString()} <span class="meta">(${st.named_speakers.toLocaleString()} named)</span></div>
                  <div class="lbl">Indexed speakers</div>
                </div>
                <div>
                  <div class=${`val ${st.failed_chunks > 0 ? 'amber' : ''}`}>${st.failed_chunks.toLocaleString()}</div>
                  <div class="lbl">Failed chunks</div>
                </div>
              </div>
              <div class="bar"><div class=${`fill ${st.failed_chunks > 0 ? 'amber' : 'green'}`} style=${`width:${pct.toFixed(1)}%`}></div></div>
            `
        }
      </section>
    `;
  }
}

customElements.define('otr-jobs', OtrJobs);
