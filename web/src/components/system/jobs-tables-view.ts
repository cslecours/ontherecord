import { html, type TemplateResult } from 'lit-html';
import { live } from 'lit-html/directives/live.js';
import type { JobStationSummary, JobsResponse, TranscriptionJob } from '../../api';
import { iconPlay, iconRefresh } from '../../icons';
import { formatDateTimeShort, formatDuration, formatHumanDuration } from '../../lib/format';
import { statusBadge } from './jobs-helpers';

export interface StationProgressProps {
  byStation: readonly JobStationSummary[];
}

export interface StationProgressCallbacks {
  onToggleStationFilter(stationId: string): void;
}

export interface ChunkJobsTableProps {
  summary: JobsResponse['summary'];
  byStation: readonly JobStationSummary[];
  jobs: readonly TranscriptionJob[];
  stationNames: ReadonlyMap<string, string>;
  statusFilter: string;
  stationFilter: string;
  tz: string;
}

export interface ChunkJobsTableCallbacks {
  onStatusFilterChange(status: string): void;
  onStationFilterChange(stationId: string): void;
  onPlayChunk(stationId: string, startedAtUtc: string): void;
  onRetryJob(jobId: string): void;
  onRetryEmbedJob(jobId: string): void;
  onRetrySpeakerJob(jobId: string): void;
}

export function renderStationProgressSection(
  props: StationProgressProps,
  cb: StationProgressCallbacks,
): TemplateResult {
  return html`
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
          ${props.byStation.map((st) => {
            const stTotal = st.done + st.pending + st.processing + st.failed;
            const pct = stTotal > 0 ? (st.done / stTotal) * 100 : 0;
            return html`
              <tr
                class="clickable"
                title="Click to filter jobs below"
                @click=${() => cb.onToggleStationFilter(st.id)}
              >
                <td>
                  <strong>${st.name}</strong>
                  <span class="meta" style="margin-left:0.35rem;">P${st.priority}</span>
                  ${
                    !st.transcribe
                      ? html`<span class="badge muted" style="margin-left:0.35rem;">paused</span>`
                      : null
                  }
                </td>
                <td class="mono">
                  <span class="mini-bar">
                    <span class="fill green" style=${`display:block;width:${pct.toFixed(1)}%`}></span>
                  </span>
                  ${pct.toFixed(0)}%
                </td>
                <td class="mono">${st.done}</td>
                <td class="mono">
                  ${st.processing > 0 ? html`<span class="badge amber">${st.processing}</span>` : '0'}
                </td>
                <td class="mono">${st.pending}</td>
                <td class="mono">
                  ${st.failed > 0 ? html`<span class="badge red">${st.failed}</span>` : '0'}
                </td>
                <td class="mono meta">${formatHumanDuration(st.pending_audio_sec)}</td>
                <td class="mono">${st.segments.toLocaleString()}</td>
              </tr>
            `;
          })}
        </tbody>
      </table>
    </section>
  `;
}

export function renderChunkJobsSection(
  props: ChunkJobsTableProps,
  cb: ChunkJobsTableCallbacks,
): TemplateResult {
  const { summary: s, byStation, jobs, stationNames, statusFilter, stationFilter, tz } = props;

  const tabs: Array<{ key: string; label: string }> = [
    { key: 'all', label: 'Recent Activity' },
    { key: 'done', label: `Done (${s.done})` },
    { key: 'processing', label: `Active (${s.processing})` },
    { key: 'failed', label: `Failed (${s.failed})` },
    { key: 'pending', label: `Pending (${s.pending})` },
  ];

  return html`
    <section class="card">
      <div class="head-row">
        <h2>Chunk Jobs (${jobs.length})</h2>
        <div class="group">
          <div class="tabs">
            ${tabs.map(
              (t) => html`<button
                type="button"
                class=${`tab ${statusFilter === t.key ? 'active' : ''}`}
                @click=${() => cb.onStatusFilterChange(t.key)}
              >
                ${t.label}
              </button>`,
            )}
          </div>
          <select
            title="Filter by station"
            .value=${live(stationFilter)}
            @change=${(e: Event) => cb.onStationFilterChange((e.target as HTMLSelectElement).value)}
          >
            <option value="">All stations</option>
            ${byStation.map(
              (st) => html`<option value=${st.id} .selected=${live(st.id === stationFilter)}>
                ${st.name}
              </option>`,
            )}
          </select>
        </div>
      </div>
      ${
        jobs.length === 0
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
                ${jobs.map((j) => {
                  const stName = stationNames.get(j.station_id) || j.station_id;
                  const anyErr = j.error || j.embed_error || j.speaker_error;
                  return html`
                    <tr>
                      <td>${renderChunkStagePills(j)}</td>
                      <td>
                        <strong>${stName}</strong><br />
                        <span class="meta">${j.show_name || j.station_id}</span>
                      </td>
                      <td class="mono meta">${formatDateTimeShort(j.started_at_utc, tz)}</td>
                      <td class="mono">${formatDuration(j.duration_sec)}</td>
                      <td class="mono">
                        ${
                          j.transcribe_duration_sec > 0
                            ? html`${formatDuration(j.transcribe_duration_sec)}<br /><span
                                class="meta"
                                >${j.speed_rt.toFixed(2)}× RT</span
                              >`
                            : j.transcript_status === 'processing' && j.stage
                              ? html`<span class="meta"
                                  >${j.stage} (${j.progress_pct.toFixed(0)}%)</span
                                >`
                              : html`<span class="meta">—</span>`
                        }
                      </td>
                      <td class="mono">${j.segments_count || 0}</td>
                      <td>
                        ${
                          anyErr
                            ? html`<span class="err">${anyErr}</span>`
                            : j.transcribed_at_utc
                              ? html`<span class="meta"
                                  >${j.claimed_by || ''}<br />Done
                                  ${formatDateTimeShort(j.transcribed_at_utc, tz)}</span
                                >`
                              : j.claimed_by
                                ? html`<span class="meta">${j.claimed_by} (#${j.attempts})</span>`
                                : html`<span class="meta">Queued</span>`
                        }
                      </td>
                      <td>
                        <div class="group">
                          <button
                            type="button"
                            class="btn sm"
                            title="Open in Listen"
                            aria-label="Open in Listen"
                            @click=${() => cb.onPlayChunk(j.station_id, j.started_at_utc)}
                          >
                            ${iconPlay}
                          </button>
                          ${
                            j.transcript_status !== 'processing' &&
                            j.transcript_status !== 'pending'
                              ? html`<button
                                  type="button"
                                  class="btn sm"
                                  title="Re-transcribe this chunk"
                                  aria-label="Re-transcribe this chunk"
                                  @click=${() => cb.onRetryJob(j.id)}
                                >
                                  ${iconRefresh}
                                </button>`
                              : null
                          }
                          ${
                            j.embed_status === 'failed'
                              ? html`<button
                                  type="button"
                                  class="btn sm amber"
                                  title="Retry semantic embedding"
                                  @click=${() => cb.onRetryEmbedJob(j.id)}
                                >
                                  EMB
                                </button>`
                              : null
                          }
                          ${
                            j.speaker_status === 'failed'
                              ? html`<button
                                  type="button"
                                  class="btn sm amber"
                                  title="Retry speaker diarization"
                                  @click=${() => cb.onRetrySpeakerJob(j.id)}
                                >
                                  SPK
                                </button>`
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
  `;
}

function renderChunkStagePills(j: TranscriptionJob): TemplateResult {
  const txTone = statusBadge(j.transcript_status);
  const embSt = j.embed_status && j.embed_status !== 'none' ? j.embed_status : '';
  const spkSt = j.speaker_status && j.speaker_status !== 'none' ? j.speaker_status : '';
  return html`
    <div class="stage-pills">
      <span
        class=${`badge stage-pill ${txTone}`}
        title=${
          j.error
            ? `Transcription: ${j.transcript_status} — ${j.error}`
            : `Transcription: ${j.transcript_status}`
        }
      >
        TX
      </span>
      ${
        embSt
          ? html`<span
              class=${`badge stage-pill ${statusBadge(embSt)}`}
              title=${
                j.embed_error
                  ? `Semantic embed: ${embSt} — ${j.embed_error}`
                  : `Semantic embed: ${embSt}`
              }
            >
              EMB
            </span>`
          : null
      }
      ${
        spkSt
          ? html`<span
              class=${`badge stage-pill ${statusBadge(spkSt)}`}
              title=${
                j.speaker_error
                  ? `Speaker diarization: ${spkSt} — ${j.speaker_error}`
                  : `Speaker diarization: ${spkSt}`
              }
            >
              SPK
            </span>`
          : null
      }
    </div>
  `;
}
