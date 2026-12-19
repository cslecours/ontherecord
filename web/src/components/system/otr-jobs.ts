import { html, type TemplateResult } from 'lit-html';
import {
  fetchJobs,
  type JobsResponse,
  retryEmbedJob,
  retryFailedEmbedJobs,
  retryFailedJobs,
  retryJob,
  retrySpeakerJob,
  triggerSpeakerBackfill,
} from '../../api';
import { navigateTo } from '../../dom';
import { OtrElement } from '../../lib/element';
import { formatDateISO } from '../../lib/format';
import { isAbortError } from '../../lib/http';
import { queryCache, queryKeys } from '../../lib/query';
import { playerController } from '../../player-controller';
import { createSheet, sharedStyles } from '../../shared-styles';
import {
  renderActiveJobsSection,
  renderPipelinesOverview,
  renderWorkersSection,
} from './jobs-pipelines-view';
import { renderChunkJobsSection, renderStationProgressSection } from './jobs-tables-view';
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

  private async runAction(
    task: () => Promise<string>,
    opts: { invalidate?: readonly (readonly unknown[])[]; errorPrefix?: string } = {},
  ): Promise<void> {
    try {
      this.feedback = await task();
      this.feedbackErr = false;
      for (const key of opts.invalidate ?? [queryKeys.jobs]) {
        queryCache.invalidate(key);
      }
      await this.refresh(true);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.feedback = opts.errorPrefix ? `${opts.errorPrefix}: ${msg}` : msg;
      this.feedbackErr = true;
      this.renderView();
    }
  }

  private playChunk(stationId: string, startedAtUtc: string): void {
    const tz = this.data?.timezone || 'UTC';
    const dateStr = formatDateISO(Date.parse(startedAtUtc), tz);
    const params = new URLSearchParams({ station: stationId, date: dateStr, at: startedAtUtc });
    playerController.unlockAudio();
    void playerController.openFromRouteSearch(params.toString());
  }

  private handleConnectWorkerClick(e: MouseEvent): void {
    if (e.button === 0 && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey) {
      e.preventDefault();
      navigateTo(this, '/help#workers');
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
    const nowMs = Date.parse(d.now_utc) || Date.now();
    const tz = d.timezone || 'UTC';
    const stationNames = new Map(d.by_station.map((st) => [st.id, st.name]));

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

        ${renderPipelinesOverview(
          {
            data: d,
            tz,
            nowMs,
            autoRefresh: this.autoRefresh,
            feedback: this.feedback,
            feedbackErr: this.feedbackErr,
          },
          {
            onToggleAutoRefresh: () => {
              this.autoRefresh = !this.autoRefresh;
              this.syncPolling();
              this.renderView();
            },
            onRefresh: () => void this.refresh(true),
            onRetryAllFailed: () =>
              void this.runAction(
                async () => {
                  const res = await retryFailedJobs();
                  return `Requeued ${res.requeued} failed transcription chunk(s).`;
                },
                { errorPrefix: 'Retry failed' },
              ),
            onRetryFailedEmbed: () =>
              void this.runAction(
                async () => {
                  const res = await retryFailedEmbedJobs();
                  return `Requeued ${res.requeued} failed embedding chunk(s).`;
                },
                { errorPrefix: 'Embed retry failed' },
              ),
            onSpeakerBackfill: () =>
              void this.runAction(
                async () => {
                  const res = await triggerSpeakerBackfill();
                  return res.queued > 0
                    ? `Queued ${res.queued.toLocaleString()} chunk${res.queued === 1 ? '' : 's'} for speaker diarization.`
                    : 'No additional undiarized chunks to queue.';
                },
                { invalidate: [queryKeys.jobs, queryKeys.speakers] },
              ),
          },
        )}

        ${renderWorkersSection(
          { workers: d.workers || [], totalChunks: total, nowMs },
          { onConnectWorker: (e) => this.handleConnectWorkerClick(e) },
        )}

        ${renderActiveJobsSection({
          active: d.active,
          pendingCount: s.pending,
          stationNames,
          tz,
          nowMs,
        })}

        ${renderStationProgressSection(
          { byStation: d.by_station },
          {
            onToggleStationFilter: (stId) => {
              this.stationFilter = this.stationFilter === stId ? '' : stId;
              this.renderView();
              void this.refresh(true);
            },
          },
        )}

        ${renderChunkJobsSection(
          {
            summary: s,
            byStation: d.by_station,
            jobs: d.jobs,
            stationNames,
            statusFilter: this.statusFilter,
            stationFilter: this.stationFilter,
            tz,
          },
          {
            onStatusFilterChange: (status) => {
              this.statusFilter = status;
              this.renderView();
              void this.refresh(true);
            },
            onStationFilterChange: (stationId) => {
              this.stationFilter = stationId;
              this.renderView();
              void this.refresh(true);
            },
            onPlayChunk: (stationId, startedAtUtc) => this.playChunk(stationId, startedAtUtc),
            onRetryJob: (id) =>
              void this.runAction(
                async () => {
                  await retryJob(id);
                  return `Requeued chunk ${id} for transcription.`;
                },
                { errorPrefix: 'Retry failed' },
              ),
            onRetryEmbedJob: (id) =>
              void this.runAction(
                async () => {
                  await retryEmbedJob(id);
                  return `Requeued chunk ${id} for semantic embedding.`;
                },
                { errorPrefix: 'Embed retry failed' },
              ),
            onRetrySpeakerJob: (id) =>
              void this.runAction(
                async () => {
                  await retrySpeakerJob(id);
                  return `Requeued chunk ${id} for speaker diarization.`;
                },
                {
                  invalidate: [queryKeys.jobs, queryKeys.speakers],
                  errorPrefix: 'Speaker retry failed',
                },
              ),
          },
        )}
      </div>
    `;
  }
}

customElements.define('otr-jobs', OtrJobs);
