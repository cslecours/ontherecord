import { html, type TemplateResult } from 'lit-html';
import type {
  EmbeddingStatus,
  JobsResponse,
  SpeakerStatsResponse,
  TranscriptionJob,
  WorkerNode,
} from '../../api';
import { iconRefresh } from '../../icons';
import {
  formatClock,
  formatDateTimeShort,
  formatDuration,
  formatHumanDuration,
} from '../../lib/format';
import { formatRelativeAge, stagePct, workerBadge, workerRoleBadge } from './jobs-helpers';

export interface PipelinesOverviewProps {
  data: JobsResponse;
  tz: string;
  nowMs: number;
  autoRefresh: boolean;
  feedback: string;
  feedbackErr: boolean;
}

export interface PipelinesOverviewCallbacks {
  onToggleAutoRefresh(): void;
  onRefresh(): void;
  onRetryAllFailed(): void;
  onRetryFailedEmbed(): void;
  onSpeakerBackfill(): void;
}

export interface WorkersSectionProps {
  workers: readonly WorkerNode[];
  totalChunks: number;
  nowMs: number;
}

export interface WorkersSectionCallbacks {
  onConnectWorker(e: MouseEvent): void;
}

export interface ActiveJobsSectionProps {
  active: readonly TranscriptionJob[];
  pendingCount: number;
  stationNames: ReadonlyMap<string, string>;
  tz: string;
  nowMs: number;
}

export function renderPipelinesOverview(
  props: PipelinesOverviewProps,
  cb: PipelinesOverviewCallbacks,
): TemplateResult {
  const { data, tz, nowMs, autoRefresh, feedback, feedbackErr } = props;
  return html`
    <section class="card">
      <div class="head-row">
        <h2>Processing Pipelines (${tz} · updated ${formatClock(nowMs, tz, true)})</h2>
        <div class="group">
          <button
            type="button"
            class=${`btn sm ${autoRefresh ? 'active' : ''}`}
            @click=${() => cb.onToggleAutoRefresh()}
          >
            Auto-refresh (5s): ${autoRefresh ? 'On' : 'Off'}
          </button>
          <button type="button" class="btn sm" @click=${() => cb.onRefresh()}>
            ${iconRefresh} Refresh
          </button>
        </div>
      </div>

      <div class="pipelines-grid">
        ${renderTranscriptionStage(data, cb.onRetryAllFailed)}
        ${renderEmbeddingsStage(data.embeddings, tz, cb.onRetryFailedEmbed)}
        ${renderSpeakersStage(data.speakers, cb.onSpeakerBackfill)}
      </div>

      ${
        feedback
          ? html`<div
              class=${`toast ${feedbackErr ? 'err' : 'ok'}`}
              style="margin-top:0.65rem;"
              role="status"
              aria-live="polite"
            >
              ${feedback}
            </div>`
          : null
      }
    </section>
  `;
}

export function renderWorkersSection(
  props: WorkersSectionProps,
  cb: WorkersSectionCallbacks,
): TemplateResult {
  const { workers, totalChunks, nowMs } = props;
  const onlineCount = workers.filter((w) => w.online).length;

  return html`
    <section class="card">
      <div class="head-row">
        <h2>
          Workers (${workers.length === 0 ? '0 seen' : `${onlineCount} online / ${workers.length}`})
        </h2>
      </div>
      <div>
        ${
          workers.length === 0
            ? html`<p class="meta" style="margin:0;">No workers have checked in yet.</p>`
            : html`<div class="worker-grid">
                ${workers.map((w) => {
                  const b = workerBadge(w);
                  const role = workerRoleBadge(w);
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
                        <span>Seen: ${formatRelativeAge(w.last_seen_at_utc, nowMs)}</span>
                      </div>
                    </div>
                  `;
                })}
              </div>`
        }
        ${
          totalChunks > 0 && onlineCount === 0
            ? html`<div class="empty-guide">
                <div class="empty-guide-copy">
                  <span class="empty-guide-title">Chunks are waiting for a worker</span>
                  <span class="empty-guide-desc">
                    Connect a transcriber to process recorded audio. Choose a worker setup and
                    follow the copy-ready instructions.
                  </span>
                </div>
                <a
                  class="btn sm primary"
                  href="/help#workers"
                  @click=${(e: MouseEvent) => cb.onConnectWorker(e)}
                >
                  Connect Worker
                </a>
              </div>`
            : null
        }
      </div>
    </section>
  `;
}

export function renderActiveJobsSection(props: ActiveJobsSectionProps): TemplateResult {
  const { active, pendingCount, stationNames, tz, nowMs } = props;

  return html`
    <section class="card">
      <h2>Processing Now (${active.length})</h2>
      ${
        active.length === 0
          ? html`<p class="meta" style="margin:0;">
              ${
                pendingCount > 0
                  ? 'No chunk currently claimed — worker may be polling, yielding to host load, or inside a blackout window.'
                  : 'Queue is empty — all recorded chunks have been transcribed.'
              }
            </p>`
          : html`<div class="active-list">
              ${active.map((j) => {
                const claimedMs = j.claimed_at_utc ? Date.parse(j.claimed_at_utc) : null;
                const elapsedSec = claimedMs ? Math.max(0, (nowMs - claimedMs) / 1000) : 0;
                const pct = Math.max(0, Math.min(100, j.progress_pct || 0));
                const stName = stationNames.get(j.station_id) || j.station_id;
                return html`
                  <div class="active-card">
                    <div class="active-top">
                      <div>
                        <span class="badge blue">${stName}</span>
                        <span class="active-title" style="margin-left:0.4rem;">
                          ${j.show_name || 'Recorded Broadcast'}
                        </span>
                      </div>
                      <div class="group">
                        <span class="badge amber">${j.stage || 'processing'}</span>
                        <span class="active-sub">${pct.toFixed(0)}%</span>
                      </div>
                    </div>
                    <div class="bar">
                      <div class="fill amber" style=${`width:${Math.max(3, pct).toFixed(1)}%`}></div>
                    </div>
                    <div class="active-top active-sub">
                      <span>
                        Broadcast: ${formatDateTimeShort(j.started_at_utc, tz)}
                        (${formatDuration(j.duration_sec)})
                      </span>
                      <span>
                        Worker: <strong>${j.claimed_by || 'worker'}</strong> · Elapsed:
                        ${formatDuration(elapsedSec)} · Attempt #${j.attempts}
                      </span>
                    </div>
                  </div>
                `;
              })}
            </div>`
      }
    </section>
  `;
}

function renderTranscriptionStage(d: JobsResponse, onRetryAllFailed: () => void): TemplateResult {
  const s = d.summary;
  const total = s.done + s.pending + s.processing + s.failed;
  const pct = stagePct(s.done, total);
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
        <span>
          Pending: <strong>${s.pending.toLocaleString()}</strong>
          (${formatHumanDuration(s.pending_audio_sec)})
        </span>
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
            ? html`<button
                type="button"
                class="btn sm amber"
                @click=${() => onRetryAllFailed()}
              >
                ${iconRefresh} Retry Failed (${s.failed})
              </button>`
            : null
        }
      </div>
    </div>
  `;
}

function renderEmbeddingsStage(
  emb: EmbeddingStatus | undefined,
  tz: string,
  onRetryFailedEmbed: () => void,
): TemplateResult {
  if (!emb) return html``;
  const proc = emb.processing_chunks || 0;
  const failed = emb.failed_chunks || 0;
  const total = emb.embedded_chunks + emb.pending_chunks + proc + failed;
  const pct = stagePct(emb.embedded_chunks, total);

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
          ? html`<p class="meta" style="margin:0;">
              Disabled in configuration. Keyword and fuzzy search remain active.
            </p>`
          : html`
              <div class="pipeline-kpi">
                <span class="pipeline-kpi-val">${pct.toFixed(1)}%</span>
                <span class="meta">
                  ${emb.embedded_chunks.toLocaleString()} / ${total.toLocaleString()} chunks
                </span>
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
              ${
                emb.last_error
                  ? html`<div class="err" style="font-size:var(--font-size-xs);">${emb.last_error}</div>`
                  : null
              }
              <div class="pipeline-foot">
                <span class="pipeline-model" title=${emb.model || ''}>
                  ${emb.model || 'ONNX Embedder'}
                </span>
                ${
                  failed > 0
                    ? html`<button
                        type="button"
                        class="btn sm amber"
                        @click=${() => onRetryFailedEmbed()}
                      >
                        ${iconRefresh} Retry Failed (${failed})
                      </button>`
                    : null
                }
              </div>
            `
      }
    </div>
  `;
}

function renderSpeakersStage(
  spk: SpeakerStatsResponse | undefined,
  onSpeakerBackfill: () => void,
): TemplateResult {
  if (!spk) return html``;
  const st = spk.stats;
  const total = st.diarized_chunks + st.pending_chunks + st.failed_chunks;
  const pct = stagePct(st.diarized_chunks, total);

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
                <span class="meta">
                  ${st.diarized_chunks.toLocaleString()} / ${total.toLocaleString()} chunks
                </span>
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
                <span>
                  Speakers: <strong>${st.total_speakers.toLocaleString()}</strong>
                  (${st.named_speakers} named)
                </span>
                <span>Failed: <strong>${st.failed_chunks.toLocaleString()}</strong></span>
              </div>
              <div class="pipeline-foot">
                <span class="pipeline-model">ONNX Speaker Diarizer</span>
                ${
                  st.eligible_chunks > 0 || st.failed_chunks > 0
                    ? html`<button
                        type="button"
                        class="btn sm"
                        @click=${() => onSpeakerBackfill()}
                      >
                        ${
                          st.failed_chunks > 0
                            ? 'Retry / Backfill'
                            : `Backfill (${st.eligible_chunks.toLocaleString()})`
                        }
                      </button>`
                    : null
                }
              </div>
            `
      }
    </div>
  `;
}
