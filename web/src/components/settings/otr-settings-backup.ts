import { html, type TemplateResult } from 'lit-html';
import { importSettingsYAML } from '../../api';
import { emit } from '../../dom';
import { iconDownload, iconUpload } from '../../icons';
import { withBase } from '../../lib/base';
import { OtrElement } from '../../lib/element';
import { queryCache, queryKeys } from '../../lib/query';
import { sharedStyles } from '../../shared-styles';
import { settingsStyles } from './settings-styles';

interface FeedbackState {
  msg: string;
  isErr: boolean;
}

export class OtrSettingsBackup extends OtrElement {
  private importing = false;
  private feedback: FeedbackState | null = null;

  constructor() {
    super([sharedStyles, settingsStyles]);
  }

  public triggerImport(): void {
    this.$opt<HTMLInputElement>('#file-import')?.click();
  }

  public setFeedback(msg: string, isErr = false): void {
    this.feedback = { msg, isErr };
    this.renderView();
  }

  protected onConnect(): void {
    this.renderView();
  }

  private async handleFileChange(e: Event): Promise<void> {
    const fileInput = e.target as HTMLInputElement;
    const file = fileInput.files?.[0];
    if (!file || this.importing) return;
    this.importing = true;
    this.renderView();
    try {
      const text = await file.text();
      const res = await importSettingsYAML(text);
      queryCache.invalidate(queryKeys.settings);
      queryCache.invalidate(queryKeys.status);
      queryCache.invalidate(queryKeys.shows);
      queryCache.invalidate(queryKeys.mentionsRoot);
      queryCache.invalidate(queryKeys.speakers);
      this.feedback = {
        msg: `Imported ${res.stations} station(s), ${res.glossary} glossary term(s), ${res.aliases ?? 0} alias rule(s), and ${res.watchlist ?? 0} watchlist rule(s). Recorders reloaded.`,
        isErr: false,
      };
      emit(this, 'settings-imported');
    } catch (err) {
      this.feedback = {
        msg: `Import failed: ${(err as Error).message}`,
        isErr: true,
      };
    } finally {
      fileInput.value = '';
      this.importing = false;
      this.renderView();
    }
  }

  protected render(): TemplateResult {
    return html`
      <section class="card">
        <div class="head-row">
          <h2>Backup &amp; Restore</h2>
          <div class="group">
            <a class="btn sm" href=${withBase('/api/settings/export.yaml')} download="ontherecord-settings.yaml">
              ${iconDownload} Export YAML
            </a>
            <button
              type="button"
              class="btn sm"
              ?disabled=${this.importing}
              @click=${() => this.triggerImport()}
            >
              ${iconUpload} ${this.importing ? 'Importing…' : 'Import YAML'}
            </button>
            <input
              type="file"
              id="file-import"
              accept=".yaml,.yml,text/yaml,application/x-yaml"
              @change=${(e: Event) => void this.handleFileChange(e)}
            />
          </div>
        </div>
        <p class="meta" style="margin:0;">
          Stations, show schedules, Whisper glossary, search aliases, and watchlist alert rules are
          stored in PostgreSQL and hot-reloaded without restarting containers. Export a YAML
          snapshot anytime for backup.
        </p>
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

customElements.define('otr-settings-backup', OtrSettingsBackup);
