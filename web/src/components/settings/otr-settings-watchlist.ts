import { html, type TemplateResult } from 'lit-html';
import { live } from 'lit-html/directives/live.js';
import { type Speaker, saveWatchlist, type WatchlistRule } from '../../api';
import { emit } from '../../dom';
import { iconBell, iconHelp, iconMic, iconPlus, iconTrash } from '../../icons';
import { OtrElement } from '../../lib/element';
import { bindHelpPopovers } from '../../lib/help-popover';
import { queryCache, queryKeys } from '../../lib/query';
import { sharedStyles } from '../../shared-styles';
import { settingsStyles } from './settings-styles';

interface WatchlistDraft extends WatchlistRule {
  termsText: string;
  stationIdsText: string;
  cooldownText: string;
}

interface FeedbackState {
  msg: string;
  isErr: boolean;
}

export interface SettingsWatchlistData {
  watchlist: WatchlistRule[];
  namedSpeakers: Speaker[];
  extraSpeakerLabels: ReadonlyMap<string, string>;
  semanticAvailable: boolean;
  speakersEnabled: boolean;
}

function splitCommaList(raw: string): string[] {
  return raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

function toWatchlistDraft(w: WatchlistRule): WatchlistDraft {
  const terms = [...(w.terms || [])];
  const stationIds = [...(w.station_ids || [])];
  const cooldown = w.cooldown_minutes || 30;
  return {
    id: w.id || '',
    name: w.name || '',
    terms,
    termsText: terms.join(', '),
    speaker_ids: [...(w.speaker_ids || [])],
    semantic_query: w.semantic_query || '',
    semantic_threshold: w.semantic_threshold || 0.62,
    semantic_model: w.semantic_model || '',
    station_ids: stationIds,
    stationIdsText: stationIds.join(', '),
    enabled: w.enabled !== false,
    email_enabled: w.email_enabled !== false,
    cooldown_minutes: cooldown,
    cooldownText: String(cooldown),
  };
}

export class OtrSettingsWatchlist extends OtrElement {
  private watchlist: WatchlistDraft[] = [];
  private namedSpeakers: Speaker[] = [];
  private extraSpeakerLabels = new Map<string, string>();
  private semanticAvailable = false;
  private speakersEnabled = true;

  private dirty = false;
  private saving = false;
  private feedback: FeedbackState | null = null;

  constructor() {
    super([sharedStyles, settingsStyles]);
  }

  public get isDirty(): boolean {
    return this.dirty;
  }

  public get watchlistCount(): number {
    return this.watchlist.length;
  }

  public setData(data: SettingsWatchlistData): void {
    this.namedSpeakers = data.namedSpeakers;
    this.extraSpeakerLabels = new Map(data.extraSpeakerLabels);
    this.semanticAvailable = data.semanticAvailable;
    this.speakersEnabled = data.speakersEnabled;
    this.watchlist = data.watchlist.map(toWatchlistDraft);
    this.setDirty(false);
    this.renderView();
  }

  public addExampleWatchlistRule(): void {
    this.watchlist.push(
      toWatchlistDraft({
        id: '',
        name: 'Example Authority',
        terms: ['Example Authority', 'outage'],
        station_ids: [],
        enabled: true,
        email_enabled: true,
        cooldown_minutes: 30,
      }),
    );
    this.setDirty(true);
    this.feedback = {
      msg: 'Example rule added as a draft. Review it and save to activate it.',
      isErr: false,
    };
    this.renderView();
  }

  protected onConnect(): void {
    bindHelpPopovers(this.root, this.signal);
    this.renderView();
  }

  private setDirty(next: boolean): void {
    if (this.dirty === next) return;
    this.dirty = next;
    emit(this, 'dirty-change', { tab: 'watchlist', dirty: next });
  }

  private speakerLabelById(id: string): string {
    const found = this.namedSpeakers.find((s) => s.id === id);
    if (found) return found.label;
    return this.extraSpeakerLabels.get(id) || id;
  }

  private addRule(): void {
    this.watchlist.push(
      toWatchlistDraft({
        id: '',
        name: '',
        terms: [],
        speaker_ids: [],
        semantic_query: '',
        semantic_threshold: 0.62,
        station_ids: [],
        enabled: true,
        email_enabled: true,
        cooldown_minutes: 30,
      }),
    );
    this.setDirty(true);
    this.renderView();
  }

  private removeRule(idx: number): void {
    this.watchlist.splice(idx, 1);
    this.setDirty(true);
    this.renderView();
  }

  private async handleSave(): Promise<void> {
    if (this.saving) return;
    const payload: WatchlistRule[] = this.watchlist.map((w) => {
      const n = Number(w.cooldownText);
      return {
        id: w.id,
        name: w.name,
        terms: splitCommaList(w.termsText),
        speaker_ids: [...(w.speaker_ids || [])],
        semantic_query: w.semantic_query || '',
        semantic_threshold: w.semantic_threshold || 0.62,
        semantic_model: w.semantic_model || '',
        station_ids: splitCommaList(w.stationIdsText),
        enabled: w.enabled,
        email_enabled: w.email_enabled,
        cooldown_minutes: Number.isFinite(n) && n > 0 ? Math.round(n) : 30,
      };
    });

    const emptyIdx = payload.findIndex(
      (w) =>
        (w.terms || []).length === 0 &&
        (w.speaker_ids || []).length === 0 &&
        !(w.semantic_query || '').trim(),
    );
    if (emptyIdx >= 0) {
      const label = (payload[emptyIdx].name || '').trim();
      const ruleDesc = label ? `Rule #${emptyIdx + 1} (“${label}”)` : `Rule #${emptyIdx + 1}`;
      this.feedback = {
        msg: `${ruleDesc} needs at least one keyword, speaker, or semantic concept before saving (or remove it).`,
        isErr: true,
      };
      this.renderView();
      return;
    }

    this.saving = true;
    this.renderView();
    try {
      const res = await saveWatchlist(payload);
      queryCache.invalidate(queryKeys.settings);
      queryCache.invalidate(queryKeys.mentionsRoot);
      this.watchlist = (res.watchlist || []).map(toWatchlistDraft);
      this.setDirty(false);
      this.feedback = {
        msg: `Saved ${res.count} watchlist alert rule(s).`,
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
    const count = this.watchlist.length;
    return html`
      <section class="card">
        <div class="head-row">
          <div class="group">
            <h2>${iconBell} Watchlist Alerts (${count} rule${count === 1 ? '' : 's'})</h2>
            <details class="help-tip help-tip-inline">
              <summary aria-label="Watchlist rules help" title="Watchlist rules help">
                ${iconHelp}
              </summary>
              <div class="help-tip-body">
                <p>
                  Rules log matching transcript hits to Mentions. When email is enabled, cooldowns
                  suppress repeat alerts for the same rule and station while hits continue to be
                  recorded.
                </p>
              </div>
            </details>
          </div>
          <div class="group">
            <button type="button" class="btn sm" @click=${() => this.addRule()}>
              ${iconPlus} Add Rule
            </button>
            <button
              type="button"
              class="btn sm primary"
              ?disabled=${this.saving}
              @click=${() => void this.handleSave()}
            >
              ${this.saving ? 'Saving…' : this.dirty ? 'Save Watchlist *' : 'Save Watchlist'}
            </button>
          </div>
        </div>
        <p class="meta" style="margin:0 0 0.6rem;">
          Track keywords/aliases, voice-indexed speakers, or semantic concepts across new
          broadcasts. Hits log to the <strong>Mentions</strong> feed and optionally send
          cooldown-deduplicated SMTPS alert emails.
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
                <div class="empty-guide">
                  <div class="empty-guide-copy">
                    <span class="empty-guide-title">No watchlist rules yet</span>
                    <span class="empty-guide-desc">
                      Track keywords, named speaker voiceprints, or semantic concepts—or start with
                      an example rule.
                    </span>
                  </div>
                  <button
                    type="button"
                    class="btn sm"
                    @click=${() => this.addExampleWatchlistRule()}
                  >
                    ${iconPlus} Add example rule
                  </button>
                </div>
              `
            : html`
                <div class="watch-list">
                  ${this.watchlist.map((w, idx) => this.renderWatchCard(w, idx))}
                </div>
              `
        }
      </section>
    `;
  }

  private renderWatchCard(w: WatchlistDraft, idx: number): TemplateResult {
    const selectedSpeakerIds = w.speaker_ids || [];
    const availableSpeakers = this.namedSpeakers.filter(
      (sp) => !selectedSpeakerIds.includes(sp.id),
    );
    const thr = w.semantic_threshold && w.semantic_threshold > 0 ? w.semantic_threshold : 0.62;

    return html`
      <div class="watch-card">
        <div class="watch-card-head">
          <input
            type="text"
            class="watch-name-input"
            .value=${live(w.name)}
            placeholder="Rule Name (e.g. Housing Policy, Mayor Watch)"
            aria-label="Rule name"
            @input=${(e: Event) => {
              w.name = (e.target as HTMLInputElement).value;
              this.setDirty(true);
              this.renderView();
            }}
          />
          <div class="watch-head-controls">
            <label class="check">
              <input
                type="checkbox"
                .checked=${live(w.enabled)}
                @change=${(e: Event) => {
                  w.enabled = (e.target as HTMLInputElement).checked;
                  this.setDirty(true);
                  this.renderView();
                }}
              />
              Enabled
            </label>
            <label class="check">
              <input
                type="checkbox"
                .checked=${live(w.email_enabled)}
                @change=${(e: Event) => {
                  w.email_enabled = (e.target as HTMLInputElement).checked;
                  this.setDirty(true);
                  this.renderView();
                }}
              />
              Email
            </label>
            <button
              type="button"
              class="btn sm danger"
              title="Remove rule"
              aria-label="Remove rule"
              @click=${() => this.removeRule(idx)}
            >
              ${iconTrash}
            </button>
          </div>
        </div>

        <div class="field-grid watch-grid">
          <label class="field wide">
            Keywords &amp; Aliases (comma-separated)
            <input
              type="text"
              .value=${live(w.termsText)}
              placeholder="Example Authority, outage"
              aria-label="Match terms"
              @input=${(e: Event) => {
                w.termsText = (e.target as HTMLInputElement).value;
                this.setDirty(true);
                this.renderView();
              }}
            />
          </label>
          <label class="field">
            Stations (blank = all)
            <input
              type="text"
              .value=${live(w.stationIdsText)}
              placeholder="All stations"
              aria-label="Station IDs"
              @input=${(e: Event) => {
                w.stationIdsText = (e.target as HTMLInputElement).value;
                this.setDirty(true);
                this.renderView();
              }}
            />
          </label>
          <label class="field">
            Cooldown (min)
            <input
              type="number"
              min="1"
              max="1440"
              .value=${live(w.cooldownText)}
              aria-label="Cooldown minutes"
              @input=${(e: Event) => {
                w.cooldownText = (e.target as HTMLInputElement).value;
                this.setDirty(true);
                this.renderView();
              }}
            />
          </label>
        </div>

        <div class="watch-triggers">
          <div class="field">
            <span class="field-title-row">
              <span>Voice Trigger (Speakers)</span>
              ${!this.speakersEnabled ? html`<span class="meta">(diarizer disabled)</span>` : null}
            </span>
            <div class="watch-speaker-row">
              ${selectedSpeakerIds.map(
                (sid) => html`
                  <span class="watch-chip">
                    ${iconMic}
                    <span>${this.speakerLabelById(sid)}</span>
                    <button
                      type="button"
                      class="watch-chip-rm"
                      aria-label=${`Remove ${this.speakerLabelById(sid)}`}
                      @click=${() => {
                        w.speaker_ids = (w.speaker_ids || []).filter((id) => id !== sid);
                        this.setDirty(true);
                        this.renderView();
                      }}
                    >
                      ✕
                    </button>
                  </span>
                `,
              )}
              <select
                aria-label="Add speaker to watchlist rule"
                ?disabled=${availableSpeakers.length === 0}
                .value=${live('')}
                @change=${(e: Event) => {
                  const sel = e.target as HTMLSelectElement;
                  const sid = sel.value.trim();
                  if (!sid) return;
                  const cur = w.speaker_ids || [];
                  if (!cur.includes(sid)) {
                    w.speaker_ids = [...cur, sid];
                  }
                  sel.value = '';
                  this.setDirty(true);
                  this.renderView();
                }}
              >
                <option value="">
                  ${
                    this.namedSpeakers.length === 0
                      ? 'No named speakers yet (name voices in /speakers)'
                      : availableSpeakers.length === 0
                        ? 'All named speakers added'
                        : '+ Add named speaker…'
                  }
                </option>
                ${availableSpeakers.map((sp) => html`<option value=${sp.id}>${sp.label}</option>`)}
              </select>
            </div>
          </div>

          <div class="field">
            <span class="field-title-row">
              <span>Semantic Concept Trigger</span>
              <span class="meta">
                Min similarity: <strong>${Math.round(thr * 100)}%</strong>
                ${
                  !this.semanticAvailable
                    ? ' · embeddings disabled'
                    : (w.semantic_query || '').trim()
                      ? w.semantic_model
                        ? ` · embedded (${w.semantic_model})`
                        : ' · pending embed'
                      : ''
                }
              </span>
            </span>
            <div class="watch-semantic-row">
              <input
                type="text"
                .value=${live(w.semantic_query || '')}
                placeholder="e.g. housing affordability and rent control debate"
                aria-label="Semantic concept"
                @input=${(e: Event) => {
                  w.semantic_query = (e.target as HTMLInputElement).value;
                  if (
                    w.semantic_query.trim() &&
                    !(w.semantic_threshold && w.semantic_threshold > 0)
                  ) {
                    w.semantic_threshold = 0.62;
                  }
                  this.setDirty(true);
                  this.renderView();
                }}
              />
              <input
                type="range"
                min="0.30"
                max="0.95"
                step="0.01"
                .value=${live(String(thr))}
                title="Minimum cosine similarity threshold"
                aria-label="Semantic similarity threshold"
                ?disabled=${!this.semanticAvailable && !(w.semantic_query || '').trim()}
                @input=${(e: Event) => {
                  const v = Number((e.target as HTMLInputElement).value);
                  if (Number.isFinite(v) && v >= 0.3 && v <= 0.95) {
                    w.semantic_threshold = Math.round(v * 100) / 100;
                    this.setDirty(true);
                    this.renderView();
                  }
                }}
              />
            </div>
          </div>
        </div>
      </div>
    `;
  }
}

customElements.define('otr-settings-watchlist', OtrSettingsWatchlist);
