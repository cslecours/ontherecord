import { html } from 'lit-html';
import { buildTranscriptExportURL, createClip } from '../../api';
import { navigateTo } from '../../dom';
import { iconBookmark, iconDownload, iconFileText, iconPlay } from '../../icons';
import { parseTagsInput } from '../../lib/editorial';
import { OtrElement } from '../../lib/element';
import { formatClock, formatDuration, formatTimeHover } from '../../lib/format';
import { queryCache, queryKeys } from '../../lib/query';
import { playerController } from '../../player-controller';
import { createSheet, sharedStyles } from '../../shared-styles';
import trimDrawerCSS from './otr-trim-drawer.css?inline';

const trimDrawerSheet = createSheet(trimDrawerCSS);

export class OtrTrimDrawer extends OtrElement {
  private saveOpen = false;
  private saving = false;

  private startValEl!: HTMLElement;
  private endValEl!: HTMLElement;
  private durValEl!: HTMLElement;
  private saveToggleBtn!: HTMLButtonElement;
  private savePanelEl!: HTMLFormElement;
  private titleInput!: HTMLInputElement;
  private tagsInput!: HTMLInputElement;
  private notesInput!: HTMLTextAreaElement;
  private excerptInput!: HTMLTextAreaElement;
  private saveSubmitBtn!: HTMLButtonElement;
  private saveErrEl!: HTMLElement;

  constructor() {
    super([sharedStyles, trimDrawerSheet]);
  }

  protected renderShell(): void {
    this.renderLit(html`
      <div class="trim-drawer">
        <div class="trim-grid">
          <div class="trim-point">
            <div class="trim-head">
              <span class="trim-label">Clip In</span>
              <span class="trim-val" id="trim-start-val">--:--:--</span>
            </div>
            <div class="group">
              <button type="button" class="btn sm" data-trim="start:-10">-10s</button>
              <button type="button" class="btn sm" data-trim="start:-1">-1s</button>
              <button type="button" class="btn sm" data-trim="start:1">+1s</button>
              <button type="button" class="btn sm" data-trim="start:10">+10s</button>
              <button type="button" class="btn sm" id="btn-mark-in">Set</button>
            </div>
          </div>

          <div class="trim-point">
            <div class="trim-head">
              <span class="trim-label">Clip Out</span>
              <span class="trim-val" id="trim-end-val">--:--:--</span>
            </div>
            <div class="group">
              <button type="button" class="btn sm" data-trim="end:-10">-10s</button>
              <button type="button" class="btn sm" data-trim="end:-1">-1s</button>
              <button type="button" class="btn sm" data-trim="end:1">+1s</button>
              <button type="button" class="btn sm" data-trim="end:10">+10s</button>
              <button type="button" class="btn sm" id="btn-mark-out">Set</button>
            </div>
          </div>

          <div class="trim-point">
            <div class="trim-head">
              <span class="trim-label">Export (max 60m)</span>
              <span class="trim-val" id="trim-dur-val">00:00</span>
            </div>
            <div class="group">
              <button type="button" class="btn sm" id="btn-preview-clip">${iconPlay} Preview</button>
              <button type="button" class="btn sm primary" id="btn-save-toggle" aria-expanded="false">${iconBookmark} Save</button>
              <button type="button" class="btn sm" id="btn-dl-ogg">${iconDownload} .ogg</button>
              <button type="button" class="btn sm amber" id="btn-dl-mp3">${iconDownload} .mp3</button>
              <button type="button" class="btn sm" id="btn-trim-close" title="Close trimmer" aria-label="Close trimmer">✕</button>
            </div>
          </div>
        </div>

        <form class="save-panel" id="save-panel">
          <div class="save-row">
            <label class="save-field">Title
              <input type="text" id="clip-title" placeholder="Short title for this clip or quote…" required />
            </label>
            <label class="save-field">Tags (comma-separated)
              <input type="text" id="clip-tags" placeholder="quote, politics, interview" />
            </label>
          </div>
          <div class="save-row">
            <label class="save-field">Transcript excerpt (auto-captured)
              <textarea id="clip-excerpt" placeholder="Auto-filled from overlapping transcript segments…"></textarea>
            </label>
            <label class="save-field">Notes (optional)
              <textarea id="clip-notes" placeholder="Speaker, fact-check context, follow-up…"></textarea>
            </label>
          </div>
          <div class="save-actions">
            <div class="tx-export-group">
              <span class="tx-export-lbl">${iconFileText} Text:</span>
              <button type="button" class="btn sm" data-tx-export="txt">.txt</button>
              <button type="button" class="btn sm" data-tx-export="md">.md</button>
              <button type="button" class="btn sm" data-tx-export="srt">.srt</button>
              <button type="button" class="btn sm" data-tx-export="vtt">.vtt</button>
            </div>
            <div class="group">
              <span class="err" id="save-err" role="status" aria-live="polite"></span>
              <button type="button" class="btn sm" id="btn-save-cancel">Cancel</button>
              <button type="submit" class="btn sm primary" id="btn-save-submit"></button>
            </div>
          </div>
        </form>
      </div>
    `);

    this.startValEl = this.$('#trim-start-val');
    this.endValEl = this.$('#trim-end-val');
    this.durValEl = this.$('#trim-dur-val');
    this.saveToggleBtn = this.$<HTMLButtonElement>('#btn-save-toggle');
    this.savePanelEl = this.$<HTMLFormElement>('#save-panel');
    this.titleInput = this.$<HTMLInputElement>('#clip-title');
    this.tagsInput = this.$<HTMLInputElement>('#clip-tags');
    this.notesInput = this.$<HTMLTextAreaElement>('#clip-notes');
    this.excerptInput = this.$<HTMLTextAreaElement>('#clip-excerpt');
    this.saveSubmitBtn = this.$<HTMLButtonElement>('#btn-save-submit');
    this.renderLit(html`${iconBookmark} Save to Library`, this.saveSubmitBtn);
    this.saveErrEl = this.$('#save-err');
  }

  protected bindEvents(): void {
    this.savePanelEl.addEventListener('submit', (e) => {
      e.preventDefault();
      void this.handleSaveClip();
    });

    this.root.addEventListener('click', (e) => {
      const target = e.target as HTMLElement | null;
      if (!target) return;

      const nudge = target.closest<HTMLButtonElement>('[data-trim]');
      if (nudge) {
        const [which, delta] = nudge.dataset.trim!.split(':');
        playerController.nudgeTrim(which as 'start' | 'end', Number(delta));
        return;
      }

      const txBtn = target.closest<HTMLButtonElement>('[data-tx-export]');
      if (txBtn) {
        this.downloadTrimTranscript(txBtn.dataset.txExport as 'txt' | 'md' | 'srt' | 'vtt');
        return;
      }

      if (target.closest('#btn-mark-in')) {
        playerController.markTrimToPlayhead('start');
      } else if (target.closest('#btn-mark-out')) {
        playerController.markTrimToPlayhead('end');
      } else if (target.closest('#btn-preview-clip')) {
        playerController.previewClip();
      } else if (target.closest('#btn-save-toggle')) {
        this.toggleSavePanel(!this.saveOpen);
      } else if (target.closest('#btn-save-cancel')) {
        this.toggleSavePanel(false);
      } else if (target.closest('#btn-dl-ogg')) {
        playerController.downloadClip('ogg');
      } else if (target.closest('#btn-dl-mp3')) {
        playerController.downloadClip('mp3');
      } else if (target.closest('#btn-trim-close')) {
        this.toggleSavePanel(false);
        playerController.toggleTrimMode();
      }
    });
  }

  protected onConnect(): void {
    playerController.on('trim', () => this.sync(), this.signal);
    this.sync();
  }

  private toggleSavePanel(open: boolean): void {
    this.saveOpen = open;
    this.saveErrEl.textContent = '';
    this.savePanelEl.classList.toggle('open', open);
    this.saveToggleBtn.setAttribute('aria-expanded', String(open));
    if (open) {
      this.prefillSaveForm();
      this.titleInput.focus();
      this.titleInput.select();
    }
  }

  private prefillSaveForm(): void {
    const tl = playerController.timeline;
    const startMs = playerController.trimStartMs;
    if (!tl || startMs == null) return;
    const { showName } = playerController.getTrimShowMeta();
    const clock = formatClock(startMs, tl.timezone, false);
    this.titleInput.value = `${showName || tl.station.name} — ${clock}`;
    this.excerptInput.value = playerController.getTrimTranscriptExcerpt();
    this.notesInput.value = '';
    this.tagsInput.value = '';
  }

  private async handleSaveClip(): Promise<void> {
    if (this.saving) return;
    const tl = playerController.timeline;
    const startMs = playerController.trimStartMs;
    const endMs = playerController.trimEndMs;
    if (!tl || startMs == null || endMs == null) return;

    const title = this.titleInput.value.trim();
    if (!title) {
      this.saveErrEl.textContent = 'Title is required.';
      return;
    }

    this.saving = true;
    this.saveErrEl.textContent = '';
    this.saveSubmitBtn.disabled = true;
    this.renderLit(html`Saving…`, this.saveSubmitBtn);

    try {
      const { showId, showName } = playerController.getTrimShowMeta();
      const res = await createClip({
        station_id: tl.station.id,
        show_id: showId || undefined,
        show_name: showName || undefined,
        started_at_utc: new Date(startMs).toISOString(),
        ended_at_utc: new Date(endMs).toISOString(),
        title,
        notes: this.notesInput.value.trim(),
        tags: parseTagsInput(this.tagsInput.value),
        transcript_excerpt: this.excerptInput.value.trim(),
      });
      queryCache.invalidate(queryKeys.clipsRoot);
      this.toggleSavePanel(false);
      playerController.setNotice(`Saved clip "${res.clip.title}" — opening Clips`);
      navigateTo(this, `/clips/${encodeURIComponent(res.clip.id)}`);
    } catch (err) {
      this.saveErrEl.textContent = (err as Error).message;
    } finally {
      this.saving = false;
      this.saveSubmitBtn.disabled = false;
      this.renderLit(html`${iconBookmark} Save to Library`, this.saveSubmitBtn);
    }
  }

  private downloadTrimTranscript(format: 'txt' | 'md' | 'srt' | 'vtt'): void {
    const tl = playerController.timeline;
    const startMs = playerController.trimStartMs;
    const endMs = playerController.trimEndMs;
    if (!tl || startMs == null || endMs == null) return;
    const url = buildTranscriptExportURL({
      station: tl.station.id,
      format,
      startMs,
      endMs,
    });
    const a = document.createElement('a');
    a.href = url;
    a.download = '';
    document.body.appendChild(a);
    a.click();
    a.remove();
    playerController.setNotice(`Exporting trim transcript (.${format})…`);
  }

  private sync(): void {
    const tl = playerController.timeline;
    if (
      playerController.trimEnabled &&
      tl &&
      playerController.trimStartMs != null &&
      playerController.trimEndMs != null
    ) {
      this.setAttribute('open', '');
      this.startValEl.textContent = formatClock(playerController.trimStartMs, tl.timezone, true);
      this.startValEl.title = formatTimeHover(playerController.trimStartMs).text;
      this.endValEl.textContent = formatClock(playerController.trimEndMs, tl.timezone, true);
      this.endValEl.title = formatTimeHover(playerController.trimEndMs).text;
      this.durValEl.textContent = formatDuration(
        (playerController.trimEndMs - playerController.trimStartMs) / 1000,
      );
      if (this.saveOpen && !this.excerptInput.matches(':focus')) {
        this.excerptInput.value = playerController.getTrimTranscriptExcerpt();
      }
    } else {
      this.removeAttribute('open');
      if (this.saveOpen) {
        this.toggleSavePanel(false);
      }
    }
  }
}

customElements.define('otr-trim-drawer', OtrTrimDrawer);
