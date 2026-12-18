import { html, type TemplateResult } from 'lit-html';
import { live } from 'lit-html/directives/live.js';
import {
  type SearchAlias,
  type Speaker,
  saveAliases,
  saveWatchlist,
  type WatchlistRule,
} from '../../api';
import { emit } from '../../dom';
import { iconBell, iconHelp, iconMic, iconPlus, iconTag, iconTrash } from '../../icons';
import { OtrElement } from '../../lib/element';
import { bindHelpPopovers } from '../../lib/help-popover';
import { queryCache, queryKeys } from '../../lib/query';
import { sharedStyles } from '../../shared-styles';
import { settingsStyles } from './settings-styles';

interface AliasDraft extends SearchAlias {
  aliasesText: string;
}

interface WatchlistDraft extends WatchlistRule {
  termsText: string;
  stationIdsText: string;
  cooldownText: string;
}

interface FeedbackState {
  msg: string;
  isErr: boolean;
}

export interface SettingsIntelData {
  watchlist: WatchlistRule[];
  aliases: SearchAlias[];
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

function toAliasDraft(a: SearchAlias): AliasDraft {
  const aliases = [...(a.aliases || [])];
  return {
    canonical: a.canonical || '',
    entity_type: a.entity_type || '',
    aliases,
    aliasesText: aliases.join(', '),
  };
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

export class OtrSettingsIntel extends OtrElement {
  private watchlist: WatchlistDraft[] = [];
  private aliases: AliasDraft[] = [];
  private namedSpeakers: Speaker[] = [];
  private extraSpeakerLabels = new Map<string, string>();
  private semanticAvailable = false;
  private speakersEnabled = true;

  private watchlistDirty = false;
  private aliasesDirty = false;
  private savingWatchlist = false;
  private savingAliases = false;
  private watchlistFeedback: FeedbackState | null = null;
  private aliasesFeedback: FeedbackState | null = null;

  constructor() {
    super([sharedStyles, settingsStyles]);
  }

  public get isDirty(): boolean {
    return this.watchlistDirty || this.aliasesDirty;
  }

  public get watchlistCount(): number {
    return this.watchlist.length;
  }

  public setData(data: SettingsIntelData): void {
    this.namedSpeakers = data.namedSpeakers;
    this.extraSpeakerLabels = new Map(data.extraSpeakerLabels);
    this.semanticAvailable = data.semanticAvailable;
    this.speakersEnabled = data.speakersEnabled;
    this.watchlist = data.watchlist.map(toWatchlistDraft);
    this.aliases = data.aliases.map(toAliasDraft);
    const wasDirty = this.isDirty;
    this.watchlistDirty = false;
    this.aliasesDirty = false;
    if (wasDirty) {
      emit(this, 'dirty-change', { tab: 'intel', dirty: false });
    }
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
    this.markWatchlistDirty();
    this.watchlistFeedback = {
      msg: 'Example rule added as a draft. Review it and save to activate it.',
      isErr: false,
    };
    this.renderView();
  }

  protected onConnect(): void {
    bindHelpPopovers(this.root, this.signal);
    this.renderView();
  }

  private emitDirtyIfChanged(wasDirty: boolean): void {
    const nowDirty = this.isDirty;
    if (wasDirty !== nowDirty) {
      emit(this, 'dirty-change', { tab: 'intel', dirty: nowDirty });
    }
  }

  private markWatchlistDirty(): void {
    const wasDirty = this.isDirty;
    this.watchlistDirty = true;
    this.emitDirtyIfChanged(wasDirty);
  }

  private markAliasesDirty(): void {
    const wasDirty = this.isDirty;
    this.aliasesDirty = true;
    this.emitDirtyIfChanged(wasDirty);
  }

  private speakerLabelById(id: string): string {
    const found = this.namedSpeakers.find((s) => s.id === id);
    if (found) return found.label;
    return this.extraSpeakerLabels.get(id) || id;
  }

  private addWatchlistRule(): void {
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
    this.markWatchlistDirty();
    this.renderView();
  }

  private removeWatchlistRule(idx: number): void {
    this.watchlist.splice(idx, 1);
    this.markWatchlistDirty();
    this.renderView();
  }

  private async handleSaveWatchlist(): Promise<void> {
    if (this.savingWatchlist) return;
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
      this.watchlistFeedback = {
        msg: `${ruleDesc} needs at least one keyword, speaker, or semantic concept before saving (or remove it).`,
        isErr: true,
      };
      this.renderView();
      return;
    }

    this.savingWatchlist = true;
    this.renderView();
    try {
      const res = await saveWatchlist(payload);
      queryCache.invalidate(queryKeys.settings);
      queryCache.invalidate(queryKeys.mentionsRoot);
      const wasDirty = this.isDirty;
      this.watchlist = (res.watchlist || []).map(toWatchlistDraft);
      this.watchlistDirty = false;
      this.emitDirtyIfChanged(wasDirty);
      this.watchlistFeedback = {
        msg: `Saved ${res.count} watchlist alert rule(s).`,
        isErr: false,
      };
    } catch (err) {
      this.watchlistFeedback = {
        msg: `Save failed: ${(err as Error).message}`,
        isErr: true,
      };
    } finally {
      this.savingWatchlist = false;
      this.renderView();
    }
  }

  private addAliasRule(): void {
    this.aliases.push(toAliasDraft({ canonical: '', entity_type: '', aliases: [] }));
    this.markAliasesDirty();
    this.renderView();
  }

  private removeAliasRule(idx: number): void {
    this.aliases.splice(idx, 1);
    this.markAliasesDirty();
    this.renderView();
  }

  private async handleSaveAliases(): Promise<void> {
    if (this.savingAliases) return;
    const payload: SearchAlias[] = this.aliases.map((a) => ({
      canonical: a.canonical,
      entity_type: a.entity_type,
      aliases: splitCommaList(a.aliasesText),
    }));

    this.savingAliases = true;
    this.renderView();
    try {
      const res = await saveAliases(payload);
      queryCache.invalidate(queryKeys.settings);
      queryCache.invalidate(queryKeys.mentionsRoot);
      const wasDirty = this.isDirty;
      this.aliases = (res.aliases || []).map(toAliasDraft);
      this.aliasesDirty = false;
      this.emitDirtyIfChanged(wasDirty);
      this.aliasesFeedback = {
        msg: `Saved ${res.count} search alias rule(s).`,
        isErr: false,
      };
    } catch (err) {
      this.aliasesFeedback = {
        msg: `Save failed: ${(err as Error).message}`,
        isErr: true,
      };
    } finally {
      this.savingAliases = false;
      this.renderView();
    }
  }

  protected render(): TemplateResult {
    return html`
      <div class="stack">
        ${this.renderWatchlistSection()}
        ${this.renderAliasesSection()}
      </div>
    `;
  }

  private renderWatchlistSection(): TemplateResult {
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
            <button type="button" class="btn sm" @click=${() => this.addWatchlistRule()}>
              ${iconPlus} Add Rule
            </button>
            <button
              type="button"
              class="btn sm primary"
              ?disabled=${this.savingWatchlist}
              @click=${() => void this.handleSaveWatchlist()}
            >
              ${
                this.savingWatchlist
                  ? 'Saving…'
                  : this.watchlistDirty
                    ? 'Save Watchlist *'
                    : 'Save Watchlist'
              }
            </button>
          </div>
        </div>
        <p class="meta" style="margin:0 0 0.6rem;">
          Track keywords/aliases, voice-indexed speakers, or semantic concepts across new
          broadcasts. Hits log to the <strong>Mentions</strong> feed and optionally send
          cooldown-deduplicated SMTPS alert emails.
        </p>
        <div
          class=${`feedback ${this.watchlistFeedback ? (this.watchlistFeedback.isErr ? 'err' : 'ok') : ''}`}
          style="margin-bottom:0.5rem;"
          role="status"
          aria-live="polite"
        >
          ${this.watchlistFeedback?.msg ?? ''}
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
              this.markWatchlistDirty();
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
                  this.markWatchlistDirty();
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
                  this.markWatchlistDirty();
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
              @click=${() => this.removeWatchlistRule(idx)}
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
                this.markWatchlistDirty();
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
                this.markWatchlistDirty();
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
                this.markWatchlistDirty();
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
                        this.markWatchlistDirty();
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
                  this.markWatchlistDirty();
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
                  this.markWatchlistDirty();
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
                    this.markWatchlistDirty();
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

  private renderAliasesSection(): TemplateResult {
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
            <button type="button" class="btn sm" @click=${() => this.addAliasRule()}>
              ${iconPlus} Add Alias
            </button>
            <button
              type="button"
              class="btn sm primary"
              ?disabled=${this.savingAliases}
              @click=${() => void this.handleSaveAliases()}
            >
              ${
                this.savingAliases
                  ? 'Saving…'
                  : this.aliasesDirty
                    ? 'Save Aliases *'
                    : 'Save Aliases'
              }
            </button>
          </div>
        </div>
        <p class="meta" style="margin:0 0 0.6rem;">
          Map a canonical name or organization to phonetic Whisper spellings or acronyms
          (comma-separated). Used to expand <strong>Search</strong> queries and unify
          <strong>Mentions</strong> counts.
        </p>
        <div
          class=${`feedback ${this.aliasesFeedback ? (this.aliasesFeedback.isErr ? 'err' : 'ok') : ''}`}
          style="margin-bottom:0.5rem;"
          role="status"
          aria-live="polite"
        >
          ${this.aliasesFeedback?.msg ?? ''}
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
                                this.markAliasesDirty();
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
                                this.markAliasesDirty();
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
                                this.markAliasesDirty();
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
                              @click=${() => this.removeAliasRule(idx)}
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

customElements.define('otr-settings-intel', OtrSettingsIntel);
