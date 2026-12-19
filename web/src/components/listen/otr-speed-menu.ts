import { html } from 'lit-html';
import { emit } from '../../dom';
import { OtrElement } from '../../lib/element';
import { createSheet, sharedStyles } from '../../shared-styles';
import speedMenuCSS from './otr-speed-menu.css?inline';

export const PLAYBACK_SPEEDS = [0.75, 1, 1.25, 1.5, 2] as const;

const speedMenuSheet = createSheet(speedMenuCSS);

/**
 * Shared playback speed popover button + listbox menu used by both the
 * Listen player deck (`<otr-player>`) and global dock (`<otr-player-dock>`).
 *
 * Set `align="right"` to anchor the popover to the right edge of the trigger.
 */
export class OtrSpeedMenu extends OtrElement {
  private menuOpen = false;
  private currentRate = 1;
  private isDisabled = false;

  private triggerBtn!: HTMLButtonElement;
  private menuEl!: HTMLElement;
  private optionBtns: HTMLButtonElement[] = [];

  constructor() {
    super([sharedStyles, speedMenuSheet]);
  }

  public get isOpen(): boolean {
    return this.menuOpen;
  }

  public get rate(): number {
    return this.currentRate;
  }

  public set rate(value: number) {
    if (this.currentRate === value && this.triggerBtn) return;
    this.currentRate = value;
    if (this.triggerBtn) {
      this.syncRate();
    }
  }

  public get disabled(): boolean {
    return this.isDisabled;
  }

  public set disabled(value: boolean) {
    const next = Boolean(value);
    if (this.isDisabled === next && this.triggerBtn) return;
    this.isDisabled = next;
    if (next && this.menuOpen) {
      this.close();
    }
    if (this.triggerBtn) {
      this.triggerBtn.disabled = next;
    }
  }

  public close(restoreFocus = false): void {
    if (!this.menuOpen) return;
    this.menuOpen = false;
    this.syncOpenState();
    if (restoreFocus) {
      this.triggerBtn.focus();
    }
  }

  protected renderShell(): void {
    this.renderLit(html`
      <button
        type="button"
        class="btn sm speed-trigger"
        id="btn-speed"
        aria-haspopup="listbox"
        aria-expanded="false"
        aria-controls="speed-menu"
        title="Playback speed"
      >1×</button>
      <div class="speed-menu" id="speed-menu" role="listbox" aria-label="Playback speed">
        ${[...PLAYBACK_SPEEDS].reverse().map(
          (s) => html`
            <button
              type="button"
              class=${`speed-opt ${s === 1 ? 'active' : ''}`}
              role="option"
              aria-selected=${String(s === 1)}
              data-speed=${s}
            >${s}×</button>
          `,
        )}
      </div>
    `);

    this.triggerBtn = this.$<HTMLButtonElement>('#btn-speed');
    this.menuEl = this.$('#speed-menu');
    this.optionBtns = this.$all<HTMLButtonElement>('[data-speed]');
    this.triggerBtn.disabled = this.isDisabled;
    this.syncRate();
  }

  protected bindEvents(): void {
    this.triggerBtn.addEventListener('click', () => {
      if (this.isDisabled) return;
      this.menuOpen = !this.menuOpen;
      this.syncOpenState(this.menuOpen);
    });

    this.menuEl.addEventListener('click', (e) => {
      const opt = (e.target as HTMLElement | null)?.closest<HTMLButtonElement>('[data-speed]');
      if (!opt) return;
      this.selectRate(Number(opt.dataset.speed));
    });

    this.triggerBtn.addEventListener('keydown', (e) => {
      if (this.isDisabled) return;
      if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
        e.preventDefault();
        e.stopPropagation();
        if (!this.menuOpen) {
          this.menuOpen = true;
          this.syncOpenState(true);
        } else {
          this.moveFocus(e.key === 'ArrowDown' ? 1 : -1);
        }
      }
    });

    this.menuEl.addEventListener('keydown', (e) => {
      if (!this.menuOpen) return;
      switch (e.key) {
        case 'ArrowDown':
          e.preventDefault();
          e.stopPropagation();
          this.moveFocus(1);
          break;
        case 'ArrowUp':
          e.preventDefault();
          e.stopPropagation();
          this.moveFocus(-1);
          break;
        case 'Home':
          e.preventDefault();
          e.stopPropagation();
          this.optionBtns[0]?.focus();
          break;
        case 'End':
          e.preventDefault();
          e.stopPropagation();
          this.optionBtns[this.optionBtns.length - 1]?.focus();
          break;
        case ' ':
        case 'Enter': {
          const focused = this.root.activeElement as HTMLButtonElement | null;
          if (focused?.dataset.speed) {
            e.preventDefault();
            e.stopPropagation();
            this.selectRate(Number(focused.dataset.speed));
          }
          break;
        }
        case 'Escape':
          e.preventDefault();
          e.stopPropagation();
          this.close(true);
          break;
        case 'Tab':
          this.close();
          break;
      }
    });
  }

  protected onConnect(): void {
    window.addEventListener(
      'pointerdown',
      (e) => {
        if (!this.menuOpen) return;
        if (!e.composedPath().includes(this)) {
          this.close();
        }
      },
      { signal: this.signal },
    );

    window.addEventListener(
      'keydown',
      (e) => {
        if (e.key === 'Escape' && this.menuOpen) {
          e.preventDefault();
          e.stopImmediatePropagation();
          this.close(true);
        }
      },
      { signal: this.signal },
    );
  }

  protected onDisconnect(): void {
    if (this.menuOpen) {
      this.menuOpen = false;
      this.syncOpenState();
    }
  }

  private selectRate(nextRate: number): void {
    this.currentRate = nextRate;
    this.syncRate();
    this.close(true);
    emit(this, 'speed-change', { rate: nextRate });
  }

  private moveFocus(delta: number): void {
    const opts = this.optionBtns;
    if (opts.length === 0) return;
    const activeEl = this.root.activeElement as HTMLButtonElement | null;
    let idx = opts.indexOf(activeEl as HTMLButtonElement);
    if (idx < 0) {
      idx = opts.findIndex((b) => b.classList.contains('active'));
    }
    const next = (idx + delta + opts.length) % opts.length;
    opts[next]?.focus();
  }

  private syncOpenState(focusActive = false): void {
    this.menuEl.classList.toggle('open', this.menuOpen);
    this.triggerBtn.classList.toggle('active', this.menuOpen);
    this.triggerBtn.setAttribute('aria-expanded', String(this.menuOpen));
    if (this.menuOpen && focusActive) {
      const current =
        this.optionBtns.find((b) => b.classList.contains('active')) ?? this.optionBtns[0];
      current?.focus();
    }
  }

  private syncRate(): void {
    this.triggerBtn.textContent = `${this.currentRate}×`;
    this.triggerBtn.setAttribute('aria-label', `Playback speed ${this.currentRate}×`);
    for (const btn of this.optionBtns) {
      const isActive = Number(btn.dataset.speed) === this.currentRate;
      btn.classList.toggle('active', isActive);
      btn.setAttribute('aria-selected', String(isActive));
    }
  }
}

customElements.define('otr-speed-menu', OtrSpeedMenu);
