import { html } from 'lit-html';
import { emit, navigateTo } from '../../dom';
import { iconBook, iconClose, iconHelp } from '../../icons';
import { POWER_TIPS, renderShortcutRows, SHORTCUT_SCOPES } from '../../lib/docs';
import { OtrElement } from '../../lib/element';
import { createSheet, sharedStyles } from '../../shared-styles';
import helpDialogCSS from './otr-help-dialog.css?inline';

const helpDialogSheet = createSheet(helpDialogCSS);

export class OtrHelpDialog extends OtrElement {
  private dialogEl!: HTMLDialogElement;

  constructor() {
    super([sharedStyles, helpDialogSheet]);
  }

  public get isOpen(): boolean {
    return Boolean(this.dialogEl?.open);
  }

  public open(): void {
    if (!this.dialogEl.open) {
      this.dialogEl.showModal();
    }
  }

  public close(): void {
    if (this.dialogEl?.open) {
      this.dialogEl.close();
    }
  }

  protected renderShell(): void {
    this.renderLit(html`
      <dialog class="otr-dialog" id="help-dialog" aria-labelledby="help-title">
        <div class="dialog-head">
          <h2 id="help-title">${iconHelp} Guide &amp; Shortcuts</h2>
          <button type="button" class="icon-btn" id="btn-help-close" aria-label="Close shortcuts and tips">${iconClose}</button>
        </div>
        <div class="dialog-body help-dialog-body">
          <section>
            <h3>Keyboard Shortcuts</h3>
            ${SHORTCUT_SCOPES.map(
              (scope) => html`
                <div class="help-shortcut-group">
                  <h4>${scope}</h4>
                  <div class="help-shortcut-list">${renderShortcutRows(scope)}</div>
                </div>
              `,
            )}
          </section>
          <section>
            <h3>Power Tips</h3>
            <div class="help-tip-groups">
              ${(['Listen', 'Search', 'Clips', 'Mentions', 'System'] as const).map((area) => {
                const tips = POWER_TIPS.filter((tip) => tip.area === area);
                if (tips.length === 0) return null;
                return html`
                  <div class="help-tip-group">
                    <h4>${area}</h4>
                    ${tips.map(
                      (tip) => html`
                        <div class="help-tip-entry">
                          <strong>${tip.title}</strong>
                          <span>${tip.detail}</span>
                        </div>
                      `,
                    )}
                  </div>
                `;
              })}
            </div>
          </section>
        </div>
        <div class="dialog-foot">
          <span class="meta">Worker setup, deep links, and more live in the full guide.</span>
          <a class="btn sm" href="/help" id="help-guide-link">${iconBook} Open Guide</a>
        </div>
      </dialog>
    `);

    this.dialogEl = this.$<HTMLDialogElement>('#help-dialog');
  }

  protected bindEvents(): void {
    this.$('#btn-help-close').addEventListener('click', () => this.dialogEl.close());
    this.dialogEl.addEventListener('click', (e) => {
      if (e.target === this.dialogEl) this.dialogEl.close();
    });
    this.$('#help-guide-link').addEventListener('click', (e) => {
      const me = e as MouseEvent;
      if (
        me.defaultPrevented ||
        me.button !== 0 ||
        me.metaKey ||
        me.ctrlKey ||
        me.shiftKey ||
        me.altKey
      ) {
        return;
      }
      e.preventDefault();
      this.dialogEl.close();
      navigateTo(this, '/help');
    });
    this.dialogEl.addEventListener('close', () => {
      emit(this, 'dialog-close', { kind: 'help' });
    });
  }
}

customElements.define('otr-help-dialog', OtrHelpDialog);
