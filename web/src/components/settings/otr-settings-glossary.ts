import { html, type TemplateResult } from 'lit-html';
import { live } from 'lit-html/directives/live.js';
import { saveGlossary } from '../../api';
import { emit } from '../../dom';
import { iconHelp } from '../../icons';
import { OtrElement } from '../../lib/element';
import { bindHelpPopovers } from '../../lib/help-popover';
import { queryCache, queryKeys } from '../../lib/query';
import { sharedStyles } from '../../shared-styles';
import { settingsStyles } from './settings-styles';

interface FeedbackState {
  msg: string;
  isErr: boolean;
}

export function parseGlossaryTerms(raw: string): string[] {
  return raw
    .split('\n')
    .map((s) => s.trim())
    .filter(Boolean);
}

export class OtrSettingsGlossary extends OtrElement {
  private text = '';
  private dirty = false;
  private saving = false;
  private feedback: FeedbackState | null = null;

  constructor() {
    super([sharedStyles, settingsStyles]);
  }

  public get isDirty(): boolean {
    return this.dirty;
  }

  public setData(glossary: string[]): void {
    this.text = glossary.join('\n');
    this.setDirty(false);
    this.renderView();
  }

  protected onConnect(): void {
    bindHelpPopovers(this.root, this.signal);
    this.renderView();
  }

  private setDirty(next: boolean): void {
    if (this.dirty === next) return;
    this.dirty = next;
    emit(this, 'dirty-change', { tab: 'glossary', dirty: next });
  }

  private async handleSave(): Promise<void> {
    if (this.saving) return;
    const terms = parseGlossaryTerms(this.text);
    this.saving = true;
    this.renderView();
    try {
      const res = await saveGlossary(terms);
      queryCache.invalidate(queryKeys.settings);
      this.text = (res.glossary || terms).join('\n');
      this.setDirty(false);
      this.feedback = { msg: `Saved ${res.count} glossary term(s).`, isErr: false };
    } catch (err) {
      this.feedback = { msg: `Save failed: ${(err as Error).message}`, isErr: true };
    } finally {
      this.saving = false;
      this.renderView();
    }
  }

  protected render(): TemplateResult {
    const count = parseGlossaryTerms(this.text).length;
    return html`
      <section class="card">
        <div class="head-row">
          <div class="group">
            <h2>Whisper Glossary (${count} term${count === 1 ? '' : 's'})</h2>
            <details class="help-tip help-tip-inline">
              <summary aria-label="Whisper Glossary help" title="Whisper Glossary help">
                ${iconHelp}
              </summary>
              <div class="help-tip-body">
                <p>
                  Glossary terms bias Whisper’s spelling choices during speech-to-text for newly
                  processed audio. They do not expand Search queries; use Search Aliases for that.
                </p>
              </div>
            </details>
          </div>
          <button
            type="button"
            class="btn sm primary"
            ?disabled=${this.saving}
            @click=${() => void this.handleSave()}
          >
            ${this.saving ? 'Saving…' : this.dirty ? 'Save Glossary *' : 'Save Glossary'}
          </button>
        </div>
        <p class="meta" style="margin:0 0 0.6rem;">
          One proper noun, host name, politician, team, or local institution per line. Passed as
          Whisper's prompt to improve spelling accuracy on every new chunk.
        </p>
        <textarea
          class="glossary-box"
          placeholder="Enter one term per line…"
          .value=${live(this.text)}
          @input=${(e: Event) => {
            this.text = (e.target as HTMLTextAreaElement).value;
            this.setDirty(true);
            this.renderView();
          }}
        ></textarea>
        <div
          class=${`feedback ${this.feedback ? (this.feedback.isErr ? 'err' : 'ok') : ''}`}
          style="margin-top:0.5rem;"
          role="status"
          aria-live="polite"
        >
          ${this.feedback?.msg ?? ''}
        </div>
      </section>
    `;
  }
}

customElements.define('otr-settings-glossary', OtrSettingsGlossary);
