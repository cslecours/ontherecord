import { iconDownload, iconPlay } from '../icons';
import { OtrElement } from '../lib/element';
import { formatClock, formatDuration } from '../lib/format';
import { playerController } from '../player-controller';
import { createSheet, sharedStyles } from '../shared-styles';

const trimDrawerSheet = createSheet(`
  :host {
    display: none;
  }
  :host([open]) {
    display: block;
  }
  .trim-drawer {
    padding: 0.7rem 0.85rem;
    margin-bottom: 0.15rem;
    background: rgba(245, 158, 11, 0.09);
    border: 1px solid rgba(245, 158, 11, 0.42);
    border-radius: 10px;
  }
  .trim-grid {
    display: flex;
    flex-wrap: wrap;
    justify-content: space-between;
    align-items: center;
    gap: 0.75rem;
  }
  .trim-point {
    display: flex;
    flex-direction: column;
    gap: 0.25rem;
  }
  .trim-head {
    display: flex;
    align-items: baseline;
    gap: 0.5rem;
  }
  .trim-label {
    font-size: 0.7rem;
    color: var(--amber-soft, #fbbf24);
    text-transform: uppercase;
    letter-spacing: 0.06em;
    font-weight: 700;
  }
  .trim-val {
    font-size: 1rem;
    font-weight: 700;
    font-variant-numeric: tabular-nums;
    color: var(--text-strong, #f8fafc);
  }
`);

export class OtrTrimDrawer extends OtrElement {
  private startValEl!: HTMLElement;
  private endValEl!: HTMLElement;
  private durValEl!: HTMLElement;

  constructor() {
    super([sharedStyles, trimDrawerSheet]);
  }

  protected renderShell(): void {
    this.root.innerHTML = `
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
              <button type="button" class="btn sm primary" id="btn-dl-ogg">${iconDownload} .ogg</button>
              <button type="button" class="btn sm amber" id="btn-dl-mp3">${iconDownload} .mp3</button>
              <button type="button" class="btn sm" id="btn-trim-close" title="Close trimmer" aria-label="Close trimmer">✕</button>
            </div>
          </div>
        </div>
      </div>
    `;

    this.startValEl = this.$('#trim-start-val');
    this.endValEl = this.$('#trim-end-val');
    this.durValEl = this.$('#trim-dur-val');
  }

  protected bindEvents(): void {
    this.root.addEventListener('click', (e) => {
      const target = e.target as HTMLElement | null;
      if (!target) return;

      const nudge = target.closest<HTMLButtonElement>('[data-trim]');
      if (nudge) {
        const [which, delta] = nudge.dataset.trim!.split(':');
        playerController.nudgeTrim(which as 'start' | 'end', Number(delta));
        return;
      }

      if (target.closest('#btn-mark-in')) {
        playerController.markTrimToPlayhead('start');
      } else if (target.closest('#btn-mark-out')) {
        playerController.markTrimToPlayhead('end');
      } else if (target.closest('#btn-preview-clip')) {
        playerController.previewClip();
      } else if (target.closest('#btn-dl-ogg')) {
        playerController.downloadClip('ogg');
      } else if (target.closest('#btn-dl-mp3')) {
        playerController.downloadClip('mp3');
      } else if (target.closest('#btn-trim-close')) {
        playerController.toggleTrimMode();
      }
    });
  }

  protected onConnect(): void {
    playerController.on('trim', () => this.sync(), this.signal);
    this.sync();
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
      this.endValEl.textContent = formatClock(playerController.trimEndMs, tl.timezone, true);
      this.durValEl.textContent = formatDuration(
        (playerController.trimEndMs - playerController.trimStartMs) / 1000,
      );
    } else {
      this.removeAttribute('open');
    }
  }
}

customElements.define('otr-trim-drawer', OtrTrimDrawer);
