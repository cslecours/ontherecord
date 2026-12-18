import { html, type TemplateResult } from 'lit-html';
import { emit } from '../../dom';
import { iconCheck, iconClose, iconPalette, iconSparkles } from '../../icons';
import { OtrElement } from '../../lib/element';
import {
  normalizeThemePreference,
  pickRandomFunTheme,
  setThemePreference,
  THEME_OPTIONS,
  type ThemeOption,
  type ThemePreference,
} from '../../lib/theme';
import { createSheet, sharedStyles } from '../../shared-styles';
import tokensPreviewCSS from '../../tokens-preview.generated.css?inline';
import themeDialogCSS from './otr-theme-dialog.css?inline';

const tokensPreviewSheet = createSheet(tokensPreviewCSS);
const themeDialogSheet = createSheet(themeDialogCSS);

export class OtrThemeDialog extends OtrElement {
  private dialogEl!: HTMLDialogElement;
  private themeCardBtns: HTMLButtonElement[] = [];
  private themePref: ThemePreference = 'system';

  constructor() {
    super([sharedStyles, tokensPreviewSheet, themeDialogSheet]);
  }

  public get isOpen(): boolean {
    return Boolean(this.dialogEl?.open);
  }

  public open(currentPref: ThemePreference): void {
    this.themePref = currentPref;
    this.syncActiveCard();
    if (!this.dialogEl.open) {
      this.dialogEl.showModal();
    }
  }

  public close(): void {
    if (this.dialogEl?.open) {
      this.dialogEl.close();
    }
  }

  public setTheme(pref: ThemePreference): void {
    this.themePref = pref;
    this.syncActiveCard();
  }

  protected renderShell(): void {
    this.renderLit(html`
      <dialog class="otr-dialog theme-dialog" id="theme-dialog" aria-labelledby="theme-title">
        <div class="dialog-head">
          <h2 id="theme-title">${iconPalette} Themes</h2>
          <button type="button" class="icon-btn" id="btn-theme-close" aria-label="Close theme picker">${iconClose}</button>
        </div>
        <div class="dialog-body theme-dialog-body">
          ${this.renderThemeGroup(
            'Standard',
            THEME_OPTIONS.filter((t) => t.group === 'default'),
          )}
          ${this.renderThemeGroup(
            'Fun Themes',
            THEME_OPTIONS.filter((t) => t.group === 'fun'),
          )}
        </div>
        <div class="dialog-foot">
          <button type="button" class="btn sm" id="btn-theme-random">${iconSparkles} Surprise me</button>
          <button type="button" class="btn sm primary" id="btn-theme-done">Done</button>
        </div>
      </dialog>
    `);

    this.dialogEl = this.$<HTMLDialogElement>('#theme-dialog');
    this.themeCardBtns = this.$all<HTMLButtonElement>('[data-theme-choice]');
  }

  private renderThemeGroup(heading: string, options: readonly ThemeOption[]): TemplateResult {
    const schemeBadge = (scheme: ThemeOption['scheme']) =>
      scheme === 'auto' ? 'OS' : scheme === 'light' ? 'Light' : 'Dark';

    return html`
      <section class="theme-group">
        <h3>${heading}</h3>
        <div class="theme-grid">
          ${options.map(
            (opt) => html`
              <button
                type="button"
                class="theme-card"
                data-theme-choice=${opt.id}
                aria-pressed="false"
              >
                <div class="theme-preview" data-theme-preview=${opt.id} aria-hidden="true">
                  <div class="theme-preview-surface">
                    <div class="theme-preview-row">
                      <span class="theme-preview-sample">Aa</span>
                      <span class="theme-preview-lines">
                        <span class="theme-preview-bar"></span>
                        <span class="theme-preview-line"></span>
                      </span>
                    </div>
                    <span class="theme-preview-pills">
                      <span class="theme-preview-pill accent"></span>
                      <span class="theme-preview-pill band"></span>
                    </span>
                  </div>
                </div>
                <div class="theme-card-head">
                  <span class="theme-card-name">${opt.label}</span>
                  <span class="theme-card-meta">
                    <span class="theme-scheme-tag">${schemeBadge(opt.scheme)}</span>
                    <span class="theme-check" aria-hidden="true">${iconCheck}</span>
                  </span>
                </div>
                <span class="theme-card-tagline">${opt.tagline}</span>
              </button>
            `,
          )}
        </div>
      </section>
    `;
  }

  protected bindEvents(): void {
    this.$('#btn-theme-close').addEventListener('click', () => this.dialogEl.close());
    this.$('#btn-theme-done').addEventListener('click', () => this.dialogEl.close());
    this.dialogEl.addEventListener('click', (e) => {
      if (e.target === this.dialogEl) this.dialogEl.close();
    });
    this.dialogEl.addEventListener('close', () => {
      emit(this, 'dialog-close', { kind: 'theme' });
    });

    for (const btn of this.themeCardBtns) {
      btn.addEventListener('click', () => {
        const choice = normalizeThemePreference(btn.dataset.themeChoice);
        this.applyChoice(choice);
      });
    }
    this.$('#btn-theme-random').addEventListener('click', () => {
      const next = pickRandomFunTheme(this.themePref);
      this.applyChoice(next);
    });
  }

  private applyChoice(choice: ThemePreference): void {
    this.themePref = setThemePreference(choice);
    this.syncActiveCard();
    emit(this, 'theme-change', { theme: this.themePref });
  }

  private syncActiveCard(): void {
    for (const card of this.themeCardBtns) {
      const active = card.dataset.themeChoice === this.themePref;
      card.classList.toggle('active', active);
      card.setAttribute('aria-pressed', String(active));
    }
  }
}

customElements.define('otr-theme-dialog', OtrThemeDialog);
