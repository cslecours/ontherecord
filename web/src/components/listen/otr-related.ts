import { html } from 'lit-html';
import { fetchEmbeddingStatus, fetchRelated, type RelatedHit } from '../../api';
import { navigateTo } from '../../dom';
import { iconChevronDown, iconChevronUp, iconPlay, iconRefresh } from '../../icons';
import { OtrElement } from '../../lib/element';
import { formatClock, formatDateISO } from '../../lib/format';
import { isAbortError } from '../../lib/http';
import { playerController } from '../../player-controller';
import { createSheet, sharedStyles } from '../../shared-styles';
import relatedCSS from './otr-related.css?inline';

const relatedSheet = createSheet(relatedCSS);

export class OtrRelated extends OtrElement {
  private available = false;
  private expanded = false;
  private excludeSameStation = false;
  private loading = false;
  private errorMsg = '';
  private hits: RelatedHit[] = [];
  private lastAnchorKey = '';

  private cardEl!: HTMLElement;
  private toggleBtn!: HTMLButtonElement;
  private refreshBtn!: HTMLButtonElement;
  private otherOnlyInput!: HTMLInputElement;
  private bodyEl!: HTMLElement;
  private hintEl!: HTMLElement;

  constructor() {
    super([sharedStyles, relatedSheet]);
  }

  protected renderShell(): void {
    this.renderLit(html`
      <section class="card related-card hidden" id="related-card">
        <div class="related-head">
          <div class="related-title-wrap">
            <h2>Related Coverage</h2>
            <span class="meta" id="related-hint"></span>
          </div>
          <div class="related-controls">
            <label class="related-toggle-lbl">
              <input type="checkbox" id="related-other-only" />
              Other stations only
            </label>
            <button type="button" class="btn sm" id="btn-related-refresh" title="Find related coverage at current playhead">
              ${iconRefresh} Find at playhead
            </button>
            <button type="button" class="btn sm" id="btn-related-toggle" aria-expanded="false">
              ${iconChevronDown} Show
            </button>
          </div>
        </div>
        <div class="related-body hidden" id="related-body"></div>
      </section>
    `);

    this.cardEl = this.$('#related-card');
    this.toggleBtn = this.$<HTMLButtonElement>('#btn-related-toggle');
    this.refreshBtn = this.$<HTMLButtonElement>('#btn-related-refresh');
    this.otherOnlyInput = this.$<HTMLInputElement>('#related-other-only');
    this.bodyEl = this.$('#related-body');
    this.hintEl = this.$('#related-hint');
  }

  protected bindEvents(): void {
    this.toggleBtn.addEventListener('click', () => {
      this.expanded = !this.expanded;
      this.syncHeader();
      if (this.expanded) {
        void this.loadRelated(false);
      }
    });

    this.refreshBtn.addEventListener('click', () => {
      this.expanded = true;
      this.syncHeader();
      void this.loadRelated(true);
    });

    this.otherOnlyInput.addEventListener('change', () => {
      this.excludeSameStation = this.otherOnlyInput.checked;
      if (this.expanded) {
        void this.loadRelated(true);
      }
    });

    this.bodyEl.addEventListener('click', (e) => {
      const playBtn = (e.target as HTMLElement | null)?.closest<HTMLButtonElement>(
        '[data-related-idx]',
      );
      if (!playBtn) return;
      const hit = this.hits[Number(playBtn.dataset.relatedIdx)];
      if (!hit) return;
      const tz = playerController.timezone || 'UTC';
      const startMs = Date.parse(hit.started_at_utc);
      const jumpMs = Math.max(0, startMs - 3_000);
      const params = new URLSearchParams({
        station: hit.station_id,
        date: formatDateISO(jumpMs, tz),
        at: new Date(jumpMs).toISOString(),
      });
      navigateTo(this, `/listen?${params.toString()}`);
    });
  }

  protected onConnect(): void {
    void this.checkAvailability();
  }

  private async checkAvailability(): Promise<void> {
    const signal = this.nextRequestSignal('embed-status');
    try {
      const status = await fetchEmbeddingStatus(signal);
      if (signal.aborted) return;
      this.available = Boolean(status.enabled && status.vector_ready && status.total_windows > 0);
      this.cardEl.classList.toggle('hidden', !this.available);
      this.syncHeader();
    } catch {
      this.available = false;
      this.cardEl.classList.add('hidden');
    }
  }

  private syncHeader(): void {
    this.toggleBtn.setAttribute('aria-expanded', String(this.expanded));
    this.renderLit(
      this.expanded ? html`${iconChevronUp} Hide` : html`${iconChevronDown} Show`,
      this.toggleBtn,
    );
    this.bodyEl.classList.toggle('hidden', !this.expanded);
  }

  private currentAnchor(): { station: string; atMs: number } | null {
    const station = playerController.selectedStation;
    if (!station) return null;
    const snap = playerController.getSnapshot();
    const atMs =
      snap.playheadMs ||
      playerController.activeSegment?.startMs ||
      (playerController.segments[0]?.startMs ?? 0);
    if (!atMs) return null;
    return { station, atMs };
  }

  private async loadRelated(force: boolean): Promise<void> {
    if (!this.available) return;
    const anchor = this.currentAnchor();
    if (!anchor) {
      this.hits = [];
      this.errorMsg = 'Start playback or select a transcript moment to find related coverage.';
      this.renderBody();
      return;
    }

    // Quantize to 30s buckets so toggling open/closed doesn't re-fetch unnecessarily.
    const bucket = Math.floor(anchor.atMs / 30_000);
    const key = `${anchor.station}:${bucket}:${this.excludeSameStation ? '1' : '0'}`;
    if (!force && key === this.lastAnchorKey && this.hits.length > 0) {
      this.renderBody();
      return;
    }

    const signal = this.nextRequestSignal('related');
    this.loading = true;
    this.errorMsg = '';
    this.renderBody();

    try {
      const res = await fetchRelated(
        {
          station: anchor.station,
          at: new Date(anchor.atMs).toISOString(),
          limit: 8,
          excludeSameStation: this.excludeSameStation,
        },
        signal,
      );
      if (signal.aborted) return;
      this.lastAnchorKey = key;
      this.hits = res.related || [];
      const tz = res.timezone || playerController.timezone || 'UTC';
      this.hintEl.textContent = `Near ${formatClock(anchor.atMs, tz, false)}`;
    } catch (err) {
      if (signal.aborted || isAbortError(err)) return;
      this.errorMsg = (err as Error).message;
      this.hits = [];
    } finally {
      if (!signal.aborted) {
        this.loading = false;
        this.renderBody();
      }
    }
  }

  private renderBody(): void {
    if (this.loading) {
      this.renderLit(
        html`<div class="meta">Finding similar broadcast segments…</div>`,
        this.bodyEl,
      );
      return;
    }
    if (this.errorMsg) {
      this.renderLit(html`<div class="meta">${this.errorMsg}</div>`, this.bodyEl);
      return;
    }
    if (this.hits.length === 0) {
      this.renderLit(
        html`<div class="meta">No closely related coverage found for this moment yet.</div>`,
        this.bodyEl,
      );
      return;
    }

    const tz = playerController.timezone || 'UTC';
    const stationNames = new Map<string, string>();
    for (const s of playerController.stations) {
      stationNames.set(s.ID, s.Name);
    }

    this.renderLit(
      html`${this.hits.map((h, idx) => {
        const startMs = Date.parse(h.started_at_utc);
        const stName = stationNames.get(h.station_id) || h.station_id;
        return html`
          <article class="related-item">
            <div class="related-item-head">
              <div class="related-item-meta">
                <span class="badge blue">${stName}</span>
                ${h.show_name ? html`<span>${h.show_name}</span>` : null}
                <span>${formatDateISO(startMs, tz)} ${formatClock(startMs, tz, false)}</span>
                <span class="badge related-sim">${Math.round(h.similarity * 100)}% similar</span>
              </div>
              <button type="button" class="btn sm primary" data-related-idx=${idx}>
                ${iconPlay} Play here
              </button>
            </div>
            <div class="related-item-text">${h.text}</div>
          </article>
        `;
      })}`,
      this.bodyEl,
    );
  }
}

customElements.define('otr-related', OtrRelated);
