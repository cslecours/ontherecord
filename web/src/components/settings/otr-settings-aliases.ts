import { html, type TemplateResult } from 'lit-html';
import { live } from 'lit-html/directives/live.js';
import { type SearchAlias, saveAliases } from '../../api';
import { emit } from '../../dom';
import { iconHelp, iconPlus, iconTag, iconTrash } from '../../icons';
import { OtrElement } from '../../lib/element';
import { bindHelpPopovers } from '../../lib/help-popover';
import { queryCache, queryKeys } from '../../lib/query';
import { sharedStyles } from '../../shared-styles';
import { settingsStyles } from './settings-styles';

interface AliasDraft extends SearchAlias {
  aliasesText: string;
}

interface FeedbackState {
  msg: string;
  isErr: boolean;
}

function splitCommaList(raw: string): string[] {
  return raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

function toAliasDraft(a: SearchAlias): AliasDraft {
  const aliases = [...(a.aliases || [])];
  return {
    canonical: a.canonical || '',
    entity_type: a.entity_type || '',
    aliases,
    aliasesText: aliases.join(', '),
  };
}

export class OtrSettingsAliases extends OtrElement {
  private aliases: AliasDraft[] = [];
  private dirty = false;
  private saving = false;
  private feedback: FeedbackState | null = null;

  constructor() {
    super([sharedStyles, settingsStyles]);
  }

  public get isDirty(): boolean {
    return this.dirty;
  }

  public setData(aliases: SearchAlias[]): void {
    this.aliases = aliases.map(toAliasDraft);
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
    emit(this, 'dirty-change', { tab: 'aliases', dirty: next });
  }

  private addRule(): void {
    this.aliases.push(toAliasDraft({ canonical: '', entity_type: '', aliases: [] }));
    this.setDirty(true);
    this.renderView();
  }

  private removeRule(idx: number): void {
    this.aliases.splice(idx, 1);
    this.setDirty(true);
    this.renderView();
  }

  private async handleSave(): Promise<void> {
    if (this.saving) return;
    const payload: SearchAlias[] = this.aliases.map((a) => ({
      canonical: a.canonical,
      entity_type: a.entity_type,
      aliases: splitCommaList(a.aliasesText),
    }));

    this.saving = true;
    this.renderView();
    try {
      const res = await saveAliases(payload);
      queryCache.invalidate(queryKeys.settings);
      queryCache.invalidate(queryKeys.mentionsRoot);
      this.aliases = (res.aliases || []).map(toAliasDraft);
      this.setDirty(false);
      this.feedback = {
        msg: `Saved ${res.count} search alias rule(s).`,
        isErr: false,
      };
    } catch (err) {
      this.feedback = {
        msg: `Save failed: ${(err as Error).message}`,
        isErr: true,
      };
    } finally {
      this.saving = false;
      this.renderView();
    }
  }

  protected render(): TemplateResult {
    const count = this.aliases.length;
    return html`
      <section class="card">
        <div class="head-row">
          <div class="group">
            <h2>${iconTag} Search Aliases (${count} rule${count === 1 ? '' : 's'})</h2>
            <details class="help-tip help-tip-inline">
              <summary aria-label="Search aliases help" title="Search aliases help">
                ${iconHelp}
              </summary>
              <div class="help-tip-body">
                <p>
                  Aliases expand matching Search queries and merge alternate spellings under one
                  canonical entity in Mentions. They do not change the stored transcript text.
                </p>
              </div>
            </details>
          </div>
          <div class="group">
            <button type="button" class="btn sm" @click=${() => this.addRule()}>
              ${iconPlus} Add Alias
            </button>
            <button
              type="button"
              class="btn sm primary"
              ?disabled=${this.saving}
              @click=${() => void this.handleSave()}
            >
              ${this.saving ? 'Saving…' : this.dirty ? 'Save Aliases *' : 'Save Aliases'}
            </button>
          </div>
        </div>
        <p class="meta" style="margin:0 0 0.6rem;">
          Map a canonical name or organization to phonetic Whisper spellings or acronyms
          (comma-separated). Used to expand <strong>Search</strong> queries and unify
          <strong>Mentions</strong> counts.
        </p>
        <div
          class=${`feedback ${this.feedback ? (this.feedback.isErr ? 'err' : 'ok') : ''}`}
          style="margin-bottom:0.5rem;"
          role="status"
          aria-live="polite"
        >
          ${this.feedback?.msg ?? ''}
        </div>
        ${
          count === 0
            ? html`
                <p class="meta" style="margin:0;">
                  No alias rules configured yet. Example: <code>Example Authority</code> →
                  <code>EA, Authority</code>.
                </p>
              `
            : html`
                <table class="rules-table">
                  <thead>
                    <tr>
                      <th>Canonical Name</th>
                      <th class="col-type">Type</th>
                      <th>Aliases (comma-separated)</th>
                      <th class="col-act"></th>
                    </tr>
                  </thead>
                  <tbody>
                    ${this.aliases.map(
                      (a, idx) => html`
                        <tr>
                          <td>
                            <input
                              type="text"
                              .value=${live(a.canonical)}
                              placeholder="Example Authority"
                              aria-label="Canonical name"
                              @input=${(e: Event) => {
                                a.canonical = (e.target as HTMLInputElement).value;
                                this.setDirty(true);
                                this.renderView();
                              }}
                            />
                          </td>
                          <td class="col-type">
                            <select
                              aria-label="Entity type"
                              .value=${live(a.entity_type || '')}
                              @change=${(e: Event) => {
                                a.entity_type = (e.target as HTMLSelectElement).value as
                                  | ''
                                  | 'PERSON'
                                  | 'ORG';
                                this.setDirty(true);
                                this.renderView();
                              }}
                            >
                              <option value="" .selected=${live(!a.entity_type)}>Auto</option>
                              <option value="PERSON" .selected=${live(a.entity_type === 'PERSON')}>
                                Person
                              </option>
                              <option value="ORG" .selected=${live(a.entity_type === 'ORG')}>
                                Org
                              </option>
                            </select>
                          </td>
                          <td>
                            <input
                              type="text"
                              .value=${live(a.aliasesText)}
                              placeholder="EA, Authority"
                              aria-label="Aliases"
                              @input=${(e: Event) => {
                                a.aliasesText = (e.target as HTMLInputElement).value;
                                this.setDirty(true);
                                this.renderView();
                              }}
                            />
                          </td>
                          <td class="col-act">
                            <button
                              type="button"
                              class="btn sm danger"
                              title="Remove alias"
                              aria-label="Remove alias"
                              @click=${() => this.removeRule(idx)}
                            >
                              ${iconTrash}
                            </button>
                          </td>
                        </tr>
                      `,
                    )}
                  </tbody>
                </table>
              `
        }
      </section>
    `;
  }
}

customElements.define('otr-settings-aliases', OtrSettingsAliases);
