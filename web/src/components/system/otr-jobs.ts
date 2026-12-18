import { html, type TemplateResult } from 'lit-html';
import { live } from 'lit-html/directives/live.js';
import {
  type EmbeddingStatus,
  fetchJobs,
  type JobsResponse,
  retryEmbedJob,
  retryFailedEmbedJobs,
  retryFailedJobs,
  retryJob,
  retrySpeakerJob,
  type SpeakerStatsResponse,
  type TranscriptionJob,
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

      if (target.closest('#btn-retry-embed-failed')) {
        void this.handleRetryFailedEmbed();
        return;
      }

      if (target.closest('#btn-speaker-backfill')) {
        void this.handleSpeakerBackfill();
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

      const retryEmbedBtn = target.closest<HTMLButtonElement>('[data-retry-embed]');
      if (retryEmbedBtn) {
        void this.handleRetryEmbedOne(retryEmbedBtn.dataset.retryEmbed!);
        return;
      }

      const retrySpeakerBtn = target.closest<HTMLButtonElement>('[data-retry-speaker]');
      if (retrySpeakerBtn) {
        void this.handleRetrySpeakerOne(retrySpeakerBtn.dataset.retrySpeaker!);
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
      this.loadError = `Failed to load pipeline jobs: ${(err as Error).message}`;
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

  private workerRoleBadge(w: WorkerNode): { tone: string; label: string } {
    if (w.backend === 'embedder') return { tone: 'blue', label: 'embedder' };
    if (w.backend === 'diarizer') return { tone: 'amber', label: 'diarizer' };
    const hw = [w.backend, w.device].filter(Boolean).join(' · ') || 'transcriber';
    return { tone: 'muted', label: hw };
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

  private statusBadge(status?: string): string {
    switch (status) {
      case 'done':
        return 'green';
      case 'processing':
        return 'amber';
      case 'pending':
        return 'blue';
      case 'failed':
        return 'red';
      default:
        return 'muted';
    }
  }

  private async handleRetryAll(): Promise<void> {
    try {
      const res = await retryFailedJobs();
      this.feedback = `Requeued ${res.requeued} failed transcription chunk(s).`;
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

  private async handleRetryFailedEmbed(): Promise<void> {
    try {
      const res = await retryFailedEmbedJobs();
      this.feedback = `Requeued ${res.requeued} failed embedding chunk(s).`;
      this.feedbackErr = false;
      queryCache.invalidate(queryKeys.jobs);
      await this.refresh(true);
    } catch (err) {
      this.feedback = `Embed retry failed: ${(err as Error).message}`;
      this.feedbackErr = true;
      this.renderView();
    }
  }

  private async handleRetryEmbedOne(id: string): Promise<void> {
    try {
      await retryEmbedJob(id);
      this.feedback = `Requeued chunk ${id} for semantic embedding.`;
      this.feedbackErr = false;
      queryCache.invalidate(queryKeys.jobs);
      await this.refresh(true);
    } catch (err) {
      this.feedback = `Embed retry failed: ${(err as Error).message}`;
      this.feedbackErr = true;
      this.renderView();
    }
  }

  private async handleRetrySpeakerOne(id: string): Promise<void> {
    try {
      await retrySpeakerJob(id);
      this.feedback = `Requeued chunk ${id} for speaker diarization.`;
      this.feedbackErr = false;
      queryCache.invalidate(queryKeys.jobs);
      queryCache.invalidate(queryKeys.speakers);
      await this.refresh(true);
    } catch (err) {
      this.feedback = `Speaker retry failed: ${(err as Error).message}`;
      this.feedbackErr = true;
      this.renderView();
    }
  }

  private async handleSpeakerBackfill(): Promise<void> {
    try {
      const res = await triggerSpeakerBackfill();
      this.feedback =
        res.queued > 0
          ? `Queued ${res.queued.toLocaleString()} chunk${res.queued === 1 ? '' : 's'} for speaker diarization.`
          : 'No additional undiarized chunks to queue.';
      this.feedbackErr = false;
      queryCache.invalidate(queryKeys.jobs);
      queryCache.invalidate(queryKeys.speakers);
      await this.refresh(true);
    } catch (err) {
      this.feedback = err instanceof Error ? err.message : 'Backfill failed';
      this.feedbackErr = true;
      this.renderView();
    }
  }

  private renderTranscriptionStage(d: JobsResponse): TemplateResult {
    const s = d.summary;
    const total = s.done + s.pending + s.processing + s.failed;
    const pct = total > 0 ? Math.min(100, (s.done / total) * 100) : 0;
    const speedLabel =
      s.avg_speed_rt && s.avg_speed_rt > 0 ? `${s.avg_speed_rt.toFixed(2)}× RT` : '—';
    const etaLabel =
      s.pending + s.processing === 0
        ? 'Caught up'
        : s.eta_sec && s.eta_sec > 0
          ? `~${formatHumanDuration(s.eta_sec)}`
          : 'Measuring…';

    const badge =
      s.failed > 0
        ? { tone: 'red', label: `${s.failed} failed` }
        : s.processing > 0
          ? { tone: 'amber', label: 'Active' }
          : s.pending > 0
            ? { tone: 'blue', label: 'Queued' }
            : { tone: 'green', label: 'Caught up' };

    return html`
      <div class="pipeline-card">
        <div class="pipeline-head">
          <span class="pipeline-title"><span class="pipeline-step">1</span> Transcription</span>
          <span class=${`badge ${badge.tone}`}>${badge.label}</span>
        </div>
        <div class="pipeline-kpi">
          <span class="pipeline-kpi-val">${pct.toFixed(1)}%</span>
          <span class="meta">${s.done.toLocaleString()} / ${total.toLocaleString()} chunks</span>
        </div>
        <div class="bar"><div class="fill green" style=${`width:${pct.toFixed(1)}%`}></div></div>
        <div class="pipeline-metrics">
          <span>Pending: <strong>${s.pending.toLocaleString()}</strong> (${formatHumanDuration(s.pending_audio_sec)})</span>
          <span>Active: <strong>${s.processing}</strong></span>
          <span>Speed: <strong>${speedLabel}</strong> (${s.chunks_last_hour ?? 0}/hr)</span>
          <span>ETA: <strong>${etaLabel}</strong></span>
          <span>Segments: <strong>${s.segments.toLocaleString()}</strong></span>
          <span>Failed: <strong>${s.failed.toLocaleString()}</strong></span>
        </div>
        <div class="pipeline-foot">
          <span class="pipeline-model">Whisper audio-to-text</span>
          ${
            s.failed > 0
              ? html`<button type="button" class="btn sm amber" id="btn-retry-all">${iconRefresh} Retry Failed (${s.failed})</button>`
              : null
          }
        </div>
      </div>
    `;
  }

  private renderEmbeddingsStage(emb: EmbeddingStatus | undefined, tz: string): TemplateResult {
    if (!emb) return html``;
    const proc = emb.processing_chunks || 0;
    const failed = emb.failed_chunks || 0;
    const total = emb.embedded_chunks + emb.pending_chunks + proc + failed;
    const pct = total > 0 ? Math.min(100, (emb.embedded_chunks / total) * 100) : 0;

    const badge = !emb.enabled
      ? { tone: 'muted', label: 'Disabled' }
      : !emb.vector_ready
        ? { tone: 'red', label: 'No pgvector' }
        : failed > 0 || emb.last_error
          ? { tone: 'red', label: failed > 0 ? `${failed} failed` : 'Error' }
          : proc > 0
            ? { tone: 'amber', label: 'Active' }
            : emb.pending_chunks > 0
              ? { tone: 'blue', label: 'Queued' }
              : { tone: 'green', label: 'Caught up' };

    const lastEmbeddedLabel = emb.last_embedded_at_utc
      ? formatClock(Date.parse(emb.last_embedded_at_utc), tz, true)
      : emb.embedded_chunks > 0
        ? 'Indexed'
        : '—';

    return html`
      <div class="pipeline-card">
        <div class="pipeline-head">
          <span class="pipeline-title"><span class="pipeline-step">2</span> Semantic Index</span>
          <span class=${`badge ${badge.tone}`}>${badge.label}</span>
        </div>
        ${
          !emb.enabled
            ? html`<p class="meta" style="margin:0;">Disabled in configuration. Keyword and fuzzy search remain active.</p>`
            : html`
                <div class="pipeline-kpi">
                  <span class="pipeline-kpi-val">${pct.toFixed(1)}%</span>
                  <span class="meta">${emb.embedded_chunks.toLocaleString()} / ${total.toLocaleString()} chunks</span>
                </div>
                <div class="bar">
                  <div
                    class=${`fill ${failed > 0 || emb.last_error ? 'amber' : 'green'}`}
                    style=${`width:${pct.toFixed(1)}%`}
                  ></div>
                </div>
                <div class="pipeline-metrics">
                  <span>Pending: <strong>${emb.pending_chunks.toLocaleString()}</strong></span>
                  <span>Active: <strong>${proc.toLocaleString()}</strong></span>
                  <span>Passages: <strong>${emb.total_windows.toLocaleString()}</strong></span>
                  <span>Last: <strong>${lastEmbeddedLabel}</strong></span>
                  <span>Failed: <strong>${failed.toLocaleString()}</strong></span>
                </div>
                ${emb.last_error ? html`<div class="err" style="font-size:var(--font-size-xs);">${emb.last_error}</div>` : null}
                <div class="pipeline-foot">
                  <span class="pipeline-model" title=${emb.model || ''}>${emb.model || 'ONNX Embedder'}</span>
                  ${
                    failed > 0
                      ? html`<button type="button" class="btn sm amber" id="btn-retry-embed-failed">${iconRefresh} Retry Failed (${failed})</button>`
                      : null
                  }
                </div>
              `
        }
      </div>
    `;
  }

  private renderSpeakersStage(spk: SpeakerStatsResponse | undefined): TemplateResult {
    if (!spk) return html``;
    const st = spk.stats;
    const total = st.diarized_chunks + st.pending_chunks + st.failed_chunks;
    const pct = total > 0 ? Math.min(100, (st.diarized_chunks / total) * 100) : 0;

    const badge = !spk.enabled
      ? { tone: 'muted', label: 'Disabled' }
      : !st.vector_ready
        ? { tone: 'amber', label: 'No pgvector' }
        : st.failed_chunks > 0
          ? { tone: 'red', label: `${st.failed_chunks} failed` }
          : st.pending_chunks > 0
            ? { tone: 'blue', label: 'Queued' }
            : st.diarized_chunks > 0
              ? { tone: 'green', label: 'Caught up' }
              : { tone: 'muted', label: 'Idle' };

    return html`
      <div class="pipeline-card">
        <div class="pipeline-head">
          <span class="pipeline-title"><span class="pipeline-step">3</span> Speaker Index</span>
          <span class=${`badge ${badge.tone}`}>${badge.label}</span>
        </div>
        ${
          !spk.enabled
            ? html`<p class="meta" style="margin:0;">Disabled in configuration.</p>`
            : html`
                <div class="pipeline-kpi">
                  <span class="pipeline-kpi-val">${pct.toFixed(1)}%</span>
                  <span class="meta">${st.diarized_chunks.toLocaleString()} / ${total.toLocaleString()} chunks</span>
                </div>
                <div class="bar">
                  <div
                    class=${`fill ${st.failed_chunks > 0 ? 'amber' : 'green'}`}
                    style=${`width:${pct.toFixed(1)}%`}
                  ></div>
                </div>
                <div class="pipeline-metrics">
                  <span>Pending: <strong>${st.pending_chunks.toLocaleString()}</strong></span>
                  <span>Eligible: <strong>${st.eligible_chunks.toLocaleString()}</strong></span>
                  <span>Speakers: <strong>${st.total_speakers.toLocaleString()}</strong> (${st.named_speakers} named)</span>
                  <span>Failed: <strong>${st.failed_chunks.toLocaleString()}</strong></span>
                </div>
                <div class="pipeline-foot">
                  <span class="pipeline-model">ONNX Speaker Diarizer</span>
                  ${
                    st.eligible_chunks > 0 || st.failed_chunks > 0
                      ? html`<button type="button" class="btn sm" id="btn-speaker-backfill">
                          ${st.failed_chunks > 0 ? 'Retry / Backfill' : `Backfill (${st.eligible_chunks.toLocaleString()})`}
                        </button>`
                      : null
                  }
                </div>
              `
        }
      </div>
    `;
  }

  private renderChunkStagePills(j: TranscriptionJob): TemplateResult {
    const txTone = this.statusBadge(j.transcript_status);
    const embSt = j.embed_status && j.embed_status !== 'none' ? j.embed_status : '';
    const spkSt = j.speaker_status && j.speaker_status !== 'none' ? j.speaker_status : '';
    return html`
      <div class="stage-pills">
        <span
          class=${`badge stage-pill ${txTone}`}
          title=${j.error ? `Transcription: ${j.transcript_status} — ${j.error}` : `Transcription: ${j.transcript_status}`}
        >
          TX
        </span>
        ${
          embSt
            ? html`<span
                class=${`badge stage-pill ${this.statusBadge(embSt)}`}
                title=${j.embed_error ? `Semantic embed: ${embSt} — ${j.embed_error}` : `Semantic embed: ${embSt}`}
              >
                EMB
              </span>`
            : null
        }
        ${
          spkSt
            ? html`<span
                class=${`badge stage-pill ${this.statusBadge(spkSt)}`}
                title=${j.speaker_error ? `Speaker diarization: ${spkSt} — ${j.speaker_error}` : `Speaker diarization: ${spkSt}`}
              >
                SPK
              </span>`
            : null
        }
      </div>
    `;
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
    const nowMs = Date.parse(d.now_utc) || Date.now();
    const tz = d.timezone || 'UTC';
    const stationNames = new Map(d.by_station.map((st) => [st.id, st.name]));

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
            <h2>Processing Pipelines (${tz} · updated ${formatClock(nowMs, tz, true)})</h2>
            <div class="group">
              <button type="button" class=${`btn sm ${this.autoRefresh ? 'active' : ''}`} id="btn-auto">
                Auto-refresh (5s): ${this.autoRefresh ? 'On' : 'Off'}
              </button>
              <button type="button" class="btn sm" id="btn-refresh">${iconRefresh} Refresh</button>
            </div>
          </div>

          <div class="pipelines-grid">
            ${this.renderTranscriptionStage(d)}
            ${this.renderEmbeddingsStage(d.embeddings, tz)}
            ${this.renderSpeakersStage(d.speakers)}
          </div>

          ${
            this.feedback
              ? html`<div class=${`toast ${this.feedbackErr ? 'err' : 'ok'}`} style="margin-top:0.65rem;" role="status" aria-live="polite">${this.feedback}</div>`
              : null
          }
        </section>

        <section class="card">
          <div class="head-row">
            <h2>Workers (${workers.length === 0 ? '0 seen' : `${onlineCount} online / ${workers.length}`})</h2>
          </div>
          <div>
            ${
              workers.length === 0
                ? html`<p class="meta" style="margin:0;">No workers have checked in yet.</p>`
                : html`<div class="worker-grid">
                    ${workers.map((w) => {
                      const b = this.workerBadge(w);
                      const role = this.workerRoleBadge(w);
                      const speed = w.last_speed_rt > 0 ? `${w.last_speed_rt.toFixed(2)}× RT` : '—';
                      const load = w.host_load > 0 ? w.host_load.toFixed(2) : '—';
                      return html`
                        <div class=${`worker-card ${w.online ? '' : 'offline'}`}>
                          <div class="worker-top">
                            <div class="worker-id-wrap">
                              <strong class="worker-name">${w.worker_id}</strong>
                              <span class=${`badge ${role.tone}`}>${role.label}</span>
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
            <h2>Chunk Jobs (${d.jobs.length})</h2>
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
                      <th>Stages</th>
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
                      const anyErr = j.error || j.embed_error || j.speaker_error;
                      return html`
                        <tr>
                          <td>${this.renderChunkStagePills(j)}</td>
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
                            anyErr
                              ? html`<span class="err">${anyErr}</span>`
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
                              ${
                                j.embed_status === 'failed'
                                  ? html`<button type="button" class="btn sm amber" data-retry-embed=${j.id} title="Retry semantic embedding">EMB</button>`
                                  : null
                              }
                              ${
                                j.speaker_status === 'failed'
                                  ? html`<button type="button" class="btn sm amber" data-retry-speaker=${j.id} title="Retry speaker diarization">SPK</button>`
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
}

customElements.define('otr-jobs', OtrJobs);
